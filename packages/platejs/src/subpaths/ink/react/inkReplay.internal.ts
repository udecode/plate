import type { InkSample } from '../../../features/ink';
import type { InkPlaced } from './inkPlacement.internal';
import { getViewPresentation } from './vnextCompat.internal';
import type { Editor } from './vnextCompat.internal';

/** Options for chronological animated playback of freehand ink marks. */
export type InkReplayOptions = Readonly<{
  /** Optional mark ids to replay; defaults to all currently placed marks. */
  ids?: readonly string[];
  /** Playback speed multiplier (`> 0`). Defaults to `1`. */
  speed?: number;
}>;

export type InkReplayController = Readonly<{
  isReplaying: () => boolean;
  start: (options?: InkReplayOptions) => boolean;
  stop: () => void;
}>;

const REPLAY_CONTROLLERS = new WeakMap<object, InkReplayController>();

export const registerInkReplayController = (
  view: Editor,
  controller: InkReplayController | null
): (() => void) => {
  const key = getViewPresentation(view);

  if (controller) {
    REPLAY_CONTROLLERS.set(key, controller);
  } else {
    REPLAY_CONTROLLERS.delete(key);
  }

  return () => {
    if (REPLAY_CONTROLLERS.get(key) === controller) {
      REPLAY_CONTROLLERS.delete(key);
    }
  };
};

export const startInkReplay = (
  view: Editor,
  options?: InkReplayOptions
): boolean =>
  REPLAY_CONTROLLERS.get(getViewPresentation(view))?.start(options) ?? false;

export const stopInkReplay = (view: Editor): void => {
  REPLAY_CONTROLLERS.get(getViewPresentation(view))?.stop();
};

const MAX_GAP_MS = 240;
const MIN_MARK_DURATION_MS = 180;
const DEFAULT_SAMPLE_STEP_MS = 16;

type ScheduledItem = Readonly<{
  durationMs: number;
  endMs: number;
  item: InkPlaced['ink'][number];
  startMs: number;
  totalSamples: number;
}>;

const countItemSamples = (item: InkPlaced['ink'][number]): number =>
  (item.strokes ?? [item.mark.samples]).reduce(
    (sum, polyline) => sum + polyline.length,
    0
  );

const sliceItemSamples = (
  item: InkPlaced['ink'][number],
  takeCount: number
): InkPlaced['ink'][number] => {
  const source = item.strokes ?? [item.mark.samples];
  const next: Array<readonly InkSample[]> = [];
  let remaining = takeCount;

  for (const polyline of source) {
    if (remaining <= 0) break;
    if (polyline.length <= remaining) {
      next.push(polyline);
      remaining -= polyline.length;
    } else {
      next.push(polyline.slice(0, Math.max(1, remaining)));
      remaining = 0;
    }
  }

  return { ...item, strokes: next };
};

/**
 * Create a 60fps chronological ink stroke playback controller for one mounted
 * `InkLayer`. Compresses long pauses between marks to `<= 240ms` so multi-minute
 * review sessions play back cleanly in seconds.
 */
export const createInkReplayController = ({
  getPainted,
  onStateChange,
  paint,
  win,
}: Readonly<{
  getPainted: () => InkPlaced['ink'];
  onStateChange: (replaying: boolean) => void;
  paint: (items: InkPlaced['ink']) => void;
  win: Window | null;
}>): InkReplayController => {
  let rafId: number | null = null;
  let active = false;
  let baseline: InkPlaced['ink'] | null = null;

  const stop = () => {
    if (rafId !== null && win) {
      win.cancelAnimationFrame(rafId);
      rafId = null;
    }
    if (!active) return;
    active = false;
    const restore = baseline;

    baseline = null;
    onStateChange(false);
    if (restore) paint(restore);
  };

  const start = (options?: InkReplayOptions): boolean => {
    const speed =
      typeof options?.speed === 'number' &&
      Number.isFinite(options.speed) &&
      options.speed > 0
        ? options.speed
        : 1;
    const all = getPainted();
    const idFilter =
      options?.ids && options.ids.length > 0 ? new Set(options.ids) : null;
    const targets = (
      idFilter ? all.filter((entry) => idFilter.has(entry.mark.id)) : all
    )
      .slice()
      .sort((a, b) => a.mark.at - b.mark.at);

    if (targets.length === 0) return false;

    stop();

    const schedule: ScheduledItem[] = [];
    let cursorMs = 0;
    let prevAt: number | null = null;

    for (const item of targets) {
      if (prevAt !== null) {
        const rawGap = Math.max(0, item.mark.at - prevAt);

        cursorMs += Math.min(MAX_GAP_MS, Math.max(60, rawGap)) / speed;
      }
      prevAt = item.mark.at;

      const totalSamples = Math.max(1, countItemSamples(item));
      const lastTime = item.mark.samples.at(-1)?.[3] ?? 0;
      const rawDuration =
        lastTime > 0
          ? Math.min(2000, Math.max(MIN_MARK_DURATION_MS, lastTime))
          : Math.max(
              MIN_MARK_DURATION_MS,
              totalSamples * DEFAULT_SAMPLE_STEP_MS
            );
      const durationMs = rawDuration / speed;

      schedule.push({
        durationMs,
        endMs: cursorMs + durationMs,
        item,
        startMs: cursorMs,
        totalSamples,
      });
      cursorMs += durationMs;
    }

    const totalMs = cursorMs;
    const staticOthers = idFilter
      ? all.filter((entry) => !idFilter.has(entry.mark.id))
      : [];

    baseline = all;
    active = true;
    onStateChange(true);

    const startedAt = performance.now();

    const tick = () => {
      rafId = null;
      if (!active) return;

      const elapsed = performance.now() - startedAt;
      const frame: Array<InkPlaced['ink'][number]> = [...staticOthers];

      for (const entry of schedule) {
        if (elapsed < entry.startMs) continue;
        if (elapsed >= entry.endMs) {
          frame.push(entry.item);
        } else {
          const t = Math.max(
            0,
            Math.min(1, (elapsed - entry.startMs) / entry.durationMs)
          );
          const count = Math.max(1, Math.ceil(entry.totalSamples * t));

          frame.push(sliceItemSamples(entry.item, count));
        }
      }

      paint(frame);

      if (elapsed >= totalMs) {
        stop();

        return;
      }

      if (win) {
        rafId = win.requestAnimationFrame(tick);
      }
    };

    tick();

    return true;
  };

  return {
    isReplaying: () => active,
    start,
    stop,
  };
};
