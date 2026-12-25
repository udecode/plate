import { useCallback, useMemo, useEffect } from 'react';

import { useStore } from '../../../react/dom-state';
import { NOOP_ELEMENT_SUBSCRIBE } from '../../../react/element';
import { useCachedExternalStore } from '../../../react/selectors';

/** Playback frame, elapsed time, progress, and state snapshot of an animation timeline. */
export interface TimelineSnapshotLike {
  readonly durationMs: number;
  readonly frame: number;
  readonly loop: boolean;
  readonly playing: boolean;
  readonly progress: number;
  readonly timeMs: number;
  readonly [key: string]: unknown;
}

/** Minimal timeline interface supporting playback control, evaluation, and subscriptions. */
export interface TimelineLike<
  TValues extends Record<string, unknown> = Record<string, unknown>,
> {
  readonly evaluate: <K extends keyof TValues & string>(
    trackId: K,
    timeMs?: number
  ) => TValues[K];
  readonly getSnapshot: () => TimelineSnapshotLike;
  readonly pause: () => void;
  readonly play: () => void;
  readonly seek: (timeMs: number) => void;
  readonly setLoop: (loop: boolean) => void;
  readonly subscribe: (
    listener: (snapshot: TimelineSnapshotLike) => void
  ) => () => void;
}

type AnyTimelineHandle = {
  readonly getSnapshot: () => TimelineSnapshotLike;
  readonly subscribe: (
    listener: (snapshot: TimelineSnapshotLike) => void
  ) => () => void;
};

const useTimelineSub = (timeline: {
  readonly subscribe: (
    listener: (snapshot: TimelineSnapshotLike) => void
  ) => () => void;
}) =>
  useCallback(
    (onChange: () => void) => timeline.subscribe(() => onChange()),
    [timeline]
  );

/** Creates and memoizes a timeline handle from a factory function. */
export function useTimeline<T extends AnyTimelineHandle>(
  factory: () => T,
  deps: readonly unknown[] = []
): T {
  // oxlint-disable-next-line react-hooks/exhaustive-deps -- caller controls timeline factory dependencies
  return useMemo(factory, deps);
}

/** Subscribes to the current frame number and optional frame callback of a timeline. */
export function useTimelineFrame(
  timeline: AnyTimelineHandle,
  onFrame?: (snapshot: TimelineSnapshotLike) => void
): number {
  useEffect(
    () => (onFrame ? timeline.subscribe(onFrame) : undefined),
    [timeline, onFrame]
  );
  const subscribe = useTimelineSub(timeline);
  return useStore(
    onFrame ? NOOP_ELEMENT_SUBSCRIBE : subscribe,
    () => timeline.getSnapshot().frame
  );
}

/** Subscribes to a derived slice computed from a timeline's current snapshot. */
export function useTimelineSelector<R>(
  timeline: AnyTimelineHandle,
  selector: (snapshot: TimelineSnapshotLike) => R
): R {
  return useCachedExternalStore(useTimelineSub(timeline), () =>
    selector(timeline.getSnapshot())
  );
}

/** Subscribes to the evaluated value of a named track on a timeline. */
export function useTimelineTrack<K extends string, TValue>(
  timeline: {
    readonly evaluate: (trackId: K, timeMs?: number) => TValue;
    readonly subscribe: (
      listener: (snapshot: TimelineSnapshotLike) => void
    ) => () => void;
  },
  trackId: K
): TValue {
  return useCachedExternalStore(useTimelineSub(timeline), () =>
    timeline.evaluate(trackId)
  );
}
