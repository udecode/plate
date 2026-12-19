import type { Editor } from '../core';
import type { EditorJsonValue } from '../core/tree-api';

type EditorRuntimeCarrier = Editor;
type PropertyJsonDescriptor<T = EditorJsonValue, _O = unknown> = Readonly<{
  readonly kind: 'json';
  readonly valueType?: T;
}>;
type PropertyNumberDescriptor<_O = unknown> = Readonly<{
  readonly kind: 'number';
}>;
type PropertyStringDescriptor<_O = unknown> = Readonly<{
  readonly kind: 'string';
}>;
type RecordSetHandle<
  TName extends string = string,
  TSpec = unknown,
> = Readonly<{
  readonly name: TName;
  readonly spec?: TSpec;
}>;
type RecordValueOfSpec<_TSpec> = Readonly<Record<string, unknown>>;

/**
 * Easing curve shaping the outgoing segment from one keyframe to the next.
 * Cubic-bezier tuples use `[x1, y1, x2, y2]` with `0 <= x1, x2 <= 1`; `y1` and
 * `y2` are unclamped so spring overshoot curves work.
 */
export type TimelineEasing =
  | 'ease-in'
  | 'ease-in-out'
  | 'ease-out'
  | 'hold'
  | 'linear'
  | readonly [number, number, number, number]
  | ((progress: number) => number);

/** Serializable easing values allowed in persisted or session keyframe records. */
export type TimelineStoredEasing = Exclude<
  TimelineEasing,
  (progress: number) => number
>;

/** Single keyframe point along a timeline track. */
export type TimelineKeyframe<T = number> = Readonly<{
  atMs: number;
  /** Shapes the outgoing segment from this keyframe to the next keyframe. */
  easing?: TimelineEasing;
  id?: string;
  value: T;
}>;

/** Declarative track definition evaluated deterministically at any timestamp. */
export type TimelineTrackSpec<T = number> = Readonly<{
  defaultEasing?: TimelineEasing;
  initialValue: T;
  interpolate?: (from: T, to: T, progress: number) => T;
  keyframes?: ReadonlyArray<TimelineKeyframe<T>>;
}>;

/** Injectable clock and frame-scheduling driver for deterministic playback. */
export type TimelineClockDriver = Readonly<{
  now: () => number;
  scheduleFrame: (callback: (nowMs: number) => void) => () => void;
}>;

/** Immutable snapshot of a timeline clock's state at one instant. */
export type TimelineSnapshot = Readonly<{
  durationMs: number;
  fps: number;
  frame: number;
  loop: boolean;
  playbackRate: number;
  playing: boolean;
  progress: number;
  timeMs: number;
  totalFrames: number;
  trackRevision: number;
}>;

/** Minimal read-and-subscribe timeline surface accepted by React clock hooks. */
export type TimelineReadable = Readonly<{
  getSnapshot: () => TimelineSnapshot;
  subscribe: (listener: (snapshot: TimelineSnapshot) => void) => () => void;
}>;

/** Configuration for creating a deterministic scrubbable timeline clock. */
export type CreateTimelineOptions<
  TValues extends Readonly<Record<string, unknown>> = Record<string, never>,
> = Readonly<{
  clock?: TimelineClockDriver;
  durationMs: number;
  editor?: EditorRuntimeCarrier;
  fps?: number;
  initialTimeMs?: number;
  loop?: boolean;
  maxStepMs?: number;
  playbackRate?: number;
  tracks?: {
    readonly [K in keyof TValues]: TimelineTrackSpec<TValues[K]>;
  };
}>;

/** Deterministic scrubbable timeline clock with O(log K) keyframe track evaluation. */
export interface Timeline<
  TValues extends Readonly<Record<string, unknown>> = Record<string, never>,
> extends TimelineReadable {
  destroy(): void;
  evaluate<K extends keyof TValues>(trackId: K, timeMs?: number): TValues[K];
  evaluateAll(timeMs?: number): Readonly<TValues>;
  getTrackKeyframes<K extends keyof TValues>(
    trackId: K
  ): ReadonlyArray<TimelineKeyframe<TValues[K]>>;
  pause(): void;
  play(): void;
  seek(timeMs: number): TimelineSnapshot;
  seekFrame(frame: number): TimelineSnapshot;
  setDurationMs(durationMs: number): TimelineSnapshot;
  setLoop(loop: boolean): TimelineSnapshot;
  setPlaybackRate(rate: number): TimelineSnapshot;
  setTrackKeyframes<K extends keyof TValues>(
    trackId: K,
    keyframes: ReadonlyArray<TimelineKeyframe<TValues[K]>>
  ): void;
  step(deltaMs: number): TimelineSnapshot;
  stepFrames(deltaFrames?: number): TimelineSnapshot;
  subscribeTrack<K extends keyof TValues>(
    trackId: K,
    listener: (value: TValues[K], snapshot: TimelineSnapshot) => void,
    isEqual?: (previous: TValues[K], next: TValues[K]) => boolean
  ): () => void;
  syncExternalTime(timeMs: number, toleranceMs?: number): boolean;
}

/** Canonical `#1` schema specification for timeline keyframe records. */
export type TimelineKeyframeRecordSpec<
  TScope extends 'document' | 'session' = 'session',
> = Readonly<{
  fields: Readonly<{
    atMs: PropertyNumberDescriptor<{ readonly required: true }>;
    easing: PropertyJsonDescriptor<TimelineStoredEasing>;
    trackId: PropertyStringDescriptor<{ readonly required: true }>;
    value: PropertyJsonDescriptor<EditorJsonValue, { readonly required: true }>;
  }>;
  mutable: true;
  scope: TScope;
}>;

/** Typed `#1` record set handle storing timeline keyframes. */
export type TimelineKeyframeRecordSetHandle<
  TName extends string = string,
  TScope extends 'document' | 'session' = 'session',
> = RecordSetHandle<TName, TimelineKeyframeRecordSpec<TScope>>;

/** Options for `defineTimelineKeyframeRecordSet`. */
export type DefineTimelineKeyframeRecordSetOptions<
  TScope extends 'document' | 'session' = 'session',
> = Readonly<{
  scope?: TScope;
}>;

/** Record value passed to `bindTimelineRecordTrack` filter and mapper callbacks. */
export type BoundTimelineRecordValue<
  TRecordSet extends string | RecordSetHandle,
> =
  TRecordSet extends RecordSetHandle<string, infer TSpec>
    ? RecordValueOfSpec<TSpec>
    : Readonly<Record<string, unknown>>;

/** Options for binding a `#1` session or document record set to a timeline track. */
export type BindTimelineRecordTrackOptions<
  TValues extends Readonly<Record<string, unknown>>,
  K extends keyof TValues,
  TRecordSet extends string | RecordSetHandle = string,
> = Readonly<{
  filter?: (
    record: BoundTimelineRecordValue<TRecordSet>,
    id: string
  ) => boolean;
  toKeyframe?: (
    record: BoundTimelineRecordValue<TRecordSet>,
    id: string
  ) => TimelineKeyframe<TValues[K]> | null;
  trackId: K;
}>;
