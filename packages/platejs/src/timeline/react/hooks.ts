import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
} from 'react';

type TimelineSub = (fn: (snapshot: TimelineSnapshotLike) => void) => () => void;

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
  readonly subscribe: TimelineSub;
}

type AnyTimelineHandle = Pick<TimelineLike, 'getSnapshot' | 'subscribe'>;
const NOOP = () => () => {};
const useSub = (t: Pick<TimelineLike, 'subscribe'>) =>
  useCallback((fn: () => void) => t.subscribe(() => fn()), [t]);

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
  const sub = useSub(timeline);
  const get = useCallback(() => timeline.getSnapshot().frame, [timeline]);
  return useSyncExternalStore(onFrame ? NOOP : sub, get, get);
}

/** Subscribes to a derived slice computed from a timeline's current snapshot. */
export function useTimelineSelector<R>(
  timeline: AnyTimelineHandle,
  selector: (snapshot: TimelineSnapshotLike) => R
): R {
  const sub = useSub(timeline);
  const ref = useRef<{
    has: boolean;
    snap: TimelineSnapshotLike | null;
    val: R;
  }>({ has: false, snap: null, val: undefined as R });
  const get = useCallback(() => {
    const snap = timeline.getSnapshot();
    const cur = ref.current;
    if (cur.has && cur.snap === snap) return cur.val;
    const next = selector(snap);
    if (cur.has && Object.is(cur.val, next)) {
      cur.snap = snap;
      return cur.val;
    }
    cur.has = true;
    cur.snap = snap;
    cur.val = next;
    return next;
  }, [selector, timeline]);
  return useSyncExternalStore(sub, get, get);
}

/** Subscribes to the evaluated value of a named track on a timeline. */
export function useTimelineTrack<K extends string, TValue>(
  timeline: Pick<TimelineLike, 'subscribe'> & {
    readonly evaluate: (trackId: K, timeMs?: number) => TValue;
  },
  trackId: K
): TValue {
  const sub = useSub(timeline);
  const get = useCallback(
    () => timeline.evaluate(trackId),
    [timeline, trackId]
  );
  return useSyncExternalStore(sub, get, get);
}
