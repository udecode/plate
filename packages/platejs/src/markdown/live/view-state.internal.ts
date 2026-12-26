import {
  type Editor,
  getEditorReadOnlyState,
  getEditorViewingState,
  getPluginViewStore,
  hasPlugin,
  setEditorViewing,
  type StateStore,
  subscribeEditorViewState,
} from '../../core';
import {
  type LiveMarkdownMode,
  type LiveMarkdownViewState,
  resolveOptions,
} from './types.internal';

type PointerGuardState = {
  dragging: boolean;
  flushPending: Set<() => void>;
};

const OWNED_VIEWING =
  /*#__PURE__*/
  new WeakMap<Editor, boolean>();
const EXPLICIT_MODE_EDITORS =
  /*#__PURE__*/
  new WeakSet<Editor>();
const POINTER_GUARDS =
  /*#__PURE__*/
  new WeakMap<Editor, PointerGuardState>();

const isValidMode = (mode: unknown): mode is LiveMarkdownMode =>
  mode === 'live' || mode === 'source' || mode === 'read';

export const hasExplicitMode = (editor: Editor): boolean =>
  EXPLICIT_MODE_EDITORS.has(editor);

const getViewStore = (
  editor: Editor
): StateStore<LiveMarkdownViewState> | undefined =>
  hasPlugin(editor, 'live_markdown')
    ? getPluginViewStore<LiveMarkdownViewState>(editor, 'live_markdown')
    : undefined;

export const parentViewOf = (editor: Editor): Editor | undefined => {
  const parent = (editor as { readonly editor?: Editor }).editor;
  return parent && typeof parent === 'object' && parent !== editor
    ? parent
    : undefined;
};

const viewChainOf = (editor: Editor): Editor[] => {
  const chain: Editor[] = [];
  let cur: Editor | undefined = editor;
  while (cur && !chain.includes(cur)) {
    chain.push(cur);
    cur = parentViewOf(cur);
  }
  return chain;
};

export const releaseOwnedViewing = (editor: Editor): void => {
  if (!OWNED_VIEWING.get(editor)) return;
  OWNED_VIEWING.set(editor, false);
  if (!getEditorReadOnlyState(editor)) {
    setEditorViewing(editor, false);
  }
};

const releaseParentOwnedViewing = (editor: Editor): void => {
  for (const cur of viewChainOf(editor)) {
    if (cur !== editor) releaseOwnedViewing(cur);
  }
};

const getPointerGuard = (editor: Editor): PointerGuardState => {
  let state = POINTER_GUARDS.get(editor);
  if (!state) {
    state = { dragging: false, flushPending: new Set() };
    POINTER_GUARDS.set(editor, state);
  }
  return state;
};

export const syncLiveMarkdownReadMode = (
  editor: Editor,
  mode: LiveMarkdownMode
): void => {
  releaseParentOwnedViewing(editor);
  if (mode === 'read') {
    if (!getEditorViewingState(editor)) {
      OWNED_VIEWING.set(editor, true);
      setEditorViewing(editor, true);
    }
    return;
  }
  releaseOwnedViewing(editor);
};

export const syncLiveMarkdownViewStore = (editor: Editor): LiveMarkdownMode => {
  releaseParentOwnedViewing(editor);
  const resolved = liveMarkdownGetMode(editor);
  const store = getViewStore(editor);
  if (
    store &&
    !EXPLICIT_MODE_EDITORS.has(editor) &&
    store.get('mode') !== resolved
  ) {
    store.set({ mode: resolved });
  }
  return resolved;
};

export const observeLiveMarkdownReadLock = (editor: Editor): (() => void) =>
  subscribeEditorViewState(editor, () => {
    if (
      liveMarkdownGetMode(editor) === 'read' &&
      !getEditorViewingState(editor)
    ) {
      OWNED_VIEWING.set(editor, true);
      setEditorViewing(editor, true);
    }
  });

/** Returns the active view-local `LiveMarkdownPlugin` mode (`'live' | 'source' | 'read'`). */
export function liveMarkdownGetMode(editor: Editor): LiveMarkdownMode {
  for (const cur of viewChainOf(editor)) {
    const mode = getViewStore(cur)?.get('mode');
    if (isValidMode(mode) && EXPLICIT_MODE_EDITORS.has(cur)) return mode;
  }
  const own = getViewStore(editor)?.get('mode');
  return isValidMode(own) ? own : resolveOptions(editor).defaultMode;
}

/** Updates the active view-local `LiveMarkdownPlugin` mode (`'live' | 'source' | 'read'`). */
export function liveMarkdownSetMode(
  editor: Editor,
  mode: LiveMarkdownMode
): LiveMarkdownMode {
  EXPLICIT_MODE_EDITORS.add(editor);
  const store = getViewStore(editor);
  if (store && store.get('mode') !== mode) {
    store.set({ mode });
  }
  syncLiveMarkdownReadMode(editor, mode);
  return mode;
}

export function subscribeLiveMarkdownMode(
  editor: Editor,
  listener: () => void
): () => void {
  const ownStore = getViewStore(editor);
  const syncInherited = () => {
    const resolved = liveMarkdownGetMode(editor);
    if (
      ownStore &&
      !EXPLICIT_MODE_EDITORS.has(editor) &&
      ownStore.get('mode') !== resolved
    ) {
      ownStore.set({ mode: resolved });
      return;
    }
    listener();
  };
  const unsubs: Array<() => void> = [];
  for (const cur of viewChainOf(editor)) {
    const st = getViewStore(cur);
    if (st) {
      unsubs.push(st.subscribe(cur === editor ? listener : syncInherited));
    }
  }
  return () => {
    for (const u of unsubs) u();
  };
}

export function setLiveMarkdownPointerDragging(
  editor: Editor,
  dragging: boolean
): void {
  const state = getPointerGuard(editor);
  if (state.dragging === dragging) return;
  state.dragging = dragging;
  if (!dragging) flushLiveMarkdownDeferred(editor);
}

export function flushLiveMarkdownDeferred(editor: Editor): void {
  const state = POINTER_GUARDS.get(editor);
  if (!state || state.dragging || state.flushPending.size === 0) return;
  const fns = [...state.flushPending];
  state.flushPending.clear();
  for (const fn of fns) fn();
}

export const isPointerDragging = (editor: Editor): boolean =>
  Boolean(POINTER_GUARDS.get(editor)?.dragging);

export const scheduleAfterPointerDrag = (
  editor: Editor,
  fn: () => void
): void => {
  getPointerGuard(editor).flushPending.add(fn);
};

export const removeDeferredFlush = (editor: Editor, fn: () => void): void => {
  POINTER_GUARDS.get(editor)?.flushPending.delete(fn);
};
