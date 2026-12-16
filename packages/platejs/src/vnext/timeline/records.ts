import type { Editor } from '../core';
import { getTimelineInternalController } from './clock';
import { isValidStoredEasing } from './math';
import type {
  BindTimelineRecordTrackOptions,
  BoundTimelineRecordValue,
  DefineTimelineKeyframeRecordSetOptions,
  Timeline,
  TimelineKeyframe,
  TimelineKeyframeRecordSetHandle,
} from './types';

type RecordSetHandleLike = Readonly<{
  readonly name: string;
  readonly spec?: unknown;
}>;

const isValidAtMs = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0;

/**
 * Define a mutable session- or document-scoped record set for storing
 * declarative timeline keyframes (`trackId`, `atMs`, `value`, optional `easing`).
 */
export function defineTimelineKeyframeRecordSet<
  const TName extends string,
  const TScope extends 'document' | 'session' = 'session',
>(
  name: TName,
  options?: DefineTimelineKeyframeRecordSetOptions<TScope>
): TimelineKeyframeRecordSetHandle<TName, TScope> {
  const scope = (options?.scope ?? 'session') as TScope;

  return Object.freeze({
    name,
    spec: Object.freeze({
      fields: Object.freeze({
        atMs: Object.freeze({ kind: 'number' as const }),
        easing: Object.freeze({ kind: 'json' as const }),
        trackId: Object.freeze({ kind: 'string' as const }),
        value: Object.freeze({ kind: 'json' as const }),
      }),
      mutable: true as const,
      scope,
    }),
  });
}

const defaultRecordToKeyframe = <T>(
  record: Readonly<Record<string, unknown>>,
  id: string
): TimelineKeyframe<T> | null => {
  const { atMs } = record;

  if (!isValidAtMs(atMs) || !('value' in record)) return null;

  const rawEasing = record.easing;
  const easing = isValidStoredEasing(rawEasing) ? rawEasing : undefined;

  return {
    atMs,
    ...(easing !== undefined ? { easing } : {}),
    id,
    value: record.value as T,
  };
};

/**
 * Bind a timeline track to a session or document record set through the
 * supplied editor view.
 */
export function bindTimelineRecordTrack<
  TValues extends Readonly<Record<string, unknown>>,
  K extends keyof TValues,
  TRecordSet extends string | RecordSetHandleLike = string,
>(
  timeline: Timeline<TValues>,
  editor: Editor,
  recordSet: TRecordSet,
  options: BindTimelineRecordTrackOptions<TValues, K, TRecordSet>
): () => void {
  const controller = getTimelineInternalController(timeline);

  if (controller.isDestroyed()) return () => {};

  const trackKey = String(options.trackId);
  const binding = controller.bindTrack(trackKey);
  const setName = typeof recordSet === 'string' ? recordSet : recordSet.name;
  const { filter, toKeyframe } = options;

  const projectFromView = () => {
    const allRecords = editor.read.records();
    const collection = Object.hasOwn(allRecords, setName)
      ? allRecords[setName]
      : undefined;
    const entries = collection ? Object.entries(collection) : [];

    const nextKeyframes: Array<TimelineKeyframe<unknown>> = [];

    for (const [id, rawValue] of entries) {
      if (typeof rawValue !== 'object' || rawValue === null) continue;
      const rawRecord = rawValue as Readonly<Record<string, unknown>>;
      const record = rawRecord as BoundTimelineRecordValue<TRecordSet>;

      if (filter) {
        if (!filter(record, id)) continue;
      } else if (
        typeof rawRecord.trackId === 'string' &&
        rawRecord.trackId !== trackKey
      ) {
        continue;
      }

      const keyframe = toKeyframe
        ? toKeyframe(record, id)
        : defaultRecordToKeyframe<TValues[K]>(rawRecord, id);

      if (keyframe) {
        nextKeyframes.push(
          keyframe.id === undefined ? { ...keyframe, id } : keyframe
        );
      }
    }

    binding.setKeyframes(nextKeyframes);
  };

  projectFromView();

  const unsubscribeCommit = editor.subscribeCommit(() => {
    projectFromView();
  });

  let active = true;

  const unbind = () => {
    if (!active) return;
    active = false;
    unsubscribeCommit();
    binding.unbind();
    unregisterTimelineCleanup();
  };

  const unregisterTimelineCleanup = controller.registerCleanup(unbind);

  return unbind;
}
