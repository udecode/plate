import {
  type Ref,
  type RefObject,
  useCallback,
  useContext,
  useMemo,
  useRef,
} from 'react';

import type { Editor as CoreEditor } from '../../core';
import { getEditableElement, getEditorRootElement } from '../../core';
import { EDITOR_INTERNALS } from '../../core/commit-pipeline';
import {
  useOptionalEditor as useCoreOptionalEditor,
  usePlateEditableRef,
} from '../../react';
import {
  type EditorPresentationAreasSnapshot,
  getEditorPresentation,
  type useEditorPresentation,
} from '../../react/context';
import {
  EditorProviderContext,
  useCaretView,
  useContextOrControllerEditor,
} from './controller';
import {
  getOrCreateDomRuntime,
  isObj,
  notifyDomRuntime,
  useDomRuntimeValue,
  useIsomorphicLayoutEffect,
} from './dom-state';
import type { Editor } from './types';

/** Merges multiple React callback and object refs into a single stable ref callback. */
export function useComposedRef<T>(
  ...refs: Array<Ref<T> | undefined>
): (node: T | null) => (() => void) | void {
  const refsRef = useRef(refs);
  const prevRef = useRef(refs);
  const nodeRef = useRef<T | null>(null);
  const cleanups = useRef(new Map<Ref<T>, () => void>());

  const attach = (ref: Ref<T> | undefined, node: T) => {
    if (!ref) return;
    if (typeof ref === 'function') {
      const fn = ref(node);
      if (typeof fn === 'function') cleanups.current.set(ref, fn);
      else cleanups.current.delete(ref);
    } else (ref as { current: T | null }).current = node;
  };
  const detach = (ref: Ref<T> | undefined) => {
    if (!ref) return;
    const fn = cleanups.current.get(ref);
    if (fn) {
      cleanups.current.delete(ref);
      fn();
    } else if (typeof ref === 'function') ref(null);
    else (ref as { current: T | null }).current = null;
  };

  useIsomorphicLayoutEffect(() => {
    refsRef.current = refs;
    const prev = prevRef.current;
    prevRef.current = refs;
    const node = nodeRef.current;
    if (node === null) return;
    for (const r of prev) if (r && !refs.includes(r)) detach(r);
    for (const r of refs) if (r && !prev.includes(r)) attach(r, node);
  });

  return useCallback((node: T | null) => {
    const detachAll = () => {
      for (const r of [...prevRef.current]) detach(r);
      for (const fn of [...cleanups.current.values()]) fn();
      cleanups.current.clear();
    };
    if (node === null) {
      if (nodeRef.current !== null || cleanups.current.size) {
        nodeRef.current = null;
        detachAll();
      }
      return undefined;
    }
    if (nodeRef.current !== null) detachAll();
    nodeRef.current = node;
    prevRef.current = [...refsRef.current];
    for (const r of prevRef.current) attach(r, node);
    return () => {
      if (nodeRef.current === node || cleanups.current.size) {
        nodeRef.current = null;
        detachAll();
      }
    };
  }, []);
}

/** Returns the React ref pointing to the active editor's contenteditable DOM element. */
export function useEditableRef(): RefObject<HTMLDivElement | null> {
  const providerCtx = useContext(EditorProviderContext);
  const plateRef = usePlateEditableRef();
  const base = useCoreOptionalEditor();
  const editor = useCaretView();
  const isNested = Boolean(editor && editor !== base && base && !providerCtx);
  const nestedRef = useMemo(
    () => ({
      current:
        isNested && editor
          ? (getEditableElement(editor) as HTMLDivElement | null)
          : null,
    }),
    [editor, isNested]
  );
  if (isNested) return nestedRef;
  if (providerCtx !== null) return providerCtx.editableRef ?? nestedRef;
  return (
    plateRef ?? (editor ? getOrCreateDomRuntime(editor).editableRef : nestedRef)
  );
}

/** Returns the React ref pointing to the active editor's container DOM element. */
export function useEditorContainerRef(): RefObject<HTMLDivElement | null> {
  const providerCtx = useContext(EditorProviderContext);
  const editor = useContextOrControllerEditor();
  const fallback = useRef<HTMLDivElement | null>(null);
  return providerCtx !== null
    ? (providerCtx.containerRef ?? fallback)
    : editor
      ? getOrCreateDomRuntime(editor).containerRef
      : fallback;
}

export const resolveOptionalTargetEditor = (
  explicit: unknown,
  ctxEditor: CoreEditor | null
): CoreEditor | null =>
  isObj(explicit) && 'read' in explicit && 'subscribe' in explicit
    ? (explicit as unknown as CoreEditor)
    : ctxEditor;

const useDomElement = (
  explicit: unknown,
  prop: 'editableElement' | 'rootElement' | 'scrollElement',
  fallback?: (ed: CoreEditor) => unknown
): HTMLElement | null =>
  useDomRuntimeValue(
    resolveOptionalTargetEditor(explicit, useContextOrControllerEditor()),
    (ed, rt) =>
      ed ? ((rt?.[prop] ?? fallback?.(ed) ?? null) as HTMLElement | null) : null
  );

/** Subscribes to the mounted contenteditable HTMLElement for an editor. */
export const useEditorEditableElement = (explicitEditor?: unknown) =>
  useDomElement(explicitEditor, 'editableElement', getEditableElement);

/** Subscribes to the mounted root wrapper HTMLElement for an editor. */
export const useEditorRootElement = (explicitEditor?: unknown) =>
  useDomElement(explicitEditor, 'rootElement', getEditorRootElement);

/** Subscribes to the scroll container HTMLElement associated with an editor. */
export const useEditorScrollElement = (explicitEditor?: unknown) =>
  useDomElement(explicitEditor, 'scrollElement');

/** Combined callback ref and RefObject registering an editor's scroll container. */
export type EditorScrollElementRef = ((element: HTMLElement | null) => void) &
  RefObject<any>;

/** Creates a ref registering a DOM element as the active editor's scroll container. */
export function useEditorScrollElementRef(
  explicitEditor?: Editor | null,
  options?: { readonly fallback?: boolean }
): EditorScrollElementRef {
  const target = resolveOptionalTargetEditor(
    explicitEditor,
    useContextOrControllerEditor()
  );
  const fallback = options?.fallback === true;
  return useMemo(() => {
    const state = { cur: null as HTMLElement | null };
    const cb = ((el: HTMLElement | null) => {
      const prev = state.cur;
      state.cur = el;
      (cb as { current: HTMLElement | null }).current = el;
      if (!target) return;
      const rt = getOrCreateDomRuntime(target);
      let changed = false;
      for (const k of ['scrollElement', 'explicitScrollElement'] as const) {
        if (el) {
          if ((!fallback || !rt[k]) && rt[k] !== el) {
            rt[k] = el;
            changed = true;
          }
        } else if (prev && rt[k] === prev) {
          rt[k] = null;
          changed = true;
        }
      }
      if (changed) notifyDomRuntime(target);
    }) as EditorScrollElementRef;
    (cb as { current: HTMLElement | null }).current = null;
    return cb;
  }, [fallback, target]);
}

export const EMPTY_ROOT_AREAS_SNAPSHOT: EditorPresentationAreasSnapshot =
  /*#__PURE__*/
  Object.freeze({
    isPrimaryForRoot: true,
    standaloneRoots: Object.freeze([]),
  });

export const sameRootAreasSnapshot = (
  a: EditorPresentationAreasSnapshot,
  b: EditorPresentationAreasSnapshot
): boolean =>
  a.isPrimaryForRoot === b.isPrimaryForRoot &&
  a.standaloneRoots.length === b.standaloneRoots.length &&
  a.standaloneRoots.every((r, i) => r === b.standaloneRoots[i]);

export function resolvePresentationForEditor(
  editor: CoreEditor | null | undefined,
  fallbackStore: ReturnType<typeof useEditorPresentation>
) {
  const seen = new Set<CoreEditor>();
  for (
    let cur = editor;
    cur && !seen.has(cur);
    cur = EDITOR_INTERNALS.get(cur)?.parentEditor ?? null
  ) {
    seen.add(cur);
    const store = getEditorPresentation(cur);
    if (store) return store;
  }
  return fallbackStore;
}
