import type {
  TimelineEasing,
  TimelineKeyframe,
  TimelineStoredEasing,
  TimelineTrackSpec,
} from './types';

/** Default timeline playback frame rate in frames per second. */
export const DEFAULT_TIMELINE_FPS = 60;
const FRAME_EPSILON = 1e-9;

const CUBIC_EASE_IN = [0.42, 0, 1, 1] as const;
const CUBIC_EASE_OUT = [0, 0, 0.58, 1] as const;
const CUBIC_EASE_IN_OUT = [0.42, 0, 0.58, 1] as const;

/** Asserts that a numeric timeline value is finite and strictly greater than zero. */
export const assertPositiveFinite = (value: number, label: string): number => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${label} must be a finite number greater than 0.`);
  }

  return value;
};

/** Asserts that a numeric timeline value is finite and greater than or equal to zero. */
export const assertNonNegativeFinite = (
  value: number,
  label: string
): number => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new RangeError(`${label} must be a finite number >= 0.`);
  }

  return value;
};

/** Asserts that a numeric timeline value is finite. */
export const assertFiniteNumber = (value: number, label: string): number => {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new RangeError(`${label} must be a finite number.`);
  }

  return value;
};

const validateCubicBezierTuple = (
  tuple: readonly [number, number, number, number]
): void => {
  if (tuple.length !== 4) {
    throw new RangeError('Cubic-bezier easing must have exactly 4 numbers.');
  }
  const [x1, y1, x2, y2] = tuple;

  assertFiniteNumber(x1, 'Cubic-bezier x1');
  assertFiniteNumber(y1, 'Cubic-bezier y1');
  assertFiniteNumber(x2, 'Cubic-bezier x2');
  assertFiniteNumber(y2, 'Cubic-bezier y2');
  if (x1 < 0 || x1 > 1 || x2 < 0 || x2 > 1) {
    throw new RangeError('Cubic-bezier x1 and x2 must be in [0, 1].');
  }
};

/** Type guard checking whether a value is a valid serializable timeline easing spec. */
export const isValidStoredEasing = (
  value: unknown
): value is TimelineStoredEasing => {
  if (
    value === 'hold' ||
    value === 'linear' ||
    value === 'ease-in' ||
    value === 'ease-out' ||
    value === 'ease-in-out'
  ) {
    return true;
  }
  if (!Array.isArray(value) || value.length !== 4) return false;
  const [x1, y1, x2, y2] = value;

  return (
    typeof x1 === 'number' &&
    typeof y1 === 'number' &&
    typeof x2 === 'number' &&
    typeof y2 === 'number' &&
    Number.isFinite(x1) &&
    Number.isFinite(y1) &&
    Number.isFinite(x2) &&
    Number.isFinite(y2) &&
    x1 >= 0 &&
    x1 <= 1 &&
    x2 >= 0 &&
    x2 <= 1
  );
};

/** Validates a timeline easing preset, callback, or cubic-bezier tuple, throwing if invalid. */
export const validateEasing = (easing: TimelineEasing | undefined): void => {
  if (easing === undefined || typeof easing === 'function') return;
  if (Array.isArray(easing)) {
    validateCubicBezierTuple(
      easing as readonly [number, number, number, number]
    );
    return;
  }
  if (
    easing !== 'hold' &&
    easing !== 'linear' &&
    easing !== 'ease-in' &&
    easing !== 'ease-out' &&
    easing !== 'ease-in-out'
  ) {
    throw new RangeError(`Unsupported timeline easing "${String(easing)}".`);
  }
};

/** Convert an integer frame index to its exact timestamp in milliseconds. */
export const frameToTimeMs = (
  frame: number,
  fps: number = DEFAULT_TIMELINE_FPS
): number => {
  assertNonNegativeFinite(frame, 'frame');
  assertPositiveFinite(fps, 'fps');

  return (frame * 1000) / fps;
};

/**
 * Convert a millisecond timestamp to its canonical zero-based frame index.
 * Uses a 1e-9 epsilon so exact frame timestamps round-trip losslessly across
 * 23.976, 24, 29.97, 30, 60, and 120 fps.
 */
export const timeMsToFrame = (
  timeMs: number,
  fps: number = DEFAULT_TIMELINE_FPS
): number => {
  assertNonNegativeFinite(timeMs, 'timeMs');
  assertPositiveFinite(fps, 'fps');

  return Math.floor((timeMs * fps) / 1000 + FRAME_EPSILON);
};

const sampleCubic = (a: number, b: number, c: number, t: number): number =>
  ((a * t + b) * t + c) * t;

const sampleCubicDerivative = (
  a: number,
  b: number,
  c: number,
  t: number
): number => (3 * a * t + 2 * b) * t + c;

const solveCubicBezier = (
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  x: number
): number => {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  if (x1 === y1 && x2 === y2) return x;

  const cx = 3 * x1;
  const bx = 3 * (x2 - x1) - cx;
  const ax = 1 - cx - bx;
  const cy = 3 * y1;
  const by = 3 * (y2 - y1) - cy;
  const ay = 1 - cy - by;

  let lo = 0;
  let hi = 1;
  let t = x;

  for (let i = 0; i < 8; i += 1) {
    const xEst = sampleCubic(ax, bx, cx, t);
    const err = xEst - x;
    const slope = sampleCubicDerivative(ax, bx, cx, t);

    if (Math.abs(err) < 1e-11 && Math.abs(slope) >= 1e-4) {
      return sampleCubic(ay, by, cy, t);
    }
    if (err < 0) lo = t;
    else hi = t;

    if (Math.abs(slope) < 1e-5) break;

    const nextT = t - err / slope;

    if (nextT <= lo || nextT >= hi) break;
    t = nextT;
  }

  for (let i = 0; i < 44 && hi - lo > 1e-11; i += 1) {
    t = 0.5 * (lo + hi);
    const xEst = sampleCubic(ax, bx, cx, t);

    if (xEst < x) lo = t;
    else hi = t;
  }
  t = 0.5 * (lo + hi);

  return sampleCubic(ay, by, cy, t);
};

/** Evaluate a timeline easing curve at normalized progress in `[0, 1]`. */
export const evaluateEasing = (
  easing: TimelineEasing,
  progress: number
): number => {
  assertFiniteNumber(progress, 'progress');
  const clamped = progress <= 0 ? 0 : Math.min(1, progress);

  if (typeof easing === 'function') {
    return assertFiniteNumber(easing(clamped), 'easing result');
  }
  if (Array.isArray(easing)) {
    validateCubicBezierTuple(
      easing as readonly [number, number, number, number]
    );
    const [x1, y1, x2, y2] = easing;

    return solveCubicBezier(x1, y1, x2, y2, clamped);
  }

  switch (easing) {
    case 'hold': {
      return clamped >= 1 ? 1 : 0;
    }
    case 'linear': {
      return clamped;
    }
    case 'ease-in': {
      return solveCubicBezier(
        CUBIC_EASE_IN[0],
        CUBIC_EASE_IN[1],
        CUBIC_EASE_IN[2],
        CUBIC_EASE_IN[3],
        clamped
      );
    }
    case 'ease-out': {
      return solveCubicBezier(
        CUBIC_EASE_OUT[0],
        CUBIC_EASE_OUT[1],
        CUBIC_EASE_OUT[2],
        CUBIC_EASE_OUT[3],
        clamped
      );
    }
    case 'ease-in-out': {
      return solveCubicBezier(
        CUBIC_EASE_IN_OUT[0],
        CUBIC_EASE_IN_OUT[1],
        CUBIC_EASE_IN_OUT[2],
        CUBIC_EASE_IN_OUT[3],
        clamped
      );
    }
    default: {
      throw new RangeError(`Unsupported timeline easing "${String(easing)}".`);
    }
  }
};

const compareCodeUnits = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;

/**
 * Validate and sort keyframes into a deterministic total order:
 * `(atMs, id ?? '', originalIndex)`.
 */
export const normalizeKeyframes = <T>(
  keyframes: ReadonlyArray<TimelineKeyframe<T>>
): ReadonlyArray<TimelineKeyframe<T>> => {
  if (keyframes.length === 0) return Object.freeze([]);

  const indexed = keyframes.map((keyframe, index) => {
    assertNonNegativeFinite(keyframe.atMs, 'keyframe.atMs');
    validateEasing(keyframe.easing);

    return { index, keyframe: Object.freeze({ ...keyframe }) };
  });

  indexed.sort((left, right) => {
    const timeDiff = left.keyframe.atMs - right.keyframe.atMs;

    if (timeDiff !== 0) return timeDiff;

    const idDiff = compareCodeUnits(
      left.keyframe.id ?? '',
      right.keyframe.id ?? ''
    );

    if (idDiff !== 0) return idDiff;

    return left.index - right.index;
  });

  return Object.freeze(indexed.map((entry) => entry.keyframe));
};

/**
 * Evaluate a pre-sorted keyframe array at `timeMs` in O(log K) time.
 * Same-timestamp ties resolve right-continuously to the last keyframe at `atMs`.
 */
export const evaluateSortedKeyframes = <T>(
  keyframes: ReadonlyArray<TimelineKeyframe<T>>,
  initialValue: T,
  defaultEasing: TimelineEasing,
  interpolate: ((from: T, to: T, progress: number) => T) | undefined,
  timeMs: number
): T => {
  assertFiniteNumber(timeMs, 'timeMs');

  const count = keyframes.length;

  if (count === 0) return initialValue;

  const first = keyframes[0];

  if (timeMs < first.atMs) return first.value;

  const last = keyframes[count - 1];

  if (timeMs >= last.atMs) return last.value;

  let lo = 0;
  let hi = count - 1;

  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;

    if (keyframes[mid].atMs <= timeMs) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }

  const prev = keyframes[lo];

  if (prev.atMs === timeMs || lo === count - 1) return prev.value;

  const next = keyframes[lo + 1];
  const span = next.atMs - prev.atMs;

  if (span <= 0) return next.value;

  const rawProgress = (timeMs - prev.atMs) / span;
  const eased = evaluateEasing(prev.easing ?? defaultEasing, rawProgress);

  if (interpolate) {
    return interpolate(prev.value, next.value, eased);
  }
  if (typeof prev.value === 'number' && typeof next.value === 'number') {
    return (prev.value + (next.value - prev.value) * eased) as T;
  }

  return eased >= 1 ? next.value : prev.value;
};

/** Evaluate a standalone `TimelineTrackSpec` at `timeMs`. */
export const evaluateTimelineTrack = <T>(
  track: TimelineTrackSpec<T>,
  timeMs: number
): T => {
  const defaultEasing = track.defaultEasing ?? 'linear';

  validateEasing(defaultEasing);
  const sorted = track.keyframes ? normalizeKeyframes(track.keyframes) : [];

  return evaluateSortedKeyframes(
    sorted,
    track.initialValue,
    defaultEasing,
    track.interpolate,
    timeMs
  );
};
