import {
  type DocumentChange,
  type DocumentChangeJson,
  getV4Steps,
} from '../../core/change/document-change';
import { jsonEqual } from '../../core/change/json';
import type { JsonEditorValue } from '../../core/change/tokens';
import { cloneValue } from '../../core/clone';
import {
  getEditorRuntimeOwner,
  getEditorSchema,
} from '../../core/editor-runtime';
import {
  projectDocumentChangeFromSnapshots,
  projectDocumentWithLens,
} from '../../core/lens-change-project';
import {
  collectMutationFootprint,
  mutationBudgetRefusalCode,
} from '../../core/mutation-budget';
import { applyDocumentChange } from '../../core/public-state';
import { withRecordConstraintReplayExempt } from '../../core/record-constraints';
import { translateDocumentChangeWithSchemaLens } from '../../core/schema-lens';
import {
  evaluateTriggers,
  isValidIdempotencyKey,
  isValidOutboxTopic,
  normalizeOutboxPayload,
  OUTBOX_MAX_ATTEMPTS,
  OUTBOX_MAX_INTENTS_PER_COMMIT,
  TRIGGER_MAX_HOP_DEPTH,
} from '../../core/trigger';
import type { AnyEditor } from '../../interfaces/editor';
import type { EditorLens } from '../../interfaces/lens';
import type { SchemaLens } from '../../interfaces/schema-lens';
import { isPlainObject } from '../wire/json';
import {
  documentOf,
  sameDocument,
  SYNC_CLOSE,
  SYNC_MAX_RETRY_AFTER_MS,
  type SyncReceipt,
  type SyncSubmit,
  type SyncSubmitRefusal,
} from '../wire/protocol';
import { isValidPolicyCode, readEntryMeta, type SyncGrant } from './grant';
import type {
  ServerSettleDeps,
  SettleOutcome,
  SettleTurnMeta,
} from './server-admit';
import { attempt, refusal, REMOTE, valueOf } from './server-helpers';
import type {
  Admission,
  CoveredStep,
  LoadedRoom,
  Member,
  Peer,
  SyncAdmitContext,
  SyncAdmitDecision,
  SyncBeforeCompactContext,
  SyncTriggerContext,
} from './server-types';
import type {
  OutboxIntentInput,
  RemappedLeaseReservation,
  SyncStorage,
} from './storage';
import type { checkV4Admission } from './v4-admission';

export type CommitAdmittedSettleInput<TEditor extends AnyEditor> = Readonly<{
  activeLens: EditorLens | null;
  admission: Extract<Admission, { kind: 'admitted' }>;
  admittedCommit: DocumentChange;
  beforeSettle: () => boolean;
  bytes: number;
  change: DocumentChange;
  commitHopDepth: number;
  commitOriginValue: string;
  covered: CoveredStep;
  deps: ServerSettleDeps<TEditor>;
  digest: string;
  done: (receipt: SyncReceipt | null) => SettleOutcome;
  effectiveGrant: SyncGrant;
  finalSteps: NonNullable<ReturnType<typeof getV4Steps>>;
  hasGrantChanged: () => boolean;
  headValue: JsonEditorValue;
  isSchemaPeer: boolean;
  key: Readonly<{ epoch: string; seq: number; writer: string }>;
  lensPeer?: Peer;
  mark: Readonly<{ actor: string; writer: string }>;
  member: Member;
  published: DocumentChangeJson;
  receiptHeadVersion: () => number;
  refuse: (
    reason: SyncSubmitRefusal,
    options?: Readonly<{
      code?: string;
      countAbuse?: boolean;
      retryAfterMs?: number;
    }>
  ) => SettleOutcome;
  room: LoadedRoom;
  runInsideRoomHook: <T>(
    room: LoadedRoom,
    admittedCommit: DocumentChange,
    alreadyRolledBack: boolean,
    fn: () => Promise<T> | T
  ) => Promise<T>;
  seq: number;
  settleStorage: (
    settlement: Parameters<SyncStorage['settle']>[1]
  ) => ReturnType<SyncStorage['settle']>;
  source: 'peer' | 'server';
  submit: SyncSubmit;
  toPeerLens: SchemaLens | null;
  turnMeta?: SettleTurnMeta;
  txId?: string;
  v4Check: Extract<Awaited<ReturnType<typeof checkV4Admission>>, { ok: true }>;
  version: number;
  writer: string;
}>;

export const commitAdmittedSettle = async <TEditor extends AnyEditor>(
  input: CommitAdmittedSettleInput<TEditor>
): Promise<SettleOutcome> => {
  const {
    activeLens,
    admission,
    admittedCommit,
    beforeSettle,
    bytes,
    commitHopDepth,
    commitOriginValue,
    covered,
    deps,
    digest,
    done,
    effectiveGrant,
    hasGrantChanged,
    headValue,
    isSchemaPeer,
    key,
    lensPeer,
    mark,
    member,
    published,
    receiptHeadVersion,
    room,
    runInsideRoomHook,
    seq,
    settleStorage,
    source,
    submit,
    toPeerLens,
    turnMeta,
    txId,
    v4Check,
    version,
    writer,
  } = input;
  const {
    advanceServerPresenceLeases,
    checkpointEvery,
    effectiveCheckpointBytes,
    emitSettled,
    flushPendingRollback,
    hostHooks,
    nowMs,
    onAdmit,
    onBeforeCompact,
    projectLensForRoom,
    recordPeerLensMapping,
    remapReservationThroughSteps,
    renewEditor,
    reportError,
    retentionMs,
    rollbackRoomEditor,
    slots,
    storage,
    translateDocForPeer,
    triggers,
  } = deps;

  let reservationBlocks: readonly string[] | undefined;

  if (
    turnMeta?.budget !== undefined ||
    turnMeta?.respectReservations !== undefined
  ) {
    const footprint = collectMutationFootprint(published, {
      after: documentOf(headValue),
      before: documentOf(room.value),
      schema: getEditorSchema(room.editor),
    });

    if (turnMeta.budget !== undefined) {
      const { maxBytes, maxOps, maxTouchedBlocks } = turnMeta.budget;
      const exceeded =
        maxBytes !== undefined && footprint.usage.bytes > maxBytes
          ? 'bytes'
          : maxOps !== undefined && footprint.usage.ops > maxOps
            ? 'ops'
            : maxTouchedBlocks !== undefined &&
                footprint.usage.touchedBlocks > maxTouchedBlocks
              ? 'touchedBlocks'
              : null;

      if (exceeded !== null) {
        renewEditor(room);

        return {
          countAbuse: false,
          kind: 'receipt',
          receipt: refusal(
            submit,
            'policy',
            receiptHeadVersion(),
            mutationBudgetRefusalCode(exceeded)
          ),
        };
      }
    }

    if (
      turnMeta.respectReservations !== undefined &&
      footprint.blockIdsWithAncestors.size > 0
    ) {
      reservationBlocks = [...footprint.blockIdsWithAncestors];
    }
  }

  const at = nowMs();
  const outboxInputs: OutboxIntentInput[] = [];

  // Evaluate synchronous pure triggers while `room.editor` is cleanly at `after`
  // (before `onAdmit` / `onBeforeCompact` roll back `room.editor` for async hooks).
  if (triggers.length > 0) {
    const triggerCtx: SyncTriggerContext<TEditor> = {
      actor: effectiveGrant.actor,
      after: cloneValue(documentOf(headValue)),
      at,
      before: cloneValue(documentOf(room.value)),
      change: admittedCommit,
      changed: admission.changed,
      epoch: room.epoch,
      hopDepth: commitHopDepth,
      origin: commitOriginValue,
      principal: member.grant.actor,
      read: (room.editor as TEditor).read,
      revision: room.revision + 1,
      room: room.name,
      ...(txId === undefined ? {} : { txId }),
      version,
    };

    try {
      const evaluated = evaluateTriggers(triggers, triggerCtx);

      for (let idx = 0; idx < evaluated.length; idx += 1) {
        const item = evaluated[idx];

        outboxInputs.push({
          actor: effectiveGrant.actor,
          at,
          epoch: room.epoch,
          hopDepth: item.hopDepth,
          idempotencyKey:
            item.idempotencyKey ??
            `trigger:${item.trigger}:${room.epoch}:${version}:${idx}`,
          ...(item.maxAttempts === undefined
            ? {}
            : { maxAttempts: item.maxAttempts }),
          origin: item.origin,
          payload: item.payload,
          principal: member.grant.actor,
          topic: item.topic,
          trigger: item.trigger,
          ...(txId === undefined ? {} : { txId }),
          version,
        });
      }
    } catch (error) {
      renewEditor(room);
      reportError(error);

      return {
        countAbuse: false,
        kind: 'receipt',
        receipt: refusal(submit, 'policy', receiptHeadVersion()),
      };
    }
  }

  let entryMeta: Readonly<Record<string, unknown>> | undefined;
  let enteredHook = false;
  const snapEpoch = room.epoch;
  const snapHead = room.head;
  const snapRevision = room.revision;
  const roomOrGrantMutated = (): boolean => {
    const currentSlot = slots.get(room.name);

    return (
      hasGrantChanged() ||
      currentSlot?.room !== room ||
      room.epoch !== snapEpoch ||
      room.head !== snapHead ||
      room.revision !== snapRevision
    );
  };

  const rewritten =
    admission.text === JSON.stringify(submit.change) ? {} : { published };
  let settled: Extract<
    Awaited<ReturnType<typeof storage.settle>>,
    { ok: true }
  >;
  let beforeValue: JsonEditorValue;

  try {
    if (onAdmit) {
      let decision: SyncAdmitDecision;
      const admitContext: SyncAdmitContext = {
        after: cloneValue(documentOf(headValue)),
        before: cloneValue(documentOf(room.value)),
        change: cloneValue(published),
        epoch: room.epoch,
        grant: effectiveGrant,
        hopDepth: commitHopDepth,
        origin: commitOriginValue,
        principal: member.grant.actor,
        room: room.name,
        source,
        version,
        writer,
      };

      try {
        enteredHook = true;
        decision = await runInsideRoomHook(room, admittedCommit, false, () =>
          onAdmit(admitContext)
        );
      } catch (error) {
        reportError(error);

        return {
          countAbuse: false,
          kind: 'receipt',
          receipt: refusal(submit, 'policy', receiptHeadVersion()),
        };
      }

      if (
        typeof decision !== 'object' ||
        decision === null ||
        typeof decision.allow !== 'boolean'
      ) {
        reportError(
          new TypeError(
            'SyncServerOptions.onAdmit returned an invalid decision.'
          )
        );

        return {
          countAbuse: false,
          kind: 'receipt',
          receipt: refusal(submit, 'policy', receiptHeadVersion()),
        };
      }

      if (!decision.allow) {
        const reasonValid =
          decision.reason === 'policy' || decision.reason === 'grant';
        const codeValid =
          decision.code === undefined || isValidPolicyCode(decision.code);
        const retryAfterValid =
          decision.retryAfterMs === undefined ||
          (typeof decision.retryAfterMs === 'number' &&
            Number.isSafeInteger(decision.retryAfterMs) &&
            decision.retryAfterMs > 0 &&
            decision.retryAfterMs <= SYNC_MAX_RETRY_AFTER_MS);

        if (!reasonValid || !codeValid || !retryAfterValid) {
          reportError(
            new TypeError(
              'SyncServerOptions.onAdmit returned an invalid refusal reason, code, or retryAfterMs.'
            )
          );

          return {
            countAbuse: false,
            kind: 'receipt',
            receipt: refusal(submit, 'policy', receiptHeadVersion()),
          };
        }

        return {
          countAbuse: false,
          kind: 'receipt',
          receipt: refusal(
            submit,
            decision.reason,
            receiptHeadVersion(),
            decision.code,
            decision.retryAfterMs
          ),
        };
      }

      if (decision.entryMeta !== undefined) {
        const parsedMeta = readEntryMeta(decision.entryMeta);

        if (parsedMeta === null) {
          reportError(
            new RangeError(
              'SyncServerOptions.onAdmit returned invalid or oversized entryMeta.'
            )
          );

          return {
            countAbuse: false,
            kind: 'receipt',
            receipt: refusal(submit, 'policy', receiptHeadVersion()),
          };
        }
        entryMeta = parsedMeta;
      }

      if (decision.outbox !== undefined) {
        if (!Array.isArray(decision.outbox)) {
          reportError(
            new TypeError(
              'SyncServerOptions.onAdmit outbox must be an array of OutboxIntentDraft objects.'
            )
          );

          return {
            countAbuse: false,
            kind: 'receipt',
            receipt: refusal(submit, 'policy', receiptHeadVersion()),
          };
        }

        try {
          for (let idx = 0; idx < decision.outbox.length; idx += 1) {
            const draft = decision.outbox[idx];

            if (!isPlainObject(draft) || !isValidOutboxTopic(draft.topic)) {
              throw new TypeError(
                'SyncServerOptions.onAdmit emitted an invalid outbox intent draft.'
              );
            }
            if (
              draft.idempotencyKey !== undefined &&
              !isValidIdempotencyKey(draft.idempotencyKey)
            ) {
              throw new TypeError(
                'SyncServerOptions.onAdmit emitted an invalid outbox idempotencyKey.'
              );
            }
            if (
              draft.maxAttempts !== undefined &&
              (typeof draft.maxAttempts !== 'number' ||
                !Number.isSafeInteger(draft.maxAttempts) ||
                draft.maxAttempts < 1 ||
                draft.maxAttempts > OUTBOX_MAX_ATTEMPTS)
            ) {
              throw new RangeError(
                `SyncServerOptions.onAdmit emitted an invalid outbox maxAttempts (must be an integer between 1 and ${OUTBOX_MAX_ATTEMPTS}).`
              );
            }
            if (outboxInputs.length >= OUTBOX_MAX_INTENTS_PER_COMMIT) {
              throw new RangeError(
                `Commit exceeded ${OUTBOX_MAX_INTENTS_PER_COMMIT} outbox intents.`
              );
            }
            const normalized = normalizeOutboxPayload(draft.payload);

            outboxInputs.push({
              actor: effectiveGrant.actor,
              at,
              epoch: room.epoch,
              hopDepth: Math.min(commitHopDepth + 1, TRIGGER_MAX_HOP_DEPTH),
              idempotencyKey:
                draft.idempotencyKey ?? `admit:${room.epoch}:${version}:${idx}`,
              ...(draft.maxAttempts === undefined
                ? {}
                : { maxAttempts: draft.maxAttempts }),
              origin: 'admit',
              payload: normalized.value,
              principal: member.grant.actor,
              topic: draft.topic,
              ...(txId === undefined ? {} : { txId }),
              version,
            });
          }
        } catch (error) {
          reportError(error);

          return {
            countAbuse: false,
            kind: 'receipt',
            receipt: refusal(submit, 'policy', receiptHeadVersion()),
          };
        }
      }

      if (!beforeSettle()) {
        return done(null);
      }
      if (roomOrGrantMutated()) {
        return { kind: 'retry-hook' };
      }
    }

    const due =
      version - room.checkpointed >= checkpointEvery ||
      room.logged + bytes >= effectiveCheckpointBytes;

    let compactThrough: number | undefined;

    if (due && retentionMs !== null) {
      const compactBefore = at - retentionMs;
      const checkpoints = await storage.checkpoints(room.name, room.floor);
      const eligible = checkpoints.findLast(
        (checkpoint) => checkpoint.at <= compactBefore
      );

      if (eligible && eligible.version > room.floor) {
        if (onBeforeCompact) {
          let allowCompact = true;
          const compactContext: SyncBeforeCompactContext = {
            epoch: room.epoch,
            floor: room.floor,
            room: room.name,
            throughVersion: eligible.version,
          };

          try {
            const wasRolledBack =
              enteredHook && room.pendingRollback !== admittedCommit;

            enteredHook = true;
            const decision = await runInsideRoomHook(
              room,
              admittedCommit,
              wasRolledBack,
              () => onBeforeCompact(compactContext)
            );

            if (decision === false) allowCompact = false;
          } catch (error) {
            reportError(error);
            allowCompact = false;
          }
          if (allowCompact) {
            compactThrough = eligible.version;
          }
        } else {
          compactThrough = eligible.version;
        }
      }
      if (!beforeSettle()) {
        if (!enteredHook) rollbackRoomEditor(room, admittedCommit);

        return done(null);
      }
      if (enteredHook && roomOrGrantMutated()) {
        return { kind: 'retry-hook' };
      }
    }

    const remapSteps = getV4Steps(admittedCommit);
    const canAffectReservationRanges =
      remapSteps !== null &&
      remapSteps.some(
        (step) =>
          step.op === 'insert_text' ||
          step.op === 'delete_text' ||
          step.op === 'remove_node' ||
          step.op === 'split_node' ||
          step.op === 'join_nodes' ||
          step.op === 'delete_root'
      );
    let remappedReservations: RemappedLeaseReservation[] | undefined;

    if (canAffectReservationRanges && remapSteps) {
      const storedLeases = await storage.listActorLeases(room.name, nowMs());

      for (const entry of storedLeases) {
        if (entry.epoch !== null && entry.epoch !== room.epoch) {
          continue;
        }
        const currentReservation =
          entry.reservation ?? entry.presence.reservation;

        if (!currentReservation?.ranges?.length) continue;

        const remapped = remapReservationThroughSteps(
          currentReservation,
          remapSteps,
          room.value
        );

        if (!remapped.changed) continue;
        remappedReservations ??= [];
        remappedReservations.push({
          generation: entry.generation,
          peer: entry.peer,
          reservation: remapped.next ?? null,
        });
      }
    }

    const grantCapCid =
      member.grant.meta &&
      typeof member.grant.meta.capabilityCid === 'string' &&
      member.grant.meta.capabilityCid.length > 0
        ? member.grant.meta.capabilityCid
        : undefined;

    if (
      grantCapCid !== undefined &&
      (entryMeta === undefined || entryMeta.capabilityCid === undefined)
    ) {
      entryMeta = Object.freeze({
        ...entryMeta,
        capabilityCid: grantCapCid,
      });
    }

    const settleResult = await settleStorage({
      ...(due
        ? {
            checkpoint: {
              ...(compactThrough === undefined ? {} : { compactThrough }),
              document: documentOf(headValue),
            },
          }
        : {}),
      ...(v4Check.deletedIds.length > 0
        ? { deletedIds: v4Check.deletedIds }
        : {}),
      entry: {
        at,
        bytes,
        change: published,
        ...(entryMeta === undefined ? {} : { entryMeta }),
        hopDepth: commitHopDepth,
        origin: commitOriginValue,
        principal: member.grant.actor,
        seq,
        version,
        writer,
      },
      expected: {
        epoch: room.epoch,
        head: room.head,
        revision: room.revision,
      },
      ...(turnMeta?.expectedLease === undefined
        ? {}
        : {
            expectedLease: {
              ...turnMeta.expectedLease,
              now: nowMs(),
            },
          }),
      mark,
      ...(outboxInputs.length > 0 ? { outbox: outboxInputs } : {}),
      owners: covered.owners,
      receipt: {
        digest,
        key,
        status: 'accepted',
        ...(txId === undefined ? {} : { txId }),
        version,
        ...rewritten,
      },
      ...(remappedReservations && remappedReservations.length > 0
        ? { remappedReservations }
        : {}),
      ...(reservationBlocks !== undefined &&
      turnMeta?.respectReservations !== undefined
        ? {
            reservationCheck: {
              blocks: reservationBlocks,
              ...(turnMeta.respectReservations.excludePeer === undefined
                ? {}
                : { excludePeer: turnMeta.respectReservations.excludePeer }),
              now: nowMs(),
            },
          }
        : {}),
      ...(v4Check.restoredIds.length > 0
        ? { restoredIds: v4Check.restoredIds }
        : {}),
      ...(v4Check.scopes.length > 0 ? { scopes: v4Check.scopes } : {}),
      ...(turnMeta?.turnIdempotencyKey === undefined
        ? {}
        : { turnIdempotencyKey: turnMeta.turnIdempotencyKey }),
    });

    if (!settleResult.ok) {
      if (!enteredHook) rollbackRoomEditor(room, admittedCommit);

      if (settleResult.reason === 'duplicate') {
        return {
          kind: 'duplicate-turn',
          outbox: settleResult.outbox,
          receipt: settleResult.receipt,
          revision: settleResult.revision,
        };
      }
      if (settleResult.reason === 'lease') {
        return {
          countAbuse: false,
          kind: 'receipt',
          receipt: refusal(submit, 'lease', receiptHeadVersion()),
        };
      }
      if (settleResult.reason === 'reservation') {
        return {
          countAbuse: false,
          kind: 'receipt',
          receipt: refusal(
            submit,
            'lease',
            receiptHeadVersion(),
            'lease-conflict'
          ),
        };
      }
      if (settleResult.reason === 'outbox-limit') {
        return {
          countAbuse: false,
          kind: 'receipt',
          receipt: refusal(
            submit,
            'policy',
            receiptHeadVersion(),
            'outbox-limit'
          ),
        };
      }

      return { actual: settleResult.actual, kind: 'conflict' };
    }

    settled = settleResult;
    beforeValue = room.value;

    if (settled.floor > room.floor && room.schemaBoundaries.length > 0) {
      room.schemaBoundaries = room.schemaBoundaries.filter(
        (boundary) => boundary.version >= settled.floor
      );
    }
    room.floor = settled.floor;
    room.revision = settled.revision;
    room.head = version;
    room.headEntry = { change: published, seq, version, writer };
    room.value = headValue;
    room.estimatedDocBytes = admission.nextEstimatedDocBytes;
    room.checkpointed = due ? version : room.checkpointed;
    room.logged = due ? 0 : room.logged + bytes;

    if (room.pendingRollback === admittedCommit) {
      room.pendingRollback = null;
    } else if (enteredHook) {
      try {
        withRecordConstraintReplayExempt(() => {
          room.editor.update(REMOTE, () => {
            applyDocumentChange(
              getEditorRuntimeOwner(room.editor),
              admittedCommit
            );
          });
        });
      } catch {
        renewEditor(room);
      }
      if (!sameDocument(valueOf(room.editor), room.value)) {
        renewEditor(room);
      }
    }
  } finally {
    if (room.pendingRollback === admittedCommit) {
      flushPendingRollback(room);
    }
  }

  const activeSlot = slots.get(room.name);

  if (activeSlot && activeSlot.serverPresence.size > 0) {
    advanceServerPresenceLeases(
      room.name,
      activeSlot,
      room.epoch,
      version,
      admittedCommit,
      beforeValue,
      at
    );
  }

  if (settled.outbox.length > 0) {
    void hostHooks?.onOutboxPending?.(room.name);
  }

  emitSettled({
    actor: effectiveGrant.actor,
    at,
    change: published,
    ...(entryMeta === undefined ? {} : { entryMeta }),
    epoch: room.epoch,
    hopDepth: commitHopDepth,
    origin: commitOriginValue,
    ...(settled.outbox.length > 0 ? { outbox: settled.outbox } : {}),
    principal: member.grant.actor,
    revision: room.revision,
    room: room.name,
    seq,
    source,
    status: 'accepted',
    version,
    writer,
  });

  if (activeLens !== null && lensPeer !== undefined) {
    const originAfter = projectLensForRoom(room, member.grant, activeLens);

    if (!originAfter.ok) {
      reportError(originAfter.error);
      lensPeer.teardown(SYNC_CLOSE.error, 'Lens projection failed.');

      return done(null);
    }

    const originBeforeCanonical =
      lensPeer.lastCanonicalProjected ??
      projectDocumentWithLens(room.editor, beforeValue, activeLens).document;
    const originDeltaV2 = projectDocumentChangeFromSnapshots(
      room.editor,
      originBeforeCanonical,
      originAfter.document
    );
    let originDelta = originDeltaV2;
    let nextPeerProjected = originAfter.document;

    if (isSchemaPeer && toPeerLens) {
      const peerDocRes = translateDocForPeer(
        room,
        originAfter.document,
        member.schema
      );

      if (!peerDocRes.ok) {
        lensPeer.deliver({ reason: 'schema', type: 'refused' });
        lensPeer.teardown(
          SYNC_CLOSE.refused,
          'Translated lens view is incompatible with peer schema.'
        );

        return done(null);
      }
      nextPeerProjected = peerDocRes.document;
      const translatedOrigin = attempt(() =>
        translateDocumentChangeWithSchemaLens({
          base: originBeforeCanonical,
          change: originDeltaV2,
          lens: toPeerLens,
          ...(lensPeer.lastProjected
            ? { targetBase: lensPeer.lastProjected }
            : {}),
        })
      );

      if (!translatedOrigin) {
        lensPeer.deliver({ reason: 'schema', type: 'refused' });
        lensPeer.teardown(
          SYNC_CLOSE.refused,
          'Translated lens delta is incompatible with peer schema.'
        );

        return done(null);
      }
      originDelta = translatedOrigin;
    }

    lensPeer.sentThrough = version;
    lensPeer.lastCanonicalProjected = originAfter.document;
    lensPeer.lastProjected = nextPeerProjected;

    if (originDelta.empty) {
      recordPeerLensMapping(lensPeer, lensPeer.lensVersion, version);
      lensPeer.emitSnapshot();

      return done({
        seq,
        status: 'satisfied',
        ...(txId === undefined ? {} : { txId }),
        type: 'receipt',
        version: lensPeer.lensVersion,
        writer,
      });
    }

    const nextProjectedVersion = lensPeer.lensVersion + 1;

    lensPeer.lensVersion = nextProjectedVersion;
    recordPeerLensMapping(lensPeer, nextProjectedVersion, version);
    lensPeer.emitSnapshot();

    const originDeltaJson = originDelta.toJSON();
    const projectedRewritten = jsonEqual(originDeltaJson, submit.change)
      ? {}
      : { published: originDeltaJson };

    return done({
      ...projectedRewritten,
      seq,
      status: 'accepted',
      ...(txId === undefined ? {} : { txId }),
      type: 'receipt',
      version: nextProjectedVersion,
      writer,
    });
  }

  if (isSchemaPeer && toPeerLens) {
    const peerDocAfter = translateDocForPeer(
      room,
      documentOf(room.value),
      member.schema
    );
    const peerEchoDelta = peerDocAfter.ok
      ? attempt(() =>
          translateDocumentChangeWithSchemaLens({
            base: beforeValue,
            change: admittedCommit,
            lens: toPeerLens,
          })
        )
      : null;

    if (!peerDocAfter.ok || !peerEchoDelta) {
      if (lensPeer) {
        lensPeer.deliver({ reason: 'schema', type: 'refused' });
        lensPeer.teardown(
          SYNC_CLOSE.refused,
          'Post-commit state is incompatible with peer schema.'
        );
      }

      return done(null);
    }

    const peerEchoJson = peerEchoDelta.toJSON();
    const schemaRewritten = jsonEqual(peerEchoJson, submit.change)
      ? {}
      : { published: peerEchoJson };

    return {
      kind: 'receipt',
      ...(settled.outbox.length > 0 ? { outbox: settled.outbox } : {}),
      receipt: {
        ...schemaRewritten,
        seq,
        status: 'accepted',
        ...(txId === undefined ? {} : { txId }),
        type: 'receipt',
        version,
        writer,
      },
    };
  }

  return {
    kind: 'receipt',
    ...(settled.outbox.length > 0 ? { outbox: settled.outbox } : {}),
    receipt: {
      ...rewritten,
      seq,
      status: 'accepted',
      ...(txId === undefined ? {} : { txId }),
      type: 'receipt',
      version,
      writer,
    },
  };
};
