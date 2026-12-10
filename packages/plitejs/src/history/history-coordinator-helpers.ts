import { jsonEqual } from '../core/change/json';
import {
  getEditorDocumentValue,
  hasEditorHistoryRuntime,
} from '../core/public-state';
import { areEditorSchemaIdentitiesEqual } from '../core/schema-compiler';
import { isProposeOnlyView } from '../editor-runtime-view';
import type {
  AnyEditor,
  Editor,
  EditorDocumentValue,
  HistoryApi,
  HistoryReplayOptions,
  Value,
} from '../interfaces/editor';
import type { EditorSchemaIdentity } from '../interfaces/schema';
import { type Batch, History, type HistoryJSON } from './history';
import { hasHistorySessionFlushOwners } from './history-owners';
import type { HistoryStateApi, HistoryTxApi } from './history-plugin';
import {
  type HistoryBranch,
  type HistoryStore,
  publish,
  replaceHistoryState,
} from './history-state';
import { historyBatchStepId } from './history-step-id';
import { captureHistoryState } from './history-store';

/** Return value accepted from a `HistoryCoordinatorAction` `undo` or `redo` callback. */
export type HistoryCoordinatorActionResult =
  | 'applied'
  | 'blocked'
  | 'skipped'
  | boolean
  | void;

/** Reversible workspace or app-level action recorded on a `HistoryCoordinator`. */
export type HistoryCoordinatorAction = Readonly<{
  id?: string;
  label?: string;
  redo: () =>
    | HistoryCoordinatorActionResult
    | Promise<HistoryCoordinatorActionResult>;
  undo: () =>
    | HistoryCoordinatorActionResult
    | Promise<HistoryCoordinatorActionResult>;
}>;

/** Metadata summary for one entry on a `HistoryCoordinator` timeline. */
export type HistoryCoordinatorEntry = Readonly<{
  id: string;
  key?: string;
  kind: 'action' | 'editor';
  label?: string;
  timestamp: number;
}>;

/** Notification emitted when a `HistoryCoordinator` settles an undo or redo step. */
export type HistoryCoordinatorStepEvent = Readonly<{
  direction: 'redo' | 'undo';
  entry: HistoryCoordinatorEntry;
  status: 'applied' | 'blocked' | 'failed' | 'skipped';
}>;

/** Options for attaching an editor to a `HistoryCoordinator`. */
export type HistoryCoordinatorAttachOptions = Readonly<{
  label?: string;
  /** Retain validated JSON history in memory across detach/re-attach (default `true`). */
  preserve?: boolean;
}>;

/** Options for `HistoryCoordinator.canUndo/canRedo/undo/redo`. */
export type HistoryCoordinatorReplayOptions = HistoryReplayOptions &
  Readonly<{
    /** When set, route strictly to the attached editor with this `id`. */
    editorId?: string;
  }>;

/** Options for `createHistoryCoordinator`. */
export type HistoryCoordinatorOptions = Readonly<{
  id?: string;
  /** Maximum chronological timeline entries kept per branch (default `100`). */
  maxDepth?: number;
  /** Maximum detached editor history snapshots retained in LRU memory (default `24`). */
  maxRetainedEditors?: number;
  /** Optional listener called after a step settles. */
  onStep?: (event: HistoryCoordinatorStepEvent) => void;
}>;

/** Outcome returned by `HistoryCoordinator.undo()` and `redo()`. */
export type HistoryCoordinatorResult = Readonly<{
  entry?: HistoryCoordinatorEntry;
  status: 'applied' | 'blocked' | 'busy' | 'empty' | 'failed' | 'skipped';
}>;

/**
 * Neutral chronological history coordinator across mounted/unmounted editors
 * and app-level workspace actions (sidebar moves, renames, trash, settings).
 */
export type HistoryCoordinator = Readonly<{
  attach: (
    key: string,
    editor: AnyEditor,
    options?: HistoryCoordinatorAttachOptions
  ) => () => void;
  canRedo: (options?: HistoryCoordinatorReplayOptions) => boolean;
  canUndo: (options?: HistoryCoordinatorReplayOptions) => boolean;
  clear: (key?: string) => void;
  destroy: () => void;
  entries: (branch?: 'redo' | 'undo') => readonly HistoryCoordinatorEntry[];
  getActiveKey: () => string | null;
  getRetainedKeys: () => readonly string[];
  id?: string;
  matchesEditorId: (editorId: string) => boolean;
  record: (action: HistoryCoordinatorAction) => string;
  redo: (
    options?: HistoryCoordinatorReplayOptions
  ) => Promise<HistoryCoordinatorResult>;
  remove: (id: string) => boolean;
  setActive: (key: string | null) => void;
  subscribe: (listener: () => void) => () => void;
  undo: (
    options?: HistoryCoordinatorReplayOptions
  ) => Promise<HistoryCoordinatorResult>;
}>;

type TimelineActionNode = Readonly<{
  action: HistoryCoordinatorAction;
  entry: HistoryCoordinatorEntry;
  kind: 'action';
}>;

export type TimelineEditorNode = {
  entry: HistoryCoordinatorEntry;
  key: string;
  kind: 'editor';
  stepId?: string;
};

export type TimelineNode = TimelineActionNode | TimelineEditorNode;

export type CoordinatorAttachment = {
  editor: AnyEditor;
  key: string;
  label?: string;
  preserve: boolean;
  redoDepth: number;
  redoIds: string[];
  undoDepth: number;
  undoIds: string[];
  undoTopBatch: Batch | null;
  undoTopId: string | null;
  unsubscribe: () => void;
};

export type RetainedHistory = {
  document: EditorDocumentValue;
  json: HistoryJSON;
  schema: EditorSchemaIdentity;
};

type EditorHistoryAccessor = {
  api: { history?: HistoryApi };
  read: { history?: HistoryStateApi };
  update: (fn: (tx: { history?: HistoryTxApi }) => void) => void;
};

export const readEditorHistory = (editor: AnyEditor): EditorHistoryAccessor =>
  editor as unknown as EditorHistoryAccessor;

export const isEditorWritable = (editor: AnyEditor): boolean =>
  hasEditorHistoryRuntime(editor) &&
  !editor.read.view.isReadOnly() &&
  !isProposeOnlyView(editor) &&
  !editor.read.view.isComposing();

const collectBranchStepIds = (branch: HistoryBranch<any> | null): string[] => {
  const ids: string[] = [];
  let cursor = branch;

  while (cursor) {
    ids.push(historyBatchStepId(cursor.batch));
    cursor = cursor.next;
  }

  return ids;
};

export const readStoreSnapshot = (editor: AnyEditor) => {
  const store = captureHistoryState(editor);
  const undosBranch = (store?.undos as HistoryBranch<any> | null) ?? null;
  const redosBranch = (store?.redos as HistoryBranch<any> | null) ?? null;
  const undoIds = collectBranchStepIds(undosBranch);
  const redoIds = collectBranchStepIds(redosBranch);

  return {
    redoDepth: store?.redos?.depth ?? 0,
    redoIds,
    store,
    undoDepth: store?.undos?.depth ?? 0,
    undoIds,
    undoTopBatch: undosBranch?.batch ?? null,
    undoTopId: undoIds[0] ?? null,
  };
};

export const updateRecordSnapshot = (record: CoordinatorAttachment) => {
  const snap = readStoreSnapshot(record.editor);

  record.undoDepth = snap.undoDepth;
  record.redoDepth = snap.redoDepth;
  record.undoIds = snap.undoIds;
  record.redoIds = snap.redoIds;
  record.undoTopId = snap.undoTopId;
  record.undoTopBatch = snap.undoTopBatch;

  return snap;
};

export const isEditorPending = (editor: AnyEditor): boolean => {
  const { history } = readEditorHistory(editor).read;

  return history ? history.pending() !== null : false;
};

export const editorCanRun = (
  editor: AnyEditor,
  direction: 'redo' | 'undo',
  filter?: HistoryReplayOptions
): boolean => {
  if (!isEditorWritable(editor)) return false;

  const { history } = readEditorHistory(editor).read;

  if (!history) return false;
  if (history.pending() !== null) return false;

  if (direction === 'undo') {
    return history.hasUndo(filter) || hasHistorySessionFlushOwners(editor);
  }

  return history.hasRedo(filter);
};

export const isPromiseLike = <T>(value: unknown): value is PromiseLike<T> =>
  (typeof value === 'object' || typeof value === 'function') &&
  value !== null &&
  'then' in value &&
  typeof (value as PromiseLike<T>).then === 'function';

export const normalizeActionOutcome = (
  value: HistoryCoordinatorActionResult
): 'applied' | 'blocked' | 'skipped' => {
  if (value === 'blocked') return 'blocked';
  if (value === false || value === 'skipped') return 'skipped';

  return 'applied';
};

const extractJsonStepIds = (steps: readonly unknown[]): Set<string> => {
  const ids = new Set<string>();

  for (const step of steps) {
    if (
      typeof step === 'object' &&
      step !== null &&
      'id' in step &&
      typeof (step as { id?: unknown }).id === 'string'
    ) {
      ids.add((step as { id: string }).id);
    }
  }

  return ids;
};

export const popEditorNode = (
  stack: TimelineNode[],
  key: string,
  stepId?: string
): TimelineEditorNode | null => {
  if (stepId !== undefined) {
    for (let i = stack.length - 1; i >= 0; i -= 1) {
      const node = stack[i];

      if (
        node.kind === 'editor' &&
        node.key === key &&
        node.stepId === stepId
      ) {
        stack.splice(i, 1);

        return node;
      }
    }
  }

  for (let i = stack.length - 1; i >= 0; i -= 1) {
    const node = stack[i];

    if (node.kind === 'editor' && node.key === key) {
      stack.splice(i, 1);

      return node;
    }
  }

  return null;
};

export const removeFromStack = (
  stack: TimelineNode[],
  node: TimelineNode
): boolean => {
  const idx = stack.indexOf(node);

  if (idx !== -1) {
    stack.splice(idx, 1);

    return true;
  }

  return false;
};

export const clearEditorRedos = (
  item: CoordinatorAttachment,
  suppressedRedoStepIds: Set<string>
) => {
  const snap = readStoreSnapshot(item.editor);

  if (!snap.store) return;

  if (
    snap.store.pendingReplay === null &&
    snap.store.redoFreeze === null &&
    snap.store.redos !== null
  ) {
    publish(
      item.editor as Editor,
      snap.store as unknown as HistoryStore<Value>,
      { redos: null }
    );
    updateRecordSnapshot(item);

    return;
  }

  for (const redoId of snap.redoIds) {
    suppressedRedoStepIds.add(redoId);
  }
};

export const clearEditorStack = (item: CoordinatorAttachment) => {
  if (!hasEditorHistoryRuntime(item.editor)) return;

  replaceHistoryState(item.editor as Editor, {
    redos: [],
    schema: item.editor.read.schema.identity(),
    undos: [],
  });
  updateRecordSnapshot(item);
};

export const encodeRetainedHistory = (
  editor: AnyEditor
): {
  redoIds: Set<string>;
  retained: RetainedHistory;
  undoIds: Set<string>;
} | null => {
  if (!hasEditorHistoryRuntime(editor)) return null;

  const { redoDepth, store, undoDepth } = readStoreSnapshot(editor);

  if (!store || store.pendingReplay !== null || store.redoFreeze !== null) {
    return null;
  }
  if (undoDepth === 0 && redoDepth === 0) return null;

  try {
    const json = History.toJSON(editor as Editor);

    if (json.undos.length === 0 && json.redos.length === 0) return null;

    return {
      redoIds: extractJsonStepIds(json.redos),
      retained: {
        document: getEditorDocumentValue(editor),
        json,
        schema: editor.read.schema.identity(),
      },
      undoIds: extractJsonStepIds(json.undos),
    };
  } catch {
    return null;
  }
};

export const decodeAndRestoreRetainedHistory = (
  editor: AnyEditor,
  saved: RetainedHistory
): { redoIds: Set<string>; undoIds: Set<string> } | 'skip' | 'prune' => {
  if (!hasEditorHistoryRuntime(editor)) return 'skip';

  const current = readStoreSnapshot(editor);

  if (current.undoDepth > 0 || current.redoDepth > 0) return 'skip';

  const schemaMatches = areEditorSchemaIdentitiesEqual(
    saved.schema,
    editor.read.schema.identity()
  );
  const docMatches =
    schemaMatches && jsonEqual(saved.document, getEditorDocumentValue(editor));

  if (!docMatches) return 'prune';

  try {
    const decoded = History.fromJSON(editor as Editor, saved.json);

    readEditorHistory(editor).update((tx) => {
      tx.history?.restore(decoded);
    });

    const restored = readStoreSnapshot(editor);

    return {
      redoIds: new Set(restored.redoIds),
      undoIds: new Set(restored.undoIds),
    };
  } catch {
    return 'prune';
  }
};
