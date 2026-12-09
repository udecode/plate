import type {
  DocumentChange,
  getV4Steps,
} from '../../core/change/document-change';
import type { JsonEditorValue } from '../../core/change/tokens';
import { getEditorRuntimeOwner } from '../../core/editor-runtime';
import type { MutationBudget } from '../../core/mutation-budget';
import { getCompiledEditorSchema } from '../../core/plugin-registry';
import { applyDocumentChange } from '../../core/public-state';
import { withRecordConstraintReplayExempt } from '../../core/record-constraints';
import type { TriggerDefinition } from '../../core/trigger';
import type {
  AnyEditor,
  Editor,
  EditorCommitChanged,
} from '../../interfaces/editor';
import type { EditorLens } from '../../interfaces/lens';
import type { SchemaLens, SchemaLensGraph } from '../../interfaces/schema-lens';
import {
  getAttachedTelemetrySink,
  TELEMETRY_WORK_COUNTER_INDEX,
} from '../../telemetry/internal';
import { TelemetryOp } from '../../telemetry/types';
import { utf8ByteLength } from '../wire/chunking';
import type { SyncLeaseReservation } from '../wire/presence';
import {
  documentOf,
  measureMessage,
  sameDocument,
  type SyncReceipt,
  type SyncSubmitRefusal,
} from '../wire/protocol';
import type { SyncClock } from '../wire/transport';
import {
  type ChangeClaim,
  isValidPolicyCode,
  type SyncCover,
  type SyncGrant,
  type SyncStep,
  type SyncTakeBack,
} from './grant';
import { ownersToBind } from './owners';
import { withUncertainStorageWrite } from './room-slot';
import {
  attempt,
  HOOK_ASYNC_STORAGE,
  REMOTE,
  SERVER_ADMIT,
  TAKE_BACK_SCAN,
  valueOf,
} from './server-helpers';
import type {
  Admission,
  CoveredStep,
  LoadedRoom,
  Peer,
  ProjectLensForRoomResult,
  RoomHistoryResult,
  Slot,
  SyncAdmitContext,
  SyncAdmitDecision,
  SyncBeforeCompactContext,
  SyncServerHostHooks,
  SyncSettledEvent,
  SyncTriggerContext,
  TranslateDocResult,
} from './server-types';
import type {
  Checkpoint,
  ExpectedActorLease,
  OutboxIntent,
  StoredReceipt,
  StoredRoom,
  SyncSchemaBoundary,
  SyncStorage,
} from './storage';
import {
  type LaterEntry,
  v4OwnTakeBack,
  v4PutAllIndexOf,
  v4PutEntryAt,
  v4TakeBack,
} from './v4-take-back';

export type SettleTurnMeta = Readonly<{
  budget?: MutationBudget;
  expectedLease?: ExpectedActorLease;
  hopDepth: number;
  origin: string;
  respectReservations?: Readonly<{ excludePeer?: string }>;
  turnIdempotencyKey?: Readonly<{ actor: string; key: string }>;
}>;

export type SettleOutcome =
  | Readonly<{ actual: StoredRoom | null; kind: 'conflict' }>
  | Readonly<{
      kind: 'duplicate-turn';
      outbox: readonly OutboxIntent[];
      receipt: StoredReceipt;
      revision: number;
    }>
  | Readonly<{
      countAbuse?: boolean;
      kind: 'receipt';
      outbox?: readonly OutboxIntent[];
      receipt: SyncReceipt | null;
    }>
  | Readonly<{ kind: 'retry-hook' }>;

export type ServerSettleDeps<TEditor extends AnyEditor = Editor> = Readonly<{
  advanceServerPresenceLeases: (
    name: string,
    slot: Slot,
    epoch: string,
    version: number,
    commit: DocumentChange,
    beforeDoc: JsonEditorValue,
    now: number
  ) => void;
  checkpointAt: (name: string, version: number) => Promise<Checkpoint>;
  checkpointEvery: number;
  effectiveCheckpointBytes: number;
  effectiveReadBytes: number;
  emitSettled: (event: SyncSettledEvent) => void;
  flushPendingRollback: (room: LoadedRoom) => void;
  getTelemetryHost: () => object;
  historyOf: (
    room: LoadedRoom,
    base: number
  ) => Promise<RoomHistoryResult | null> | RoomHistoryResult | null;
  hostHooks?: SyncServerHostHooks;
  maxChangeBytes: number;
  nowMs: () => number;
  onAdmit?: (
    context: SyncAdmitContext
  ) => Promise<SyncAdmitDecision> | SyncAdmitDecision;
  onBeforeCompact?: (
    context: SyncBeforeCompactContext
  ) => Promise<void | boolean> | void | boolean;
  projectLensForRoom: (
    room: LoadedRoom,
    grant: SyncGrant,
    activeLens: EditorLens
  ) => ProjectLensForRoomResult;
  recordPeerLensMapping: (
    peer: Peer,
    projected: number,
    canonical: number
  ) => void;
  remapReservationThroughSteps: (
    reservation: SyncLeaseReservation,
    steps: NonNullable<ReturnType<typeof getV4Steps>>,
    beforeDoc: JsonEditorValue
  ) => Readonly<{ changed: boolean; next: SyncLeaseReservation | undefined }>;
  renewEditor: (room: LoadedRoom) => void;
  replay: (
    name: string,
    checkpoint: Checkpoint,
    base: number,
    boundaries?: readonly SyncSchemaBoundary[],
    currentSchema?: string
  ) => Promise<RoomHistoryResult>;
  reportError: (error: unknown) => void;
  resolveLensBetween: (
    fromSchema: string,
    toSchema: string
  ) => SchemaLens | null;
  resolvedMaxDocumentBytes: number;
  retentionMs: number | null;
  rollbackRoomEditor: (room: LoadedRoom, changes: DocumentChange) => void;
  schemaLenses?: SchemaLensGraph;
  serverClock: SyncClock;
  serverHookToken: object;
  servesSchema: (room: LoadedRoom, peerSchema: string) => boolean;
  slots: Map<string, Slot>;
  storage: SyncStorage;
  translateDocForPeer: (
    room: LoadedRoom,
    canonicalDoc: JsonEditorValue,
    peerSchema: string
  ) => TranslateDocResult;
  triggers: ReadonlyArray<
    TriggerDefinition<unknown, SyncTriggerContext<TEditor>>
  >;
}>;

export const createServerAdmitHelpers = <TEditor extends AnyEditor>(
  deps: ServerSettleDeps<TEditor>
) => {
  const {
    checkpointAt,
    effectiveReadBytes,
    getTelemetryHost,
    maxChangeBytes,
    renewEditor,
    replay,
    resolvedMaxDocumentBytes,
    serverHookToken,
    slots,
    storage,
  } = deps;

  const coveredStepOf = async (
    room: LoadedRoom,
    step: SyncStep,
    grant: SyncGrant,
    cover: SyncCover | null,
    head: JsonEditorValue | undefined
  ): Promise<
    CoveredStep | Extract<SyncSubmitRefusal, 'grant' | 'invalid' | 'lost'>
  > => {
    if (!cover) return 'invalid';
    if (cover.kind === 'stale') return 'lost';
    if (cover.kind === 'refused' || cover.kind === 'takes-back') return 'grant';

    const before = head ?? step.before;
    const logged = cover.change;
    const own = logged
      ? attempt(() => ({
          after: logged.apply(before),
          before,
          change: logged,
        }))
      : step;

    if (!own) return 'invalid';

    const changes = [...new Set(cover.claims.map(({ change }) => change))];
    const bound =
      changes.length === 0 ? [] : await storage.owners(room.name, changes);
    const owners = ownersToBind(cover.claims, bound, grant.actor);

    return owners
      ? ({
          ...own,
          ...(cover.judge ? { judge: cover.judge } : {}),
          ...(cover.matchesRebased
            ? { matchesRebased: cover.matchesRebased }
            : {}),
          owners,
          ...(cover.replayedIds ? { replayedIds: cover.replayedIds } : {}),
          structure: cover.structure === true,
        } as CoveredStep)
      : 'grant';
  };

  const withdrawsOwn = async (
    room: LoadedRoom,
    rejected: readonly string[] | null,
    actor: string
  ) => {
    if (!rejected) return false;

    const owners = await storage.owners(room.name, rejected);

    return rejected.every((change) =>
      owners.some((owner) => owner.change === change && owner.author === actor)
    );
  };

  const recentEntries = async (room: LoadedRoom) => {
    const from = Math.max(
      room.floor,
      room.upgradeVersion,
      room.head - TAKE_BACK_SCAN
    );
    const [reach, checkpoints] = await Promise.all([
      storage.reach(room.name, effectiveReadBytes),
      storage.checkpoints(room.name, from),
    ]);
    const at = checkpoints.find((checkpoint) => checkpoint.version >= reach);

    if (at === undefined) return null;

    const { baseValue, gap } = await replay(
      room.name,
      await checkpointAt(room.name, at.version),
      Math.max(at.version, from)
    );
    const entries: LaterEntry[] = [];
    let value = baseValue;

    for (const { change, writer } of gap) {
      const after = change.apply(value);

      entries.push({ after, before: value, change, writer });
      value = after;
    }

    return entries;
  };

  const takenBackStep = async (
    room: LoadedRoom,
    change: DocumentChange,
    after: JsonEditorValue,
    claims: readonly ChangeClaim[],
    actor: string
  ): Promise<CoveredStep | 'grant'> => {
    const changes = [...new Set(claims.map((claim) => claim.change))];
    const bound =
      changes.length === 0 ? [] : await storage.owners(room.name, changes);
    const owners = ownersToBind(claims, bound, actor);

    return owners
      ? ({
          after,
          before: room.value,
          change,
          owners,
          structure: false,
        } as CoveredStep)
      : 'grant';
  };

  const takenBackStepOf = async (
    room: LoadedRoom,
    cover: SyncTakeBack,
    batch: SyncStep,
    grant: SyncGrant,
    writer: string
  ): Promise<CoveredStep | Extract<SyncSubmitRefusal, 'grant' | 'lost'>> => {
    if (
      !grant.decide &&
      !(await withdrawsOwn(room, cover.rejected, grant.actor))
    ) {
      return 'grant';
    }

    const entries = await recentEntries(room);

    if (!entries) return 'grant';

    const index = v4PutAllIndexOf(
      entries.map(({ change }) => change),
      cover.set,
      cover.verdicts
    );

    if (index === null || entries[index].writer !== writer) return 'grant';

    const change = v4TakeBack(
      v4PutEntryAt(entries, index),
      room.value,
      getCompiledEditorSchema(room.editor),
      room.gridSpec
    );

    if (!change) return 'lost';

    const after = attempt(() => change.apply(room.value));

    if (!after || !sameDocument(after, batch.after)) return 'grant';

    return takenBackStep(room, change, after, cover.claims, grant.actor);
  };

  const ownTakenBackStepOf = async (
    room: LoadedRoom,
    batch: SyncStep,
    grant: SyncGrant,
    writer: string
  ): Promise<CoveredStep | 'grant'> => {
    const entries = await recentEntries(room);
    const change =
      entries &&
      v4OwnTakeBack(
        entries,
        writer,
        grant,
        room.authored.covers,
        room.value,
        batch.after,
        getCompiledEditorSchema(room.editor),
        room.gridSpec
      );

    const after = change && attempt(() => change.apply(room.value));

    if (!change || !after) return 'grant';

    const held = new Set(
      room.authored.claimsIn(room.value).map((claim) => claim.change)
    );

    return takenBackStep(
      room,
      change,
      after,
      room.authored
        .claimsIn(batch.after)
        .filter((claim) => !held.has(claim.change)),
      grant.actor
    );
  };

  const admit = (
    room: LoadedRoom,
    { after: expected, change }: CoveredStep,
    source: 'peer' | 'server'
  ): Admission => {
    let published: DocumentChange | undefined;
    let commitChanged: EditorCommitChanged | undefined;
    const stop = room.editor.subscribeCommit((commit) => {
      published = commit.changes;
      commitChanged = commit.changed;
    });
    const policy = source === 'peer' ? SERVER_ADMIT : REMOTE;
    let result: ReturnType<typeof room.editor.update.result>;

    try {
      result = withRecordConstraintReplayExempt(() =>
        room.editor.update.result(policy, () => {
          applyDocumentChange(getEditorRuntimeOwner(room.editor), change);
        })
      );
    } catch {
      renewEditor(room);

      return { kind: 'refused', reason: 'invalid' };
    } finally {
      stop();
    }

    if (result.status === 'refused') {
      const refusalRecord =
        typeof result.refusal === 'object' && result.refusal !== null
          ? (result.refusal as Record<string, unknown>)
          : null;
      const code =
        typeof refusalRecord?.reason === 'string' &&
        isValidPolicyCode(refusalRecord.reason)
          ? refusalRecord.reason
          : undefined;

      if (!sameDocument(valueOf(room.editor), room.value)) {
        renewEditor(room);
      }

      return { code, countAbuse: false, kind: 'refused', reason: 'policy' };
    }

    const commit = published;
    const headValue = commit && attempt(() => commit.apply(room.value));

    if (
      !commit ||
      !commitChanged ||
      !headValue ||
      !sameDocument(headValue, expected) ||
      !sameDocument(valueOf(room.editor), expected)
    ) {
      renewEditor(room);

      return { kind: 'refused', reason: 'normalized' };
    }

    const json = commit.toJSON();
    const text = JSON.stringify(json);
    const bytes = measureMessage(text, maxChangeBytes);

    if (bytes === null) {
      renewEditor(room);

      return { kind: 'refused', reason: 'size' };
    }

    const maxAdmittedDocBytes = Math.max(1024, resolvedMaxDocumentBytes - 256);

    if (room.estimatedDocBytes === null) {
      room.estimatedDocBytes = utf8ByteLength(
        JSON.stringify(documentOf(room.value))
      );
    }
    // Structural steps such as `split_node` or `format_text` can duplicate existing
    // node properties/leaves by more than `bytes * 2`, so double the conservative bound
    // whenever any non-plain-text step is present.
    const hasAmplifyingStep =
      Array.isArray(json.steps) &&
      json.steps.some(
        (step) =>
          step.type !== 'insert_text' &&
          step.type !== 'remove_text' &&
          step.type !== 'remove_node'
      );
    const conservativeGrowth = hasAmplifyingStep
      ? room.estimatedDocBytes + bytes * 2
      : bytes * 2;
    const upperBoundDocBytes =
      room.estimatedDocBytes + Math.max(conservativeGrowth, 64 * 1024);
    let nextEstimatedDocBytes = room.estimatedDocBytes + conservativeGrowth;

    if (upperBoundDocBytes > maxAdmittedDocBytes) {
      const exactDocBytes = utf8ByteLength(
        JSON.stringify(documentOf(headValue)),
        maxAdmittedDocBytes
      );

      if (exactDocBytes < 0) {
        // If the room already exceeded the cap (e.g. cap lowered across reload), allow
        // strictly shrinking edits so the document can recover step by step.
        const beforeExactBytes = utf8ByteLength(
          JSON.stringify(documentOf(room.value))
        );
        const afterExactBytes = utf8ByteLength(
          JSON.stringify(documentOf(headValue))
        );

        if (afterExactBytes >= beforeExactBytes) {
          renewEditor(room);

          return { kind: 'refused', reason: 'size' };
        }
        nextEstimatedDocBytes = afterExactBytes;
      } else {
        nextEstimatedDocBytes = exactDocBytes;
      }
    }

    return {
      bytes,
      changed: commitChanged,
      commit,
      headValue,
      kind: 'admitted',
      nextEstimatedDocBytes,
      published: json,
      text,
    };
  };

  const runInsideRoomHook = async <T>(
    room: LoadedRoom,
    admittedCommit: DocumentChange,
    alreadyRolledBack: boolean,
    fn: () => Promise<T> | T
  ): Promise<T> => {
    const slot = slots.get(room.name);

    if (!slot) return await fn();
    if (!alreadyRolledBack && room.pendingRollback === null) {
      room.pendingRollback = admittedCommit;
    }

    const nextDepth = slot.hookDepth + 1;

    while (slot.hookTurns.length <= nextDepth) {
      slot.hookTurns.push(Promise.resolve());
    }
    slot.hookDepth = nextDepth;

    const invoke = (): Promise<T> | T => {
      slot.syncHookDepth = nextDepth;
      try {
        return fn();
      } finally {
        slot.syncHookDepth = nextDepth - 1;
      }
    };

    try {
      const pending = HOOK_ASYNC_STORAGE
        ? HOOK_ASYNC_STORAGE.run(
            { depth: nextDepth, room: room.name, serverToken: serverHookToken },
            invoke
          )
        : invoke();

      return await pending;
    } finally {
      await slot.hookTurns[nextDepth];
      slot.hookDepth = nextDepth - 1;
    }
  };

  const settleRoomStorage = async (
    roomName: string,
    settlement: Parameters<SyncStorage['settle']>[1]
  ) => {
    const sink = getAttachedTelemetrySink(getTelemetryHost());
    const startMs = sink ? sink.now() : 0;
    let statusByte: 0 | 1 = 0;

    try {
      const settled = await withUncertainStorageWrite(
        slots.get(roomName) ?? null,
        () => storage.settle(roomName, settlement)
      );

      if (sink) {
        sink.countWorkByIndex(
          TELEMETRY_WORK_COUNTER_INDEX.syncEntriesSettled,
          1
        );
      }

      return settled;
    } catch (error) {
      statusByte = 1;
      throw error;
    } finally {
      if (sink) {
        sink.recordSpanFast(
          TelemetryOp.SyncSettle,
          startMs,
          sink.now(),
          statusByte,
          1,
          0,
          0
        );
      }
    }
  };

  return {
    admit,
    coveredStepOf,
    ownTakenBackStepOf,
    recentEntries,
    runInsideRoomHook,
    settleRoomStorage,
    takenBackStep,
    takenBackStepOf,
    withdrawsOwn,
  };
};
