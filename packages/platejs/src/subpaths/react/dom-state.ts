import {
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';

import type { CompiledKit, Editor as CoreEditor } from '../../core';
import { getEditableElement } from '../../core';
import { unwrapParentEditor } from '../../core/commit-pipeline';
import { isObj } from '../../core/plugin-utils';
import type { MountedEditorHandle } from '../../dom';
import { setLastFocusedModelEditor } from '../../react';
import { assignRef, subscribeSet } from '../../react/plate-view-shared';
import { useContextOrControllerEditor } from './controller';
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

export { assignRef, isObj, unwrapParentEditor as unwrapModelEditor };

export const NOOP = () => {};
const RET_FALSE = () => false;

export const CONTENT_RUNTIME = Symbol('react.content');
export const configuredRuntimes =
  /*#__PURE__*/
  new WeakMap<object, ContentRuntime>();
export const editorProviders =
  /*#__PURE__*/
  new WeakMap<object, typeof import('./provider').ScopedEditorRoot>();

export interface ContentRuntime {
  readonly registry?: import('../../react').PlateViewStage;
  readonly Root?: typeof import('./provider').ScopedEditorRoot;
  readonly wrapAttributes?: typeof import('./attributes').wrapViewAttributes;
}

let defaultRegistryFactory:
  | (() => import('../../react').PlateViewStage)
  | undefined;
export function registerDefaultRegistry(
  factory: () => import('../../react').PlateViewStage
): void {
  defaultRegistryFactory ??= factory;
}

/** Collects optional React rendering capabilities attached by configured plugins. */
export function findContentRuntime(
  kit?: CompiledKit
): ContentRuntime | undefined {
  let registry: ContentRuntime['registry'];
  let Root: ContentRuntime['Root'];
  let wrapAttributes: ContentRuntime['wrapAttributes'];
  for (const { source } of kit?.pluginsOrdered ?? []) {
    if (!source) continue;
    const rt =
      CONTENT_RUNTIME in source
        ? (source[CONTENT_RUNTIME] as ContentRuntime)
        : configuredRuntimes.get(source);
    if (!rt) continue;
    registry ??= rt.registry;
    Root ??= rt.Root;
    wrapAttributes ??= rt.wrapAttributes;
    if (registry && Root && wrapAttributes) break;
  }
  if (
    !registry &&
    defaultRegistryFactory &&
    kit &&
    (kit.components?.size ||
      kit.slots?.has('wrapNode') ||
      kit.slots?.has('wrapNodeChildren') ||
      kit.injects?.length)
  ) {
    registry = defaultRegistryFactory();
  }
  return registry || Root || wrapAttributes
    ? { registry, Root, wrapAttributes }
    : undefined;
}

const TEXT_INPUT_RE = /^(email|number|password|search|tel|text|url)$/;
const isTextControl = (node: unknown): boolean => {
  if (!isObj(node)) return false;
  const tag = (node as { tagName?: string }).tagName?.toUpperCase();
  if (tag === 'TEXTAREA') return true;
  if (tag !== 'INPUT') return false;
  const raw = (node as { type?: unknown }).type;
  return TEXT_INPUT_RE.test(
    typeof raw === 'string' && raw ? raw.toLowerCase() : 'text'
  );
};

export const isNativeTextControlTarget = (target: unknown): boolean =>
  isTextControl(target) ||
  isTextControl(
    isObj(target)
      ? (target as { closest?: (s: string) => unknown }).closest?.(
          'input, textarea'
        )
      : null
  );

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

export function getEditorOwnerDocument(
  editor: CoreEditor
): Document | undefined {
  const own =
    EDITOR_DOM_RUNTIME.get(editor)?.editableElement?.ownerDocument ??
    (getEditableElement(editor) as HTMLElement | null | undefined)
      ?.ownerDocument;
  if (own) return own;
  const model = unwrapParentEditor(editor);
  return model !== editor
    ? EDITOR_DOM_RUNTIME.get(model)?.editableElement?.ownerDocument
    : undefined;
}

export const setLastFocusedEditor = (editor: CoreEditor): void =>
  setLastFocusedModelEditor(editor, getEditorOwnerDocument(editor));

const SCROLL_RE = /^(auto|scroll)$/;
export function findScrollContainer(
  el: HTMLElement | null
): HTMLElement | null {
  if (!el || typeof getComputedStyle !== 'function') return el;
  for (let cur = el.parentElement; cur; cur = cur.parentElement) {
    const s = getComputedStyle(cur);
    if (SCROLL_RE.test(s.overflowY) || SCROLL_RE.test(s.overflow)) return cur;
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

type OverlayRec = readonly [Set<() => void>, Set<symbol>];
const OVERLAY_RECS =
  /*#__PURE__*/
  new WeakMap<object, OverlayRec>();
const getOverlayRec = (editor: object) => {
  let rec = OVERLAY_RECS.get(editor);
  if (!rec) OVERLAY_RECS.set(editor, (rec = [new Set(), new Set()]));
  return rec;
};

const syncOverlay = (editor: CoreEditor, [listeners, tokens]: OverlayRec) => {
  const open = tokens.size > 0;
  const rt = getOrCreateDomRuntime(editor);
  rt.overlayOpen = open;
  const el = rt.editableElement;
  if (el) {
    if (open) el.setAttribute('data-editor-overlay-open', 'true');
    else el.removeAttribute('data-editor-overlay-open');
  }
  for (const fn of listeners) fn();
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
