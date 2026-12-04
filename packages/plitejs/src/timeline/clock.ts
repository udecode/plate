import { assertEditorNotDestroyed } from '../core/editor-lifetime';
import { getEditorRuntimeOwner } from '../core/editor-runtime';
import { getOwnerStore } from '../core/owner-store';
import type { Editor } from '../interfaces/editor';
import {
  assertFiniteNumber,
  assertNonNegativeFinite,
  assertPositiveFinite,
  DEFAULT_TIMELINE_FPS,
  evaluateSortedKeyframes,
  frameToTimeMs,
  normalizeKeyframes,
  timeMsToFrame,
  validateEasing,
} from './math';
import type {
  CreateTimelineOptions,
  Timeline,
  TimelineClockDriver,
  TimelineEasing,
  TimelineKeyframe,
  TimelineSnapshot,
  TimelineTrackSpec,
} from './types';

const DEFAULT_MAX_STEP_MS = 100;
const MAX_REENTRANT_DRAIN = 32;

type InternalTrackState<T> = {
  bound: boolean;
  defaultEasing: TimelineEasing;
  initialValue: T;
  interpolate: ((from: T, to: T, progress: number) => T) | undefined;
  keyframes: ReadonlyArray<TimelineKeyframe<T>>;
};

type TrackSubscription<T> = {
  isEqual: (previous: T, next: T) => boolean;
  lastValue: T;
  listener: (value: T, snapshot: TimelineSnapshot) => void;
  trackId: string;
};

export type TimelineInternalController = Readonly<{
  bindTrack: (trackId: string) => Readonly<{
    setKeyframes: (keyframes: ReadonlyArray<TimelineKeyframe<unknown>>) => void;
    unbind: () => void;
  }>;
  isDestroyed: () => boolean;
  registerCleanup: (cleanup: () => void) => () => void;
}>;

const TIMELINE_CONTROLLERS = new WeakMap<object, TimelineInternalController>();

export const getTimelineInternalController = (
  timeline: object
): TimelineInternalController => {
  const controller = TIMELINE_CONTROLLERS.get(timeline);

  if (!controller) {
    throw new TypeError('Expected a Timeline created by createTimeline().');
  }

  return controller;
};

const createDefaultClockDriver = (fps: number): TimelineClockDriver => {
  const fallbackDelayMs = Math.max(1, Math.round(1000 / fps));

  return {
    now: () =>
      typeof performance !== 'undefined' &&
      typeof performance.now === 'function'
        ? performance.now()
        : Date.now(),
    scheduleFrame: (callback) => {
      if (
        typeof globalThis.requestAnimationFrame === 'function' &&
        typeof globalThis.cancelAnimationFrame === 'function'
      ) {
        const handle = globalThis.requestAnimationFrame(callback);

        return () => {
          globalThis.cancelAnimationFrame(handle);
        };
      }

      const handle = globalThis.setTimeout(() => {
        const nowMs =
          typeof performance !== 'undefined' &&
          typeof performance.now === 'function'
            ? performance.now()
            : Date.now();

        callback(nowMs);
      }, fallbackDelayMs);

      return () => {
        globalThis.clearTimeout(handle);
      };
    },
  };
};

const clampClosed = (timeMs: number, durationMs: number): number => {
  if (timeMs <= 0) return 0;
  if (timeMs >= durationMs) return durationMs;

  return timeMs;
};

const wrapHalfOpen = (timeMs: number, durationMs: number): number => {
  const wrapped = ((timeMs % durationMs) + durationMs) % durationMs;

  return wrapped >= durationMs ? 0 : wrapped;
};

/**
 * Create a deterministic scrubbable timeline clock with O(log K) keyframe
 * tracks and zero React re-render overhead on 60-fps frame seeks.
 */
export function createTimeline<
  TValues extends Readonly<Record<string, unknown>> = Record<string, never>,
>(options: CreateTimelineOptions<TValues>): Timeline<TValues> {
  let durationMs = assertPositiveFinite(options.durationMs, 'durationMs');
  const fps = assertPositiveFinite(options.fps ?? DEFAULT_TIMELINE_FPS, 'fps');
  let playbackRate = assertPositiveFinite(
    options.playbackRate ?? 1,
    'playbackRate'
  );
  const maxStepMs = assertPositiveFinite(
    options.maxStepMs ?? DEFAULT_MAX_STEP_MS,
    'maxStepMs'
  );
  let loop = Boolean(options.loop);
  const initialTimeMs = clampClosed(
    assertNonNegativeFinite(options.initialTimeMs ?? 0, 'initialTimeMs'),
    durationMs
  );

  const driver = options.clock ?? createDefaultClockDriver(fps);

  const tracks = new Map<string, InternalTrackState<unknown>>();

  if (options.tracks) {
    for (const [trackId, rawSpec] of Object.entries(options.tracks) as Array<
      [string, TimelineTrackSpec<unknown>]
    >) {
      const defaultEasing = rawSpec.defaultEasing ?? 'linear';

      validateEasing(defaultEasing);
      tracks.set(trackId, {
        bound: false,
        defaultEasing,
        initialValue: rawSpec.initialValue,
        interpolate: rawSpec.interpolate,
        keyframes: rawSpec.keyframes
          ? normalizeKeyframes(rawSpec.keyframes)
          : Object.freeze([]),
      });
    }
  }

  let totalFrames = timeMsToFrame(durationMs, fps);
  let timeMs = initialTimeMs;
  let frame = Math.min(totalFrames, timeMsToFrame(timeMs, fps));
  let playing = false;
  let trackRevision = 0;
  let destroyed = false;

  let cancelScheduledFrame: (() => void) | null = null;
  let anchorTimeMs = timeMs;
  let anchorNowMs: number | null = null;
  let lastTickNowMs: number | null = null;

  const frameListeners = new Set<(snapshot: TimelineSnapshot) => void>();
  const trackSubscriptions = new Set<TrackSubscription<unknown>>();
  const cleanupCallbacks = new Set<() => void>();

  let emitting = false;
  const pendingActions: Array<() => void> = [];

  const makeSnapshot = (
    nextTimeMs: number,
    nextFrame: number,
    nextDurationMs: number,
    nextTotalFrames: number,
    nextPlaying: boolean,
    nextLoop: boolean,
    nextRate: number,
    nextTrackRevision: number
  ): TimelineSnapshot =>
    Object.freeze({
      durationMs: nextDurationMs,
      fps,
      frame: nextFrame,
      loop: nextLoop,
      playbackRate: nextRate,
      playing: nextPlaying,
      progress: nextTimeMs / nextDurationMs,
      timeMs: nextTimeMs,
      totalFrames: nextTotalFrames,
      trackRevision: nextTrackRevision,
    });

  let snapshot: TimelineSnapshot = makeSnapshot(
    timeMs,
    frame,
    durationMs,
    totalFrames,
    playing,
    loop,
    playbackRate,
    trackRevision
  );

  const getTrackOrThrow = (trackId: string): InternalTrackState<unknown> => {
    const track = tracks.get(trackId);

    if (!track) {
      throw new RangeError(`Unknown timeline track "${trackId}".`);
    }

    return track;
  };

  const evaluateTrackAt = (trackId: string, atMs: number): unknown => {
    const track = getTrackOrThrow(trackId);

    return evaluateSortedKeyframes(
      track.keyframes,
      track.initialValue,
      track.defaultEasing,
      track.interpolate,
      atMs
    );
  };

  const cancelFrameLoop = () => {
    if (cancelScheduledFrame) {
      const cancel = cancelScheduledFrame;

      cancelScheduledFrame = null;
      cancel();
    }
    anchorNowMs = null;
    lastTickNowMs = null;
  };

  const resetAnchor = () => {
    anchorTimeMs = timeMs;
    anchorNowMs = null;
    lastTickNowMs = null;
  };

  const commitState = (forceNotify = false): boolean => {
    const changed =
      forceNotify ||
      snapshot.timeMs !== timeMs ||
      snapshot.frame !== frame ||
      snapshot.durationMs !== durationMs ||
      snapshot.totalFrames !== totalFrames ||
      snapshot.playing !== playing ||
      snapshot.loop !== loop ||
      snapshot.playbackRate !== playbackRate ||
      snapshot.trackRevision !== trackRevision;

    if (!changed) return false;

    snapshot = makeSnapshot(
      timeMs,
      frame,
      durationMs,
      totalFrames,
      playing,
      loop,
      playbackRate,
      trackRevision
    );

    return true;
  };

  const deliverSnapshot = () => {
    const delivered = snapshot;

    for (const listener of [...frameListeners]) {
      if (destroyed) return;
      if (!frameListeners.has(listener)) continue;
      listener(delivered);
    }

    for (const sub of [...trackSubscriptions]) {
      if (destroyed) return;
      if (!trackSubscriptions.has(sub)) continue;

      const nextValue = evaluateTrackAt(sub.trackId, delivered.timeMs);

      if (!sub.isEqual(sub.lastValue, nextValue)) {
        sub.lastValue = nextValue;
        sub.listener(nextValue, delivered);
      }
    }
  };

  const flushEmission = () => {
    if (emitting || destroyed) return;

    emitting = true;
    try {
      deliverSnapshot();
      let iterations = 0;

      while (pendingActions.length > 0) {
        if (destroyed) break;
        iterations += 1;
        if (iterations > MAX_REENTRANT_DRAIN) {
          pendingActions.length = 0;
          throw new Error(
            'Timeline re-entrant listener updates exceeded 32 nested cycles.'
          );
        }

        const nextAction = pendingActions.shift();

        if (!nextAction) break;
        nextAction();
        if (!destroyed && commitState()) {
          deliverSnapshot();
        }
      }
    } finally {
      emitting = false;
    }
  };

  const runOrQueue = (
    apply: () => void,
    previewSnapshot: () => TimelineSnapshot
  ): TimelineSnapshot => {
    if (destroyed) return snapshot;

    if (emitting) {
      const preview = previewSnapshot();

      pendingActions.push(apply);

      return preview;
    }

    apply();
    if (commitState()) {
      flushEmission();
    }

    return snapshot;
  };

  const scheduleNextFrame = () => {
    if (!playing || destroyed || cancelScheduledFrame) return;

    cancelScheduledFrame = driver.scheduleFrame((nowMs) => {
      cancelScheduledFrame = null;
      if (!playing || destroyed) return;

      assertFiniteNumber(nowMs, 'clock frame timestamp');

      if (anchorNowMs === null || lastTickNowMs === null) {
        anchorTimeMs = timeMs;
        anchorNowMs = nowMs;
        lastTickNowMs = nowMs;
        scheduleNextFrame();
        return;
      }

      const rawDt = Math.max(0, nowMs - lastTickNowMs);

      if (rawDt > maxStepMs) {
        anchorTimeMs = timeMs;
        anchorNowMs = nowMs - maxStepMs;
      }
      lastTickNowMs = nowMs;

      const elapsedMs = Math.max(0, nowMs - anchorNowMs) * playbackRate;
      const targetTimeMs = anchorTimeMs + elapsedMs;

      if (loop) {
        const wrapped = wrapHalfOpen(targetTimeMs, durationMs);

        if (targetTimeMs >= durationMs) {
          anchorTimeMs = wrapped;
          anchorNowMs = nowMs;
        }
        timeMs = wrapped;
        frame = Math.min(totalFrames, timeMsToFrame(timeMs, fps));
      } else if (targetTimeMs >= durationMs) {
        timeMs = durationMs;
        frame = totalFrames;
        playing = false;
        cancelFrameLoop();
      } else {
        timeMs = targetTimeMs;
        frame = Math.min(totalFrames, timeMsToFrame(timeMs, fps));
      }

      if (commitState()) {
        flushEmission();
      }
      if (playing && !destroyed) {
        scheduleNextFrame();
      }
    });
  };

  const applySeekTime = (targetMs: number) => {
    timeMs = clampClosed(targetMs, durationMs);
    frame = Math.min(totalFrames, timeMsToFrame(timeMs, fps));
    resetAnchor();
  };

  const computeSeekFrameTarget = (
    rawFrame: number,
    curDurationMs: number,
    curTotalFrames: number
  ): { nextFrame: number; nextTimeMs: number } => {
    const rounded = Math.round(rawFrame);
    const nextFrame =
      rounded <= 0 ? 0 : rounded >= curTotalFrames ? curTotalFrames : rounded;
    const nextTimeMs = Math.min(curDurationMs, frameToTimeMs(nextFrame, fps));

    return { nextFrame, nextTimeMs };
  };

  const applySeekFrame = (targetFrame: number) => {
    const resolved = computeSeekFrameTarget(
      targetFrame,
      durationMs,
      totalFrames
    );

    frame = resolved.nextFrame;
    timeMs = resolved.nextTimeMs;
    resetAnchor();
  };

  const computeStepTime = (
    curTimeMs: number,
    deltaMs: number,
    curDurationMs: number,
    curLoop: boolean,
    curRate: number
  ): { nextFrame: number; nextPlaying: boolean; nextTimeMs: number } => {
    const rawTarget = curTimeMs + deltaMs * curRate;

    if (curLoop) {
      const nextTimeMs = wrapHalfOpen(rawTarget, curDurationMs);

      return {
        nextFrame: Math.min(
          timeMsToFrame(curDurationMs, fps),
          timeMsToFrame(nextTimeMs, fps)
        ),
        nextPlaying: playing,
        nextTimeMs,
      };
    }

    const nextTimeMs = clampClosed(rawTarget, curDurationMs);
    const reachedEnd = deltaMs > 0 && rawTarget >= curDurationMs;

    return {
      nextFrame: Math.min(
        timeMsToFrame(curDurationMs, fps),
        timeMsToFrame(nextTimeMs, fps)
      ),
      nextPlaying: reachedEnd ? false : playing,
      nextTimeMs,
    };
  };

  const setTrackKeyframesInternal = (
    trackId: string,
    keyframes: ReadonlyArray<TimelineKeyframe<unknown>>
  ) => {
    const track = getTrackOrThrow(trackId);
    const normalized = normalizeKeyframes(keyframes);

    runOrQueue(
      () => {
        track.keyframes = normalized;
        trackRevision += 1;
      },
      () =>
        makeSnapshot(
          timeMs,
          frame,
          durationMs,
          totalFrames,
          playing,
          loop,
          playbackRate,
          trackRevision + 1
        )
    );
  };

  const destroy = () => {
    if (destroyed) return;

    destroyed = true;
    playing = false;
    pendingActions.length = 0;
    cancelFrameLoop();
    commitState();

    const cleanups = [...cleanupCallbacks];

    cleanupCallbacks.clear();
    for (const cleanup of cleanups) {
      cleanup();
    }

    frameListeners.clear();
    trackSubscriptions.clear();
  };

  const timeline: Timeline<TValues> = {
    destroy,

    evaluate<K extends keyof TValues>(trackId: K, atMs?: number): TValues[K] {
      const resolvedTimeMs =
        atMs === undefined ? timeMs : assertFiniteNumber(atMs, 'timeMs');

      return evaluateTrackAt(String(trackId), resolvedTimeMs) as TValues[K];
    },

    evaluateAll(atMs?: number): Readonly<TValues> {
      const resolvedTimeMs =
        atMs === undefined ? timeMs : assertFiniteNumber(atMs, 'timeMs');
      const result: Record<string, unknown> = {};

      for (const trackId of tracks.keys()) {
        result[trackId] = evaluateTrackAt(trackId, resolvedTimeMs);
      }

      return Object.freeze(result) as Readonly<TValues>;
    },

    getSnapshot: () => snapshot,

    getTrackKeyframes<K extends keyof TValues>(
      trackId: K
    ): ReadonlyArray<TimelineKeyframe<TValues[K]>> {
      return getTrackOrThrow(String(trackId)).keyframes as ReadonlyArray<
        TimelineKeyframe<TValues[K]>
      >;
    },

    pause() {
      if (destroyed || !playing) return;

      runOrQueue(
        () => {
          playing = false;
          cancelFrameLoop();
        },
        () =>
          makeSnapshot(
            timeMs,
            frame,
            durationMs,
            totalFrames,
            false,
            loop,
            playbackRate,
            trackRevision
          )
      );
    },

    play() {
      if (destroyed || playing) return;

      runOrQueue(
        () => {
          if (!loop && timeMs >= durationMs) {
            timeMs = 0;
            frame = 0;
          }
          playing = true;
          resetAnchor();
          scheduleNextFrame();
        },
        () =>
          makeSnapshot(
            !loop && timeMs >= durationMs ? 0 : timeMs,
            !loop && timeMs >= durationMs ? 0 : frame,
            durationMs,
            totalFrames,
            true,
            loop,
            playbackRate,
            trackRevision
          )
      );
    },

    seek(targetMs: number): TimelineSnapshot {
      assertFiniteNumber(targetMs, 'timeMs');

      return runOrQueue(
        () => {
          applySeekTime(targetMs);
        },
        () => {
          const nextTimeMs = clampClosed(targetMs, durationMs);
          const nextFrame = Math.min(
            totalFrames,
            timeMsToFrame(nextTimeMs, fps)
          );

          return makeSnapshot(
            nextTimeMs,
            nextFrame,
            durationMs,
            totalFrames,
            playing,
            loop,
            playbackRate,
            trackRevision
          );
        }
      );
    },

    seekFrame(targetFrame: number): TimelineSnapshot {
      assertFiniteNumber(targetFrame, 'frame');

      return runOrQueue(
        () => {
          applySeekFrame(targetFrame);
        },
        () => {
          const resolved = computeSeekFrameTarget(
            targetFrame,
            durationMs,
            totalFrames
          );

          return makeSnapshot(
            resolved.nextTimeMs,
            resolved.nextFrame,
            durationMs,
            totalFrames,
            playing,
            loop,
            playbackRate,
            trackRevision
          );
        }
      );
    },

    setDurationMs(nextDurationMs: number): TimelineSnapshot {
      assertPositiveFinite(nextDurationMs, 'durationMs');

      return runOrQueue(
        () => {
          durationMs = nextDurationMs;
          totalFrames = timeMsToFrame(durationMs, fps);
          if (timeMs > durationMs) {
            timeMs = durationMs;
            frame = totalFrames;
          } else {
            frame = Math.min(totalFrames, timeMsToFrame(timeMs, fps));
          }
          resetAnchor();
        },
        () => {
          const nextTotalFrames = timeMsToFrame(nextDurationMs, fps);
          const nextTimeMs = clampClosed(timeMs, nextDurationMs);
          const nextFrame = Math.min(
            nextTotalFrames,
            timeMsToFrame(nextTimeMs, fps)
          );

          return makeSnapshot(
            nextTimeMs,
            nextFrame,
            nextDurationMs,
            nextTotalFrames,
            playing,
            loop,
            playbackRate,
            trackRevision
          );
        }
      );
    },

    setLoop(nextLoop: boolean): TimelineSnapshot {
      const normalized = Boolean(nextLoop);

      return runOrQueue(
        () => {
          loop = normalized;
        },
        () =>
          makeSnapshot(
            timeMs,
            frame,
            durationMs,
            totalFrames,
            playing,
            normalized,
            playbackRate,
            trackRevision
          )
      );
    },

    setPlaybackRate(nextRate: number): TimelineSnapshot {
      assertPositiveFinite(nextRate, 'playbackRate');

      return runOrQueue(
        () => {
          playbackRate = nextRate;
          resetAnchor();
        },
        () =>
          makeSnapshot(
            timeMs,
            frame,
            durationMs,
            totalFrames,
            playing,
            loop,
            nextRate,
            trackRevision
          )
      );
    },

    setTrackKeyframes<K extends keyof TValues>(
      trackId: K,
      keyframes: ReadonlyArray<TimelineKeyframe<TValues[K]>>
    ): void {
      const key = String(trackId);
      const track = getTrackOrThrow(key);

      if (track.bound) {
        throw new Error(
          `Cannot call setTrackKeyframes("${key}") while bound to a record set. Update the record set or unbind first.`
        );
      }

      setTrackKeyframesInternal(key, keyframes);
    },

    step(deltaMs: number): TimelineSnapshot {
      assertFiniteNumber(deltaMs, 'deltaMs');

      return runOrQueue(
        () => {
          const resolved = computeStepTime(
            timeMs,
            deltaMs,
            durationMs,
            loop,
            playbackRate
          );

          timeMs = resolved.nextTimeMs;
          frame = resolved.nextFrame;
          if (!resolved.nextPlaying && playing) {
            playing = false;
            cancelFrameLoop();
          }
          resetAnchor();
        },
        () => {
          const resolved = computeStepTime(
            timeMs,
            deltaMs,
            durationMs,
            loop,
            playbackRate
          );

          return makeSnapshot(
            resolved.nextTimeMs,
            resolved.nextFrame,
            durationMs,
            totalFrames,
            resolved.nextPlaying,
            loop,
            playbackRate,
            trackRevision
          );
        }
      );
    },

    stepFrames(deltaFrames = 1): TimelineSnapshot {
      assertFiniteNumber(deltaFrames, 'deltaFrames');
      const integerDelta = Math.trunc(deltaFrames);

      return runOrQueue(
        () => {
          if (loop && totalFrames > 0) {
            const wrappedFrame =
              (((frame + integerDelta) % totalFrames) + totalFrames) %
              totalFrames;

            applySeekFrame(wrappedFrame);
          } else {
            applySeekFrame(frame + integerDelta);
          }
        },
        () => {
          const nextTargetFrame =
            loop && totalFrames > 0
              ? (((frame + integerDelta) % totalFrames) + totalFrames) %
                totalFrames
              : frame + integerDelta;
          const resolved = computeSeekFrameTarget(
            nextTargetFrame,
            durationMs,
            totalFrames
          );

          return makeSnapshot(
            resolved.nextTimeMs,
            resolved.nextFrame,
            durationMs,
            totalFrames,
            playing,
            loop,
            playbackRate,
            trackRevision
          );
        }
      );
    },

    subscribe(listener: (snapshot: TimelineSnapshot) => void): () => void {
      if (destroyed) return () => {};

      frameListeners.add(listener);

      return () => {
        frameListeners.delete(listener);
      };
    },

    subscribeTrack<K extends keyof TValues>(
      trackId: K,
      listener: (value: TValues[K], snapshot: TimelineSnapshot) => void,
      isEqual: (previous: TValues[K], next: TValues[K]) => boolean = Object.is
    ): () => void {
      const key = String(trackId);

      getTrackOrThrow(key);
      if (destroyed) return () => {};

      const sub: TrackSubscription<unknown> = {
        isEqual: isEqual as (previous: unknown, next: unknown) => boolean,
        lastValue: evaluateTrackAt(key, timeMs),
        listener: listener as (
          value: unknown,
          snapshot: TimelineSnapshot
        ) => void,
        trackId: key,
      };

      trackSubscriptions.add(sub);

      return () => {
        trackSubscriptions.delete(sub);
      };
    },

    syncExternalTime(externalTimeMs: number, toleranceMs = 120): boolean {
      assertFiniteNumber(externalTimeMs, 'externalTimeMs');
      assertNonNegativeFinite(toleranceMs, 'toleranceMs');
      if (destroyed) return false;

      const clamped = clampClosed(externalTimeMs, durationMs);

      if (Math.abs(timeMs - clamped) <= toleranceMs) return false;

      timeline.seek(clamped);

      return true;
    },
  };

  TIMELINE_CONTROLLERS.set(timeline, {
    bindTrack: (trackId) => {
      const track = getTrackOrThrow(trackId);

      if (track.bound) {
        throw new Error(
          `Timeline track "${trackId}" is already bound to a record set.`
        );
      }
      track.bound = true;

      let active = true;

      return {
        setKeyframes: (keyframes) => {
          if (!active || destroyed) return;
          setTrackKeyframesInternal(trackId, keyframes);
        },
        unbind: () => {
          if (!active) return;
          active = false;
          track.bound = false;
        },
      };
    },
    isDestroyed: () => destroyed,
    registerCleanup: (cleanup) => {
      if (destroyed) {
        cleanup();

        return () => {};
      }
      cleanupCallbacks.add(cleanup);

      return () => {
        cleanupCallbacks.delete(cleanup);
      };
    },
  });

  if (options.editor) {
    const owner = getEditorRuntimeOwner(options.editor);

    assertEditorNotDestroyed(owner);
    const store = getOwnerStore(owner as Editor);
    const ownerCleanup = () => {
      destroy();
    };

    store.timelineCleanups ??= new Set();
    store.timelineCleanups.add(ownerCleanup);
    cleanupCallbacks.add(() => {
      store.timelineCleanups?.delete(ownerCleanup);
    });
  }

  return timeline;
}
