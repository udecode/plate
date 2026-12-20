import {
  type Ref,
  useRef,
  useCallback,
  type RefObject,
  useContext,
  useMemo,
} from 'react';

import type { Editor as CoreEditor } from '../../core';
import { EDITOR_INTERNALS } from '../../core/commit-pipeline';
import {
  usePlateEditableRef,
  useOptionalEditor as useCoreOptionalEditor,
} from '../../react';
import {
  type EditorPresentationAreasSnapshot,
  type useEditorPresentation,
  getEditorPresentation,
} from '../../react/context';
import {
  EditorProviderContext,
  useCaretView,
  useContextOrControllerEditor,
} from './controller';
import {
  useIsomorphicLayoutEffect,
  getOrCreateDomRuntime,
  isObj,
  useDomRuntimeValue,
  notifyDomRuntime,
} from './dom-state';
import type { Editor } from './types';

/** Merges multiple React callback and object refs into a single stable ref callback. */
export function useComposedRef<T>(
  ...refs: Array<Ref<T> | undefined>
): (node: T | null) => (() => void) | void {
  const refsRef = useRef(refs);
  const prevRefsRef = useRef<Array<Ref<T> | undefined>>(refs);
  const nodeRef = useRef<T | null>(null);
  const cleanupsRef = useRef<Map<Ref<T>, () => void>>(new Map());

  const attachRef = (ref: Ref<T> | undefined, node: T): void => {
    if (!ref) return;
    if (typeof ref === 'function') {
      const cleanup = ref(node);
      if (typeof cleanup === 'function') {
        cleanupsRef.current.set(ref, cleanup);
      } else {
        cleanupsRef.current.delete(ref);
      }
    } else {
      (ref as { current: T | null }).current = node;
    }
  };

  const detachRef = (ref: Ref<T> | undefined): void => {
    if (!ref) return;
    const cleanup = cleanupsRef.current.get(ref);
    if (cleanup) {
      cleanupsRef.current.delete(ref);
      cleanup();
      return;
    }
    if (typeof ref === 'function') {
      ref(null);
    } else {
      (ref as { current: T | null }).current = null;
    }
  };

  useIsomorphicLayoutEffect(() => {
    refsRef.current = refs;
    const prev = prevRefsRef.current;
    prevRefsRef.current = refs;
    const node = nodeRef.current;
    if (node === null) return;
    for (const oldRef of prev) {
      if (oldRef && !refs.includes(oldRef)) {
        detachRef(oldRef);
      }
    }
    for (const newRef of refs) {
      if (newRef && !prev.includes(newRef)) {
        attachRef(newRef, node);
      }
    }
  });

  return useCallback((node: T | null) => {
    if (node === null) {
      if (nodeRef.current === null && cleanupsRef.current.size === 0) {
        return undefined;
      }
      nodeRef.current = null;
      const active = [...prevRefsRef.current];
      for (const ref of active) detachRef(ref);
      for (const cleanup of [...cleanupsRef.current.values()]) cleanup();
      cleanupsRef.current.clear();
      return undefined;
    }
    if (nodeRef.current !== null) {
      const active = [...prevRefsRef.current];
      for (const ref of active) detachRef(ref);
      for (const cleanup of [...cleanupsRef.current.values()]) cleanup();
      cleanupsRef.current.clear();
    }
    nodeRef.current = node;
    const currentRefs = [...refsRef.current];
    prevRefsRef.current = currentRefs;
    for (const ref of currentRefs) attachRef(ref, node);
    return () => {
      if (nodeRef.current !== node && cleanupsRef.current.size === 0) return;
      nodeRef.current = null;
      const active = [...prevRefsRef.current];
      for (const ref of active) detachRef(ref);
      for (const cleanup of [...cleanupsRef.current.values()]) cleanup();
      cleanupsRef.current.clear();
    };
  }, []);
}

/** Returns the React ref pointing to the active editor's contenteditable DOM element. */
export function useEditableRef(): RefObject<HTMLDivElement | null> {
  const providerCtx = useContext(EditorProviderContext);
  const plateEditableRef = usePlateEditableRef();
  const base = useCoreOptionalEditor();
  const editor = useCaretView();
  const nestedRef = useMemo(
    () => ({
      current:
        editor && editor !== base && base && !providerCtx
          ? (editor.api.dom.editable() as HTMLDivElement | null)
          : null,
    }),
    [editor, base, providerCtx]
  );
  if (editor && editor !== base && !providerCtx && base) return nestedRef;
  if (providerCtx !== null) {
    return providerCtx.editableRef ?? nestedRef;
  }
  if (plateEditableRef) return plateEditableRef;
  return editor ? getOrCreateDomRuntime(editor).editableRef : nestedRef;
}

/** Returns the React ref pointing to the active editor's container DOM element. */
export function useEditorContainerRef(): RefObject<HTMLDivElement | null> {
  const providerCtx = useContext(EditorProviderContext);
  const editor = useContextOrControllerEditor();
  const fallbackRef = useRef<HTMLDivElement | null>(null);
  if (providerCtx !== null) {
    return providerCtx.containerRef ?? fallbackRef;
  }
  return editor ? getOrCreateDomRuntime(editor).containerRef : fallbackRef;
}

export function resolveOptionalTargetEditor(
  explicit: unknown,
  ctxEditor: CoreEditor | null
): CoreEditor | null {
  return isObj(explicit) && 'read' in explicit && 'subscribe' in explicit
    ? (explicit as unknown as CoreEditor)
    : ctxEditor;
}

const useDomElement = (
  explicitEditor: unknown,
  prop: 'editableElement' | 'rootElement' | 'scrollElement',
  apiMethod?: 'editable' | 'root'
): HTMLElement | null =>
  useDomRuntimeValue(
    resolveOptionalTargetEditor(explicitEditor, useContextOrControllerEditor()),
    (ed, rt) =>
      ed
        ? (rt?.[prop] ??
          (apiMethod ? ed.api?.dom?.[apiMethod]?.() : null) ??
          null)
        : null
  );

/** Subscribes to the mounted contenteditable HTMLElement for an editor. */
export function useEditorEditableElement(
  explicitEditor?: unknown
): HTMLElement | null {
  return useDomElement(explicitEditor, 'editableElement', 'editable');
}

/** Subscribes to the mounted root wrapper HTMLElement for an editor. */
export function useEditorRootElement(
  explicitEditor?: unknown
): HTMLElement | null {
  return useDomElement(explicitEditor, 'rootElement', 'root');
}

/** Subscribes to the scroll container HTMLElement associated with an editor. */
export function useEditorScrollElement(
  explicitEditor?: unknown
): HTMLElement | null {
  return useDomElement(explicitEditor, 'scrollElement');
}

/** Combined callback ref and RefObject registering an editor's scroll container. */
export type EditorScrollElementRef = ((element: HTMLElement | null) => void) &
  RefObject<any>;

function createEditorScrollElementRef(
  target: CoreEditor | null,
  fallback: boolean
): EditorScrollElementRef {
  let currentElement: HTMLElement | null = null;
  const callback = ((element: HTMLElement | null) => {
    const prev = currentElement;
    currentElement = element;
    (callback as { current: HTMLElement | null }).current = element;
    if (!target) return;
    const runtime = getOrCreateDomRuntime(target);
    if (element) {
      let changed = false;
      if (
        (!fallback || !runtime.scrollElement) &&
        runtime.scrollElement !== element
      ) {
        runtime.scrollElement = element;
        changed = true;
      }
      if (
        (!fallback || !runtime.explicitScrollElement) &&
        runtime.explicitScrollElement !== element
      ) {
        runtime.explicitScrollElement = element;
        changed = true;
      }
      if (changed) notifyDomRuntime(target);
    } else if (prev) {
      let changed = false;
      if (runtime.scrollElement === prev) {
        runtime.scrollElement = null;
        changed = true;
      }
      if (runtime.explicitScrollElement === prev) {
        runtime.explicitScrollElement = null;
        changed = true;
      }
      if (changed) notifyDomRuntime(target);
    }
  }) as EditorScrollElementRef;
  (callback as { current: HTMLElement | null }).current = null;
  return callback;
}

/** Creates a ref registering a DOM element as the active editor's scroll container. */
export function useEditorScrollElementRef(
  explicitEditor?: Editor | null,
  options?: { readonly fallback?: boolean }
): EditorScrollElementRef {
  const ctxEditor = useContextOrControllerEditor();
  const target = resolveOptionalTargetEditor(explicitEditor, ctxEditor);
  const fallback = options?.fallback === true;

  return useMemo(
    () => createEditorScrollElementRef(target, fallback),
    [fallback, target]
  );
}

export const EMPTY_ROOT_AREAS_SNAPSHOT: EditorPresentationAreasSnapshot =
  Object.freeze({
    isPrimaryForRoot: true,
    standaloneRoots: Object.freeze([]),
  });

export function sameRootAreasSnapshot(
  left: EditorPresentationAreasSnapshot,
  right: EditorPresentationAreasSnapshot
): boolean {
  return (
    left.isPrimaryForRoot === right.isPrimaryForRoot &&
    left.standaloneRoots.length === right.standaloneRoots.length &&
    left.standaloneRoots.every(
      (root, idx) => root === right.standaloneRoots[idx]
    )
  );
}

export function resolvePresentationForEditor(
  editor: CoreEditor | null | undefined,
  fallbackStore: ReturnType<typeof useEditorPresentation>
) {
  let cursor: CoreEditor | null | undefined = editor;
  const visited = new Set<CoreEditor>();
  while (cursor && !visited.has(cursor)) {
    visited.add(cursor);
    const store = getEditorPresentation(cursor);
    if (store) return store;
    cursor = EDITOR_INTERNALS.get(cursor)?.parentEditor ?? null;
  }
  return fallbackStore;
}
