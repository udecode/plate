import {
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';

import { type Editor as CoreEditor, getEditableElement } from '../core';
import { unwrapParentEditor } from '../core/commit-pipeline';
import { getOrInit, isObj } from '../core/plugin-utils';
import type { MountedEditorHandle } from '../dom';
import { hasScrollY } from '../dom/mount-scroll';
import { useContextOrControllerEditor } from './controller';
import type { EditorRootProps } from './editor-root';
import {
  assignRef,
  isInsideNonEditableDescendant,
  isNativeTextControlElement,
  notifySetSafe,
  setLastFocusedModelEditor,
  subscribeSet,
  syncAttr,
} from './plate-view-shared';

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

export { assignRef, isObj, unwrapParentEditor as unwrapModelEditor };

export const NOOP = () => {};
const RET_FALSE = () => false;

export const editorProviders =
  /*#__PURE__*/
  new WeakMap<
    object,
    import('react').ComponentType<import('./editor-root').EditorRootProps>
  >();
export const viewAttributeWrappers =
  /*#__PURE__*/
  new WeakMap<object, typeof import('./attributes').wrapViewAttributes>();
export const anchorTrackingHooks =
  /*#__PURE__*/
  new WeakMap<object, (view: CoreEditor) => void>();

export const getEditorBinding = <T>(
  map: WeakMap<object, T>,
  editor: CoreEditor | null | undefined
): T | undefined =>
  editor ? (map.get(editor) ?? map.get(unwrapParentEditor(editor))) : undefined;

export const isNativeTextControlTarget = (target: unknown): boolean => {
  const el =
    target instanceof HTMLElement
      ? target
      : isObj(target)
        ? (target as { closest?: (s: string) => HTMLElement | null }).closest?.(
            'input,textarea'
          )
        : null;
  return Boolean(el && isNativeTextControlElement(el));
};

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
  new Set(['fontWeight', 'lineHeight', 'opacity', 'zIndex']);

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

export const getOrCreateDomRuntime = (
  editor: CoreEditor
): EditorDomRuntimeState =>
  getOrInit(EDITOR_DOM_RUNTIME, editor, () => {
    let explicitEditableRef: HTMLDivElement | null | undefined;
    return {
      anchors: new Map(),
      composing: false,
      containerRef: { current: null },
      editableElement: null,
      editableRef: {
        get current() {
          return (
            explicitEditableRef ??
            (getEditableElement(editor) as HTMLDivElement | null) ??
            null
          );
        },
        set current(v: HTMLDivElement | null) {
          explicitEditableRef = v;
        },
      },
      explicitScrollElement: null,
      focused: false,
      listeners: new Set(),
      overlayOpen: false,
      rootElement: null,
      scrollElement: null,
    } as EditorDomRuntimeState;
  });

export function notifyDomRuntime(editor: CoreEditor): void {
  const state = EDITOR_DOM_RUNTIME.get(editor);
  if (state) notifySetSafe(state.listeners);
}

export const subscribeDomRuntime = (
  editor: CoreEditor | null,
  listener: () => void
): (() => void) =>
  editor
    ? subscribeSet(getOrCreateDomRuntime(editor).listeners, listener)
    : NOOP;

export function getEditorOwnerDocument(
  editor: CoreEditor
): Document | undefined {
  const docOf = (e: CoreEditor) =>
    EDITOR_DOM_RUNTIME.get(e)?.editableElement?.ownerDocument;
  return (
    docOf(editor) ??
    (getEditableElement(editor) as HTMLElement | null | undefined)
      ?.ownerDocument ??
    docOf(unwrapParentEditor(editor))
  );
}

export const setLastFocusedEditor = (editor: CoreEditor): void =>
  setLastFocusedModelEditor(editor, getEditorOwnerDocument(editor));

export function findScrollContainer(
  el: HTMLElement | null
): HTMLElement | null {
  if (!el || typeof getComputedStyle !== 'function') return el;
  for (let cur = el.parentElement; cur; cur = cur.parentElement) {
    if (hasScrollY(cur)) return cur;
  }
  return el;
}

/** Predefined update policy presets such as preserving DOM selection across commits. */
export const ReactUpdatePolicy =
  /*#__PURE__*/
  Object.freeze({
    preserveSelection:
      /*#__PURE__*/
      Object.freeze({
        tags:
          /*#__PURE__*/
          Object.freeze(['react:preserve-selection'] as const),
      }),
  });

export function isDomElementEditorFocused(dom: HTMLElement | null): boolean {
  const active = dom?.ownerDocument.activeElement;
  return Boolean(
    dom &&
    active &&
    (active === dom ||
      (dom.contains(active) && !isInsideNonEditableDescendant(dom, active)))
  );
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
  typeof value.update === 'function' &&
  typeof value.subscribe === 'function' &&
  'state' in value;

export const subscribeOptionalEditor = (
  editor: CoreEditor | null,
  listener: () => void
): (() => void) => (editor ? editor.subscribe(listener) : NOOP);

type OverlayRec = readonly [Set<() => void>, Set<symbol>];
const OVERLAY_RECS =
  /*#__PURE__*/
  new WeakMap<object, OverlayRec>();
const getOverlayRec = (editor: object) =>
  getOrInit(OVERLAY_RECS, editor, (): OverlayRec => [new Set(), new Set()]);

const syncOverlay = (editor: CoreEditor, [listeners, tokens]: OverlayRec) => {
  const open = tokens.size > 0;
  const rt = getOrCreateDomRuntime(editor);
  rt.overlayOpen = open;
  if (rt.editableElement) {
    syncAttr(
      rt.editableElement,
      'data-editor-overlay-open',
      open ? 'true' : null
    );
  }
  notifySetSafe(listeners);
};

/** Registers an open modal or popover overlay with the active editor while mounted. */
export function useEditorOverlay(open: boolean): void {
  const editor = useContextOrControllerEditor();
  const [token] = useState(() => Symbol('editor-overlay'));
  useIsomorphicLayoutEffect(() => {
    if (!editor || !open) return undefined;
    const rec = getOverlayRec(editor);
    const wasOpen = rec[1].size > 0;
    rec[1].add(token);
    if (!wasOpen) syncOverlay(editor, rec);
    return () => {
      const cur = OVERLAY_RECS.get(editor);
      if (cur?.[1].delete(token) && !cur[1].size) syncOverlay(editor, cur);
    };
  }, [editor, open, token]);
}

/** Subscribes to whether any overlay registered via useEditorOverlay is currently open. */
export function useEditorOverlayOpen(): boolean {
  const editor = useContextOrControllerEditor();
  const subscribe = useCallback(
    (fn: () => void) =>
      editor ? subscribeSet(getOverlayRec(editor)[0], fn) : NOOP,
    [editor]
  );
  const getSnapshot = useCallback(
    () => (editor ? (OVERLAY_RECS.get(editor)?.[1].size ?? 0) > 0 : false),
    [editor]
  );
  return useSyncExternalStore(subscribe, getSnapshot, RET_FALSE);
}
