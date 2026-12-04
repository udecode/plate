import { useCallback, useMemo, useRef, useSyncExternalStore } from 'react';

import type { EditorRuntimeCarrier } from '../../core/editor-runtime';
import {
  type AnchorGeometry,
  type AnchorGeometryOptions,
  createAnchorGeometryOwner,
  type NodeAnchorTarget,
  reconcileAnchorGeometryOwner,
  registerNamedAnchor,
} from '../anchor-geometry';
import { useIsomorphicLayoutEffect } from './use-isomorphic-layout-effect';
import { useOptionalEditor } from './use-plite-runtime';

const NOOP_SUBSCRIBE = () => () => {};
const RETURN_NULL = () => null;

/** Options accepted by React anchor geometry hooks. */
export type UseAnchorGeometryOptions = AnchorGeometryOptions &
  Readonly<{
    editor?: EditorRuntimeCarrier;
  }>;

/**
 * Subscribe a React component to layout-stable and scale-normalized bounding
 * box geometry for an editor node, path anchor, DOM element, or named
 * toolbar/chrome target. Inline target and option objects reconcile in place
 * without recreating observers or flickering `null`.
 */
export function useAnchorGeometry(
  target: NodeAnchorTarget | null,
  options?: UseAnchorGeometryOptions
): AnchorGeometry | null {
  const contextEditor = useOptionalEditor();
  const resolvedEditor = options?.editor ?? contextEditor;
  const containerRef = options?.containerRef;
  const editableRef = options?.editableRef;
  const epsilon = options?.epsilon;

  const owner = useMemo(
    () =>
      resolvedEditor
        ? createAnchorGeometryOwner(resolvedEditor, null, {
            containerRef,
            editableRef,
          })
        : null,
    [containerRef, editableRef, resolvedEditor]
  );

  useIsomorphicLayoutEffect(() => {
    if (!owner) return;

    reconcileAnchorGeometryOwner(owner, target, epsilon);
  }, [epsilon, owner, target]);

  useIsomorphicLayoutEffect(() => owner?.activate(), [owner]);

  return useSyncExternalStore(
    owner ? owner.subscribe : NOOP_SUBSCRIBE,
    owner ? owner.getSnapshot : RETURN_NULL,
    RETURN_NULL
  );
}

/**
 * Subscribe imperatively to layout-stable anchor geometry without triggering
 * React re-renders. Returns a stable `measureNow()` callback for synchronous
 * reads inside 60-fps timeline frame handlers.
 */
export function useAnchorGeometryFrame(
  target: NodeAnchorTarget | null,
  onGeometry: (geometry: AnchorGeometry | null) => void,
  options?: UseAnchorGeometryOptions
): () => AnchorGeometry | null {
  const contextEditor = useOptionalEditor();
  const resolvedEditor = options?.editor ?? contextEditor;
  const containerRef = options?.containerRef;
  const editableRef = options?.editableRef;
  const epsilon = options?.epsilon;

  const callbackRef = useRef(onGeometry);

  useIsomorphicLayoutEffect(() => {
    callbackRef.current = onGeometry;
  }, [onGeometry]);

  const owner = useMemo(
    () =>
      resolvedEditor
        ? createAnchorGeometryOwner(resolvedEditor, null, {
            containerRef,
            editableRef,
          })
        : null,
    [containerRef, editableRef, resolvedEditor]
  );

  const ownerRef = useRef(owner);

  useIsomorphicLayoutEffect(() => {
    ownerRef.current = owner;
  }, [owner]);

  useIsomorphicLayoutEffect(() => {
    if (!owner) return;

    reconcileAnchorGeometryOwner(owner, target, epsilon);
  }, [epsilon, owner, target]);

  useIsomorphicLayoutEffect(() => {
    if (!owner) {
      callbackRef.current(null);
      return undefined;
    }

    const unsubscribe = owner.subscribe((geometry) => {
      callbackRef.current(geometry);
    });
    const release = owner.activate();

    callbackRef.current(owner.getSnapshot());

    return () => {
      unsubscribe();
      release();
    };
  }, [owner]);

  return useCallback(() => ownerRef.current?.measureNow() ?? null, []);
}

/**
 * Return a ref callback that registers a toolbar button or chrome element under
 * a named anchor id scoped to the active (or given) editor.
 */
export function useRegisterAnchor(
  id: string,
  editor?: EditorRuntimeCarrier
): (element: HTMLElement | null) => void {
  const contextEditor = useOptionalEditor();
  const resolvedEditor = editor ?? contextEditor;
  const cleanupRef = useRef<(() => void) | null>(null);

  useIsomorphicLayoutEffect(
    () => () => {
      cleanupRef.current?.();
      cleanupRef.current = null;
    },
    [id, resolvedEditor]
  );

  return useCallback(
    (element: HTMLElement | null) => {
      cleanupRef.current?.();
      cleanupRef.current = null;
      if (!resolvedEditor || !element) return;
      cleanupRef.current = registerNamedAnchor(resolvedEditor, id, element);
    },
    [id, resolvedEditor]
  );
}
