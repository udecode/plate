import { useCallback, useMemo, useRef, useSyncExternalStore } from 'react';

import {
  createLineBoxAnchorsOwner,
  type LineBoxAnchors,
  type LineBoxAnchorTarget,
  reconcileLineBoxAnchorsOwner,
} from '../line-box-anchors';
import type { UseAnchorGeometryOptions } from './use-anchor-geometry';
import { useIsomorphicLayoutEffect } from './use-isomorphic-layout-effect';
import { useOptionalEditor } from './use-plite-runtime';

const NOOP_SUBSCRIBE = () => () => {};
const RETURN_NULL = () => null;

/**
 * Subscribe a React component to batched single-frame (`requestMeasure`) visual
 * line-box geometry for an AST block target.
 */
export function useLineBoxAnchors(
  target: LineBoxAnchorTarget | null,
  options?: UseAnchorGeometryOptions
): LineBoxAnchors | null {
  const contextEditor = useOptionalEditor();
  const resolvedEditor = options?.editor ?? contextEditor;
  const containerRef = options?.containerRef;
  const editableRef = options?.editableRef;
  const epsilon = options?.epsilon;

  const owner = useMemo(
    () =>
      resolvedEditor
        ? createLineBoxAnchorsOwner(resolvedEditor, null, {
            containerRef,
            editableRef,
          })
        : null,
    [containerRef, editableRef, resolvedEditor]
  );

  useIsomorphicLayoutEffect(() => {
    if (!owner) return;

    reconcileLineBoxAnchorsOwner(owner, target, epsilon);
  }, [epsilon, owner, target]);

  useIsomorphicLayoutEffect(() => owner?.activate(), [owner]);

  return useSyncExternalStore(
    owner ? owner.subscribe : NOOP_SUBSCRIBE,
    owner ? owner.getSnapshot : RETURN_NULL,
    RETURN_NULL
  );
}

/**
 * Subscribe imperatively to batched single-frame `LineBoxAnchors` without
 * triggering React re-renders. Returns a stable `measureNow()` callback.
 */
export function useLineBoxAnchorsFrame(
  target: LineBoxAnchorTarget | null,
  onLines: (snapshot: LineBoxAnchors | null) => void,
  options?: UseAnchorGeometryOptions
): () => LineBoxAnchors | null {
  const contextEditor = useOptionalEditor();
  const resolvedEditor = options?.editor ?? contextEditor;
  const containerRef = options?.containerRef;
  const editableRef = options?.editableRef;
  const epsilon = options?.epsilon;

  const callbackRef = useRef(onLines);

  useIsomorphicLayoutEffect(() => {
    callbackRef.current = onLines;
  }, [onLines]);

  const owner = useMemo(
    () =>
      resolvedEditor
        ? createLineBoxAnchorsOwner(resolvedEditor, null, {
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

    reconcileLineBoxAnchorsOwner(owner, target, epsilon);
  }, [epsilon, owner, target]);

  useIsomorphicLayoutEffect(() => {
    if (!owner) {
      callbackRef.current(null);
      return undefined;
    }

    const unsubscribe = owner.subscribe((snapshot) => {
      callbackRef.current(snapshot);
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
