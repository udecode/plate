import { assertEditorNotDestroyed } from '../core/editor-lifetime';
import {
  type EditorRuntimeCarrier,
  getEditorRuntimeOwner,
} from '../core/editor-runtime';
import { getOwnerStore } from '../core/owner-store';
import { defineRecordSet } from '../core/record-schema';
import { property } from '../core/schema-definition';
import type { Editor, EditorCommit } from '../interfaces/editor';
import type { RecordSetHandle } from '../interfaces/schema';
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

const isValidAtMs = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0;

/**
 * Define a mutable `#1` session- or document-scoped record set for storing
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

  return defineRecordSet(name, {
    fields: {
      atMs: property.number({
        required: true,
        validate: isValidAtMs,
        validationVersion: 1,
      }),
      easing: property.json({
        validate: isValidStoredEasing,
        validationVersion: 1,
      }),
      trackId: property.string({ required: true }),
      value: property.json({ required: true }),
    },
    mutable: true,
    scope,
  }) as unknown as TimelineKeyframeRecordSetHandle<TName, TScope>;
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
 * Bind a timeline track to a `#1` session or document `RecordSet` through the
 * supplied editor view. Reads and commits stay confined to that view (honoring
 * `EditorLens` projection and frozen document views), while 60-fps timeline
 * seeks never write back into `editor.update`.
 */
export function bindTimelineRecordTrack<
  TValues extends Readonly<Record<string, unknown>>,
  K extends keyof TValues,
  TRecordSet extends string | RecordSetHandle = string,
>(
  timeline: Timeline<TValues>,
  editor: EditorRuntimeCarrier,
  recordSet: TRecordSet,
  options: BindTimelineRecordTrackOptions<TValues, K, TRecordSet>
): () => void {
  const controller = getTimelineInternalController(timeline);

  if (controller.isDestroyed()) return () => {};

  const owner = getEditorRuntimeOwner(editor);

  assertEditorNotDestroyed(owner);

  const view = editor as unknown as Editor;

  const trackKey = String(options.trackId);
  const binding = controller.bindTrack(trackKey);

  const { filter, toKeyframe } = options;

  const projectFromView = () => {
    const entries = view.read((state) => {
      if (typeof recordSet === 'string') {
        return state.records.entries(recordSet);
      }

      return state.records.entries(recordSet);
    });

    const nextKeyframes: Array<TimelineKeyframe<unknown>> = [];

    for (const [id, rawRecord] of entries) {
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

  const unsubscribeCommit = view.subscribeCommit((commit: EditorCommit) => {
    if (
      commit.changed.records(recordSet).length > 0 ||
      commit.changed.hasAny('replace') ||
      commit.changed.hasAny('configuration')
    ) {
      projectFromView();
    }
  });

  const store = getOwnerStore(owner as Editor);
  let active = true;

  const unbind = () => {
    if (!active) return;
    active = false;
    unsubscribeCommit();
    binding.unbind();
    unregisterTimelineCleanup();
    store.timelineCleanups?.delete(unbind);
  };

  const unregisterTimelineCleanup = controller.registerCleanup(unbind);

  store.timelineCleanups ??= new Set();
  store.timelineCleanups.add(unbind);

  return unbind;
}
