import type { Editor, EditorSchemaIdentity, Value } from '..';
import { getEditorRuntimeOwner } from '../core/editor-runtime';
import { reportEditorLifecycleError } from '../core/lifecycle-error';
import type { EditorHistoryReplayReceipt } from '../core/public-state';
import { countCoreWork } from '../core/work';
import type { AnyEditor } from '../interfaces/editor';
import type { History } from './history';

export type CrossingDrop = Readonly<{
  cause: unknown;
  direction: 'redo' | 'undo';
  editor: AnyEditor;
}>;

export type DropSink = CrossingDrop[];

type BranchWithDepth = Readonly<{ depth: number }>;

export type HistoryStoreBase<
  V extends Value,
  Branch extends BranchWithDepth,
  PendingReplay,
> = Readonly<{
  crossingDrops: number;
  evictedDepth: boolean;
  forgottenStepIds: ReadonlySet<string>;
  maxDepth: number;
  pendingReplay: PendingReplay | null;
  /** The steps whose running first writes keep `redos` listed but frozen. */
  redoFreeze: Readonly<{ steps: readonly object[] }> | null;
  redos: Branch | null;
  revision: number;
  schema: EditorSchemaIdentity;
  snapshot: History<V> | null;
  undos: Branch | null;
  unreportedDrops: readonly CrossingDrop[];
}>;

type AnyStore = HistoryStoreBase<Value, BranchWithDepth, unknown>;

export type KeptRedoAttempt<Branch = unknown> = Readonly<{
  attempt: Branch;
  drops: readonly CrossingDrop[];
}>;

export type HistoryRuntime = {
  activation: object | undefined;
  drafts: Array<{ state: AnyStore | undefined }>;
  droppedCauses: unknown[];
  keptRedoAttempts: Map<number, KeptRedoAttempt>;
  lastAutomaticGroupTime: number | undefined;
  localHistoryWriteIds: Set<string>;
  pendingReplayClaims: Map<number, unknown>;
  pendingSchemaActivation: object | undefined;
  preparedReplays: Map<number, EditorHistoryReplayReceipt>;
  publishedReadDepth: number;
  stagedRestores: WeakMap<object, Map<number, History>>;
  store: AnyStore | undefined;
};

const HISTORY_RUNTIMES = new WeakMap<AnyEditor, HistoryRuntime>();

export const peekHistoryRuntime = (editor: AnyEditor) =>
  HISTORY_RUNTIMES.get(getEditorRuntimeOwner(editor));

export const getHistoryRuntime = (editor: AnyEditor): HistoryRuntime => {
  const owner = getEditorRuntimeOwner(editor);
  let runtime = HISTORY_RUNTIMES.get(owner);

  if (!runtime) {
    runtime = {
      activation: undefined,
      drafts: [],
      droppedCauses: [],
      keptRedoAttempts: new Map(),
      lastAutomaticGroupTime: undefined,
      localHistoryWriteIds: new Set(),
      pendingReplayClaims: new Map(),
      pendingSchemaActivation: undefined,
      preparedReplays: new Map(),
      publishedReadDepth: 0,
      stagedRestores: new WeakMap(),
      store: undefined,
    };
    HISTORY_RUNTIMES.set(owner, runtime);
  }

  return runtime;
};

export const NO_DROPS: readonly CrossingDrop[] = Object.freeze([]);
const NO_FORGOTTEN: ReadonlySet<string> = new Set();

export const withDrops = <S extends AnyStore>(
  store: S,
  drops: readonly CrossingDrop[]
): S =>
  drops.length === 0
    ? store
    : Object.freeze({
        ...store,
        crossingDrops: store.crossingDrops + drops.length,
        unreportedDrops: [...store.unreportedDrops, ...drops],
      });

const holdStore = (owner: AnyEditor, store: AnyStore) => {
  const { unreportedDrops } = store;

  getHistoryRuntime(owner).store =
    unreportedDrops.length === 0
      ? store
      : Object.freeze({ ...store, unreportedDrops: NO_DROPS });
  for (const { cause, direction, editor } of unreportedDrops) {
    reportEditorLifecycleError({
      cause,
      direction,
      editor,
      phase: 'replay',
      source: 'history',
    });
  }
};

const getHistoryDraft = (editor: AnyEditor) => {
  const runtime = peekHistoryRuntime(editor);

  if (!runtime || runtime.publishedReadDepth > 0) return undefined;

  return runtime.drafts.at(-1);
};

export const withHistoryStateDraft = <T, S extends AnyStore = AnyStore>(
  editor: AnyEditor,
  state: S | undefined,
  fn: () => T
) => {
  const runtime = getHistoryRuntime(editor);
  const draft = { state: state as AnyStore | undefined };

  runtime.drafts.push(draft);

  try {
    return { result: fn(), state: draft.state as S | undefined } as const;
  } finally {
    runtime.drafts.pop();
  }
};

export const withPublishedHistoryState = <T>(
  editor: AnyEditor,
  fn: () => T
): T => {
  const runtime = getHistoryRuntime(editor);

  runtime.publishedReadDepth += 1;
  try {
    return fn();
  } finally {
    runtime.publishedReadDepth -= 1;
  }
};

export const captureHistoryState = <
  V extends Value,
  Branch extends BranchWithDepth,
  PendingReplay,
>(
  editor: AnyEditor
) => {
  const runtime = peekHistoryRuntime(editor);

  if (!runtime) return undefined;

  const draft =
    runtime.publishedReadDepth > 0 ? undefined : runtime.drafts.at(-1);

  return (draft ? draft.state : runtime.store) as
    | HistoryStoreBase<V, Branch, PendingReplay>
    | undefined;
};

export const restoreHistoryState = (
  editor: AnyEditor,
  state: AnyStore | undefined
) => {
  const owner = getEditorRuntimeOwner(editor);
  const draft = getHistoryDraft(owner);

  if (draft) {
    draft.state = state;
    return;
  }
  if (state) holdStore(owner, state);
  else {
    const runtime = peekHistoryRuntime(owner);

    if (runtime) runtime.store = undefined;
  }
};

export const deleteHistoryStore = (editor: AnyEditor) => {
  const runtime = peekHistoryRuntime(editor);

  if (runtime) runtime.store = undefined;
};

const createStore = <
  V extends Value,
  Branch extends BranchWithDepth,
  PendingReplay,
>(
  editor: Editor<V>,
  initialSchema?: EditorSchemaIdentity
): HistoryStoreBase<V, Branch, PendingReplay> => ({
  crossingDrops: 0,
  evictedDepth: false,
  forgottenStepIds: NO_FORGOTTEN,
  maxDepth: 100,
  pendingReplay: null,
  redoFreeze: null,
  redos: null,
  revision: 0,
  schema: initialSchema ?? editor.read.schema.identity(),
  snapshot: null,
  undos: null,
  unreportedDrops: NO_DROPS,
});

export const getStore = <
  V extends Value,
  Branch extends BranchWithDepth,
  PendingReplay,
>(
  editor: Editor<V>,
  initialSchema?: EditorSchemaIdentity
): HistoryStoreBase<V, Branch, PendingReplay> => {
  const owner = getEditorRuntimeOwner(editor);
  const runtime = getHistoryRuntime(owner);
  const draft =
    runtime.publishedReadDepth > 0 ? undefined : runtime.drafts.at(-1);
  let store = (draft ? draft.state : runtime.store) as
    | HistoryStoreBase<V, Branch, PendingReplay>
    | undefined;

  if (!store) {
    store = createStore(editor, initialSchema);
    if (draft) draft.state = store;
    else runtime.store = store;
  }

  return store;
};

export const setStore = <
  V extends Value,
  Branch extends BranchWithDepth,
  PendingReplay,
>(
  editor: Editor<V>,
  value: HistoryStoreBase<V, Branch, PendingReplay>
) => {
  const owner = getEditorRuntimeOwner(editor);
  const draft = getHistoryDraft(owner);
  const dropsForgotten =
    !value.redos && !value.pendingReplay && value.forgottenStepIds.size > 0;
  const dropsFreeze = !value.redos && !!value.redoFreeze;
  const store =
    dropsForgotten || dropsFreeze
      ? Object.freeze({
          ...value,
          forgottenStepIds: dropsForgotten
            ? NO_FORGOTTEN
            : value.forgottenStepIds,
          redoFreeze: dropsFreeze ? null : value.redoFreeze,
        })
      : value;

  if (draft) {
    draft.state = store;
    return;
  }
  holdStore(owner, store);
};

export const publishStore = <
  V extends Value,
  Branch extends BranchWithDepth,
  PendingReplay,
>(
  editor: Editor<V>,
  store: HistoryStoreBase<V, Branch, PendingReplay>,
  patch: Partial<
    Omit<HistoryStoreBase<V, Branch, PendingReplay>, 'revision' | 'snapshot'>
  >
) => {
  const next = Object.freeze({
    ...store,
    ...patch,
    revision: store.revision + 1,
    snapshot: null,
  });

  setStore(editor, next);

  return next;
};

export const recordDroppedCause = (editor: AnyEditor, cause: unknown) => {
  getHistoryRuntime(editor).droppedCauses.push(cause);
  countCoreWork('carriedFallbacks');
};

export const takeDroppedHistoryCauses = (editor: AnyEditor) => {
  const runtime = peekHistoryRuntime(editor);

  if (!runtime || runtime.droppedCauses.length === 0) return [];

  const causes = runtime.droppedCauses;

  runtime.droppedCauses = [];

  return causes;
};
