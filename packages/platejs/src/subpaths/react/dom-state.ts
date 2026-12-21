import {
  useLayoutEffect,
  useEffect,
  useSyncExternalStore,
  type RefObject,
  useRef,
  type Ref,
  useCallback,
} from 'react';

import type { Editor as CoreEditor } from '../../core';
import { EDITOR_INTERNALS } from '../../core/commit-pipeline';
import { setLastFocusedModelEditor } from '../../react';
import type { EditorRootProps } from './provider';

interface EditorDomRuntimeState {
  readonly anchors: Map<string, HTMLElement>;
  authored: EditorRootProps['authored'];
  composing: boolean;
  readonly containerRef: { current: HTMLDivElement | null };
  editableElement: HTMLElement | null;
  readonly editableRef: { current: HTMLDivElement | null };
  explicitScrollElement: HTMLElement | null;
  focused: boolean;
  readonly listeners: Set<() => void>;
  rootElement: HTMLElement | null;
  scrollElement: HTMLElement | null;
}

export const NOOP = () => {};

export const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null;

/** Uses useLayoutEffect in browser environments and falls back to useEffect on the server. */
export const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' ? useLayoutEffect : useEffect;

export const useStore = <T>(
  subscribe: (onStoreChange: () => void) => () => void,
  getSnapshot: () => T
): T => useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

export function useLatestRef<T>(value: T): RefObject<T> {
  const ref = useRef(value);
  useIsomorphicLayoutEffect(() => {
    ref.current = value;
  });
  return ref;
}

export function assignRef<T>(ref: Ref<T> | undefined, node: T | null): void {
  if (!ref) return;
  if (typeof ref === 'function') ref(node);
  else (ref as { current: T | null }).current = node;
}

export const UNITLESS_CSS = new Set(
  'fontWeight lineHeight opacity zIndex'.split(' ')
);

export const EDITOR_DOM_RUNTIME = new WeakMap<
  CoreEditor,
  EditorDomRuntimeState
>();

export function getOrCreateDomRuntime(
  editor: CoreEditor
): EditorDomRuntimeState {
  let state = EDITOR_DOM_RUNTIME.get(editor);
  if (!state) {
    state = {
      anchors: new Map(),
      authored: undefined,
      composing: false,
      containerRef: { current: null },
      editableElement: null,
      editableRef: { current: null },
      explicitScrollElement: null,
      focused: false,
      listeners: new Set(),
      rootElement: null,
      scrollElement: null,
    };
    EDITOR_DOM_RUNTIME.set(editor, state);
  }
  return state;
}

export function notifyDomRuntime(editor: CoreEditor): void {
  const state = EDITOR_DOM_RUNTIME.get(editor);
  if (!state) return;
  for (const listener of state.listeners) listener();
}

export function subscribeDomRuntime(
  editor: CoreEditor | null,
  listener: () => void
): () => void {
  if (!editor) return NOOP;
  const { listeners } = getOrCreateDomRuntime(editor);
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function unwrapModelEditor(editor: CoreEditor): CoreEditor {
  let cur = editor;
  for (let depth = 0; depth < 16; depth += 1) {
    const parent = EDITOR_INTERNALS.get(cur)?.parentEditor;
    if (!parent || parent === cur) break;
    cur = parent;
  }
  return cur;
}

export function getEditorOwnerDocument(
  editor: CoreEditor
): Document | undefined {
  const ownDoc = EDITOR_DOM_RUNTIME.get(editor)?.editableElement?.ownerDocument;
  if (ownDoc) return ownDoc;
  const apiDoc = (
    editor.api?.dom?.editable?.() as HTMLElement | null | undefined
  )?.ownerDocument;
  if (apiDoc) return apiDoc;
  const model = unwrapModelEditor(editor);
  return model !== editor
    ? EDITOR_DOM_RUNTIME.get(model)?.editableElement?.ownerDocument
    : undefined;
}

export function setLastFocusedEditor(editor: CoreEditor): void {
  setLastFocusedModelEditor(editor, getEditorOwnerDocument(editor));
}

export function findScrollContainer(
  el: HTMLElement | null
): HTMLElement | null {
  if (!el || typeof getComputedStyle !== 'function') return el;
  const isScroll = (v: string) => v === 'auto' || v === 'scroll';
  for (let cur = el.parentElement; cur; cur = cur.parentElement) {
    const s = getComputedStyle(cur);
    if (isScroll(s.overflowY) || isScroll(s.overflow)) return cur;
  }
  return el;
}

/** Predefined update policy presets such as preserving DOM selection across commits. */
export const ReactUpdatePolicy = Object.freeze({
  preserveSelection: Object.freeze({
    tags: Object.freeze(['react:preserve-selection'] as const),
  }),
});

export function isDomElementEditorFocused(dom: HTMLElement | null): boolean {
  if (!dom) return false;
  const active = dom.ownerDocument.activeElement;
  if (!active) return false;
  if (active === dom) return true;
  if (!dom.contains(active)) return false;
  const nearestCE = active.closest?.('[contenteditable]');
  if (
    nearestCE &&
    nearestCE !== dom &&
    nearestCE.getAttribute('contenteditable') === 'false'
  ) {
    return false;
  }
  return true;
}

export function useDomRuntimeValue<T>(
  editor: CoreEditor | null,
  pick: (ed: CoreEditor | null, rt: EditorDomRuntimeState | undefined) => T
): T {
  const subscribe = useCallback(
    (onStoreChange: () => void) => subscribeDomRuntime(editor, onStoreChange),
    [editor]
  );
  return useSyncExternalStore(
    subscribe,
    () => pick(editor, editor ? EDITOR_DOM_RUNTIME.get(editor) : undefined),
    () => pick(null, undefined)
  );
}

export function isEditorLike(value: unknown): value is CoreEditor {
  return (
    isObj(value) &&
    typeof value.plugin === 'function' &&
    typeof value.subscribe === 'function'
  );
}

export function subscribeOptionalEditor(
  editor: CoreEditor | null,
  listener: () => void
): () => void {
  return editor ? editor.subscribe(listener) : NOOP;
}
