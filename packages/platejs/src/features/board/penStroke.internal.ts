// Pen stroke helpers adapted from perfect-freehand (MIT). See THIRD_PARTY_NOTICES.md.
import { getStroke } from 'perfect-freehand';

/** A point of a pen line, with its pressure from 0 to 1. */
export type PenPoint = readonly [x: number, y: number, pressure: number];

/**
 * How perfect-freehand draws a pen line: `size` is its width at half
 * pressure, `thinning` how much thinner it draws as pressure falls, and
 * `streamline` how far, from 0 to 1, it pulls the line off its points toward
 * a smoother path.
 */
export type PenShape = Readonly<{
  size: number;
  streamline: number;
  thinning: number;
}>;

const RATE_OF_PRESSURE_CHANGE = 0.275;

const round = (value: number) => Math.round(value * 100) / 100;

const curvedPathOf = (outline: readonly number[][]) => {
  const [first] = outline;

  if (!first) return '';

  let path = `M${round(first[0])},${round(first[1])}Q`;

  for (let at = 0; at < outline.length - 1; at++) {
    const [ax, ay] = outline[at];
    const [bx, by] = outline[at + 1];

    path += `${round(ax)},${round(ay)} ${round((ax + bx) / 2)},${round(
      (ay + by) / 2
    )} `;
  }

  return `${path}Z`;
};

/**
 * The outline of a pen line through `points`, drawn in the given pen shape, as
 * an SVG path of curves through the midpoints of its outline points.
 * `last` draws the line's end at its last point, for a finished line.
 */
export const strokeOutline = (
  points: readonly PenPoint[],
  { size, streamline, thinning }: PenShape,
  last: boolean
) =>
  curvedPathOf(
    getStroke(
      points.map(([x, y, pressure]) => ({ pressure, x, y })),
      {
        last,
        simulatePressure: false,
        size,
        smoothing: 0.5,
        streamline,
        thinning,
      }
    )
  );

export const simulatedPressure = (
  previous: number,
  distance: number,
  size: number
) => {
  const speed = Math.min(1, distance / size);

  return Math.min(
    1,
    previous +
      (Math.min(1, 1 - speed) - previous) * speed * RATE_OF_PRESSURE_CHANGE
  );
};

type Place = Readonly<{ x: number; y: number }>;

const distanceToSegment = (at: Place, from: Place, to: Place) => {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const length = dx * dx + dy * dy;
  const along =
    length === 0
      ? 0
      : Math.min(
          1,
          Math.max(0, ((at.x - from.x) * dx + (at.y - from.y) * dy) / length)
        );

  return Math.hypot(at.x - from.x - along * dx, at.y - from.y - along * dy);
};

export const lineSide = (from: Place, to: Place, at: Place) =>
  (to.x - from.x) * (at.y - from.y) - (to.y - from.y) * (at.x - from.x);

const crosses = (a: Place, b: Place, c: Place, d: Place) =>
  lineSide(c, d, a) * lineSide(c, d, b) < 0 &&
  lineSide(a, b, c) * lineSide(a, b, d) < 0;

export const segmentGap = (from: Place, to: Place, start: Place, end: Place) =>
  crosses(from, to, start, end)
    ? 0
    : Math.min(
        distanceToSegment(from, start, end),
        distanceToSegment(to, start, end),
        distanceToSegment(start, from, to),
        distanceToSegment(end, from, to)
      );
