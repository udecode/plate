import { use, useCallback, useRef, useSyncExternalStore } from 'react';

import {
  type Editor,
  type LaneSnapshot,
  speculativeLanes,
  subscribeSpeculativeLanes,
} from '../../core';
import { ScopeContext } from '../context';

const EMPTY_LANES: ReadonlyArray<LaneSnapshot<unknown, unknown>> =
  Object.freeze([]);
const NOOP_UNSUB = () => {};

/** Subscribes to the active snapshot of a speculative editing lane by id. */
export function useSpeculativeLane(
  laneId: string,
  editor?: Editor
): LaneSnapshot<unknown, unknown> | null {
  const target = editor ?? use(ScopeContext)?.editor ?? null;
  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      if (!target) return NOOP_UNSUB;
      const stopEditor = target.subscribe(onStoreChange);
      const stopLanes = subscribeSpeculativeLanes(target, onStoreChange);
      return () => {
        stopLanes();
        stopEditor();
      };
    },
    [target]
  );
  const getSnapshot = useCallback(
    () =>
      target
        ? (speculativeLanes(target).find((lane) => lane.id === laneId) ?? null)
        : null,
    [laneId, target]
  );
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/** Subscribes to all active speculative editing lane snapshots on an editor. */
export function useSpeculativeLanes(
  editor?: Editor
): ReadonlyArray<LaneSnapshot<unknown, unknown>> {
  const target = editor ?? use(ScopeContext)?.editor ?? null;
  const cacheRef =
    useRef<ReadonlyArray<LaneSnapshot<unknown, unknown>>>(EMPTY_LANES);
  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      if (!target) return NOOP_UNSUB;
      const stopEditor = target.subscribe(onStoreChange);
      const stopLanes = subscribeSpeculativeLanes(target, onStoreChange);
      return () => {
        stopLanes();
        stopEditor();
      };
    },
    [target]
  );
  const getSnapshot = useCallback(() => {
    if (!target) return EMPTY_LANES;
    const next = speculativeLanes(target);
    const prev = cacheRef.current;
    if (
      prev.length === next.length &&
      prev.every((item, i) => item === next[i])
    ) {
      return prev;
    }
    cacheRef.current = next;
    return next;
  }, [target]);
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
