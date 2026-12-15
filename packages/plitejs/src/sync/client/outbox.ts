import type {
  ConflictRecords,
  DocumentChangeJson,
} from '../../core/change/document-change';
import type {
  JsonEditorValue,
  JsonElementNode,
} from '../../core/change/tokens';
import type { SyncSplitRightBias } from '../wire/split-right-bias';

type DelegatedWriterHead = Readonly<{
  nextSeq: number;
  writer: string;
}>;

export type OutboxHead = Readonly<{
  actor: string;
  adoptOnly?: true;
  delegated?: Readonly<Record<string, DelegatedWriterHead>>;
  epoch: string | null;
  nextSeq: number;
  offline: boolean;
  opened: number;
  projected?: true;
  room: string;
  schema?: string;
  stopped: boolean;
  writer: string;
}>;

type Confirmed = Readonly<{
  document: JsonEditorValue;
  version: number | null;
}>;

export const conflictOn = (records?: ConflictRecords): KeptReason =>
  records ? { kind: 'conflict', records } : { kind: 'conflict' };

/** Why a local batch was kept for manual review instead of merging automatically. */
export type KeptReason =
  | Readonly<{
      check: 'judge' | 'moved' | 'stale' | 'structure' | 'threw';
      kind: 'decision';
    }>
  | Readonly<{ kind: 'conflict'; records?: ConflictRecords }>
  | Readonly<{ kind: 'expired' }>
  | Readonly<{ kind: 'invalid' }>
  | Readonly<{ kind: 'judged'; verdict: 'contested' | 'lost' | 'unjudged' }>
  | Readonly<{ code?: string; kind: 'refused'; reason: string }>
  | Readonly<{ kind: 'size' }>;

export type ScopedBlockPlacement = Readonly<{
  ancestors: readonly string[];
  index: number;
  node: JsonElementNode;
  parentId: string | null;
  root: string;
}>;

export type BatchOrigin = Readonly<{
  before?: JsonEditorValue;
  beforeBlocks?: readonly ScopedBlockPlacement[];
  beforeRecords?: Readonly<
    Record<string, Readonly<Record<string, string | null>>>
  >;
  change: DocumentChangeJson;
  /** The kept change failed to rebase over `since`, which only grows. */
  conflict?: true;
  containerChildren?: Readonly<Record<string, readonly string[]>>;
  gap?: true;
  since: readonly DocumentChangeJson[];
}>;

export type CommitDecision =
  | Readonly<{ kind: 'made'; step: null }>
  | Readonly<{ kind: 'made' | 'redo' | 'undo'; step: string }>;

type Decision =
  | Extract<CommitDecision, { step: null }>
  | (Extract<CommitDecision, { step: string }> &
      Readonly<{ superseded?: true; unrebased: DocumentChangeJson }>);

export type StepRebuild =
  | Readonly<{
      base: JsonEditorValue;
      step: string;
      takeBack: DocumentChangeJson;
    }>
  | Readonly<{ forget: true; step: string }>;

export type SavedBatch = Readonly<{
  decision: Decision | null;
  historyStep?: string;
  mergedInto?: string;
  seq: number;
  submitActor?: string;
  submitSeq?: number;
  submitWriter?: string;
}> &
  (
    | Readonly<{
        change: DocumentChangeJson;
        origin?: BatchOrigin;
        splitRightBiasAt?: SyncSplitRightBias;
        state: 'saved';
        takesBackSeq?: number;
      }>
    | Readonly<{
        change: DocumentChangeJson;
        frame: string;
        origin?: BatchOrigin;
        splitRightBiasAt?: SyncSplitRightBias;
        state: 'sent';
        takesBackSeq?: number;
      }>
    | Readonly<{
        frame: string;
        origin?: BatchOrigin;
        records?: ConflictRecords;
        state: 'withheld';
      }>
    | Readonly<{
        change: DocumentChangeJson;
        frame?: string;
        origin?: BatchOrigin;
        reason: KeptReason;
        state: 'kept';
      }>
  );

export type OutboxRecord = Readonly<{
  batches: readonly SavedBatch[];
  confirmed: Confirmed;
  head: OutboxHead;
  rebuilds: readonly StepRebuild[];
}>;

export type OutboxAlsoWrite = Readonly<{
  drop: readonly number[];
  prune?: true;
  writer: string;
}>;

export type OutboxWrite = Readonly<{
  also?: readonly OutboxAlsoWrite[];
  confirmed?: Confirmed;
  drop?: readonly number[];
  head?: OutboxHead;
  put?: readonly SavedBatch[];
  rebuilds?: readonly StepRebuild[];
}>;

export const provenanceOf = ({
  decision,
  historyStep,
  mergedInto,
  seq,
  submitActor,
  submitSeq,
  submitWriter,
}: SavedBatch) => ({
  decision,
  ...(historyStep === undefined ? {} : { historyStep }),
  ...(mergedInto === undefined ? {} : { mergedInto }),
  seq,
  ...(submitActor === undefined ? {} : { submitActor }),
  ...(submitSeq === undefined ? {} : { submitSeq }),
  ...(submitWriter === undefined ? {} : { submitWriter }),
});

export type OutboxStore = Readonly<{
  list: (room: string) => Promise<readonly OutboxRecord[]>;
  load: (writer: string) => Promise<OutboxRecord | null>;
  prune?: (writer: string) => Promise<void>;
  write: (writer: string, write: OutboxWrite) => Promise<void>;
}>;

export const applyWrite = (
  record: OutboxRecord | null,
  write: OutboxWrite
): OutboxRecord => {
  const head = write.head ?? record?.head;
  const confirmed = write.confirmed ?? record?.confirmed;

  if (!head || !confirmed) {
    throw new Error('An outbox starts with its head and confirmed document.');
  }

  const dropped = new Set(write.drop);
  const batches = new Map(
    (record?.batches ?? [])
      .filter(({ seq }) => !dropped.has(seq))
      .map((batch) => [batch.seq, batch])
  );

  for (const batch of write.put ?? []) batches.set(batch.seq, batch);

  return {
    batches: [...batches.values()].sort((a, b) => a.seq - b.seq),
    confirmed,
    head,
    rebuilds: write.rebuilds ?? record?.rebuilds ?? [],
  };
};

export const mergeWrites = (
  earlier: OutboxWrite,
  later: OutboxWrite
): OutboxWrite => {
  const laterPutSeqs = new Set((later.put ?? []).map((batch) => batch.seq));
  const laterDropped = new Set(later.drop);
  const dropped = new Set<number>();

  for (const seq of earlier.drop ?? []) {
    if (!laterPutSeqs.has(seq)) dropped.add(seq);
  }
  for (const seq of laterDropped) dropped.add(seq);

  const put = new Map<number, SavedBatch>();

  for (const batch of earlier.put ?? []) {
    if (!laterDropped.has(batch.seq)) put.set(batch.seq, batch);
  }
  for (const batch of later.put ?? []) {
    put.set(batch.seq, batch);
  }

  const rebuilds = later.rebuilds ?? earlier.rebuilds;
  const alsoByWriter = new Map<string, { drop: Set<number>; prune: boolean }>();

  for (const entry of [...(earlier.also ?? []), ...(later.also ?? [])]) {
    const existing = alsoByWriter.get(entry.writer);

    if (existing) {
      for (const seq of entry.drop) existing.drop.add(seq);
      if (entry.prune) existing.prune = true;
    } else {
      alsoByWriter.set(entry.writer, {
        drop: new Set(entry.drop),
        prune: Boolean(entry.prune),
      });
    }
  }

  const also: OutboxAlsoWrite[] = [...alsoByWriter.entries()].map(
    ([writer, entry]) => ({
      drop: [...entry.drop],
      ...(entry.prune ? { prune: true as const } : {}),
      writer,
    })
  );

  return {
    ...(also.length > 0 ? { also } : {}),
    confirmed: later.confirmed ?? earlier.confirmed,
    drop: [...dropped],
    head: later.head ?? earlier.head,
    put: [...put.values()],
    ...(rebuilds ? { rebuilds } : {}),
  };
};
