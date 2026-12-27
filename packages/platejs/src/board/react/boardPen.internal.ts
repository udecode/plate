import type { BoardPlace } from '..';
import { type BoardInkPoint, boardStrokePen } from '../boardStroke.internal';
import type { BoardStyleSize } from '../boardStyle.internal';
import { simulatedPressure, strokeOutline } from '../penStroke.internal';
import type { BoardStyle, BoardViewCore } from './boardViewTypes.internal';

export type PenGesture = {
  kind: 'pen';
  path: SVGPathElement;
  points: BoardInkPoint[];
  pointer: BoardPlace;
  straight?: {
    anchor: BoardInkPoint;
    base: readonly BoardInkPoint[];
    heading: number | null;
  };
  strokeWidth: BoardStyleSize;
  style: BoardStyle;
};
const PRESS_PRESSURE = 0.5;
const STRAIGHT_LOCK_PX = 16;
const STRAIGHT_STEP_MIN = 3;

export const addPenPoint = (
  points: BoardInkPoint[],
  at: BoardPlace,
  event: PointerEvent,
  size: number
) => {
  const last = points.at(-1);
  const distance = last ? Math.hypot(at.x - last[0], at.y - last[1]) : 0;

  if (last && distance === 0) return;

  let pressure = PRESS_PRESSURE;

  if (event.pointerType === 'pen') {
    pressure = Math.min(1, Math.max(0, event.pressure));
  } else if (last) {
    pressure = simulatedPressure(last[2], distance, size);
  }
  points.push([at.x, at.y, pressure]);
};

const straightRun = (
  anchor: BoardInkPoint,
  tip: BoardPlace,
  pressure: number,
  step: number
): BoardInkPoint[] => {
  const dx = tip.x - anchor[0];
  const dy = tip.y - anchor[1];
  const length = Math.hypot(dx, dy);

  if (length === 0) return [];

  const count = Math.max(1, Math.ceil(length / step));
  const out: BoardInkPoint[] = [];

  for (let i = 1; i <= count; i++) {
    const t = i / count;

    out.push([anchor[0] + dx * t, anchor[1] + dy * t, pressure]);
  }

  return out;
};

export const drawPen = ({ path, points, strokeWidth }: PenGesture) => {
  path.setAttribute(
    'd',
    strokeOutline(points, boardStrokePen(strokeWidth), false)
  );
};

export const extendPen = (
  core: BoardViewCore,
  active: PenGesture,
  event: PointerEvent
) => {
  const pen = boardStrokePen(active.strokeWidth);

  if (event.shiftKey) {
    if (!active.straight) {
      const anchor = active.points.at(-1);

      if (!anchor) return;
      active.straight = {
        anchor,
        base: active.points.slice(),
        heading: null,
      };
    }

    const at = core.boardPointAt({ x: event.clientX, y: event.clientY });
    const { anchor, base } = active.straight;
    const dx = at.x - anchor[0];
    const dy = at.y - anchor[1];
    const distance = Math.hypot(dx, dy);
    const lockDistance = STRAIGHT_LOCK_PX / core.state().camera.zoom;

    if (active.straight.heading === null && distance >= lockDistance) {
      active.straight.heading =
        Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);
    }

    const { heading } = active.straight;

    if (heading === null) return;

    const cos = Math.cos(heading);
    const sin = Math.sin(heading);
    const projected = Math.max(0, dx * cos + dy * sin);
    const tip = {
      x: anchor[0] + cos * projected,
      y: anchor[1] + sin * projected,
    };
    const pressure =
      event.pointerType === 'pen'
        ? Math.min(1, Math.max(0, event.pressure))
        : anchor[2];

    active.points = [
      ...base,
      ...straightRun(
        anchor,
        tip,
        pressure,
        Math.max(STRAIGHT_STEP_MIN, pen.size * 0.5)
      ),
    ];

    return;
  }

  active.straight = undefined;
  const coalesced = event.getCoalescedEvents?.();
  const samples = coalesced && coalesced.length > 0 ? coalesced : [event];

  for (const sample of samples) {
    addPenPoint(
      active.points,
      core.boardPointAt({ x: sample.clientX, y: sample.clientY }),
      sample,
      pen.size
    );
  }
};
