import type { DocumentChange } from '../core/document-change';
import type {
  Editor,
  EditorEffect,
  EditorEffectType,
  EditorUpdateTransaction,
} from './editor';
import type { Selection } from './selection';

export type StateFieldHistoryPolicy = 'push' | 'skip';

/**
 * How History treats an effect: `push` and `skip` effects ride along with the
 * update that emits them, and `session` effects record through
 * `editor.api.history.record`.
 */
export type EditorEffectHistoryKind = StateFieldHistoryPolicy | 'session';

/** Result of replaying one live-session history effect. */
export type EditorEffectHistoryReplayResult<TValue = unknown> =
  | Readonly<{ status: 'applied'; value: TValue }>
  | Readonly<{ reason: string; status: 'blocked' }>
  | Readonly<{ cascade?: boolean; reason?: string; status: 'skipped' }>;

/** What History hands a session effect's replay beside the step's value. */
export type EditorEffectHistoryReplayContext<TValue = unknown> = Readonly<{
  /** The editor or view replaying this step. */
  editor: Editor;
  /** The step's first write, until an undo of the step applies. */
  firstWrite: Promise<EditorEffectHistoryReplayResult<TValue>> | null;
}>;

/** Callback replaying one live-session history effect value. */
export type HistorySessionReplay<TValue = unknown> = (
  value: TValue,
  context: EditorEffectHistoryReplayContext<TValue>
) =>
  | EditorEffectHistoryReplayResult<TValue>
  | Promise<EditorEffectHistoryReplayResult<TValue>>;

/** Live owner registered for one session history effect on an editor. */
export type HistorySessionOwner<TValue = unknown> =
  | Readonly<{
      flush?: () => void;
      replay: HistorySessionReplay<TValue>;
    }>
  | Readonly<{
      flush: () => void;
      replay?: never;
    }>;

/** Policy when a selective or peer undo targets an element whose parent was deleted. */
export type HistoryMissingParentPolicy = 'block' | 'skip';

/** Scope filter selecting matching entries in a single-editor or workspace history ledger. */
export type HistoryScopeFilter = Readonly<{
  authors?: readonly string[];
  ignoredOrigins?: readonly string[];
  origins?: readonly string[];
}>;

/** Read-only history batch entry inspected by `matchEntry` and `ForeignSurfaceUndo.matchTopEntry`. */
export type HistoryBatchEntry = Readonly<{
  /** Canonical change to apply when this batch is consumed. */
  change: DocumentChange;
  /** Effects to emit when this batch is consumed. */
  effects: readonly EditorEffect[];
  /** Selection after the original batch was applied. */
  selectionAfter: Selection;
  /** Additional named root owning `selectionAfter`; omit for the primary root. */
  selectionAfterRoot?: string;
  /** Selection before the original batch was applied. */
  selectionBefore: Selection;
  /** Additional named root owning `selectionBefore`; omit for the primary root. */
  selectionBeforeRoot?: string;
}>;

/** Options for scoped `editor.api.history.undo` / `redo` calls. */
export type HistoryReplayOptions = HistoryScopeFilter &
  Readonly<{
    /**
     * Optional predicate gating each candidate batch right before replay
     * (including after a skipped session-step cascade). Returning `false`
     * stops replay with `{ reason: 'outside-scope', status: 'blocked' }`.
     */
    matchEntry?: (
      entry: HistoryBatchEntry,
      direction: 'redo' | 'undo'
    ) => boolean;
    onMissingParent?: HistoryMissingParentPolicy;
  }>;

/** Discriminated selector for one-shot `editor.api.history.revert`. */
export type HistoryRevertTarget =
  | Readonly<{ author: string; kind: 'author' }>
  | Readonly<{ kind: 'origin'; origin: string }>
  | Readonly<{ kind: 'stepIds'; stepIds: readonly string[] }>
  | Readonly<{ kind: 'txId'; txId: string }>;

/** Options for `editor.api.history.revert` and `WorkspaceUndoManager.revert`. */
export type HistoryRevertOptions = Readonly<{
  onMissingParent?: HistoryMissingParentPolicy;
  revertAuthor?: string;
  revertOrigin?: string;
}>;

/** Lightweight public summary of one recorded history batch. */
export type HistoryEntrySummary = Readonly<{
  author?: string;
  id: string;
  origin?: string;
  timestamp?: number;
  txId?: string;
}>;

/** Final outcome of a replay that waited on its effect owner or failed. */
export type HistorySettlement =
  | Readonly<{ status: 'applied'; truncated?: boolean }>
  | Readonly<{
      missingParents?: readonly string[];
      reason: string;
      status: 'blocked';
    }>
  | Readonly<{ status: 'empty' }>
  | Readonly<{ status: 'failed' }>;

/** Outcome of an undo, redo, or revert that has finished. */
export type HistoryOutcome = HistorySettlement | Readonly<{ status: 'busy' }>;

/**
 * Result of one undo or redo call. A document batch has already applied or
 * failed when the call returns; only a batch whose effect owner is still
 * working returns `pending`.
 */
export type HistoryResult =
  | HistoryOutcome
  | Readonly<{
      /** Resolves once the effect owner finishes. Never rejects. */
      settled: Promise<HistorySettlement>;
      status: 'pending';
    }>;

/** Options for one `editor.api.history.record` call. */
export type HistoryRecordOptions<TValue = unknown> = Readonly<{
  /**
   * The owner's first write of the step while it still runs, resolved to the
   * replay result. Until it settles, unless another replay waits on its owner,
   * the redo steps this record would clear stay in `read.history().redos`,
   * `hasRedo()` reads false, and redo replays nothing. Only a `blocked` answer takes the step back; `applied` or a
   * rejection keeps it.
   */
  firstWrite?: Promise<EditorEffectHistoryReplayResult<TValue>>;
  /**
   * Optional synchronous companion document update applied in the same atomic
   * commit as the session effect (e.g. records, shared state fields, named
   * roots, or block edits). Replays and rebases together with the session step.
   * Cannot be combined with `firstWrite`.
   */
  update?: (tx: EditorUpdateTransaction) => void;
}>;

/**
 * `recorded` when the step is on undo, or `blocked` with `read-only` for a
 * read-only view or the reason a guard refused the record's update.
 */
export type HistoryRecordResult =
  | Readonly<{ reason: string; status: 'blocked' }>
  | Readonly<{ status: 'recorded' }>;

export type HistoryApi = {
  /**
   * Record one session step, whose effect History replays through its registered
   * owner, in its own update. Throws inside an update, for an effect without an
   * active replay owner on this editor, and for a first write that is not a promise.
   */
  record: <TValue>(
    effect: EditorEffectType<TValue, 'session'>,
    value: NoInfer<TValue>,
    options?: HistoryRecordOptions<NoInfer<TValue>>
  ) => HistoryRecordResult;
  /**
   * Register a live replay and/or pre-replay flush owner for a session history
   * effect on this editor or lens scope. Returns an idempotent disposer.
   */
  register: <TValue>(
    effect: EditorEffectType<TValue, 'session'>,
    owner: HistorySessionOwner<NoInfer<TValue>>
  ) => () => void;
  /** Replay the current redo batch (or newest matching scoped batch) as one complete editor update. */
  redo: (options?: HistoryReplayOptions) => HistoryResult;
  /** Surgically revert all matching entries in one atomic commit without unwinding unrelated work. */
  revert: (
    target: HistoryRevertTarget,
    options?: HistoryRevertOptions
  ) => HistoryResult;
  /** Replay the current undo batch (or newest matching scoped batch) as one complete editor update. */
  undo: (options?: HistoryReplayOptions) => HistoryResult;
};
