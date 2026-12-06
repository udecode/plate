import { useCallback, useMemo, useRef, useSyncExternalStore } from 'react';

import {
  createRangeAnchorGeometryOwner,
  type RangeAnchorGeometry,
  type RangeAnchorTarget,
  reconcileRangeAnchorGeometryOwner,
} from '../range-anchor-geometry';
import type { UseAnchorGeometryOptions } from './use-anchor-geometry';
import { useIsomorphicLayoutEffect } from './use-isomorphic-layout-effect';
import { useOptionalEditor } from './use-plite-runtime';

const NOOP_SUBSCRIBE = () => () => {};
const RETURN_NULL = () => null;

/**
 * Subscribe a React component to batched single-frame (`requestMeasure`)
 * scale-normalized geometry for a `Range`, live `Anchor<Range>`, or
 * serializable `TextQuoteAnchor`.
 */
export function useRangeAnchorGeometry(
  target: RangeAnchorTarget | null,
  options?: UseAnchorGeometryOptions
): RangeAnchorGeometry | null {
  const contextEditor = useOptionalEditor();
  const resolvedEditor = options?.editor ?? contextEditor;
  const containerRef = options?.containerRef;
  const editableRef = options?.editableRef;
  const epsilon = options?.epsilon;

  const owner = useMemo(
    () =>
      resolvedEditor
        ? createRangeAnchorGeometryOwner(resolvedEditor, null, {
            containerRef,
            editableRef,
          })
        : null,
    [containerRef, editableRef, resolvedEditor]
  );

  useIsomorphicLayoutEffect(() => {
    if (!owner) return;

    reconcileRangeAnchorGeometryOwner(owner, target, epsilon);
  }, [epsilon, owner, target]);

  useIsomorphicLayoutEffect(() => owner?.activate(), [owner]);

  return useSyncExternalStore(
    owner ? owner.subscribe : NOOP_SUBSCRIBE,
    owner ? owner.getSnapshot : RETURN_NULL,
    RETURN_NULL
  );
}

/**
 * Subscribe imperatively to batched single-frame `RangeAnchorGeometry` without
 * triggering React re-renders. Returns a stable `measureNow()` callback.
 */
export function useRangeAnchorGeometryFrame(
  target: RangeAnchorTarget | null,
  onGeometry: (geometry: RangeAnchorGeometry | null) => void,
  options?: UseAnchorGeometryOptions
): () => RangeAnchorGeometry | null {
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
        ? createRangeAnchorGeometryOwner(resolvedEditor, null, {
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

    reconcileRangeAnchorGeometryOwner(owner, target, epsilon);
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
