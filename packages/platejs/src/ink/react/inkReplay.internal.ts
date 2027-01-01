import type { Editor } from '../../core';
import { createInkPort } from '../inkImageRendererPort.internal';
import { clamp } from '../lib/inkGeometry.internal';
import {
  type InkPainter,
  type InkPlaced,
  type InkPlacer,
  strokesOf,
} from './inkPaint.internal';
import { inkStateOf } from './inkState.internal';

/** Options for replaying ink in the order it was drawn. */
export type InkReplayOptions = Readonly<{
  /** The marks to replay. All of them when omitted or empty. */
  ids?: readonly string[];
  /** How many times faster than drawn. Defaults to `1`. */
  speed?: number;
}>;
const replays =
  /*#__PURE__*/
  createInkPort<
    Readonly<{
      start: (options?: InkReplayOptions) => boolean;
      stop: () => void;
    }>
  >();
const beginning = (item: InkPlaced, count: number): InkPlaced => {
  let left = count;
  const strokes = strokesOf(item).map((samples) => {
    const part = samples.slice(0, Math.max(0, left));
    left -= samples.length;
    return part;
  });
  return { ...item, strokes: strokes.filter(({ length }) => length > 0) };
};
export const createInkReplay = (
  editor: Editor,
  painter: InkPainter,
  placed: InkPlacer['placed']
) => {
  let frameId = 0;
  let isOn = false;
  const stop = () => {
    if (!isOn) return;
    isOn = false;
    cancelAnimationFrame(frameId);
    inkStateOf(editor).set({ replaying: false });
    painter.paint(placed());
  };
  const start = ({ ids = [], speed = 1 }: InkReplayOptions = {}) => {
    const rate = speed > 0 && Number.isFinite(speed) ? speed : 1;
    const isReplayed = ({ mark }: InkPlaced) =>
      ids.length === 0 || ids.includes(mark.id);
    const items = placed()
      .filter(isReplayed)
      .sort((a, b) => a.mark.at - b.mark.at);
    const others = placed().filter((item) => !isReplayed(item));
    if (items.length === 0) return false;
    stop();
    let end = 0;
    const parts = items.map((item, index) => {
      const { at, samples } = item.mark;
      const pause =
        index > 0 ? clamp(at - items[index - 1].mark.at, 60, 240) : 0;
      const count = strokesOf(item).flat().length;
      const from = end + pause;
      const lasted = samples.at(-1)?.[3] || count * 16;
      end = from + clamp(lasted, 180, 2000);
      return { count, from, item, to: end };
    });
    const startedAt = performance.now();
    const show = () => {
      const now = (performance.now() - startedAt) * rate;
      if (now >= end) {
        stop();
        return;
      }
      const shown = parts
        .filter(({ from }) => now >= from)
        .map(({ count, from, item, to }) =>
          now >= to
            ? item
            : beginning(
                item,
                Math.ceil((count * (now - from)) / (to - from)) || 1
              )
        );
      painter.paint([...others, ...shown]);
      frameId = requestAnimationFrame(show);
    };
    isOn = true;
    inkStateOf(editor).set({ replaying: true });
    show();
    return true;
  };
  const unregister = replays.register(editor, { start, stop });
  return {
    destroy: () => {
      stop();
      unregister();
    },
    stop,
  };
};

/** Draws marks again in the order they were drawn. Returns `false` when none is on the page. */
export const inkReplayMarks = (
  editor: Editor,
  options?: InkReplayOptions
): boolean => replays.get(editor)?.start(options) ?? false;

/** Ends a replay and shows all ink. */
export const inkStopReplay = (editor: Editor): void =>
  replays.get(editor)?.stop();
