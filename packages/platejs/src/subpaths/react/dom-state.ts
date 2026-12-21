import {
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useSyncExternalStore,
} from 'react';

import type { Editor as CoreEditor } from '../../core';
import { EDITOR_INTERNALS } from '../../core/commit-pipeline';
import { isObj } from '../../core/plugin-utils';
import type { MountedEditorHandle } from '../../dom';
import { setLastFocusedModelEditor } from '../../react';
import { assignRef, subscribeSet } from '../../react/plate-view-shared';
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
  overlayOpen: boolean;
  rootElement: HTMLElement | null;
  scrollElement: HTMLElement | null;
}

export { assignRef, isObj };

export const NOOP = () => {};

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

export const UNITLESS_CSS =
  /*#__PURE__*/
  new Set('fontWeight lineHeight opacity zIndex'.split(' '));

export const EDITOR_DOM_RUNTIME =
  /*#__PURE__*/
  new WeakMap<CoreEditor, EditorDomRuntimeState>();

export const NAV_MOUNTS =
  /*#__PURE__*/
  new WeakMap<
    HTMLElement,
    { editor: CoreEditor; handle: MountedEditorHandle }
  >();

export const NAV_CLEANUP_BY_ROOT =
  /*#__PURE__*/
  new WeakMap<HTMLElement, () => void>();

export function getOrCreateDomRuntime(
  editor: CoreEditor
): EditorDomRuntimeState {
  let state = EDITOR_DOM_RUNTIME.get(editor);
  if (!state) {
    EDITOR_DOM_RUNTIME.set(
      editor,
      (state = {
        anchors: new Map(),
        authored: undefined,
        composing: false,
        containerRef: { current: null },
        editableElement: null,
        editableRef: { current: null },
        explicitScrollElement: null,
        focused: false,
        listeners: new Set(),
        overlayOpen: false,
        rootElement: null,
        scrollElement: null,
      })
    );
  }
  return state;
}

export function notifyDomRuntime(editor: CoreEditor): void {
  const state = EDITOR_DOM_RUNTIME.get(editor);
  if (state) for (const fn of state.listeners) fn();
}

export const subscribeDomRuntime = (
  editor: CoreEditor | null,
  listener: () => void
): (() => void) =>
  editor
    ? subscribeSet(getOrCreateDomRuntime(editor).listeners, listener)
    : NOOP;

export function unwrapModelEditor(editor: CoreEditor): CoreEditor {
  let cur = editor;
  for (let i = 0; i < 16; i += 1) {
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
  for (let cur = el.parentElement; cur; cur = cur.parentElement) {
    const s = getComputedStyle(cur);
    if (
      /^(auto|scroll)$/.test(s.overflowY) ||
      /^(auto|scroll)$/.test(s.overflow)
    ) {
      return cur;
    }
  }
  return el;
}

/** Predefined update policy presets such as preserving DOM selection across commits. */
export const ReactUpdatePolicy =
  /*#__PURE__*/
  Object.freeze({
    preserveSelection: Object.freeze({
      tags: Object.freeze(['react:preserve-selection'] as const),
    }),
  });

export function isDomElementEditorFocused(dom: HTMLElement | null): boolean {
  const active = dom?.ownerDocument.activeElement;
  if (!dom || !active || (active !== dom && !dom.contains(active))) {
    return false;
  }
  const ce = active === dom ? null : active.closest?.('[contenteditable]');
  return !ce || ce === dom || ce.getAttribute('contenteditable') !== 'false';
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

export const isEditorLike = (value: unknown): value is CoreEditor =>
  isObj(value) &&
  typeof value.plugin === 'function' &&
  typeof value.subscribe === 'function';

export const subscribeOptionalEditor = (
  editor: CoreEditor | null,
  listener: () => void
): (() => void) => (editor ? editor.subscribe(listener) : NOOP);
