import type {
  SyncAccess,
  SyncDelegatedActor,
} from '../../core/authored-runtime';
import {
  bindV4DocumentChange,
  DocumentChange,
  type DocumentChangeJson,
  documentChangeBetween,
  rebaseDocumentChange,
} from '../../core/change/document-change';
import { jsonEqual } from '../../core/change/json';
import type { DocumentSetPropertyResolver } from '../../core/change/root-change';
import type { JsonEditorValue } from '../../core/change/tokens';
import type { GridSchemaSpec } from '../../core/change/v4/grid';
import type { CompiledEditorSchema } from '../../core/schema-compiler';
import type {
  SharedRoomCommitState,
  SharedRoomConditionalCommitResult,
  SharedRoomHead,
} from '../../core/shared-room';
import {
  digestOf,
  dispositionOf,
  documentDigestOf,
  measureMessage,
  SYNC_MAX_MESSAGE_BYTES,
  SYNC_PROTOCOL,
  SYNC_REBASE,
  type SyncEntry,
  type SyncJoinRefusal,
  type SyncReceipt,
  type SyncRoomEvent,
  type SyncSubmit,
  type SyncVerdict,
  sameDocument,
} from '../protocol';
import {
  resolveDelegatedActorAccess,
  SYNC_MAX_DELEGATED_ACTORS,
} from '../wire/delegated';
import { readRoomEventPayload } from '../wire/json';
import type { SyncPresenceServerFrame } from '../wire/presence';
import {
  batchToTakeBack,
  type CrossAs,
  crossChain,
  type Fits,
  frameChangeOf,
  hiddenPast,
  isShown,
  type KeepAs,
  leaving,
  shownAt,
  type ShownBatch,
  shownValue,
  superseded,
  takeBackGroups,
  withConflictsOfTeammate,
  withdrawn,
} from './chain';
import { MOVED, type SyncDecide, type SyncJudge } from './decision';
import {
  applyWrite,
  type BatchOrigin,
  type CommitDecision,
  conflictOn,
  type KeptReason,
  mergeWrites,
  type OutboxAlsoWrite,
  type OutboxHead,
  type OutboxRecord,
  type OutboxStore,
  type OutboxWrite,
  provenanceOf,
  type SavedBatch,
  type StepRebuild,
} from './outbox';
import {
  type SyncClock,
  type SyncEvent,
  type SyncLink,
  type SyncTransport,
  systemClock,
} from './transport';

export type SyncStop =
  | Readonly<{ epoch: string; kind: 'epoch' }>
  | Readonly<{ kind: 'ahead' }>
  | Readonly<{ kind: 'invalid' }>
  | Readonly<{ kind: 'join'; reason: SyncJoinRefusal }>
  | Readonly<{ kind: 'schema' }>;

export type SyncClientState = Readonly<{
  access?: SyncAccess;
  caughtUp: boolean;
  decide: boolean;
  deferredShow: boolean;
  delegatedActors: readonly SyncDelegatedActor[];
  joined: boolean;
  kept: ReadonlyArray<Readonly<{ reason: KeptReason; seq: number }>>;
  offline: boolean;
  peer?: string;
  saveFailed: boolean;
  stalled: boolean;
  stopped: SyncStop | null;
  unsent: number;
  version: number | null;
  writer: string;
}>;

type SentBatch = Extract<SavedBatch, { state: 'sent' }>;
type UnsentBatch = Extract<SavedBatch, { state: 'saved' }>;

export type PreparedLand = Readonly<{
  also?: OutboxAlsoWrite;
  delegated?: OutboxHead['delegated'];
  drop?: number;
  nextSeq: number;
  put: UnsentBatch;
}>;
type InFlight = Extract<SavedBatch, { state: 'sent' | 'withheld' }>;

type UnsettledBatch = Exclude<SavedBatch, { state: 'kept' }>;

const MAX_COALESCE_BATCHES = 256;
const MAX_COALESCE_BYTES = 64 * 1024;
const LIVE_TYPING_COALESCE_MS = 180;
const LIVE_TYPING_BURST_THRESHOLD = 6;
const LIVE_TYPING_BURST_WINDOW_MS = 500;
const MIN_RETRY_AFTER_MS = 100;
const MAX_RETRY_AFTER_STEP_MS = 10_000;
const MAX_RETRY_AFTER_ATTEMPTS = 8;
const MAX_RETRY_AFTER_TOTAL_MS = 65_000;
const DIGEST_PLACEHOLDER = '0'.repeat(64);

const isPlainTextBlockChange = (
  change: DocumentChangeJson,
  expectedTarget?: string
): string | null => {
  if (change.records && Object.keys(change.records).length > 0) return null;
  const { steps } = change;

  if (!steps || steps.length === 0) return null;

  let target = expectedTarget;

  for (const step of steps) {
    if (step.op === 'insert_text') {
      if (step.marks && 'authored' in step.marks) return null;
    } else if (step.op !== 'delete_text') {
      return null;
    }
    if (target === undefined) {
      ({ target } = step);
    } else if (step.target !== target) {
      return null;
    }
  }

  return target ?? null;
};

const isPlainCoalescableBatch = (batch: UnsentBatch): boolean =>
  batch.decision === null &&
  batch.historyStep === undefined &&
  batch.mergedInto === undefined &&
  batch.takesBackSeq === undefined &&
  batch.submitActor === undefined &&
  batch.submitWriter === undefined &&
  batch.submitSeq === undefined;

const coalescePlainRun = ({
  base,
  front,
  maxChangeBytes,
  record,
  savedLive,
  writesAuthored,
}: Readonly<{
  base: number;
  front: UnsentBatch;
  maxChangeBytes: number;
  record: OutboxRecord;
  savedLive: ReadonlySet<number>;
  writesAuthored?: (change: DocumentChange) => boolean;
}>): Readonly<{
  absorbed: readonly UnsentBatch[];
  change: DocumentChangeJson;
  drop: readonly number[];
}> | null => {
  if (!isPlainCoalescableBatch(front)) return null;

  const frontLive = savedLive.has(front.seq);
  const targetBlock = isPlainTextBlockChange(front.change);

  if (!targetBlock) return null;

  const frontIndex = record.batches.indexOf(front);

  if (frontIndex === -1 || frontIndex >= record.batches.length - 1) return null;

  const referencedTakesBack = new Set<number>();

  for (const other of record.batches) {
    if (
      (other.state === 'saved' || other.state === 'sent') &&
      other.takesBackSeq !== undefined
    ) {
      referencedTakesBack.add(other.takesBackSeq);
    }
  }

  let curDoc: JsonEditorValue;
  let composed: DocumentChange;

  try {
    const frontChange = DocumentChange.fromJSON(front.change);
    const boundFront = bindV4DocumentChange(
      frontChange,
      record.confirmed.document
    );

    if (writesAuthored?.(boundFront)) return null;
    composed = boundFront;
    curDoc = boundFront.apply(record.confirmed.document);
  } catch {
    return null;
  }

  const maxBytes = Math.min(maxChangeBytes, MAX_COALESCE_BYTES);
  const absorbed: UnsentBatch[] = [];

  for (
    let i = frontIndex + 1;
    i < record.batches.length && absorbed.length + 1 < MAX_COALESCE_BATCHES;
    i += 1
  ) {
    const candidate = record.batches[i];

    if (
      !candidate ||
      candidate.state !== 'saved' ||
      savedLive.has(candidate.seq) !== frontLive ||
      !isPlainCoalescableBatch(candidate) ||
      referencedTakesBack.has(candidate.seq)
    ) {
      break;
    }
    if (!isPlainTextBlockChange(candidate.change, targetBlock)) break;

    try {
      const nextChange = DocumentChange.fromJSON(candidate.change);
      const boundNext = bindV4DocumentChange(nextChange, curDoc);

      if (writesAuthored?.(boundNext)) break;

      const combined = composed.compose(boundNext, record.confirmed.document);

      if (combined.empty) break;

      const candidateJson = combined.toJSON();
      const candidateSubmit: SyncSubmit = {
        base,
        change: candidateJson,
        digest: DIGEST_PLACEHOLDER,
        seq: front.seq,
        type: 'submit',
        writer: record.head.writer,
      };

      if (measureMessage(JSON.stringify(candidateSubmit), maxBytes) === null) {
        break;
      }

      composed = combined;
      curDoc = boundNext.apply(curDoc);
      absorbed.push(candidate);
    } catch {
      break;
    }
  }

  if (absorbed.length === 0) return null;

  return {
    absorbed,
    change: composed.toJSON(),
    drop: absorbed.map((batch) => batch.seq),
  };
};

const queueWrites = (
  store: OutboxStore,
  writer: string,
  saved: (ok: boolean) => void,
  onQuotaFence?: () => OutboxWrite | null,
  onDurabilityChange?: () => void
) => {
  let pending: OutboxWrite | null = null;
  let queued = 0;
  let durable = 0;
  let writing = false;
  const waiting = new Map<number, Array<() => void>>();
  const idlers: Array<() => void> = [];

  const isDurable = () => durable >= queued && pending === null && !writing;

  const settled = () => {
    if (writing) return;
    for (const idle of idlers.splice(0)) idle();
    onDurabilityChange?.();
  };

  const unblockUpTo = (limit: number) => {
    for (const [at, resolvers] of waiting) {
      if (at > limit) continue;
      waiting.delete(at);
      for (const resolve of resolvers) resolve();
    }
  };

  const flush = () => {
    if (writing || !pending) return;

    const write = pending;
    const revision = queued;

    pending = null;
    writing = true;
    new Promise<void>((resolve) => {
      resolve(store.write(writer, write));
    }).then(
      () => {
        writing = false;
        durable = revision;
        unblockUpTo(durable);
        saved(true);
        flush();
        settled();
      },
      () => {
        writing = false;
        if (pending) {
          pending = mergeWrites(write, pending);
          flush();
          saved(false);
          settled();

          return;
        }
        pending = write;
        saved(false);
        if (writing) return;
        if (waiting.size === 0) {
          settled();

          return;
        }

        // Durability waiter is blocked (e.g. freeze/recover): retry once;
        // if storage still fails, attempt a tiny `adoptOnly` head fence and
        // unblock waiters so live sending never wedges.
        writing = true;
        void Promise.resolve().then(async () => {
          const retryWrite = pending;
          const retryRevision = queued;

          if (!retryWrite) {
            writing = false;
            settled();

            return;
          }
          pending = null;

          await new Promise<void>((resolve) => {
            resolve(store.write(writer, retryWrite));
          }).then(
            () => {
              writing = false;
              durable = retryRevision;
              unblockUpTo(durable);
              saved(true);
              flush();
              settled();
            },
            async () => {
              pending = pending ? mergeWrites(retryWrite, pending) : retryWrite;
              const fence = onQuotaFence?.();

              if (fence) {
                await new Promise<void>((resolve) => {
                  resolve(store.write(writer, fence));
                }).catch(() => {});
              }
              writing = false;
              unblockUpTo(queued);
              settled();
            }
          );
        });
      }
    );
  };

  return {
    add: (write: OutboxWrite) => {
      pending = pending ? mergeWrites(pending, write) : write;
      queued += 1;
      onDurabilityChange?.();
      flush();

      return queued;
    },
    durable: (revision: number) =>
      revision <= durable
        ? Promise.resolve()
        : new Promise<void>((resolve) => {
            const list = waiting.get(revision);

            if (list) {
              list.push(resolve);
            } else {
              waiting.set(revision, [resolve]);
            }
            if (pending !== null && !writing) {
              flush();
            }
          }),
    isDurable,
    retrySaves: () =>
      new Promise<void>((resolve) => {
        let tried = false;
        const idle = () => {
          if (writing) {
            idlers.push(idle);
          } else if (pending && !tried) {
            tried = true;
            flush();
            idlers.push(idle);
          } else {
            resolve();
          }
        };

        idle();
      }),
    wasPersisted: (revision: number) => revision <= durable,
  };
};

const replaced = (
  before: readonly SavedBatch[],
  after: readonly SavedBatch[]
) => {
  const was = new Map(before.map((batch) => [batch.seq, batch]));

  return after.filter((batch) => batch !== was.get(batch.seq));
};

/**
 * Steps a save leaves on the wrong history stack. Each batch of a step moves it
 * between the stacks, so once every batch of a step still on the device has
 * ended kept, an odd number of them leaves it out of place: a kept decision
 * alone leaves an undo that takes it back a second time, while a kept decision
 * and its kept undo leave a redo that applies it once.
 */
const misplacedSteps = (
  before: readonly SavedBatch[],
  after: readonly SavedBatch[]
): StepRebuild[] => {
  const now = new Map(after.map((batch) => [batch.seq, batch]));
  const merged = new Set(
    after.flatMap((batch) =>
      batch.state !== 'kept' && batch.mergedInto ? [batch.mergedInto] : []
    )
  );
  const steps = new Set(
    before.flatMap((batch) => {
      const step = batch.decision?.step;
      const state = now.get(batch.seq)?.state;

      return step &&
        batch.state !== 'kept' &&
        (state === undefined || state === 'kept')
        ? [step]
        : [];
    })
  );

  return [...steps].flatMap((step) => {
    const ofStep = after.filter((batch) => batch.decision?.step === step);

    return ofStep.length % 2 === 1 &&
      ofStep.every((batch) => batch.state === 'kept') &&
      !merged.has(step)
      ? [{ forget: true, step }]
      : [];
  });
};

type Shown = 'exact' | 'rewritten';

const takenBackAt = (
  { origin: _replaced, ...batch }: UnsentBatch,
  takeBack: DocumentChange,
  afterDecision: JsonEditorValue,
  beforeBatch: JsonEditorValue,
  isSetValued?: DocumentSetPropertyResolver,
  gridSpec?: GridSchemaSpec | null
): KeptReason | ShownBatch => {
  const rebase = rebaseDocumentChange(
    documentChangeBetween(afterDecision, beforeBatch, { isSetValued }),
    takeBack,
    afterDecision,
    {
      ...SYNC_REBASE,
      ...(gridSpec ? { gridSpec } : {}),
      ...(isSetValued ? { isSetValued } : {}),
    }
  );

  return rebase.kind === 'pair'
    ? { ...batch, change: rebase.b.toJSON() }
    : MOVED;
};

export const createWriter = ({
  asOpened,
  changed,
  clock = systemClock,
  coalesceMs,
  compiledSchema,
  decide,
  deferInitialShow = false,
  fits,
  fresh,
  gridSpec,
  initialAccess,
  isComposing,
  isSetValued,
  judge,
  onConfirmedEntry,
  onDurabilityChange,
  isPlainEdit,
  onDelegatedPruned,
  onEvent,
  onPresence,
  onProjectedGrant,
  onSnapshot,
  rebuild,
  record: opened,
  schema,
  seedDigest: initialSeedDigest,
  seedSource: initialSeedSource,
  show,
  showDocument,
  store,
  subscribeComposing,
  takeBack,
  touchesComposition,
  transport,
  writesAuthored,
}: Readonly<{
  asOpened: (document: JsonEditorValue) => JsonEditorValue;
  changed: () => void;
  clock?: SyncClock;
  coalesceMs?: number;
  compiledSchema?: CompiledEditorSchema;
  decide: SyncDecide;
  deferInitialShow?: boolean;
  fits: Fits;
  fresh: boolean;
  gridSpec?: GridSchemaSpec | null;
  initialAccess?: SyncAccess;
  isComposing?: () => boolean;
  isSetValued?: DocumentSetPropertyResolver;
  judge: SyncJudge;
  onConfirmedEntry?: (
    entry: SyncEntry,
    before: JsonEditorValue,
    after: JsonEditorValue
  ) => void;
  onDurabilityChange?: () => void;
  isPlainEdit?: (
    step: Readonly<{
      after: JsonEditorValue;
      before: JsonEditorValue;
      change: DocumentChange;
    }>
  ) => boolean;
  onDelegatedPruned?: (actors: readonly string[]) => void;
  onEvent?: (event: SyncRoomEvent) => void;
  onPresence?: (frame: SyncPresenceServerFrame) => void;
  onProjectedGrant?: () => void;
  onSnapshot?: (document: JsonEditorValue, version: number) => void;
  rebuild?: (entry: StepRebuild) => void;
  record: OutboxRecord;
  schema: string;
  seedDigest?: string;
  seedSource?: 'ssr' | null;
  show: (change: DocumentChange) => Shown;
  showDocument: (
    document: JsonEditorValue,
    options?: Readonly<{ snapshot?: boolean }>
  ) => Shown;
  store: OutboxStore;
  subscribeComposing?: (listener: () => void) => () => void;
  takeBack: (logged: DocumentChange, before: JsonEditorValue) => DocumentChange;
  touchesComposition?: (
    document: JsonEditorValue,
    change: DocumentChangeJson
  ) => boolean;
  transport: SyncTransport;
  writesAuthored?: (change: DocumentChange) => boolean;
}>) => {
  let record = opened;
  let link: SyncLink | null = null;
  let connectionEpoch = 0;
  let access: SyncAccess | undefined = initialAccess;
  let decideGrant = false;
  let delegatedActorsGrant: readonly SyncDelegatedActor[] = Object.freeze([]);
  let projected = opened.head.projected === true;
  let activeProjectionToken: string | undefined;
  let seedSource: 'ssr' | null = initialSeedSource ?? null;
  let seedDigest: string | undefined = initialSeedDigest;
  let confirmedDigest: string | undefined = initialSeedDigest;
  let confirmedDigestSeq = 0;
  let helloSentVersionNull = false;
  let maxChangeBytes = SYNC_MAX_MESSAGE_BYTES;
  let joined = false;
  let peer: string | undefined;
  let target: number | null = null;
  let freezing = false;
  let saveFailed = false;
  let stalled = false;
  let stopped: SyncStop | null = null;
  let destroyed = false;
  let deferredShow = deferInitialShow;
  let awaitingProjectedSnapshot = false;
  const effectiveCoalesceMs =
    coalesceMs ?? (clock === systemClock ? LIVE_TYPING_COALESCE_MS : 0);
  let drifted = false;
  let handedOnConnection = false;
  let lastPlainLiveSentAt = Number.NEGATIVE_INFINITY;
  let plainLiveBurstCount = 0;
  let coalesceTimer: (() => void) | null = null;
  let flushCoalesceImmediate = false;
  let retryAfterTimer: (() => void) | null = null;
  let retryAfterAttempts = 0;
  let retryAfterTotalMs = 0;

  const clearCoalesceTimer = () => {
    coalesceTimer?.();
    coalesceTimer = null;
  };

  const clearRetryAfter = (resetBudget = false) => {
    retryAfterTimer?.();
    retryAfterTimer = null;
    if (resetBudget) {
      retryAfterAttempts = 0;
      retryAfterTotalMs = 0;
    }
  };
  const CONDITIONAL_DEADLINE_MS = 15_000;
  type PendingConditional = Readonly<{
    cancelTimer: () => void;
    change: DocumentChange;
    epoch: string;
    expectedVersion: number;
    onApply: (
      logged: DocumentChange,
      afterDoc: JsonEditorValue,
      isolate: boolean
    ) => void;
    resolve: (result: SharedRoomConditionalCommitResult) => void;
    seq: number;
    writer: string;
  }>;
  let pendingConditional: PendingConditional | null = null;
  const settleConditional = (result: SharedRoomConditionalCommitResult) => {
    const active = pendingConditional;

    if (!active) return;
    pendingConditional = null;
    active.cancelTimer();
    active.resolve(result);
  };
  const savedLive = new Set<number>();
  const openedSentSeqs = new Set<number>(
    opened.batches.flatMap((batch) =>
      batch.state === 'sent' || batch.state === 'withheld' ? [batch.seq] : []
    )
  );
  const resequenced = new Set<number>();
  const MAX_HELD_APP_EVENTS = 64;
  const MAX_HELD_COMPOSITION_EVENTS = 256;
  const MAX_HELD_COMPOSITION_BYTES = 4 * 1024 * 1024;
  const heldEvents: Array<
    Readonly<{ bytes: number; epoch: number; event: SyncEvent }>
  > = [];
  const heldOverflowAppEvents: Array<
    Readonly<{
      epoch: number;
      event: Extract<SyncEvent, Readonly<{ type: 'event' }>>;
    }>
  > = [];
  let heldEventsBytes = 0;
  let heldEventsOverflowed = false;
  let heldSnapshot: Readonly<{
    epoch: number;
    event: Extract<SyncEvent, Readonly<{ type: 'snapshot' }>>;
  }> | null = null;

  const clearHeldEvents = (preserveOverflowAppEvents = false) => {
    heldEvents.splice(0);
    if (!preserveOverflowAppEvents) {
      heldOverflowAppEvents.splice(0);
    }
    heldEventsBytes = 0;
    heldEventsOverflowed = false;
    heldSnapshot = null;
  };

  const estimateEventBytes = (event: SyncEvent): number => {
    try {
      return JSON.stringify(event).length;
    } catch {
      return 1024;
    }
  };

  const appendOverflowAppEvent = (
    epoch: number,
    event: Extract<SyncEvent, Readonly<{ type: 'event' }>>
  ) => {
    while (heldOverflowAppEvents.length >= MAX_HELD_APP_EVENTS) {
      heldOverflowAppEvents.shift();
    }
    heldOverflowAppEvents.push({ epoch, event });
  };

  const pushHeldCompositionEvent = (epoch: number, event: SyncEvent) => {
    if (heldEventsOverflowed) return;
    if (event.type === 'snapshot') {
      // Hold latest deferred snapshot in a dedicated superseding slot outside the 4 MiB
      // incremental delta budget. Drop only trailing superseded entries/snapshots after
      // the last control barrier (welcome/grant/receipt/event) so an intervening receipt
      // never loses the entries preceding it and never hits a version gap on drain.
      while (heldEvents.length > 0) {
        const tail = heldEvents.at(-1);

        if (
          !tail ||
          (tail.event.type !== 'entries' && tail.event.type !== 'snapshot')
        ) {
          break;
        }
        heldEvents.pop();
        heldEventsBytes = Math.max(0, heldEventsBytes - tail.bytes);
      }
      heldSnapshot = { epoch, event };
      // Insert a zero-byte marker at the tail so control messages queued before this snapshot
      // drain strictly before it, and any control message arriving later drains after it.
      heldEvents.push({ bytes: 0, epoch, event });

      return;
    }
    const bytes = estimateEventBytes(event);

    if (
      heldEvents.length >= MAX_HELD_COMPOSITION_EVENTS ||
      heldEventsBytes + bytes > MAX_HELD_COMPOSITION_BYTES
    ) {
      for (const item of heldEvents) {
        if (item.event.type === 'event') {
          appendOverflowAppEvent(item.epoch, item.event);
        }
      }
      heldEvents.splice(0);
      heldEventsBytes = 0;
      heldSnapshot = null;
      heldEventsOverflowed = true;

      return;
    }
    heldEvents.push({ bytes, epoch, event });
    heldEventsBytes += bytes;
  };

  const entriesTouchComposition = (entries: readonly SyncEntry[]): boolean => {
    if (!touchesComposition || entries.length === 0) return true;

    let doc = shownValue(record.confirmed.document, record.batches);

    for (const entry of entries) {
      if (entry.writer === record.head.writer) return true;
      if (touchesComposition(doc, entry.change)) return true;
      if (entries.length > 1) {
        try {
          doc = DocumentChange.fromJSON(entry.change).apply(doc);
        } catch {
          return true;
        }
      }
    }

    return false;
  };

  const roomEventOf = (
    event: Extract<SyncEvent, Readonly<{ type: 'event' }>>
  ): SyncRoomEvent | null => {
    if (!('payload' in event) || event.payload === undefined) {
      return Object.freeze({ name: event.name });
    }
    const parsed = readRoomEventPayload(event.payload);

    if (!parsed) return null;

    return Object.freeze(
      parsed.hasPayload
        ? { name: event.name, payload: parsed.payload }
        : { name: event.name }
    );
  };

  const clearHeldAppEvents = () => {
    heldOverflowAppEvents.splice(0);
    for (let i = heldEvents.length - 1; i >= 0; i -= 1) {
      if (heldEvents[i].event.type === 'event') {
        heldEventsBytes = Math.max(0, heldEventsBytes - heldEvents[i].bytes);
        heldEvents.splice(i, 1);
      }
    }
  };

  const pushHeldAppEvent = (
    epoch: number,
    event: Extract<SyncEvent, Readonly<{ type: 'event' }>>
  ) => {
    if (heldEventsOverflowed || heldOverflowAppEvents.length > 0) {
      appendOverflowAppEvent(epoch, event);

      return;
    }
    let appEventCount = 0;

    for (const item of heldEvents) {
      if (item.event.type === 'event') appEventCount += 1;
    }
    while (appEventCount >= MAX_HELD_APP_EVENTS) {
      const oldestIndex = heldEvents.findIndex(
        (item) => item.event.type === 'event'
      );

      if (oldestIndex === -1) break;
      heldEventsBytes = Math.max(
        0,
        heldEventsBytes - heldEvents[oldestIndex].bytes
      );
      heldEvents.splice(oldestIndex, 1);
      appEventCount -= 1;
    }
    const bytes = estimateEventBytes(event);

    heldEvents.push({ bytes, epoch, event });
    heldEventsBytes += bytes;
  };

  const writes = queueWrites(
    store,
    record.head.writer,
    (ok) => {
      if (destroyed || saveFailed === !ok) return;
      saveFailed = !ok;
      changed();
    },
    () =>
      destroyed ? null : { head: { ...record.head, adoptOnly: true as const } },
    onDurabilityChange
  );

  const withProjectedHead = (
    head: OutboxHead,
    isProjected: boolean
  ): OutboxHead => {
    if (isProjected) {
      return head.projected === true ? head : { ...head, projected: true };
    }
    if (head.projected !== true) return head;
    const { projected: _projected, ...rest } = head;

    return rest;
  };

  const refreshConfirmedDigest = (doc: JsonEditorValue) => {
    confirmedDigestSeq += 1;
    confirmedDigest = undefined;
    const seq = confirmedDigestSeq;

    void documentDigestOf(doc, clock).then((digest) => {
      if (!destroyed && seq === confirmedDigestSeq) {
        confirmedDigest = digest;
      }
    });
  };

  if (
    record.confirmed.version !== null &&
    confirmedDigest === undefined &&
    (projected || record.head.projected === true)
  ) {
    refreshConfirmedDigest(record.confirmed.document);
  }

  const delegatedTouchOrder = new Map<string, number>();
  let delegatedTouchTick = 0;

  const readDelegatedHeadEntry = (
    head: OutboxHead,
    actorName: string
  ): NonNullable<OutboxHead['delegated']>[string] | undefined =>
    head.delegated && Object.hasOwn(head.delegated, actorName)
      ? head.delegated[actorName]
      : undefined;

  const defineDelegatedEntry = (
    dest: Record<string, NonNullable<OutboxHead['delegated']>[string]>,
    actorName: string,
    entry: NonNullable<OutboxHead['delegated']>[string]
  ) => {
    Object.defineProperty(dest, actorName, {
      configurable: true,
      enumerable: true,
      value: entry,
      writable: true,
    });
  };

  const withDelegatedHeadEntry = (
    head: OutboxHead,
    actorName: string,
    entry: NonNullable<OutboxHead['delegated']>[string]
  ): OutboxHead => {
    delegatedTouchTick += 1;
    delegatedTouchOrder.set(actorName, delegatedTouchTick);

    const nextDelegated: Record<
      string,
      NonNullable<OutboxHead['delegated']>[string]
    > = {};

    if (head.delegated) {
      for (const [key, value] of Object.entries(head.delegated)) {
        if (key !== actorName) defineDelegatedEntry(nextDelegated, key, value);
      }
    }
    defineDelegatedEntry(nextDelegated, actorName, entry);

    return {
      ...head,
      delegated: nextDelegated,
    };
  };

  const pruneDelegatedHead = (
    head: OutboxHead,
    batches: readonly SavedBatch[]
  ): Readonly<{ head: OutboxHead; pruned: readonly string[] }> => {
    const { delegated } = head;

    if (!delegated) return { head, pruned: [] };

    const entries = Object.entries(delegated);

    if (entries.length <= SYNC_MAX_DELEGATED_ACTORS) {
      return { head, pruned: [] };
    }

    const activeActors = new Set<string>();

    for (const batch of batches) {
      if (batch.submitActor !== undefined) {
        activeActors.add(batch.submitActor);
      }
    }

    const excess = entries.length - SYNC_MAX_DELEGATED_ACTORS;
    const evictable = entries
      .filter(
        ([actorName, info]) =>
          !activeActors.has(actorName) &&
          (pendingConditional === null ||
            info.writer !== pendingConditional.writer)
      )
      .sort(
        ([a], [b]) =>
          (delegatedTouchOrder.get(a) ?? 0) - (delegatedTouchOrder.get(b) ?? 0)
      );

    if (evictable.length === 0) return { head, pruned: [] };

    const prunedSet = new Set<string>();
    const pruned: string[] = [];

    for (const [actorName] of evictable.slice(0, excess)) {
      prunedSet.add(actorName);
      pruned.push(actorName);
      delegatedTouchOrder.delete(actorName);
    }

    const nextDelegated: Record<
      string,
      NonNullable<OutboxHead['delegated']>[string]
    > = {};

    for (const [actorName, info] of entries) {
      if (!prunedSet.has(actorName)) {
        defineDelegatedEntry(nextDelegated, actorName, info);
      }
    }

    return { head: { ...head, delegated: nextDelegated }, pruned };
  };

  const save = (write: OutboxWrite) => {
    if (destroyed) return 0;

    const before = record.batches;

    record = applyWrite(record, write);
    const pruneResult = pruneDelegatedHead(record.head, record.batches);
    const persistedWrite: OutboxWrite =
      pruneResult.head === record.head
        ? write
        : { ...write, head: pruneResult.head };

    if (pruneResult.head !== record.head) {
      record = { ...record, head: pruneResult.head };
      onDelegatedPruned?.(pruneResult.pruned);
    }
    if (write.confirmed !== undefined) {
      if (
        write.confirmed.version === null ||
        !(projected || record.head.projected === true)
      ) {
        confirmedDigestSeq += 1;
        confirmedDigest = undefined;
      } else {
        refreshConfirmedDigest(write.confirmed.document);
      }
    }

    const forgets = misplacedSteps(before, record.batches);

    if (forgets.length === 0) return writes.add(persistedWrite);

    const rebuilds = [...record.rebuilds, ...forgets];

    record = { ...record, rebuilds };

    const queued = writes.add({ ...persistedWrite, rebuilds });

    for (const entry of forgets) rebuild?.(entry);

    return queued;
  };

  const forgetRebuilds = () =>
    record.rebuilds.length > 0 ? { rebuilds: [] } : {};

  const inFlight = () =>
    record.batches.find(
      (batch): batch is InFlight =>
        batch.state === 'sent' || batch.state === 'withheld'
    );

  const batchAt = (seq: number) =>
    record.batches.find((batch) => batch.seq === seq);

  const caughtUp = () =>
    joined &&
    target !== null &&
    record.confirmed.version !== null &&
    record.confirmed.version >= target &&
    !record.head.offline;

  let savedFrame = inFlight()?.frame ?? null;
  let handedFrame = savedFrame;
  let heldOnLink: string | null = null;

  const holdOnLink = (next: string | null) => {
    heldOnLink = next;
    link?.hold(next);
  };

  if (fresh) save({ confirmed: record.confirmed, head: record.head });

  let delegatedRevocationPending = false;

  const isDelegatedInFlightPendingRevocation = (): boolean => {
    if (!delegatedRevocationPending || handedOnConnection) return false;

    const sent = inFlight();

    return (
      sent !== undefined &&
      sent.submitActor !== undefined &&
      sent.submitActor !== record.head.actor
    );
  };

  const release = () => {
    if (
      access === 'read' ||
      awaitingProjectedSnapshot ||
      isDelegatedInFlightPendingRevocation()
    ) {
      return;
    }

    const sent = inFlight();

    if (!sent || sent.frame !== savedFrame) return;
    if (heldOnLink === sent.frame) return;
    if (measureMessage(sent.frame, maxChangeBytes) !== null) {
      holdOnLink(sent.frame);
    } else {
      keep(sent, { kind: 'size' });
      changed();
    }
  };

  const stop = (reason: SyncStop) => {
    settleConditional({ kind: 'blocked', reason: 'room-unavailable' });
    clearCoalesceTimer();
    clearRetryAfter(true);
    stopped = reason;
    deferredShow = false;
    awaitingProjectedSnapshot = false;
    joined = false;
    handedOnConnection = false;
    savedLive.clear();
    heldOnLink = null;
    link?.close();
    link = null;
    if (reason.kind === 'epoch' || reason.kind === 'ahead') {
      save({ head: { ...record.head, stopped: true } });
    } else if (reason.kind === 'invalid') {
      save({ head: { ...record.head, adoptOnly: true } });
    }
  };

  const isKeptCoalescableBatch = (
    batch: SavedBatch,
    referencedTakesBack: ReadonlySet<number>,
    excluded?: ReadonlySet<number>
  ): batch is UnsentBatch =>
    batch.state === 'saved' &&
    batch.decision === null &&
    batch.takesBackSeq === undefined &&
    !referencedTakesBack.has(batch.seq) &&
    !excluded?.has(batch.seq);

  const canKeepFullBefore = (before: JsonEditorValue | undefined): boolean =>
    before !== undefined &&
    measureMessage(JSON.stringify(before), SYNC_MAX_MESSAGE_BYTES) !== null;

  const coalesceSavedRunForKept = ({
    batches,
    excluded,
    gapSaved,
    keepFullBefore = false,
    positions,
    reason,
    referencedTakesBack,
    startIndex,
  }: Readonly<{
    batches: readonly SavedBatch[];
    excluded?: ReadonlySet<number>;
    gapSaved: boolean;
    keepFullBefore?: boolean;
    positions: ReadonlyMap<number, JsonEditorValue>;
    reason: KeptReason;
    referencedTakesBack: ReadonlySet<number>;
    startIndex: number;
  }>): Readonly<{
    drop: readonly number[];
    kept: SavedBatch | null;
    nextIndex: number;
  }> => {
    const first = batches[startIndex] as UnsentBatch;
    const before0 = positions.get(first.seq);
    const preserveBefore = keepFullBefore && canKeepFullBefore(before0);

    if (
      before0 === undefined ||
      !isKeptCoalescableBatch(first, referencedTakesBack, excluded)
    ) {
      return {
        drop: [],
        kept: leaving(
          first,
          before0,
          reason,
          undefined,
          gapSaved,
          preserveBefore
        ),
        nextIndex: startIndex + 1,
      };
    }

    let composed: DocumentChange;
    let curDoc: JsonEditorValue;
    let runAuthored: boolean;

    try {
      const firstChange = DocumentChange.fromJSON(first.change);

      runAuthored = writesAuthored
        ? writesAuthored(bindV4DocumentChange(firstChange, before0))
        : false;
      composed = firstChange;
      curDoc = firstChange.apply(before0);
    } catch {
      return {
        drop: [],
        kept: leaving(
          first,
          before0,
          reason,
          undefined,
          gapSaved,
          preserveBefore
        ),
        nextIndex: startIndex + 1,
      };
    }

    const {
      actor: submitActor,
      seq: submitSeq,
      writer: submitWriter,
    } = wireOf(first);
    const absorbed: UnsentBatch[] = [];
    let index = startIndex + 1;

    while (index < batches.length) {
      const candidate = batches[index];

      if (
        !candidate ||
        !isKeptCoalescableBatch(candidate, referencedTakesBack, excluded) ||
        candidate.submitActor !== first.submitActor ||
        candidate.submitWriter !== first.submitWriter
      ) {
        break;
      }

      try {
        const nextChange = DocumentChange.fromJSON(candidate.change);
        const nextAuthored = writesAuthored
          ? writesAuthored(bindV4DocumentChange(nextChange, curDoc))
          : false;

        if (nextAuthored !== runAuthored) break;

        const combined = composed.compose(nextChange, before0);
        const nextDoc = nextChange.apply(curDoc);

        if (!combined.empty) {
          const candidateSubmit: SyncSubmit = {
            ...(submitActor === undefined ? {} : { actor: submitActor }),
            base: record.confirmed.version ?? 0,
            change: combined.toJSON(),
            digest: DIGEST_PLACEHOLDER,
            seq: submitSeq,
            type: 'submit',
            writer: submitWriter,
          };

          if (
            measureMessage(JSON.stringify(candidateSubmit), maxChangeBytes) ===
            null
          ) {
            break;
          }
        }

        composed = combined;
        curDoc = nextDoc;
        absorbed.push(candidate);
        index += 1;
      } catch {
        break;
      }
    }

    if (absorbed.length === 0) {
      return {
        drop: [],
        kept: leaving(
          first,
          before0,
          reason,
          undefined,
          gapSaved,
          preserveBefore
        ),
        nextIndex: startIndex + 1,
      };
    }

    const absorbedSeqs = absorbed.map((batch) => batch.seq);

    if (composed.empty || sameDocument(curDoc, before0)) {
      return {
        drop: [first.seq, ...absorbedSeqs],
        kept: null,
        nextIndex: index,
      };
    }

    const composedBatch: UnsentBatch = {
      ...provenanceOf(first),
      change: composed.toJSON(),
      state: 'saved',
    };

    return {
      drop: absorbedSeqs,
      kept: leaving(
        composedBatch,
        before0,
        reason,
        undefined,
        gapSaved,
        preserveBefore
      ),
      nextIndex: index,
    };
  };

  const convertBatchesToKept = (
    reason: KeptReason,
    options: Readonly<{ gapSaved: boolean; keepWithheldRecords?: boolean }>
  ): Readonly<{ drop: readonly number[]; nextBatches: SavedBatch[] }> => {
    const positions = shownAt(record.batches, record.confirmed.document);
    const referencedTakesBack = new Set<number>();

    for (const other of record.batches) {
      if (
        (other.state === 'saved' || other.state === 'sent') &&
        other.takesBackSeq !== undefined
      ) {
        referencedTakesBack.add(other.takesBackSeq);
      }
    }

    const nextBatches: SavedBatch[] = [];
    const drop: number[] = [];

    for (let i = 0; i < record.batches.length;) {
      const batch = record.batches[i];

      if (batch.state === 'kept') {
        nextBatches.push(batch);
        i += 1;
        continue;
      }
      if (batch.state === 'withheld') {
        const changeJson = frameChangeOf(batch.frame).toJSON();

        nextBatches.push({
          ...provenanceOf(batch),
          change: changeJson,
          frame: batch.frame,
          origin: batch.origin
            ? { ...batch.origin, gap: true as const }
            : { change: changeJson, gap: true as const, since: [] },
          reason:
            options.keepWithheldRecords && batch.records
              ? conflictOn(batch.records)
              : reason,
          state: 'kept',
        });
        i += 1;
        continue;
      }
      if (batch.state === 'sent') {
        nextBatches.push(
          leaving(batch, positions.get(batch.seq), reason, undefined, true)
        );
        i += 1;
        continue;
      }

      const coalesced = coalesceSavedRunForKept({
        batches: record.batches,
        gapSaved: options.gapSaved,
        positions,
        reason,
        referencedTakesBack,
        startIndex: i,
      });

      if (coalesced.kept !== null) nextBatches.push(coalesced.kept);
      for (const seq of coalesced.drop) drop.push(seq);
      i = coalesced.nextIndex;
    }

    return { drop, nextBatches };
  };

  const convertReadOnlyDrafts = () => {
    if (
      destroyed ||
      stopped ||
      access !== 'read' ||
      !caughtUp() ||
      deferredShow ||
      awaitingProjectedSnapshot
    ) {
      return;
    }
    if (handedOnConnection && inFlight()) return;
    if (!record.batches.some((batch) => batch.state !== 'kept')) return;

    const { drop, nextBatches } = convertBatchesToKept(
      { kind: 'refused', reason: 'grant' },
      { gapSaved: false }
    );
    const put = replaced(record.batches, nextBatches);

    if (put.length === 0 && drop.length === 0) return;

    drifted = showDocument(record.confirmed.document) === 'rewritten';
    stalled = false;
    savedFrame = null;
    handedFrame = null;
    handedOnConnection = false;
    holdOnLink(null);
    save({
      ...(drop.length > 0 ? { drop } : {}),
      ...(put.length > 0 ? { put } : {}),
      ...forgetRebuilds(),
    });
    showExactly();
  };

  const isDelegatedBatchRevoked = (
    batch: SavedBatch,
    beforeDoc: JsonEditorValue
  ): boolean => {
    if (
      batch.state === 'kept' ||
      batch.submitActor === undefined ||
      batch.submitActor === record.head.actor ||
      access === undefined
    ) {
      return false;
    }

    const effective = resolveDelegatedActorAccess(
      delegatedActorsGrant,
      access,
      record.head.actor,
      batch.submitActor
    );

    if (effective === null) return true;
    if (effective === 'edit') return false;
    // Server lifts plain 'suggest' edits on #13 lens peers into canonical proposals.
    if (projected) return false;
    if (!isPlainEdit) return true;

    try {
      const change =
        batch.state === 'withheld'
          ? frameChangeOf(batch.frame)
          : DocumentChange.fromJSON(batch.change);
      const bound = bindV4DocumentChange(change, beforeDoc);
      const afterDoc = bound.apply(beforeDoc);

      return isPlainEdit({ after: afterDoc, before: beforeDoc, change: bound });
    } catch {
      return false;
    }
  };

  const convertRevokedDelegatedDrafts = () => {
    if (
      destroyed ||
      stopped ||
      access === undefined ||
      access === 'read' ||
      !caughtUp() ||
      deferredShow ||
      awaitingProjectedSnapshot
    ) {
      return;
    }

    delegatedRevocationPending = false;

    while (true) {
      const positions = shownAt(record.batches, record.confirmed.document);
      const revoked = record.batches.find((batch) => {
        if (batch.state === 'kept') return false;
        if (
          (batch.state === 'sent' || batch.state === 'withheld') &&
          handedOnConnection &&
          batch.frame === savedFrame
        ) {
          return false;
        }
        const pos = positions.get(batch.seq);

        return isDelegatedBatchRevoked(batch, pos ?? record.confirmed.document);
      });

      if (!revoked || revoked.state === 'kept') break;
      if (revoked.state === 'sent' || revoked.state === 'withheld') {
        savedFrame = null;
        handedFrame = null;
        handedOnConnection = false;
      }
      keep(revoked, { kind: 'refused', reason: 'grant' });
    }
  };

  const movedDecision: KeepAs = (batch) =>
    batch.decision !== null &&
    (batch.state === 'saved' ||
      (batch.state === 'sent' && batch.frame !== savedFrame))
      ? MOVED
      : null;

  const redecided: CrossAs = (batch, before, carried) => {
    if (carried.empty) return null;
    if (
      batch.state !== 'saved' ||
      batch.decision?.kind !== 'made' ||
      !batch.origin
    ) {
      return movedDecision(batch);
    }

    const origin = {
      ...batch.origin,
      since: [...batch.origin.since, carried.toJSON()],
    };
    const decided = decide(origin, carried.apply(before), batch.submitActor);

    return decided instanceof DocumentChange
      ? { ...batch, change: decided.toJSON(), origin }
      : decided;
  };

  const redecidedIn = (
    batches: readonly SavedBatch[],
    groups: ReadonlyMap<number, number>
  ): CrossAs => {
    const takenBack = new Set(
      batches.flatMap((batch) =>
        batch.state === 'saved' &&
        batch.takesBackSeq !== undefined &&
        !groups.has(batch.seq)
          ? [batch.takesBackSeq]
          : []
      )
    );

    return (batch, before, carried) => {
      if (carried.empty || batch.state !== 'saved') {
        return redecided(batch, before, carried);
      }
      if (batch.decision && batch.decision.kind !== 'made') return null;
      if (takenBack.has(batch.seq)) return MOVED;

      return redecided(batch, before, carried);
    };
  };

  const crossOrWithdraw = (
    batches: readonly SavedBatch[],
    at: JsonEditorValue,
    document: JsonEditorValue,
    crossing: (fitting?: Fits) => ReturnType<typeof crossChain>,
    keepAs?: KeepAs
  ) => {
    const shown = (crossed: ReturnType<typeof crossChain>) => {
      if (!crossed.carried.empty && show(crossed.carried) === 'rewritten') {
        drifted = true;
      }

      return {
        drop: crossed.dropped,
        put: replaced(batches, crossed.batches),
      };
    };

    try {
      return shown(crossing());
    } catch {
      try {
        return shown(crossing(fits));
      } catch {
        drifted = showDocument(document) === 'rewritten';

        return {
          drop: [],
          put: replaced(batches, withdrawn(batches, at, keepAs)),
        };
      }
    }
  };

  const showExactly = () => {
    if (!drifted || destroyed) return;
    drifted =
      showDocument(shownValue(record.confirmed.document, record.batches)) ===
      'rewritten';
  };

  const rebuildOf = (
    batch: UnsettledBatch,
    logged: DocumentChange,
    before: JsonEditorValue,
    document: JsonEditorValue,
    tail: readonly SavedBatch[],
    version: number
  ): StepRebuild | null => {
    const { decision } = batch;
    let sentBase: number | null = null;

    if (batch.state === 'sent' || batch.state === 'withheld') {
      try {
        const parsed = JSON.parse(batch.frame) as { base?: unknown };

        if (typeof parsed.base === 'number') sentBase = parsed.base;
      } catch {
        sentBase = null;
      }
    }
    const crossedSince =
      (batch.origin?.since.length ?? 0) > 0 ||
      (sentBase !== null && version > sentBase + 1) ||
      (decision?.kind === 'redo' &&
        (batch.state === 'sent' || batch.state === 'saved') &&
        batch.takesBackSeq !== undefined);

    if (decision?.step) {
      if (
        decision.kind === 'undo' ||
        (!crossedSince && jsonEqual(logged.toJSON(), decision.unrebased))
      ) {
        return null;
      }

      const { step } = decision;
      const later = tail.some(
        (other) =>
          other.seq > batch.seq &&
          (other.decision?.step === step ||
            other.historyStep === step ||
            other.mergedInto === step)
      );

      return later
        ? null
        : {
            base: document,
            step,
            takeBack: takeBack(logged, before).toJSON(),
          };
    }

    if (batch.historyStep) {
      const originalChange =
        batch.origin?.change ??
        (batch.state === 'saved'
          ? batch.change
          : frameChangeOf(batch.frame).toJSON());

      if (jsonEqual(logged.toJSON(), originalChange) && !crossedSince) {
        return null;
      }

      const step = batch.historyStep;
      const later = tail.some(
        (other) =>
          other.seq > batch.seq &&
          (other.historyStep === step ||
            other.decision?.step === step ||
            other.mergedInto === step)
      );

      return later
        ? null
        : {
            base: document,
            step,
            takeBack: takeBack(logged, before).toJSON(),
          };
    }

    return null;
  };

  const settle = (
    batch: UnsettledBatch,
    logged: DocumentChange | null,
    version: number
  ) => {
    const before = record.confirmed.document;
    const batchShown = batch.state === 'sent' || batch.state === 'saved';
    const sameLogged =
      batchShown && logged !== null && jsonEqual(batch.change, logged.toJSON());
    const document = logged ? logged.apply(before) : before;
    const shown = sameLogged
      ? document
      : batchShown
        ? DocumentChange.fromJSON(batch.change).apply(before)
        : before;
    const marks = superseded(record.batches, batch);
    const marked = new Map(marks.map((mark) => [mark.seq, mark]));
    const tail = record.batches.flatMap((other) =>
      other.seq === batch.seq ? [] : [marked.get(other.seq) ?? other]
    );
    const takesThisBack = (other: SavedBatch): other is UnsentBatch =>
      other.state === 'saved' && other.takesBackSeq === batch.seq;
    const roomTakeBack =
      batchShown && logged && tail.some(takesThisBack)
        ? takeBack(logged, before)
        : null;
    const carried = sameLogged
      ? null
      : documentChangeBetween(shown, document, { isSetValued });
    const carriedEmpty = carried === null || carried.empty;
    const hiddenSeqs = carriedEmpty
      ? new Set(tail.flatMap((other) => (isShown(other) ? [] : [other.seq])))
      : null;
    const skipCross =
      batchShown &&
      hiddenSeqs !== null &&
      roomTakeBack === null &&
      !tail.some(
        (other) =>
          other.state === 'saved' &&
          other.takesBackSeq !== undefined &&
          hiddenSeqs.has(other.takesBackSeq)
      );
    let crossed: { drop: readonly number[]; put: readonly SavedBatch[] };

    if (skipCross) {
      crossed = { drop: [], put: [] };
    } else {
      const groups = takeBackGroups(tail);
      const crossAs = redecidedIn(tail, groups);
      const delta =
        carried ?? documentChangeBetween(document, document, { isSetValued });

      crossed = crossOrWithdraw(
        tail,
        shown,
        document,
        (fitting) =>
          crossChain(delta, shown, tail, {
            cancels: groups,
            compiledSchema,
            crossAs: (other, at, moved) =>
              roomTakeBack && takesThisBack(other)
                ? takenBackAt(
                    other,
                    roomTakeBack,
                    document,
                    moved.apply(at),
                    isSetValued,
                    gridSpec
                  )
                : crossAs(other, at, moved),
            fits: fitting,
            gridSpec,
            isSetValued,
          }),
        movedDecision
      );
    }
    const entry =
      rebuild && logged
        ? rebuildOf(
            batch,
            logged,
            before,
            document,
            tail.filter((other) => !crossed.drop.includes(other.seq)),
            version
          )
        : null;
    const ahead = new Map(
      tail.flatMap((other) =>
        other.seq < batch.seq && !isShown(other)
          ? [
              [
                other.seq,
                logged
                  ? hiddenPast(other, logged, before, {
                      gridSpec,
                      isSetValued,
                    })
                  : other,
              ] as const,
            ]
          : []
      )
    );

    save({
      confirmed: { document, version },
      drop: [batch.seq, ...crossed.drop],
      put: [
        ...marks,
        ...crossed.put.filter((other) => !ahead.has(other.seq)),
        ...replaced(tail, [...ahead.values()]),
      ],
      ...(entry ? { rebuilds: [...record.rebuilds, entry] } : {}),
    });
    showExactly();
    if (entry && !destroyed) rebuild?.(entry);
    stalled = false;
    clearRetryAfter(true);
    holdOnLink(null);
  };

  const keep = (batch: InFlight | UnsentBatch, reason: KeptReason) => {
    const keepingInFlight = batch.state !== 'saved' || !inFlight();

    if (batch.state === 'withheld') {
      const conflicted =
        reason.kind === 'conflict' ||
        (reason.kind === 'refused' &&
          (reason.reason === 'record' || reason.reason === 'root-lifecycle'));

      save({
        put: [
          {
            ...provenanceOf(batch),
            change: frameChangeOf(batch.frame).toJSON(),
            frame: batch.frame,
            ...(batch.origin ? { origin: batch.origin } : {}),
            reason: conflicted ? conflictOn(batch.records) : reason,
            state: 'kept',
          },
        ],
      });
    } else {
      const at = record.confirmed.document;
      const groups = takeBackGroups(record.batches);
      const crossAs = redecidedIn(record.batches, groups);
      const refused: CrossAs = (other, before, carried) =>
        other.seq === batch.seq ? reason : crossAs(other, before, carried);

      save(
        crossOrWithdraw(
          record.batches,
          at,
          at,
          (fitting) =>
            crossChain(
              documentChangeBetween(at, at, { isSetValued }),
              at,
              record.batches,
              {
                cancels: groups,
                compiledSchema,
                crossAs: refused,
                fits: fitting,
                gridSpec,
                isSetValued,
              }
            ),
          (other) => (other.seq === batch.seq ? reason : movedDecision(other))
        )
      );
      showExactly();
    }
    if (keepingInFlight) {
      stalled = false;
      holdOnLink(null);
    }
  };

  const cross = (change: DocumentChange, version: number) => {
    const at = record.confirmed.document;
    const document = change.apply(at);
    const batches = withConflictsOfTeammate(record.batches, change);
    const groups = takeBackGroups(batches);
    const crossed = crossOrWithdraw(
      batches,
      at,
      document,
      (fitting) =>
        crossChain(change, at, batches, {
          cancels: groups,
          compiledSchema,
          crossAs: redecidedIn(batches, groups),
          fits: fitting,
          gridSpec,
          isSetValued,
        }),
      movedDecision
    );

    save({
      confirmed: { document, version },
      drop: crossed.drop,
      put: [...replaced(record.batches, batches), ...crossed.put],
      ...forgetRebuilds(),
    });
    showExactly();
  };

  const wireOf = (batch: SavedBatch) => ({
    actor: batch.submitActor,
    seq: batch.submitSeq ?? batch.seq,
    writer: batch.submitWriter ?? record.head.writer,
  });

  const applyConditionalConfirmed = (
    active: PendingConditional,
    logged: DocumentChange,
    version: number
  ) => {
    const at = record.confirmed.document;

    if (record.batches.some((batch) => batch.state !== 'kept')) {
      const prevKeptCount = record.batches.filter(
        (batch) => batch.state === 'kept'
      ).length;
      const document = logged.apply(at);
      const batches = withConflictsOfTeammate(record.batches, logged);
      const groups = takeBackGroups(batches);
      let carried: DocumentChange | null = null;
      const runCrossing = (fitting?: Fits) =>
        crossChain(logged, at, batches, {
          cancels: groups,
          compiledSchema,
          crossAs: redecidedIn(batches, groups),
          fits: fitting,
          gridSpec,
          isSetValued,
        });

      let drop: readonly number[] = [];
      let put: readonly SavedBatch[] = [];

      try {
        const crossed = runCrossing();

        ({ carried, dropped: drop } = crossed);
        put = replaced(batches, crossed.batches);
      } catch {
        try {
          const crossed = runCrossing(fits);

          ({ carried, dropped: drop } = crossed);
          put = replaced(batches, crossed.batches);
        } catch {
          drop = [];
          put = replaced(batches, withdrawn(batches, at, movedDecision));
        }
      }

      save({
        confirmed: { document, version },
        drop,
        put: [...replaced(record.batches, batches), ...put],
        ...forgetRebuilds(),
      });
      const targetDoc = shownValue(record.confirmed.document, record.batches);
      const nextKeptCount = record.batches.filter(
        (batch) => batch.state === 'kept'
      ).length;
      const isolate =
        carried !== null && !carried.empty && nextKeptCount <= prevKeptCount;

      try {
        active.onApply(carried ?? logged, targetDoc, isolate);
      } catch {
        drifted = showDocument(targetDoc) === 'rewritten';
      }
      showExactly();

      return;
    }

    const afterDoc = logged.apply(at);

    save({
      confirmed: { document: afterDoc, version },
      ...forgetRebuilds(),
    });
    try {
      active.onApply(logged, afterDoc, true);
    } catch {
      drifted = showDocument(afterDoc) === 'rewritten';
      showExactly();
    }
  };

  const install = (entries: readonly SyncEntry[]) => {
    for (const entry of entries) {
      const { version } = record.confirmed;

      if (version !== null && entry.version <= version) continue;
      if (version === null || entry.version !== version + 1) {
        link?.rejoin();

        return;
      }

      const beforeDoc = record.confirmed.document;
      const change = DocumentChange.fromJSON(entry.change);

      if (pendingConditional) {
        if (
          entry.writer === pendingConditional.writer &&
          entry.seq === pendingConditional.seq &&
          record.head.epoch === pendingConditional.epoch
        ) {
          const active = pendingConditional;

          pendingConditional = null;
          active.cancelTimer();
          applyConditionalConfirmed(active, change, entry.version);
          onConfirmedEntry?.(entry, beforeDoc, record.confirmed.document);
          active.resolve({ kind: 'applied' });
          continue;
        }
        if (entry.version > pendingConditional.expectedVersion) {
          settleConditional({ kind: 'stale', reason: 'room-head' });
        }
      }

      // Settle a matching front in-flight batch, or a `'saved'` batch whose
      // exact change matches the echoed entry (e.g. after quota fallback).
      // A `'saved'` batch with a different change sharing `seq` must cross and
      // re-sequence on `'reused'` instead of being dropped.
      const front = record.batches.find(
        (batch): batch is UnsettledBatch => batch.state !== 'kept'
      );
      const frontWire = front ? wireOf(front) : null;

      const frontTxId = frontWire
        ? `${frontWire.writer}:${frontWire.seq}`
        : null;
      const matchesTxId =
        entry.txId !== undefined &&
        frontTxId !== null &&
        entry.txId === frontTxId;

      if (
        front &&
        frontWire &&
        (matchesTxId ||
          (entry.writer === frontWire.writer &&
            frontWire.seq === entry.seq &&
            (front.state !== 'saved' || jsonEqual(front.change, entry.change))))
      ) {
        settle(front, change, entry.version);
      } else {
        cross(change, entry.version);
        // Drop any stale kept card whose (writer, seq) and exact change (or matching txId) were
        // admitted on a retry or before a transient refusal arrived, skipping
        // `'reused'` cards which intentionally hold a different edit.
        const admittedKept = record.batches
          .filter((batch) => {
            if (batch.state !== 'kept') return false;
            if (
              batch.reason.kind === 'refused' &&
              batch.reason.reason === 'reused'
            ) {
              return false;
            }
            const wire = wireOf(batch);
            const batchTxId = `${wire.writer}:${wire.seq}`;

            return (
              (entry.txId !== undefined && entry.txId === batchTxId) ||
              (wire.writer === entry.writer &&
                wire.seq === entry.seq &&
                jsonEqual(batch.change, entry.change))
            );
          })
          .map((batch) => batch.seq);

        if (admittedKept.length > 0) {
          save({ drop: admittedKept });
        }
      }
      onConfirmedEntry?.(entry, beforeDoc, record.confirmed.document);
    }
  };

  const installSnapshot = (document: JsonEditorValue, version: number) => {
    const wasDeferred = deferredShow;
    const wasAwaitingProjected = awaitingProjectedSnapshot;

    deferredShow = false;
    awaitingProjectedSnapshot = false;
    if (wasAwaitingProjected || (target !== null && version < target)) {
      target = version;
    }
    if (pendingConditional && version !== pendingConditional.expectedVersion) {
      settleConditional({ kind: 'stale', reason: 'room-head' });
    }
    if (
      sameDocument(document, record.confirmed.document) ||
      sameDocument(asOpened(document), record.confirmed.document)
    ) {
      save({ confirmed: { document, version } });
      if (wasAwaitingProjected && projected && activeProjectionToken) {
        const sent = inFlight();

        if (sent && sent.frame === savedFrame) {
          try {
            const parsed = JSON.parse(sent.frame) as Record<string, unknown>;

            if (
              parsed.projectionToken !== activeProjectionToken ||
              parsed.base !== version
            ) {
              const nextFrame = JSON.stringify({
                ...parsed,
                base: version,
                projectionToken: activeProjectionToken,
              });
              const updatedSent = {
                ...sent,
                frame: nextFrame,
              };

              save({ put: [updatedSent] });
              savedFrame = nextFrame;
              handedFrame = null;
              heldOnLink = null;
            }
          } catch {
            // Ignore malformed legacy frames; normal refusal path handles them.
          }
        }
        if (access !== 'read') release();
      }
      if (wasDeferred) drifted = true;
      showExactly();
      onSnapshot?.(document, version);

      return;
    }

    const groups = takeBackGroups(record.batches);
    const groupSeqs = new Set(groups.keys());
    const positions = shownAt(record.batches, record.confirmed.document);
    const referencedTakesBack = new Set<number>();

    for (const other of record.batches) {
      if (
        (other.state === 'saved' || other.state === 'sent') &&
        other.takesBackSeq !== undefined
      ) {
        referencedTakesBack.add(other.takesBackSeq);
      }
    }

    const batches: SavedBatch[] = [];
    const drop = [...groupSeqs];

    for (let i = 0; i < record.batches.length;) {
      const batch = record.batches[i];

      if (groupSeqs.has(batch.seq)) {
        i += 1;
        continue;
      }
      if (!isShown(batch)) {
        batches.push(batch);
        i += 1;
        continue;
      }
      if (batch.state === 'sent') {
        const sentBefore = positions.get(batch.seq);
        const sentReason = movedDecision(batch);

        batches.push(
          leaving(
            batch,
            sentBefore,
            sentReason,
            undefined,
            true,
            sentReason === null && canKeepFullBefore(sentBefore)
          )
        );
        i += 1;
        continue;
      }

      const coalesced = coalesceSavedRunForKept({
        batches: record.batches,
        excluded: groupSeqs,
        gapSaved: true,
        keepFullBefore: true,
        positions,
        reason: { kind: 'expired' },
        referencedTakesBack,
        startIndex: i,
      });

      if (coalesced.kept !== null) batches.push(coalesced.kept);
      for (const seq of coalesced.drop) drop.push(seq);
      i = coalesced.nextIndex;
    }

    drifted = showDocument(document, { snapshot: true }) === 'rewritten';
    save({
      confirmed: { document, version },
      drop,
      put: replaced(record.batches, batches),
      ...forgetRebuilds(),
    });
    onSnapshot?.(document, version);
  };

  const resequenceForRetry = (batch: SentBatch) => {
    const { head } = record;
    let nextHead = head;
    let nextSubmitSeq: number;

    if (batch.submitActor && batch.submitWriter) {
      const currentDelegated = readDelegatedHeadEntry(head, batch.submitActor);
      const baseSeq = Math.max(
        currentDelegated?.nextSeq ?? 1,
        (batch.submitSeq ?? batch.seq) + 1
      );

      nextSubmitSeq = baseSeq;
      nextHead = withDelegatedHeadEntry(head, batch.submitActor, {
        nextSeq: baseSeq + 1,
        writer: batch.submitWriter,
      });
    } else {
      const baseSeq = Math.max(
        head.nextSeq,
        (batch.submitSeq ?? batch.seq) + 1
      );

      nextSubmitSeq = baseSeq;
      nextHead = { ...head, nextSeq: baseSeq + 1 };
    }

    resequenced.add(batch.seq);
    stalled = false;
    savedFrame = null;
    handedFrame = null;
    handedOnConnection = false;
    holdOnLink(null);
    save({
      head: nextHead,
      put: [
        {
          ...provenanceOf(batch),
          change: batch.change,
          ...(batch.origin ? { origin: batch.origin } : {}),
          state: 'saved',
          submitSeq: nextSubmitSeq,
          ...(batch.takesBackSeq === undefined
            ? {}
            : { takesBackSeq: batch.takesBackSeq }),
        },
      ],
    });
  };

  const answer = (receipt: SyncReceipt): boolean => {
    if (
      pendingConditional &&
      receipt.writer === pendingConditional.writer &&
      receipt.seq === pendingConditional.seq
    ) {
      const active = pendingConditional;

      pendingConditional = null;
      active.cancelTimer();
      if (receipt.status === 'refused') {
        if (receipt.reason === 'epoch') {
          stop({ epoch: receipt.epoch, kind: 'epoch' });
          active.resolve({ kind: 'stale', reason: 'room-head' });
        } else if (receipt.reason === 'room-head') {
          active.resolve({ kind: 'stale', reason: 'room-head' });
        } else if (receipt.reason === 'grant' || receipt.reason === 'policy') {
          active.resolve({ kind: 'blocked', reason: 'write-policy' });
        } else if (receipt.reason === 'hello' || receipt.reason === 'schema') {
          active.resolve({ kind: 'blocked', reason: 'room-unavailable' });
        } else {
          active.resolve({ kind: 'blocked', reason: 'rewritten' });
        }

        return true;
      }

      const { version } = record.confirmed;

      if (
        receipt.status === 'satisfied' ||
        (version !== null && receipt.version <= version)
      ) {
        active.resolve({ kind: 'applied' });

        return true;
      }

      const beforeDoc = record.confirmed.document;
      const logged = receipt.published
        ? DocumentChange.fromJSON(receipt.published)
        : active.change;

      applyConditionalConfirmed(active, logged, receipt.version);
      onConfirmedEntry?.(
        {
          change: logged.toJSON(),
          seq: receipt.seq,
          version: receipt.version,
          writer: receipt.writer,
        },
        beforeDoc,
        record.confirmed.document
      );
      active.resolve({ kind: 'applied' });

      return true;
    }

    const batch = inFlight();
    const batchWire = batch ? wireOf(batch) : null;
    const { version } = record.confirmed;
    const batchTxId = batchWire ? `${batchWire.writer}:${batchWire.seq}` : null;
    const matchesInFlight =
      batch !== undefined &&
      batchWire !== null &&
      version !== null &&
      ((receipt.txId !== undefined && receipt.txId === batchTxId) ||
        (receipt.writer === batchWire.writer && receipt.seq === batchWire.seq));

    if (!matchesInFlight || !batch) {
      if (receipt.status !== 'refused') {
        const admittedKept = record.batches
          .filter((other) => {
            if (other.state !== 'kept') return false;
            if (
              other.reason.kind === 'refused' &&
              other.reason.reason === 'reused'
            ) {
              return false;
            }
            const wire = wireOf(other);
            const otherTxId = `${wire.writer}:${wire.seq}`;

            if (receipt.txId !== undefined && receipt.txId === otherTxId) {
              return true;
            }
            if (wire.writer !== receipt.writer || wire.seq !== receipt.seq) {
              return false;
            }
            if (receipt.published !== undefined) {
              return jsonEqual(other.change, receipt.published);
            }

            return !resequenced.has(other.seq);
          })
          .map((other) => other.seq);

        if (admittedKept.length > 0) {
          save({ drop: admittedKept });
        }
        if (version === null || receipt.version > version) {
          joined = false;
          link?.rejoin();
        }
      }

      return false;
    }

    if (receipt.status === 'refused') {
      if (receipt.reason === 'hello') {
        joined = false;
        link?.rejoin();
      } else if (receipt.reason === 'epoch') {
        stop({ epoch: receipt.epoch, kind: 'epoch' });
      } else if (receipt.reason === 'ahead' || receipt.reason === 'schema') {
        stop({ kind: receipt.reason });
      } else if (receipt.reason === 'size') {
        keep(batch, { kind: 'size' });
      } else if (
        receipt.reason === 'reused' &&
        batch.state === 'sent' &&
        !openedSentSeqs.has(batch.seq) &&
        !resequenced.has(batch.seq)
      ) {
        resequenceForRetry(batch);
      } else if (
        batch.state === 'sent' &&
        'retryAfterMs' in receipt &&
        typeof receipt.retryAfterMs === 'number' &&
        retryAfterAttempts < MAX_RETRY_AFTER_ATTEMPTS &&
        retryAfterTotalMs < MAX_RETRY_AFTER_TOTAL_MS
      ) {
        const delayMs = Math.min(
          Math.max(MIN_RETRY_AFTER_MS, receipt.retryAfterMs),
          MAX_RETRY_AFTER_STEP_MS
        );

        retryAfterAttempts += 1;
        retryAfterTotalMs += delayMs;
        clearCoalesceTimer();
        clearRetryAfter(false);
        stalled = false;
        savedFrame = null;
        handedFrame = null;
        handedOnConnection = false;
        holdOnLink(null);
        putBack(batch);
        retryAfterTimer = clock.wait(delayMs, () => {
          retryAfterTimer = null;
          void freeze();
        });
      } else {
        clearRetryAfter(true);
        keep(batch, {
          ...('code' in receipt && receipt.code !== undefined
            ? { code: receipt.code }
            : {}),
          kind: 'refused',
          reason: receipt.reason,
        });
      }
    } else if (receipt.version > version + 1) {
      link?.rejoin();
    } else if (receipt.status === 'satisfied' || receipt.version <= version) {
      settle(batch, null, version);
    } else {
      settle(
        batch,
        receipt.published
          ? DocumentChange.fromJSON(receipt.published)
          : frameChangeOf(batch.frame),
        receipt.version
      );
    }

    return false;
  };

  const verdictOf = (
    origin: BatchOrigin,
    change: DocumentChangeJson
  ): SyncVerdict => {
    try {
      return judge(origin, DocumentChange.fromJSON(change));
    } catch {
      return 'unjudged';
    }
  };

  const sendable = () => {
    const front = record.batches.find((batch) => batch.state !== 'kept');
    const base = record.confirmed.version;

    return destroyed ||
      stopped ||
      pendingConditional !== null ||
      retryAfterTimer !== null ||
      access === 'read' ||
      awaitingProjectedSnapshot ||
      !link ||
      !joined ||
      stalled ||
      record.head.offline ||
      isComposing?.() ||
      target === null ||
      base === null ||
      base < target ||
      front?.state !== 'saved'
      ? null
      : { base, front };
  };

  const putBack = (sent: SentBatch) => {
    save({
      put: [
        {
          ...provenanceOf(sent),
          change: sent.change,
          ...(sent.origin ? { origin: sent.origin } : {}),
          state: 'saved',
          ...(sent.takesBackSeq === undefined
            ? {}
            : { takesBackSeq: sent.takesBackSeq }),
        },
      ],
    });
  };

  const freeze = async () => {
    if (freezing) return;
    freezing = true;
    try {
      for (let next = sendable(); next; next = sendable()) {
        const { base, front } = next;
        const { change, origin, seq } = front;

        if (isDelegatedBatchRevoked(front, record.confirmed.document)) {
          try {
            keep(front, { kind: 'refused', reason: 'grant' });
          } catch {
            stop({ kind: 'invalid' });
          }
          changed();
          continue;
        }

        const live = savedLive.has(seq);
        const plainTarget = isPlainCoalescableBatch(front)
          ? isPlainTextBlockChange(change)
          : null;

        if (
          effectiveCoalesceMs > 0 &&
          live &&
          plainTarget !== null &&
          !flushCoalesceImmediate
        ) {
          const frontIndex = record.batches.indexOf(front);
          let hasNonCoalescableSuccessor = false;
          let sameBlockCount = 1;

          if (frontIndex !== -1) {
            for (let i = frontIndex + 1; i < record.batches.length; i += 1) {
              const candidate = record.batches[i];

              if (!candidate || candidate.state === 'kept') continue;
              if (
                candidate.state !== 'saved' ||
                savedLive.has(candidate.seq) !== live ||
                !isPlainCoalescableBatch(candidate) ||
                isPlainTextBlockChange(candidate.change, plainTarget) === null
              ) {
                hasNonCoalescableSuccessor = true;
                break;
              }
              sameBlockCount += 1;
              if (sameBlockCount >= MAX_COALESCE_BATCHES) {
                hasNonCoalescableSuccessor = true;
                break;
              }
            }
          }

          const elapsed = clock.now() - lastPlainLiveSentAt;

          if (elapsed < 0 || elapsed >= LIVE_TYPING_BURST_WINDOW_MS) {
            plainLiveBurstCount = 0;
          }

          if (
            !hasNonCoalescableSuccessor &&
            plainLiveBurstCount >= LIVE_TYPING_BURST_THRESHOLD &&
            elapsed >= 0 &&
            elapsed < effectiveCoalesceMs
          ) {
            if (coalesceTimer === null) {
              coalesceTimer = clock.wait(effectiveCoalesceMs - elapsed, () => {
                coalesceTimer = null;
                void freeze();
              });
            }
            break;
          }
        }

        clearCoalesceTimer();

        const verdict =
          front.decision && origin?.since.length
            ? verdictOf(origin, change)
            : 'held';
        const disposition = dispositionOf(verdict, live ? 'live' : 'offline');

        if (disposition !== 'send') {
          try {
            keep(front, { kind: 'judged', verdict: disposition });
          } catch {
            stop({ kind: 'invalid' });
          }
          changed();
          continue;
        }

        const coalesced = saveFailed
          ? null
          : coalescePlainRun({
              base,
              front,
              maxChangeBytes,
              record,
              savedLive,
              writesAuthored,
            });
        const changeToSend = coalesced ? coalesced.change : change;
        const {
          actor: submitActor,
          seq: submitSeq,
          writer: submitWriter,
        } = wireOf(front);
        const submitProjectionToken = activeProjectionToken;
        const submitTxId =
          submitProjectionToken !== undefined
            ? `${submitWriter}:${submitSeq}`
            : undefined;
        const digest = await digestOf(
          {
            ...(submitActor === undefined ? {} : { actor: submitActor }),
            change: changeToSend,
            ...(submitProjectionToken === undefined
              ? {}
              : { projectionToken: submitProjectionToken }),
            seq: submitSeq,
            ...(submitTxId === undefined ? {} : { txId: submitTxId }),
            writer: submitWriter,
          },
          clock
        );
        const still = sendable();

        if (
          still?.front !== front ||
          still.base !== base ||
          activeProjectionToken !== submitProjectionToken ||
          savedLive.has(seq) !== live ||
          (coalesced !== null &&
            coalesced.absorbed.some((other) => batchAt(other.seq) !== other))
        ) {
          continue;
        }

        const submit: SyncSubmit = {
          ...(submitActor === undefined ? {} : { actor: submitActor }),
          base,
          change: changeToSend,
          digest,
          ...(submitProjectionToken === undefined
            ? {}
            : { projectionToken: submitProjectionToken }),
          seq: submitSeq,
          ...(submitTxId === undefined ? {} : { txId: submitTxId }),
          type: 'submit',
          writer: submitWriter,
        };
        const sent: SentBatch = {
          ...provenanceOf(front),
          change: changeToSend,
          frame: JSON.stringify(submit),
          ...(origin ? { origin } : {}),
          state: 'sent',
          ...(front.takesBackSeq === undefined
            ? {}
            : { takesBackSeq: front.takesBackSeq }),
        };

        const saveRev = save({
          ...(coalesced ? { drop: coalesced.drop } : {}),
          put: [sent],
        });

        await writes.durable(saveRev);

        const now = batchAt(seq);

        if (destroyed) return;
        if (coalesced !== null && !writes.wasPersisted(saveRev)) {
          // Never send a coalesced frame whose merged row and absorbed-row
          // deletions did not persist durably, or reload from the pre-failure
          // disk rows would cross the echoed combined entry and duplicate text.
          if (now === sent) {
            const restored: OutboxWrite = {
              put: [front, ...coalesced.absorbed],
            };

            record = applyWrite(record, restored);
            writes.add(restored);
          } else if (
            now?.state === 'saved' ||
            now?.state === 'sent' ||
            now?.state === 'withheld'
          ) {
            keep(now, { kind: 'conflict' });
          }
          changed();
          continue;
        }
        if (now !== sent || savedLive.has(seq) !== live) {
          if (now?.state === 'sent') {
            putBack(now);
          } else if (now?.state === 'withheld') {
            keep(now, { kind: 'conflict' });
            changed();
          }
          continue;
        }
        if (coalesced !== null) {
          for (const droppedSeq of coalesced.drop) savedLive.delete(droppedSeq);
        }
        if (live && plainTarget !== null) {
          const sentAt = clock.now();
          const gap = sentAt - lastPlainLiveSentAt;

          plainLiveBurstCount =
            gap >= 0 && gap < LIVE_TYPING_BURST_WINDOW_MS
              ? plainLiveBurstCount + 1
              : 1;
          lastPlainLiveSentAt = sentAt;
        }
        savedFrame = sent.frame;
        release();
        changed();
      }
    } finally {
      if (!record.batches.some((batch) => batch.state === 'saved')) {
        flushCoalesceImmediate = false;
      }
      freezing = false;
    }
  };

  const processEvent = (event: SyncEvent, fromHeld = false) => {
    if (destroyed || stopped) return;
    try {
      switch (event.type) {
        case 'closed': {
          settleConditional({ kind: 'blocked', reason: 'room-unavailable' });
          clearCoalesceTimer();
          connectionEpoch += 1;
          clearHeldEvents();
          joined = false;
          handedOnConnection = false;
          stalled = false;
          savedLive.clear();
          break;
        }
        case 'entries': {
          install(event.entries);
          break;
        }
        case 'event': {
          const roomEvent = roomEventOf(event);

          if (roomEvent) onEvent?.(roomEvent);

          return;
        }
        case 'grant': {
          const nextProjected = event.projected === true;
          const nextProjectionToken = event.projectionToken;
          const tokenChanged = nextProjectionToken !== activeProjectionToken;

          if (!fromHeld) clearHeldAppEvents();
          ({ access } = event);
          decideGrant = event.access === 'read' ? false : event.decide === true;
          delegatedActorsGrant =
            event.access === 'read' || !event.delegatedActors
              ? Object.freeze([])
              : Object.freeze([...event.delegatedActors]);
          activeProjectionToken = nextProjected
            ? nextProjectionToken
            : undefined;
          if (nextProjected !== projected || (nextProjected && tokenChanged)) {
            if (nextProjected) {
              awaitingProjectedSnapshot = true;
              onProjectedGrant?.();
            } else {
              awaitingProjectedSnapshot = false;
            }
            projected = nextProjected;
            if (
              nextProjected &&
              record.confirmed.version !== null &&
              confirmedDigest === undefined
            ) {
              refreshConfirmedDigest(record.confirmed.document);
            }
            save({ head: withProjectedHead(record.head, projected) });
          }
          delegatedRevocationPending = true;
          convertReadOnlyDrafts();
          convertRevokedDelegatedDrafts();
          if (
            event.access === 'read' ||
            isDelegatedInFlightPendingRevocation()
          ) {
            holdOnLink(null);
          } else {
            release();
          }
          break;
        }
        case 'presence': {
          onPresence?.(event.frame);

          return;
        }
        case 'receipt': {
          const prevVersion = record.confirmed.version;
          const prevDoc = record.confirmed.document;
          const handledConditional = answer(event);

          if (
            !handledConditional &&
            event.status !== 'refused' &&
            event.status !== 'satisfied' &&
            record.confirmed.version !== null &&
            record.confirmed.version !== prevVersion
          ) {
            const changeJson =
              event.published ??
              (savedFrame ? frameChangeOf(savedFrame).toJSON() : null);

            if (changeJson) {
              onConfirmedEntry?.(
                {
                  change: changeJson,
                  seq: event.seq,
                  version: record.confirmed.version,
                  writer: event.writer,
                },
                prevDoc,
                record.confirmed.document
              );
            }
          }
          break;
        }
        case 'refused': {
          settleConditional({ kind: 'blocked', reason: 'room-unavailable' });
          awaitingProjectedSnapshot = false;
          connectionEpoch += 1;
          clearHeldEvents();
          if (event.reason === 'epoch' && seedSource === 'ssr') {
            seedSource = null;
            seedDigest = undefined;
            projected = false;
            access = undefined;
            joined = false;
            target = null;
            const converted = record.batches.some(
              (batch) => batch.state !== 'kept'
            )
              ? convertBatchesToKept(
                  { kind: 'expired' },
                  { gapSaved: true, keepWithheldRecords: true }
                )
              : {
                  drop: [] as readonly number[],
                  nextBatches: record.batches,
                };
            const put = replaced(record.batches, converted.nextBatches);

            savedFrame = null;
            handedFrame = null;
            handedOnConnection = false;
            save({
              confirmed: {
                document: record.confirmed.document,
                version: null,
              },
              head: withProjectedHead({ ...record.head, epoch: null }, false),
              ...(converted.drop.length > 0 ? { drop: converted.drop } : {}),
              ...(put.length > 0 ? { put } : {}),
              ...(put.length > 0 || converted.drop.length > 0
                ? forgetRebuilds()
                : {}),
            });
            if (put.length > 0 || converted.drop.length > 0) {
              drifted = true;
              showExactly();
            }
            link?.rejoin();
            break;
          }
          stop(
            event.reason === 'epoch'
              ? { epoch: event.epoch, kind: 'epoch' }
              : { kind: 'join', reason: event.reason }
          );
          break;
        }
        case 'blocks-response':
        case 'skeleton-response': {
          break;
        }
        case 'snapshot': {
          installSnapshot(event.document, event.version);
          break;
        }
        case 'unanswered': {
          stalled = true;
          break;
        }
        case 'welcome': {
          const { version } = record.confirmed;
          const wasProjected = projected || record.head.projected === true;
          const nextProjected = event.projected === true;
          const isLensWelcome =
            nextProjected && event.projectionToken !== undefined;
          const isLensReset =
            (isLensWelcome &&
              (helloSentVersionNull ||
                activeProjectionToken !== event.projectionToken)) ||
            (wasProjected &&
              (!nextProjected ||
                activeProjectionToken !== event.projectionToken));

          if (version !== null && event.version < version && !isLensReset) {
            if (seedSource === 'ssr') {
              seedSource = null;
              seedDigest = undefined;
              projected = false;
              access = undefined;
              joined = false;
              target = null;
              const converted = record.batches.some(
                (batch) => batch.state !== 'kept'
              )
                ? convertBatchesToKept(
                    { kind: 'expired' },
                    { gapSaved: true, keepWithheldRecords: true }
                  )
                : {
                    drop: [] as readonly number[],
                    nextBatches: record.batches,
                  };
              const put = replaced(record.batches, converted.nextBatches);

              savedFrame = null;
              handedFrame = null;
              handedOnConnection = false;
              save({
                confirmed: {
                  document: record.confirmed.document,
                  version: null,
                },
                head: withProjectedHead({ ...record.head, epoch: null }, false),
                ...(converted.drop.length > 0 ? { drop: converted.drop } : {}),
                ...(put.length > 0 ? { put } : {}),
                ...(put.length > 0 || converted.drop.length > 0
                  ? forgetRebuilds()
                  : {}),
              });
              if (put.length > 0 || converted.drop.length > 0) {
                drifted = true;
                showExactly();
              }
              link?.rejoin();
              break;
            }
            stop({ kind: 'ahead' });
            break;
          }
          if (wasProjected && !nextProjected) {
            seedSource = null;
            seedDigest = undefined;
            projected = false;
            awaitingProjectedSnapshot = false;
            if (!helloSentVersionNull && record.confirmed.version !== null) {
              access = undefined;
              joined = false;
              target = null;
              save({
                confirmed: {
                  document: record.confirmed.document,
                  version: null,
                },
                head: withProjectedHead(
                  { ...record.head, epoch: event.epoch, schema: event.schema },
                  false
                ),
              });
              link?.rejoin();
              break;
            }
            // Server already received version: null and will deliver a canonical snapshot next.
            ({ access, maxChangeBytes } = event);
            decideGrant =
              event.access === 'read' ? false : event.decide === true;
            delegatedActorsGrant =
              event.access === 'read' || !event.delegatedActors
                ? Object.freeze([])
                : Object.freeze([...event.delegatedActors]);
            handedOnConnection = false;
            joined = true;
            ({ peer } = event);
            target = event.version;
            delegatedRevocationPending = true;
            if (
              event.access === 'read' ||
              isDelegatedInFlightPendingRevocation()
            ) {
              holdOnLink(null);
            } else {
              release();
            }
            save({
              confirmed: {
                document: record.confirmed.document,
                version: null,
              },
              head: withProjectedHead(
                { ...record.head, epoch: event.epoch, schema: event.schema },
                false
              ),
            });
            break;
          }
          seedSource = null;
          seedDigest = undefined;
          ({ access, maxChangeBytes } = event);
          decideGrant = event.access === 'read' ? false : event.decide === true;
          delegatedActorsGrant =
            event.access === 'read' || !event.delegatedActors
              ? Object.freeze([])
              : Object.freeze([...event.delegatedActors]);
          const prevProjectionToken = activeProjectionToken;

          projected = nextProjected;
          if (
            nextProjected &&
            record.confirmed.version !== null &&
            confirmedDigest === undefined
          ) {
            refreshConfirmedDigest(record.confirmed.document);
          }
          activeProjectionToken = nextProjected
            ? event.projectionToken
            : undefined;
          handedOnConnection = false;
          joined = true;
          ({ peer } = event);
          target = event.version;
          if (nextProjected) {
            onProjectedGrant?.();
            if (
              deferredShow ||
              !wasProjected ||
              version === null ||
              helloSentVersionNull ||
              event.version !== version
            ) {
              awaitingProjectedSnapshot = true;
            } else {
              awaitingProjectedSnapshot = false;
              // On a digest-matched reconnect, the server rotates projectionToken while
              // the projected document stays identical. Re-stamp any in-flight frame with
              // the fresh token (digestOf excludes projectionToken, so lost-receipt
              // retries still deduplicate while never-received submits land cleanly).
              const sent = inFlight();

              if (
                sent &&
                sent.frame === savedFrame &&
                activeProjectionToken !== undefined &&
                prevProjectionToken !== activeProjectionToken
              ) {
                try {
                  const parsed = JSON.parse(sent.frame) as Record<
                    string,
                    unknown
                  >;

                  if (parsed.projectionToken !== activeProjectionToken) {
                    const nextFrame = JSON.stringify({
                      ...parsed,
                      projectionToken: activeProjectionToken,
                    });
                    const updatedSent = {
                      ...sent,
                      frame: nextFrame,
                    };

                    save({ put: [updatedSent] });
                    savedFrame = nextFrame;
                    handedFrame = null;
                    heldOnLink = null;
                  }
                } catch {
                  // Ignore malformed legacy frames; normal refusal path handles them.
                }
              }
            }
          } else {
            awaitingProjectedSnapshot = false;
            if (deferredShow) {
              deferredShow = false;
              drifted = true;
              showExactly();
            }
          }
          delegatedRevocationPending = true;
          convertReadOnlyDrafts();
          convertRevokedDelegatedDrafts();
          if (
            event.access === 'read' ||
            isDelegatedInFlightPendingRevocation()
          ) {
            holdOnLink(null);
          } else {
            release();
          }
          if (
            record.head.epoch === null ||
            record.head.schema !== event.schema ||
            (record.head.projected === true) !== projected
          ) {
            save({
              head: withProjectedHead(
                {
                  ...record.head,
                  epoch: event.epoch,
                  schema: event.schema,
                },
                projected
              ),
            });
          }
          break;
        }
      }
      convertReadOnlyDrafts();
      if (delegatedRevocationPending) {
        convertRevokedDelegatedDrafts();
        if (!delegatedRevocationPending && access !== 'read') {
          release();
        }
      }
    } catch {
      stop({ kind: 'invalid' });
    }
    changed();
    void freeze();
  };

  const receive = (event: SyncEvent) => {
    if (destroyed || stopped) return;
    if (event.type === 'presence') {
      onPresence?.(event.frame);

      return;
    }
    if (
      event.type === 'skeleton-response' ||
      event.type === 'blocks-response'
    ) {
      return;
    }
    if (event.type === 'event') {
      if (
        isComposing?.() ||
        heldSnapshot !== null ||
        heldEvents.length > 0 ||
        heldOverflowAppEvents.length > 0 ||
        heldEventsOverflowed
      ) {
        pushHeldAppEvent(connectionEpoch, event);

        return;
      }
      const roomEvent = roomEventOf(event);

      if (roomEvent) onEvent?.(roomEvent);

      return;
    }
    if (
      heldSnapshot !== null ||
      heldEvents.length > 0 ||
      heldEventsOverflowed
    ) {
      if (
        event.type === 'entries' ||
        event.type === 'receipt' ||
        event.type === 'snapshot' ||
        event.type === 'grant' ||
        event.type === 'welcome'
      ) {
        if (event.type === 'grant') clearHeldAppEvents();
        pushHeldCompositionEvent(connectionEpoch, event);

        return;
      }
    } else if (isComposing?.()) {
      if (event.type === 'entries') {
        if (entriesTouchComposition(event.entries)) {
          pushHeldCompositionEvent(connectionEpoch, event);

          return;
        }
      } else if (
        event.type === 'receipt' ||
        event.type === 'snapshot' ||
        event.type === 'grant' ||
        event.type === 'welcome'
      ) {
        if (event.type === 'grant') clearHeldAppEvents();
        pushHeldCompositionEvent(connectionEpoch, event);

        return;
      }
    }
    processEvent(event);
  };

  let drainingHeld = false;
  const drainHeldOverflowAppEvents = (expectedEpoch: number) => {
    while (heldOverflowAppEvents.length > 0) {
      if (destroyed || stopped || isComposing?.()) break;
      const next = heldOverflowAppEvents.shift();

      if (!next || next.epoch !== expectedEpoch) continue;
      const roomEvent = roomEventOf(next.event);

      if (roomEvent) onEvent?.(roomEvent);
    }
  };
  const drainHeld = () => {
    if (drainingHeld || destroyed || stopped || isComposing?.()) return;
    drainingHeld = true;
    try {
      if (heldEventsOverflowed) {
        const overflowEpoch = connectionEpoch;

        clearHeldEvents(true);
        drainHeldOverflowAppEvents(overflowEpoch);
        if (!destroyed && !stopped) {
          link?.rejoin();
        }

        return;
      }
      while (heldEvents.length > 0) {
        if (destroyed || stopped || isComposing?.()) break;
        const next = heldEvents.shift();

        if (!next) continue;
        heldEventsBytes = Math.max(0, heldEventsBytes - next.bytes);
        if (next.event.type === 'snapshot') {
          const snap = heldSnapshot;

          heldSnapshot = null;
          if (snap && snap.epoch === connectionEpoch) {
            processEvent(snap.event, true);
          }
          continue;
        }
        if (next.epoch !== connectionEpoch) continue;
        processEvent(next.event, true);
      }
      if (heldSnapshot !== null && !destroyed && !stopped && !isComposing?.()) {
        const snap = heldSnapshot;

        heldSnapshot = null;
        if (snap.epoch === connectionEpoch) {
          processEvent(snap.event, true);
        }
      }
      drainHeldOverflowAppEvents(connectionEpoch);
    } finally {
      drainingHeld = false;
    }
    if (!destroyed && !stopped && !isComposing?.()) {
      void freeze();
    }
  };

  const stopComposing = subscribeComposing?.(() => {
    if (!isComposing?.()) drainHeld();
  });

  const connect = () => {
    if (link || stopped || destroyed || record.head.offline) return;
    connectionEpoch += 1;
    clearHeldEvents();
    stalled = false;
    const created = transport.connect({
      hello: () => {
        const isLensStream = activeProjectionToken !== undefined;
        const omitProjectedVersion =
          projected && !isLensStream && seedDigest === undefined;
        const version = omitProjectedVersion ? null : record.confirmed.version;
        const helloDigest =
          version !== null
            ? (seedDigest ?? (isLensStream ? confirmedDigest : undefined))
            : undefined;

        helloSentVersionNull = version === null;

        return {
          ...(helloDigest !== undefined ? { digest: helloDigest } : {}),
          epoch: record.head.epoch,
          protocol: SYNC_PROTOCOL,
          room: record.head.room,
          schema,
          type: 'hello',
          version,
        };
      },
      receive,
      sending: (frame) => {
        handedFrame = frame;
        handedOnConnection = true;
      },
    });

    if (stopped || destroyed || record.head.offline || link !== null) {
      created.close();

      return;
    }
    link = created;
    heldOnLink = null;
    release();
  };

  return {
    connect,
    close: (closeOptions?: Readonly<{ skipPrune?: boolean }>) => {
      const sent = inFlight();

      try {
        settleConditional({ kind: 'blocked', reason: 'room-unavailable' });
        if (sent && sent.frame !== handedFrame) {
          if (sent.state === 'sent') putBack(sent);
          else keep(sent, { kind: 'conflict' });
        }
      } finally {
        destroyed = true;
        clearCoalesceTimer();
        clearRetryAfter(true);
        connectionEpoch += 1;
        clearHeldEvents();
        stopComposing?.();
        savedLive.clear();
        handedOnConnection = false;
        heldOnLink = null;
        link?.close();
        link = null;
      }

      return writes.retrySaves().then(async () => {
        if (
          !closeOptions?.skipPrune &&
          !record.head.stopped &&
          record.confirmed.version !== null &&
          record.batches.length === 0
        ) {
          await store.prune?.(record.head.writer).catch(() => {});
        }
      });
    },
    discard: (seq: number) => save({ drop: [seq] }),
    dropLocal: (seq: number) => {
      if (destroyed) return;
      record = applyWrite(record, { drop: [seq] });
    },
    flushCoalesced: () => {
      if (destroyed) return;
      flushCoalesceImmediate = true;
      clearCoalesceTimer();
      void freeze();
    },
    halt: () => stop({ kind: 'invalid' }),
    isDurable: () => writes.isDurable(),
    ping: () => {
      if (!destroyed && !stopped && joined) {
        link?.ping?.();
      }
    },
    wake: () => {
      if (destroyed || stopped || record.head.offline) return;
      if (link) {
        if (link.wake) {
          link.wake();
        } else if (joined) {
          link.ping?.();
        } else {
          link.rejoin();
        }
      } else {
        connect();
      }
    },
    keepUnsentOnStop: () => {
      if (destroyed) return 0;
      if (!record.batches.some((batch) => batch.state !== 'kept')) return 0;

      const reason: KeptReason =
        stopped?.kind === 'invalid' ? { kind: 'invalid' } : { kind: 'expired' };
      const { drop, nextBatches } = convertBatchesToKept(reason, {
        gapSaved: true,
        keepWithheldRecords: true,
      });
      const put = replaced(record.batches, nextBatches);

      if (put.length === 0 && drop.length === 0) return 0;

      savedFrame = null;
      handedFrame = null;
      handedOnConnection = false;

      return save({
        ...(drop.length > 0 ? { drop } : {}),
        ...(put.length > 0 ? { put } : {}),
        ...forgetRebuilds(),
      });
    },
    land: ({
      also,
      delegated,
      drop,
      nextSeq,
      put,
    }: PreparedLand): number | null => {
      if (destroyed) return null;
      if (caughtUp()) savedLive.add(put.seq);

      return save({
        ...(also ? { also: [also] } : {}),
        ...(drop === undefined ? {} : { drop: [drop] }),
        head: {
          ...record.head,
          ...(delegated ? { delegated } : {}),
          nextSeq,
        },
        put: [put],
        ...forgetRebuilds(),
      });
    },
    outbox: () => record,
    prepareAdoptedLand: (
      also: OutboxAlsoWrite,
      change: DocumentChange,
      delegated?: Readonly<{ actor: string; writer: string }>
    ): PreparedLand => {
      const { head } = record;
      const { nextSeq } = head;
      let nextDelegated: OutboxHead['delegated'] | undefined;
      let delegatedFields:
        | Readonly<{
            submitActor: string;
            submitSeq: number;
            submitWriter: string;
          }>
        | undefined;

      if (delegated) {
        const currentDelegated = readDelegatedHeadEntry(head, delegated.actor);
        const submitWriter = currentDelegated?.writer ?? delegated.writer;
        const submitSeq = currentDelegated?.nextSeq ?? 1;

        delegatedFields = {
          submitActor: delegated.actor,
          submitSeq,
          submitWriter,
        };
        nextDelegated = withDelegatedHeadEntry(head, delegated.actor, {
          nextSeq: submitSeq + 1,
          writer: submitWriter,
        }).delegated;
      }

      return {
        also,
        ...(nextDelegated ? { delegated: nextDelegated } : {}),
        nextSeq: nextSeq + 1,
        put: {
          change: change.toJSON(),
          decision: null,
          ...delegatedFields,
          seq: nextSeq,
          state: 'saved',
        },
      };
    },
    prepareLand: (
      seq: number,
      change: DocumentChange,
      delegated?: Readonly<{ actor: string; writer: string }>
    ): PreparedLand => {
      if (batchAt(seq)?.state !== 'kept') {
        throw new Error(`The outbox keeps no batch ${seq}.`);
      }

      const { head } = record;
      const { nextSeq } = head;
      let nextDelegated: OutboxHead['delegated'] | undefined;
      let delegatedFields:
        | Readonly<{
            submitActor: string;
            submitSeq: number;
            submitWriter: string;
          }>
        | undefined;

      if (delegated) {
        const currentDelegated = readDelegatedHeadEntry(head, delegated.actor);
        const submitWriter = currentDelegated?.writer ?? delegated.writer;
        const submitSeq = currentDelegated?.nextSeq ?? 1;

        delegatedFields = {
          submitActor: delegated.actor,
          submitSeq,
          submitWriter,
        };
        nextDelegated = withDelegatedHeadEntry(head, delegated.actor, {
          nextSeq: submitSeq + 1,
          writer: submitWriter,
        }).delegated;
      }

      return {
        ...(nextDelegated ? { delegated: nextDelegated } : {}),
        drop: seq,
        nextSeq: nextSeq + 1,
        put: {
          change: change.toJSON(),
          decision: null,
          ...delegatedFields,
          seq: nextSeq,
          state: 'saved',
        },
      };
    },
    readCommitState: (): SharedRoomCommitState => {
      const { epoch } = record.head;
      const { version } = record.confirmed;

      if (
        destroyed ||
        stopped !== null ||
        record.head.offline ||
        !joined ||
        !caughtUp() ||
        epoch === null ||
        version === null
      ) {
        return { kind: 'unavailable' };
      }

      return {
        confirmedDocument: record.confirmed.document,
        head: { epoch, version },
        kind: 'ready',
        unsent: record.batches.filter((batch) => batch.state !== 'kept').length,
      };
    },
    readHead: (): SharedRoomHead | null => {
      const { epoch } = record.head;
      const { version } = record.confirmed;

      return epoch !== null && version !== null ? { epoch, version } : null;
    },
    rebuilds: () => record.rebuilds,
    recover: async () => {
      if (destroyed) return;

      settleConditional({ kind: 'blocked', reason: 'room-unavailable' });
      clearCoalesceTimer();
      clearRetryAfter(true);
      connectionEpoch += 1;
      clearHeldEvents();
      joined = false;
      stalled = false;
      target = null;
      savedLive.clear();
      savedFrame = null;
      handedFrame = null;
      handedOnConnection = false;
      heldOnLink = null;
      link?.close();
      link = null;
      stopped = null;
      access = undefined;
      decideGrant = false;
      delegatedActorsGrant = Object.freeze([]);
      seedSource = null;
      seedDigest = undefined;

      const { drop, nextBatches } = convertBatchesToKept(
        { kind: 'expired' },
        { gapSaved: true, keepWithheldRecords: true }
      );
      const put = replaced(record.batches, nextBatches);
      const { adoptOnly: _adoptOnly, ...restHead } = record.head;

      drifted = showDocument(record.confirmed.document) === 'rewritten';
      const rev = save({
        confirmed: { document: record.confirmed.document, version: null },
        head: { ...restHead, epoch: null, stopped: false },
        ...(drop.length > 0 ? { drop } : {}),
        ...(put.length > 0 ? { put } : {}),
        ...forgetRebuilds(),
      });

      changed();
      await writes.durable(rev);
      if (destroyed) return;
      if (!record.head.offline) {
        connect();
      }
      changed();
    },
    restart: () => {
      if (destroyed) return;
      if (
        stopped &&
        (stopped.kind === 'epoch' ||
          stopped.kind === 'ahead' ||
          stopped.kind === 'invalid')
      ) {
        return;
      }

      settleConditional({ kind: 'blocked', reason: 'room-unavailable' });
      clearCoalesceTimer();
      clearRetryAfter(true);
      connectionEpoch += 1;
      clearHeldEvents();
      stopped = null;
      joined = false;
      stalled = false;
      handedOnConnection = false;
      savedLive.clear();
      link?.close();
      link = null;
      if (!record.head.offline) {
        connect();
      }
      changed();
    },
    saveCommit: (
      change: DocumentChange,
      made: CommitDecision | null,
      merged: string | null,
      delegated?: Readonly<{ actor: string; writer: string }>,
      historyStep?: string
    ) => {
      if (destroyed) return;

      const { batches, confirmed, head } = record;
      const json = change.toJSON();

      if (caughtUp()) savedLive.add(head.nextSeq);
      const mergedInto =
        merged !== null &&
        batches.some(
          (batch) =>
            batch.state !== 'kept' &&
            (batch.decision?.step === merged || batch.historyStep === merged)
        )
          ? merged
          : undefined;
      const takesBackSeq =
        made?.step && made.kind !== 'made'
          ? batchToTakeBack(batches, made.step)?.seq
          : undefined;
      const origin =
        made?.kind === 'made'
          ? {
              before: shownValue(confirmed.document, batches),
              change: json,
              since: [],
            }
          : undefined;

      let nextHead = { ...head, nextSeq: head.nextSeq + 1 };
      let delegatedFields:
        | Readonly<{
            submitActor: string;
            submitSeq: number;
            submitWriter: string;
          }>
        | undefined;

      if (delegated) {
        const currentDelegated = readDelegatedHeadEntry(head, delegated.actor);
        const submitWriter = currentDelegated?.writer ?? delegated.writer;
        const submitSeq = currentDelegated?.nextSeq ?? 1;

        delegatedFields = {
          submitActor: delegated.actor,
          submitSeq,
          submitWriter,
        };
        nextHead = withDelegatedHeadEntry(nextHead, delegated.actor, {
          nextSeq: submitSeq + 1,
          writer: submitWriter,
        });
      }

      save({
        head: nextHead,
        put: [
          {
            change: json,
            decision:
              made === null || made.step === null
                ? made
                : { ...made, unrebased: json },
            ...delegatedFields,
            ...(historyStep === undefined ? {} : { historyStep }),
            ...(mergedInto === undefined ? {} : { mergedInto }),
            ...(origin ? { origin } : {}),
            ...(takesBackSeq === undefined ? {} : { takesBackSeq }),
            seq: head.nextSeq,
            state: 'saved',
          },
        ],
        ...forgetRebuilds(),
      });
    },
    send: () => {
      void freeze();
    },
    sendPresence: (frame: string) => {
      if (!destroyed && !stopped && joined) {
        link?.sendPresence?.(frame);
      }
    },
    setOffline: (offline: boolean) => {
      if (destroyed) return;
      save({ head: { ...record.head, offline } });
      if (offline) {
        settleConditional({ kind: 'blocked', reason: 'room-unavailable' });
        clearCoalesceTimer();
        clearRetryAfter(true);
        awaitingProjectedSnapshot = false;
        connectionEpoch += 1;
        clearHeldEvents();
        joined = false;
        handedOnConnection = false;
        savedLive.clear();
        link?.close();
        link = null;
        if (deferredShow) {
          deferredShow = false;
          drifted = true;
          showExactly();
        }
      } else {
        connect();
      }
      changed();
    },
    state: (): SyncClientState => ({
      ...(access === undefined ? {} : { access }),
      caughtUp: caughtUp(),
      decide: decideGrant,
      deferredShow,
      delegatedActors: delegatedActorsGrant,
      joined,
      kept: record.batches.flatMap((batch) =>
        batch.state === 'kept' ? [{ reason: batch.reason, seq: batch.seq }] : []
      ),
      offline: record.head.offline,
      ...(joined && peer !== undefined ? { peer } : {}),
      saveFailed,
      stalled,
      stopped,
      unsent: record.batches.filter((batch) => batch.state !== 'kept').length,
      version: record.confirmed.version,
      writer: record.head.writer,
    }),
    submitConditional: async ({
      change,
      delegated,
      expectedHead,
      onApply,
    }: Readonly<{
      change: DocumentChange;
      delegated?: Readonly<{ actor: string; writer: string }>;
      expectedHead: SharedRoomHead;
      onApply: (
        logged: DocumentChange,
        afterDoc: JsonEditorValue,
        isolate: boolean
      ) => void;
    }>): Promise<SharedRoomConditionalCommitResult> => {
      const checkReady = (): SharedRoomConditionalCommitResult | null => {
        if (
          destroyed ||
          stopped !== null ||
          record.head.offline ||
          !link ||
          !joined ||
          !caughtUp() ||
          record.head.epoch === null ||
          record.confirmed.version === null
        ) {
          return { kind: 'blocked', reason: 'room-unavailable' };
        }
        if (access !== 'edit') {
          return { kind: 'blocked', reason: 'write-policy' };
        }
        if (
          pendingConditional !== null ||
          record.batches.some((batch) => batch.state !== 'kept') ||
          record.head.epoch !== expectedHead.epoch ||
          record.confirmed.version !== expectedHead.version
        ) {
          return { kind: 'stale', reason: 'room-head' };
        }

        return null;
      };

      const initialProblem = checkReady();

      if (initialProblem) return initialProblem;

      const currentDelegated = delegated
        ? readDelegatedHeadEntry(record.head, delegated.actor)
        : undefined;
      const writerId = delegated
        ? (currentDelegated?.writer ?? delegated.writer)
        : record.head.writer;
      const seq = delegated
        ? (currentDelegated?.nextSeq ?? 1)
        : record.head.nextSeq;
      const submitProjectionToken = activeProjectionToken;
      const submitTxId =
        submitProjectionToken !== undefined ? `${writerId}:${seq}` : undefined;
      const submitBase = {
        ...(delegated ? { actor: delegated.actor } : {}),
        base: expectedHead.version,
        change: change.toJSON(),
        exactHead: true as const,
        expectedEpoch: expectedHead.epoch,
        ...(submitProjectionToken === undefined
          ? {}
          : { projectionToken: submitProjectionToken }),
        seq,
        ...(submitTxId === undefined ? {} : { txId: submitTxId }),
        writer: writerId,
      };
      const digest = await digestOf(submitBase, clock);
      const afterDigestProblem = checkReady();

      if (afterDigestProblem) return afterDigestProblem;
      const liveSeq = delegated
        ? (readDelegatedHeadEntry(record.head, delegated.actor)?.nextSeq ?? 1)
        : record.head.nextSeq;

      if (liveSeq !== seq) {
        return { kind: 'stale', reason: 'room-head' };
      }

      const submitMessage: SyncSubmit = {
        ...submitBase,
        digest,
        type: 'submit',
      };
      const frame = JSON.stringify(submitMessage);

      if (measureMessage(frame, maxChangeBytes) === null) {
        return { kind: 'blocked', reason: 'rewritten' };
      }

      if (delegated) {
        save({
          head: withDelegatedHeadEntry(record.head, delegated.actor, {
            nextSeq: seq + 1,
            writer: writerId,
          }),
        });
      } else {
        save({ head: { ...record.head, nextSeq: seq + 1 } });
      }

      return new Promise<SharedRoomConditionalCommitResult>((resolve) => {
        const cancelTimer = clock.wait(CONDITIONAL_DEADLINE_MS, () => {
          if (
            !pendingConditional ||
            pendingConditional.writer !== writerId ||
            pendingConditional.seq !== seq
          ) {
            return;
          }
          const active = pendingConditional;

          pendingConditional = null;
          link?.rejoin();
          active.resolve({ kind: 'blocked', reason: 'room-unavailable' });
        });

        pendingConditional = {
          cancelTimer,
          change,
          epoch: expectedHead.epoch,
          expectedVersion: expectedHead.version,
          onApply,
          resolve: (result) => {
            resolve(result);
            changed();
            void freeze();
          },
          seq,
          writer: writerId,
        };
        const sent = link?.sendOnce ? link.sendOnce(frame) : false;

        if (!sent) {
          settleConditional({ kind: 'blocked', reason: 'room-unavailable' });
        }
      });
    },
    waitDurable: (revision: number) => writes.durable(revision),
  };
};
