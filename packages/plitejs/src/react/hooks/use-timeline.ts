import {
  type DependencyList,
  useCallback,
  useMemo,
  useRef,
  useSyncExternalStore,
} from 'react';

import type {
  Timeline,
  TimelineReadable,
  TimelineSnapshot,
} from '../../timeline';
import { useIsomorphicLayoutEffect } from './use-isomorphic-layout-effect';

const NOOP_SUBSCRIBE = () => () => {};
const RETURN_UNDEFINED = () => undefined;

/**
 * Create and own a `Timeline` across renders, safe under React 19 StrictMode
 * double-mounts. Destroys the previous instance when `deps` change or after
 * real unmount.
 */
export function useTimeline<
  TValues extends Readonly<Record<string, unknown>> = Record<string, never>,
>(factory: () => Timeline<TValues>, deps: DependencyList): Timeline<TValues> {
  const entry = useMemo(
    () => ({
      mounted: true,
      timeline: factory(),
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- Caller-supplied deps own the timeline lifetime.
    [...deps]
  );

  useIsomorphicLayoutEffect(() => {
    entry.mounted = true;

    return () => {
      entry.mounted = false;
      const owned = entry.timeline;

      queueMicrotask(() => {
        if (!entry.mounted) {
          owned.destroy();
        }
      });
    };
  }, [entry]);

  return entry.timeline;
}

/**
 * Subscribe imperatively to every timeline frame or seek without triggering
 * React re-renders. Runs `onFrame` immediately on mount and on every update.
 */
export function useTimelineFrame(
  timeline: TimelineReadable | null,
  onFrame: (snapshot: TimelineSnapshot) => void
): void {
  const callbackRef = useRef(onFrame);

  useIsomorphicLayoutEffect(() => {
    callbackRef.current = onFrame;
  }, [onFrame]);

  useIsomorphicLayoutEffect(() => {
    if (!timeline) return undefined;

    callbackRef.current(timeline.getSnapshot());

    return timeline.subscribe((snapshot) => {
      callbackRef.current(snapshot);
    });
  }, [timeline]);
}

/**
 * Select a discrete slice of a `TimelineSnapshot` for React rendering.
 * Re-renders only when the selected value changes under `isEqual` (`Object.is`
 * by default), caching the last reference to avoid `useSyncExternalStore`
 * object-identity loops.
 */
export function useTimelineSelector<T>(
  timeline: TimelineReadable,
  selector: (snapshot: TimelineSnapshot) => T,
  isEqual?: (previous: T, next: T) => boolean
): T;
export function useTimelineSelector<T>(
  timeline: TimelineReadable | null,
  selector: (snapshot: TimelineSnapshot) => T,
  isEqual?: (previous: T, next: T) => boolean
): T | undefined;
export function useTimelineSelector<T>(
  timeline: TimelineReadable | null,
  selector: (snapshot: TimelineSnapshot) => T,
  isEqual: (previous: T, next: T) => boolean = Object.is
): T | undefined {
  const selectorRef = useRef(selector);
  const isEqualRef = useRef(isEqual);

  useIsomorphicLayoutEffect(() => {
    selectorRef.current = selector;
    isEqualRef.current = isEqual;
  }, [isEqual, selector]);

  const cacheRef = useRef<{
    hasValue: boolean;
    selector: ((snapshot: TimelineSnapshot) => T) | null;
    snapshot: TimelineSnapshot | null;
    timeline: TimelineReadable | null;
    value: T | undefined;
  }>({
    hasValue: false,
    selector: null,
    snapshot: null,
    timeline: null,
    value: undefined,
  });

  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      if (!timeline) return () => {};

      return timeline.subscribe((nextSnapshot) => {
        const cache = cacheRef.current;
        const nextValue = selectorRef.current(nextSnapshot);

        if (
          cache.hasValue &&
          cache.timeline === timeline &&
          isEqualRef.current(cache.value as T, nextValue)
        ) {
          cache.snapshot = nextSnapshot;
          cache.selector = selectorRef.current;
          return;
        }

        cache.hasValue = true;
        cache.timeline = timeline;
        cache.snapshot = nextSnapshot;
        cache.selector = selectorRef.current;
        cache.value = nextValue;
        onStoreChange();
      });
    },
    [timeline]
  );

  const getSnapshot = useCallback((): T | undefined => {
    if (!timeline) return undefined;

    const currentSnapshot = timeline.getSnapshot();
    const cache = cacheRef.current;
    const currentSelector = selectorRef.current;

    if (
      cache.hasValue &&
      cache.timeline === timeline &&
      cache.snapshot === currentSnapshot &&
      cache.selector === currentSelector
    ) {
      return cache.value;
    }

    const nextValue = currentSelector(currentSnapshot);

    if (
      cache.hasValue &&
      cache.timeline === timeline &&
      isEqualRef.current(cache.value as T, nextValue)
    ) {
      cache.snapshot = currentSnapshot;
      cache.selector = currentSelector;

      return cache.value;
    }

    cache.hasValue = true;
    cache.timeline = timeline;
    cache.snapshot = currentSnapshot;
    cache.selector = currentSelector;
    cache.value = nextValue;

    return nextValue;
  }, [timeline]);

  return useSyncExternalStore(
    timeline ? subscribe : NOOP_SUBSCRIBE,
    timeline ? getSnapshot : RETURN_UNDEFINED,
    timeline ? getSnapshot : RETURN_UNDEFINED
  );
}

/**
 * Subscribe a React component to one timeline track value, re-rendering only
 * when the evaluated track value changes under `isEqual`.
 */
export function useTimelineTrack<
  TValues extends Readonly<Record<string, unknown>>,
  K extends keyof TValues,
>(
  timeline: Timeline<TValues>,
  trackId: K,
  isEqual?: (previous: TValues[K], next: TValues[K]) => boolean
): TValues[K];
export function useTimelineTrack<
  TValues extends Readonly<Record<string, unknown>>,
  K extends keyof TValues,
>(
  timeline: Timeline<TValues> | null,
  trackId: K,
  isEqual?: (previous: TValues[K], next: TValues[K]) => boolean
): TValues[K] | undefined;
export function useTimelineTrack<
  TValues extends Readonly<Record<string, unknown>>,
  K extends keyof TValues,
>(
  timeline: Timeline<TValues> | null,
  trackId: K,
  isEqual: (previous: TValues[K], next: TValues[K]) => boolean = Object.is
): TValues[K] | undefined {
  const isEqualRef = useRef(isEqual);

  useIsomorphicLayoutEffect(() => {
    isEqualRef.current = isEqual;
  }, [isEqual]);

  const cacheRef = useRef<{
    hasValue: boolean;
    snapshot: TimelineSnapshot | null;
    timeline: Timeline<TValues> | null;
    trackId: K | null;
    value: TValues[K] | undefined;
  }>({
    hasValue: false,
    snapshot: null,
    timeline: null,
    trackId: null,
    value: undefined,
  });

  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      if (!timeline) return () => {};

      return timeline.subscribeTrack(
        trackId,
        (nextValue, nextSnapshot) => {
          const cache = cacheRef.current;

          if (
            cache.hasValue &&
            cache.timeline === timeline &&
            cache.trackId === trackId &&
            isEqualRef.current(cache.value as TValues[K], nextValue)
          ) {
            cache.snapshot = nextSnapshot;
            return;
          }

          cache.hasValue = true;
          cache.timeline = timeline;
          cache.trackId = trackId;
          cache.snapshot = nextSnapshot;
          cache.value = nextValue;
          onStoreChange();
        },
        (prev, next) => isEqualRef.current(prev, next)
      );
    },
    [timeline, trackId]
  );

  const getSnapshot = useCallback((): TValues[K] | undefined => {
    if (!timeline) return undefined;

    const currentSnapshot = timeline.getSnapshot();
    const cache = cacheRef.current;

    if (
      cache.hasValue &&
      cache.timeline === timeline &&
      cache.trackId === trackId &&
      cache.snapshot === currentSnapshot
    ) {
      return cache.value;
    }

    const nextValue = timeline.evaluate(trackId);

    if (
      cache.hasValue &&
      cache.timeline === timeline &&
      cache.trackId === trackId &&
      isEqualRef.current(cache.value as TValues[K], nextValue)
    ) {
      cache.snapshot = currentSnapshot;

      return cache.value;
    }

    cache.hasValue = true;
    cache.timeline = timeline;
    cache.trackId = trackId;
    cache.snapshot = currentSnapshot;
    cache.value = nextValue;

    return nextValue;
  }, [timeline, trackId]);

  return useSyncExternalStore(
    timeline ? subscribe : NOOP_SUBSCRIBE,
    timeline ? getSnapshot : RETURN_UNDEFINED,
    timeline ? getSnapshot : RETURN_UNDEFINED
  );
}
