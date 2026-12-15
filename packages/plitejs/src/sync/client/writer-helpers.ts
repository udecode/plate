import {
  bindV4DocumentChange,
  DocumentChange,
  type DocumentChangeJson,
  documentChangeBetween,
  rebaseDocumentChange,
} from '../../core/change/document-change';
import type { DocumentSetPropertyResolver } from '../../core/change/root-change';
import type { JsonEditorValue } from '../../core/change/tokens';
import type { GridSchemaSpec } from '../../core/change/v4/grid';
import type { SyncAccess, SyncDelegatedActor } from '../../core/sync-runtime';
import {
  measureMessage,
  SYNC_REBASE,
  type SyncJoinRefusal,
  type SyncSubmit,
} from '../protocol';
import type { ShownBatch } from './chain';
import { MOVED } from './decision';
import {
  type KeptReason,
  mergeWrites,
  type OutboxAlsoWrite,
  type OutboxHead,
  type OutboxRecord,
  type OutboxStore,
  type OutboxWrite,
  type SavedBatch,
  type StepRebuild,
} from './outbox';

export type SyncStop =
  | Readonly<{ epoch: string; kind: 'epoch' }>
  | Readonly<{ kind: 'ahead' }>
  | Readonly<{ kind: 'invalid' }>
  | Readonly<{ kind: 'join'; reason: SyncJoinRefusal }>
  | Readonly<{ kind: 'protocol' }>
  | Readonly<{ kind: 'unservable' }>;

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

export type SentBatch = Extract<SavedBatch, { state: 'sent' }>;
export type UnsentBatch = Extract<SavedBatch, { state: 'saved' }>;

export type PreparedLand = Readonly<{
  also?: OutboxAlsoWrite;
  delegated?: OutboxHead['delegated'];
  drop?: number;
  nextSeq: number;
  put: UnsentBatch;
}>;
export type InFlight = Extract<SavedBatch, { state: 'sent' | 'withheld' }>;

export type UnsettledBatch = Exclude<SavedBatch, { state: 'kept' }>;

export const MAX_COALESCE_BATCHES = 256;
const MAX_COALESCE_BYTES = 64 * 1024;
export const LIVE_TYPING_COALESCE_MS = 180;
export const LIVE_TYPING_BURST_THRESHOLD = 6;
export const LIVE_TYPING_BURST_WINDOW_MS = 500;
export const MIN_RETRY_AFTER_MS = 100;
export const MAX_RETRY_AFTER_STEP_MS = 10_000;
export const MAX_RETRY_AFTER_ATTEMPTS = 8;
export const MAX_RETRY_AFTER_TOTAL_MS = 65_000;
export const DIGEST_PLACEHOLDER = '0'.repeat(64);

export const isPlainTextBlockChange = (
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

export const isPlainCoalescableBatch = (batch: UnsentBatch): boolean =>
  batch.decision === null &&
  batch.historyStep === undefined &&
  batch.mergedInto === undefined &&
  batch.splitRightBiasAt === undefined &&
  batch.takesBackSeq === undefined &&
  batch.submitActor === undefined &&
  batch.submitWriter === undefined &&
  batch.submitSeq === undefined;

export const coalescePlainRun = ({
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

export const queueWrites = (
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

export const replaced = (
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
export const misplacedSteps = (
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

export type Shown = 'exact' | 'rewritten';

export const takenBackAt = (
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
