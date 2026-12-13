import type {
  AnyEditor as Editor,
  HistoryReplayOptions,
} from '../interfaces/editor';
import {
  getEditorRuntimeOwner,
  hasEditorRuntime,
  type InternalEditorRuntime,
} from './editor-runtime';
import { getEditorViewLens } from './lens-host';
import { notifyObservers } from './lifecycle-error';
import { MAIN_ROOT_KEY } from './public-root';
import {
  getProposeOnlyCapability,
  type ViewPresentation,
} from './view-presentation';
import {
  getViewScope,
  getViewScopeByRuntime,
  isProposeOnlyView,
} from './view-scope';

export type EditorHistoryCoordinatorBinding = Readonly<{
  canRevealHiddenRoot?: boolean;
  canRun: (
    direction: 'redo' | 'undo',
    replayOptions?: HistoryReplayOptions
  ) => 'action' | 'editor' | 'retained' | false;
  dispatchControl: (
    direction: 'redo' | 'undo',
    options: Readonly<{
      focusPolicy: 'none' | 'preserve' | 'restore-root';
      repeat?: boolean;
      replayOptions?: HistoryReplayOptions;
    }>
  ) => boolean;
  dispatchFromEditable: (
    direction: 'redo' | 'undo',
    options: Readonly<{
      editorId?: string;
      focusPolicy: 'none' | 'preserve' | 'restore-root';
      origin: 'control' | 'view';
      repeat?: boolean;
    }>
  ) => boolean;
  isBusy: () => boolean;
  subscribe: (listener: () => void) => () => void;
}>;

const EDITOR_COORDINATOR_BINDINGS = new WeakMap<
  object,
  EditorHistoryCoordinatorBinding
>();
const EDITOR_COORDINATOR_LISTENERS = new WeakMap<object, Set<() => void>>();
const PRIMARY_COORDINATOR_PRESENTATIONS = new WeakSet<ViewPresentation>();

export const markPrimaryCoordinatorPresentation = (
  presentation: ViewPresentation
): void => {
  PRIMARY_COORDINATOR_PRESENTATIONS.add(presentation);
};

const notifyEditorHistoryCoordinatorListeners = (owner: Editor) => {
  const listeners = EDITOR_COORDINATOR_LISTENERS.get(owner);

  if (!listeners) return;
  notifyObservers(owner, listeners, 'commit-listener', (listener) => {
    listener();
  });
};

export const canBindEditorHistoryCoordinator = (editor: Editor): boolean => {
  if (
    !hasEditorRuntime(editor) ||
    getEditorViewLens(editor) !== undefined ||
    isProposeOnlyView(editor)
  ) {
    return false;
  }

  const scope = getViewScope(editor);

  if (!scope) return true;

  return (
    scope.root === MAIN_ROOT_KEY &&
    scope.lensSession === undefined &&
    scope.document === undefined
  );
};

export const registerEditorHistoryCoordinator = (
  editor: Editor,
  binding: EditorHistoryCoordinatorBinding
): (() => void) => {
  if (!canBindEditorHistoryCoordinator(editor)) return () => {};

  const owner = getEditorRuntimeOwner(editor);

  EDITOR_COORDINATOR_BINDINGS.set(owner, binding);
  notifyEditorHistoryCoordinatorListeners(owner);

  return () => {
    if (EDITOR_COORDINATOR_BINDINGS.get(owner) === binding) {
      EDITOR_COORDINATOR_BINDINGS.delete(owner);
      notifyEditorHistoryCoordinatorListeners(owner);
    }
  };
};

const resolveEditableHistoryCoordinatorOwner = (
  editor: Editor
): object | null => {
  if (canBindEditorHistoryCoordinator(editor)) {
    return getEditorRuntimeOwner(editor);
  }
  if (
    !hasEditorRuntime(editor) ||
    getEditorViewLens(editor) !== undefined ||
    isProposeOnlyView(editor)
  ) {
    return null;
  }

  const scope = getViewScope(editor);

  if (
    !scope ||
    scope.lensSession !== undefined ||
    scope.document !== undefined
  ) {
    return null;
  }

  if (PRIMARY_COORDINATOR_PRESENTATIONS.has(scope.presentation)) {
    return getEditorRuntimeOwner(editor);
  }

  if (scope.mountedIn === undefined) {
    return null;
  }

  let parentRuntime: InternalEditorRuntime | undefined = scope.mountedIn;
  const visited = new Set<object>();

  while (parentRuntime && !visited.has(parentRuntime)) {
    visited.add(parentRuntime);

    const parentScope = getViewScopeByRuntime(parentRuntime);

    if (!parentScope) {
      return getEditorRuntimeOwner(editor);
    }
    if (
      parentScope.lens !== undefined ||
      parentScope.lensSession !== undefined ||
      parentScope.document !== undefined ||
      getProposeOnlyCapability(parentScope.presentation) !== undefined
    ) {
      return null;
    }
    if (parentScope.root === MAIN_ROOT_KEY) {
      return getEditorRuntimeOwner(editor);
    }
    parentRuntime = parentScope.mountedIn;
  }

  return null;
};

export const getEditableHistoryCoordinator = (
  editor: Editor
): EditorHistoryCoordinatorBinding | null => {
  const owner = resolveEditableHistoryCoordinatorOwner(editor);

  return owner ? (EDITOR_COORDINATOR_BINDINGS.get(owner) ?? null) : null;
};

export const getEditorHistoryCoordinator = (
  editor: Editor
): EditorHistoryCoordinatorBinding | null =>
  canBindEditorHistoryCoordinator(editor)
    ? (EDITOR_COORDINATOR_BINDINGS.get(getEditorRuntimeOwner(editor)) ?? null)
    : null;

export const subscribeEditorHistoryCoordinator = (
  editor: Editor,
  listener: () => void
): (() => void) => {
  if (!canBindEditorHistoryCoordinator(editor)) return () => {};

  const owner = getEditorRuntimeOwner(editor);
  let listeners = EDITOR_COORDINATOR_LISTENERS.get(owner);

  if (!listeners) {
    listeners = new Set();
    EDITOR_COORDINATOR_LISTENERS.set(owner, listeners);
  }
  listeners.add(listener);

  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      EDITOR_COORDINATOR_LISTENERS.delete(owner);
    }
  };
};
