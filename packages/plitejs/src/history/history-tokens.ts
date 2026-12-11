import {
  defineUpdateAnnotation,
  type Editor,
  type EditorCommit,
  type EditorDocumentValue,
  type EditorUpdateTransaction,
  type HistoryApi,
  type HistoryEntrySummary,
  type HistoryOutcome,
  type HistoryRecordResult,
  type HistoryReplayOptions,
  type HistoryScopeFilter,
  type HistorySettlement,
  type Plugin,
  type PluginTypeProvider,
  type RootKey,
  type Selection,
  type TxDeclaredMethod,
  txOnly,
  type TxOnlyMethod,
  type Value,
} from '..';
import {
  type DocumentChange,
  withoutRetainedRecordSets,
} from '../core/change/document-change';
import { getEditorRuntime } from '../core/editor-runtime';
import { reportEditorLifecycleError } from '../core/lifecycle-error';
import { getCompiledEditorSchema } from '../core/plugin-registry';
import type {
  EditorHistoryEntry,
  EditorHistoryReplayReceipt,
  EditorHistoryStep,
} from '../core/public-state';
import type { RecordStore } from '../core/record-store';
import type { InternalEditorUpdateOptions } from '../core/update-policy';
import { countCoreWork } from '../core/work';
import type { Batch, History } from './history';
import type { FirstWrite, FirstWriteWithdrawal } from './history-first-write';
import {
  captureHistoryState,
  type HistoryBranch,
  peekHistoryEntry,
  type ResolvedHistoryEntry,
} from './history-state';
import type { HistoryStepAttribution } from './history-step-id';

export type HistoryStateApi<V extends Value = Value> = (() => History<V>) & {
  /** Return newest-first metadata summaries for the requested branch and scope filter. */
  entries: (
    branch?: 'redo' | 'undo',
    filter?: HistoryScopeFilter
  ) => readonly HistoryEntrySummary[];
  /** Return whether the redo branch has a surviving mapped batch matching `filter`. */
  hasRedo: (filter?: HistoryScopeFilter) => boolean;
  /** Return whether the undo branch has a surviving mapped batch matching `filter`. */
  hasUndo: (filter?: HistoryScopeFilter) => boolean;
  /** Return the replay currently waiting for its session owner. */
  pending: () => HistoryAction | null;
};

type HistoryControlTx = TxOnlyMethod<() => void>;

export type HistoryTxApi<V extends Value = Value> = {
  /** Put this transaction in its own isolated undo batch (blocks both automatic and explicit merges). */
  isolate: TxOnlyMethod<() => void>;
  /**
   * Merge this transaction into the previous compatible undo batch. Two
   * batches whose commits change no root, such as ones that write only
   * records, are compatible.
   */
  merge: TxOnlyMethod<() => void>;
  /** Start a fresh undo batch here (breaks merge with prior batch; compatible subsequent edits may group). */
  newBatch: TxOnlyMethod<() => void>;
  /** Replace both history branches when the surrounding transaction commits. */
  restore: TxDeclaredMethod<(history: History<V>) => void>;
  /** Do not save this transaction to history. */
  skip: TxOnlyMethod<() => void>;
};

export type HistoryOptions<TEnabled extends boolean | undefined = undefined> = {
  /** Disable history for an editor that installs history through a preset. */
  enabled?: TEnabled;
  /** Origins excluded from recording (still mapped through surviving entries). */
  ignoredOrigins?: readonly string[];
  /** Maximum number of undo and redo batches retained per branch. */
  maxDepth?: number;
  /** Idle time in milliseconds before an automatic edit starts a new batch. */
  newBatchDelay?: number;
  /** When set, only commits whose `origin` is listed are recorded into history. */
  trackedOrigins?: readonly string[];
};

export type HistoryPluginTypes<V extends Value = Value> = {
  api: {
    history: HistoryApi;
  };
  read: {
    history: HistoryStateApi<V>;
  };
  update: {
    history: HistoryTxApi<V>;
  };
};

type HistoryPluginDefinition<TEnabled extends boolean | undefined> = {
  activate: true;
  api: HistoryApi;
  enabled: TEnabled;
  name: 'history';
  on: true;
  read: HistoryStateApi;
  update: HistoryTxApi;
  validate: true;
};

/** Value-sensitive history capability provider for plugin composition. */
export type HistoryPluginTypeProvider =
  PluginTypeProvider<HistoryPluginTypeProvider.Contract>;

// declaration merging keeps the HKT contract nameable through package declarations without exporting a second root symbol.
export declare namespace HistoryPluginTypeProvider {
  interface Contract {
    readonly input: Value;
    readonly output: HistoryPluginTypes<this['input']>;
  }
}

export type HistoryPlugin<TEnabled extends boolean | undefined = undefined> =
  Plugin<HistoryPluginDefinition<TEnabled>> & HistoryPluginTypeProvider;

export type HistoryMode = 'isolate' | 'merge' | 'push' | 'skip';
export type HistoryAction = 'redo' | 'undo';

export const HEAD_ROOTS = new WeakMap<object, readonly RootKey[]>();

export const COMMIT_STEPS = new WeakMap<
  EditorCommit,
  Readonly<{ how: EditorHistoryStep['how']; identity: object }>
>();
// Keys every saved commit. COMMIT_STEPS keys a merge only into a step sync
// already knows, because any other merge there would mint an id sync never reads.
export const COMMIT_ENTRIES = new WeakMap<EditorCommit, EditorHistoryEntry>();

export const commitStepWith = (
  commit: EditorCommit,
  idOf: (identity: object) => string | undefined
) => {
  const step = COMMIT_STEPS.get(commit);
  const id = step && idOf(step.identity);

  return step && id ? { how: step.how, id } : null;
};

const HISTORY_OPTIONS_RESOLVER = Symbol.for('editor.history.optionsResolver');

export type DynamicHistoryOptions<TEnabled extends boolean | undefined> =
  HistoryOptions<TEnabled> & {
    readonly [HISTORY_OPTIONS_RESOLVER]?: (
      editor: Editor
    ) => HistoryOptions<TEnabled>;
  };

export const resolveHistoryOptionsForEditor = <
  TEnabled extends boolean | undefined,
>(
  options: DynamicHistoryOptions<TEnabled>,
  editor: Editor
): HistoryOptions<TEnabled> => {
  const resolver = options[HISTORY_OPTIONS_RESOLVER];

  return resolver ? resolver(editor) : options;
};

export const getHistoryMaxDepth = (
  options: Pick<HistoryOptions, 'maxDepth'>
) => {
  const maxDepth = options.maxDepth ?? 100;

  if (!Number.isInteger(maxDepth) || maxDepth < 1) {
    throw new Error('history maxDepth must be a positive integer.');
  }

  return maxDepth;
};

export const getHistoryNewBatchDelay = (
  options: Pick<HistoryOptions, 'newBatchDelay'>
) => {
  const newBatchDelay = options.newBatchDelay ?? 500;

  if (!Number.isFinite(newBatchDelay) || newBatchDelay < 0) {
    throw new Error('history newBatchDelay must be a non-negative number.');
  }

  return newBatchDelay;
};

export const failInvariant = (message: string): never => {
  throw new Error(message);
};

export const historyAction = defineUpdateAnnotation<HistoryAction>({
  combine: (_previous, next) => next,
  key: 'history.action',
});

export const historyReplayDrop = defineUpdateAnnotation<HistoryAction>({
  combine: (_previous, next) => next,
  key: 'history.replay-drop',
});

export const reportFailedHistoryReplay = <V extends Value>(
  editor: Editor<V>,
  direction: HistoryAction,
  cause: unknown
) => {
  reportEditorLifecycleError({
    cause,
    direction,
    editor,
    phase: 'replay',
    source: 'history',
  });
};

export const dropHistoryHeadStep = <V extends Value>(
  editor: Editor<V>,
  direction: HistoryAction,
  options: InternalEditorUpdateOptions = {}
) => {
  getEditorRuntime(editor).update((tx) => {
    tx.tags.add('history-skip');
    tx.annotations.set(historyReplayDrop, direction);
  }, options);
};

export const keptHistoryChange = <V extends Value>(
  editor: Editor<V>,
  change: DocumentChange
) =>
  withoutRetainedRecordSets(change, getCompiledEditorSchema(editor).recordSets);

export const dropFailedHistoryHead = <V extends Value>(
  editor: Editor<V>,
  direction: HistoryAction,
  cause: unknown
) => {
  countCoreWork('carriedFallbacks');
  try {
    dropHistoryHeadStep(editor, direction);
  } finally {
    reportFailedHistoryReplay(editor, direction, cause);
  }
};

export const historyReplayRequest = defineUpdateAnnotation<number>({
  combine: (_previous, next) => next,
  key: 'history.replay-request',
});

export const resolveUndoHead = (editor: Editor) => {
  peekHistoryEntry(editor, 'undos');

  return captureHistoryState(editor)?.undos ?? null;
};

export type HistoryReplayClaim = Readonly<{
  activation: object;
  direction: HistoryAction;
  entry: ResolvedHistoryEntry<Value> | null;
  identity: object;
  request: number;
  undosAtClaim: HistoryBranch<Value> | null;
}>;

export type HistoryReplaySettlement = Readonly<{
  request: number;
  status: 'applied' | 'blocked' | 'skipped';
}>;

export const historyReplaySettlement =
  defineUpdateAnnotation<HistoryReplaySettlement>({
    combine: (_previous, next) => next,
    key: 'history.replay-settlement',
  });

export type HistoryRecordToken = {
  readonly fallbackToRoot: boolean;
  published: boolean;
  readonly scope: object;
  readonly write: FirstWrite | null;
};

export type FirstWriteSettlement = {
  readonly end: 'confirmed' | 'withdrawn';
  published: boolean;
  readonly undo: FirstWriteWithdrawal | null;
  readonly write: FirstWrite;
};

let nextHistoryToken = 1;

export const allocateHistoryToken = (): number => {
  const id = nextHistoryToken;

  nextHistoryToken += 1;

  return id;
};

/**
 * An annotation that hands a commit's reducer one live token. Annotations
 * clone their values, so the commit carries the token's number.
 */
const defineHistoryToken = <TToken>(key: string) => {
  const annotation = defineUpdateAnnotation<number>({
    combine: (_previous, next) => next,
    key,
  });
  const tokens = new Map<number, TToken>();

  return {
    annotation,
    of: (commit: EditorCommit) => {
      const id = commit.annotations[key];

      return typeof id === 'number' ? tokens.get(id) : undefined;
    },
    with: <T>(token: TToken, fn: (id: number) => T) => {
      const id = allocateHistoryToken();

      tokens.set(id, token);
      try {
        return fn(id);
      } finally {
        tokens.delete(id);
      }
    },
  };
};

export type SelectiveHistoryActionToken = Readonly<{
  base: EditorDocumentValue;
  batch: Batch;
  direction: HistoryAction;
  identity: object;
  index: number;
  request: number;
  rest?: DocumentChange;
  unsettle?: DocumentChange;
}>;

export type SelectiveHistoryRevertToken = Readonly<{
  indices: ReadonlySet<number>;
  request: number;
  revertAttribution?: HistoryStepAttribution;
  selectionAfter: Selection;
  selectionAfterRoot?: string;
  selectionBefore: Selection;
  selectionBeforeRoot?: string;
}>;

export const historyRecord =
  defineHistoryToken<HistoryRecordToken>('history.record');
export const historyFirstWrite = defineHistoryToken<FirstWriteSettlement>(
  'history.first-write'
);
export const historySelectiveAction =
  defineHistoryToken<SelectiveHistoryActionToken>('history.selective-action');
export const historySelectiveRevert =
  defineHistoryToken<SelectiveHistoryRevertToken>('history.selective-revert');

export const isOriginTracked = (
  origin: string | undefined,
  options: Pick<HistoryOptions, 'ignoredOrigins' | 'trackedOrigins'>
): boolean => {
  if (
    options.trackedOrigins !== undefined &&
    (origin === undefined || !options.trackedOrigins.includes(origin))
  ) {
    return false;
  }
  if (
    options.ignoredOrigins !== undefined &&
    origin !== undefined &&
    options.ignoredOrigins.includes(origin)
  ) {
    return false;
  }

  return true;
};

export const hasScopeFilter = (
  filter: HistoryScopeFilter | undefined
): boolean =>
  Boolean(
    filter &&
    (filter.authors !== undefined ||
      filter.origins !== undefined ||
      filter.ignoredOrigins !== undefined)
  );

export const ON_COMMIT_PUBLISHED = new WeakMap<EditorCommit, () => void>();

export type PreparedHistoryReplay = Readonly<{
  receipt: EditorHistoryReplayReceipt;
  request: number;
}>;

let nextHistoryReplayRequest = 1;

export const allocateHistoryReplayRequest = (): number => {
  const id = nextHistoryReplayRequest;

  nextHistoryReplayRequest += 1;

  return id;
};

export const EMPTY_HISTORY_RESULT = Object.freeze({
  status: 'empty',
}) satisfies HistoryOutcome;
export const BUSY_HISTORY_RESULT = Object.freeze({
  status: 'busy',
}) satisfies HistoryOutcome;
export const FAILED_HISTORY_RESULT = Object.freeze({
  status: 'failed',
}) satisfies HistorySettlement;
export const OUTSIDE_SCOPE_HISTORY_RESULT = Object.freeze({
  reason: 'outside-scope',
  status: 'blocked',
}) satisfies HistorySettlement;
export const RECORDED_HISTORY_RESULT = Object.freeze({
  status: 'recorded',
}) satisfies HistoryRecordResult;
export const SKIPPED_HISTORY_RESULT = Object.freeze({
  status: 'skipped',
}) as unknown as HistorySettlement;
export const SKIPPED_NO_CASCADE_HISTORY_RESULT = Object.freeze({
  cascade: false,
  status: 'skipped',
}) as unknown as HistorySettlement;

export type CoordinatorRestorePayload = {
  applied: boolean;
  readonly history: History;
  readonly savedDocument: EditorDocumentValue;
  readonly savedRecords: RecordStore;
};
export type HistoryCoordinatorControlAction = 'all' | 'redos' | number;
export const COORDINATOR_RESTORES = new Map<
  number,
  CoordinatorRestorePayload
>();
export const PENDING_COORDINATOR_CLEARS = new WeakMap<
  object,
  'all' | 'redos'
>();
export const historyCoordinatorControl =
  defineUpdateAnnotation<HistoryCoordinatorControlAction>({
    combine: (_previous, next) => next,
    key: 'history.coordinator-control',
  });

export const usesSelectiveReplay = (options?: HistoryReplayOptions): boolean =>
  hasScopeFilter(options) || options?.onMissingParent !== undefined;

export const reportFirstWrite = (editor: Editor, cause: unknown) => {
  reportEditorLifecycleError({
    cause,
    editor,
    phase: 'apply',
    source: 'history',
  });
};

export const refusalReason = (refusal: unknown) => {
  if (typeof refusal !== 'object' || refusal === null) return 'refused';
  if (
    'reason' in refusal &&
    typeof refusal.reason === 'string' &&
    refusal.reason !== ''
  ) {
    return refusal.reason;
  }
  if (
    'code' in refusal &&
    typeof refusal.code === 'string' &&
    refusal.code !== ''
  ) {
    return refusal.code;
  }
  return 'refused';
};

export const blockedOf = <V extends Value>(
  editor: Editor<V>,
  fn: (tx: EditorUpdateTransaction<V>) => void,
  options: InternalEditorUpdateOptions = {}
): HistoryOutcome | null => {
  let blocked: HistoryOutcome | null = null;

  getEditorRuntime(editor).update(fn, {
    ...options,
    onRefusal: (refusal) => {
      blocked = Object.freeze({
        reason: refusalReason(refusal),
        status: 'blocked',
      });
    },
  });
  return blocked;
};

export const historyRestore = defineUpdateAnnotation<number>({
  combine: (_previous, next) => next,
  key: 'history.restore',
});

const HISTORY_MODE_TAGS: Readonly<Record<HistoryMode, string>> = {
  isolate: 'history-isolate',
  merge: 'history-merge',
  push: 'history-push',
  skip: 'history-skip',
};

export const createHistoryControl = <V extends Value>(
  tx: EditorUpdateTransaction<V>,
  mode: HistoryMode
): HistoryControlTx =>
  txOnly(() => {
    tx.tags.add(HISTORY_MODE_TAGS[mode]);
  });

export const isThenable = (value: unknown): value is PromiseLike<unknown> =>
  typeof (value as { then?: unknown } | null | undefined)?.then === 'function';
