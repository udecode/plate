// Pen stroke helpers adapted from perfect-freehand (MIT). See THIRD_PARTY_NOTICES.md.
import { getStrokeOutlinePoints, getStrokePoints } from 'perfect-freehand';

const RATE_OF_PRESSURE_CHANGE = 0.275;

/** A point of a pen line, with its pressure from 0 to 1. */
export type PenPoint = readonly [x: number, y: number, pressure: number];

const round = (value: number) => Math.round(value * 100) / 100;

const polygonPathOf = (outline: ReadonlyArray<readonly number[]>) =>
  outline.length === 0
    ? ''
    : `M${outline.map(([x, y]) => `${round(x)},${round(y)}`).join('L')}Z`;

const POLYGON_SCALE = 100;

const unscaled = (outline: readonly number[][]) =>
  outline.map(([x, y]) => [x / POLYGON_SCALE, y / POLYGON_SCALE] as const);

export type StrokePolygonShape = Readonly<{
  flatEnds?: boolean;
  size: number;
  thinning: number;
}>;

const convexCurvedPathOf = (
  outline: ReadonlyArray<readonly number[]>,
  maxFillet: number
) => {
  const count = outline.length;

  if (count === 0) return '';
  if (count < 3) return polygonPathOf(outline);

  let twiceArea = 0;

  for (let i = 0; i < count; i += 1) {
    const [ax, ay] = outline[i];
    const [bx, by] = outline[(i + 1) % count];

    twiceArea += ax * by - bx * ay;
  }

  const sign = twiceArea >= 0 ? 1 : -1;
  const parts: string[] = [];

  for (let i = 0; i < count; i += 1) {
    const prev = outline[(i - 1 + count) % count];
    const curr = outline[i];
    const next = outline[(i + 1) % count];
    const ax = curr[0] - prev[0];
    const ay = curr[1] - prev[1];
    const bx = next[0] - curr[0];
    const by = next[1] - curr[1];
    const lenA = Math.hypot(ax, ay);
    const lenB = Math.hypot(bx, by);
    const cross = (ax * by - ay * bx) * sign;

    if (cross > 0 && lenA > 0 && lenB > 0) {
      const fillet = Math.min(lenA * 0.45, lenB * 0.45, maxFillet);
      const inX = curr[0] - (ax / lenA) * fillet;
      const inY = curr[1] - (ay / lenA) * fillet;
      const outX = curr[0] + (bx / lenB) * fillet;
      const outY = curr[1] + (by / lenB) * fillet;

      parts.push(
        parts.length === 0
          ? `M${round(inX)},${round(inY)}`
          : `L${round(inX)},${round(inY)}`,
        `Q${round(curr[0])},${round(curr[1])} ${round(outX)},${round(outY)}`
      );
    } else {
      parts.push(
        parts.length === 0
          ? `M${round(curr[0])},${round(curr[1])}`
          : `L${round(curr[0])},${round(curr[1])}`
      );
    }
  }

  return `${parts.join('')}Z`;
};

export const strokeCurvedPolygon = (
  points: readonly PenPoint[],
  shape: StrokePolygonShape,
  last: boolean
) => {
  const outline = strokePolygonPoints(points, shape, last);

  return shape.flatEnds
    ? polygonPathOf(outline)
    : convexCurvedPathOf(outline, shape.size * 0.35);
};

export const strokePolygonPoints = (
  points: readonly PenPoint[],
  { flatEnds, size, thinning }: StrokePolygonShape,
  last: boolean
) =>
  unscaled(
    getStrokeOutlinePoints(
      getStrokePoints(
        points.map(([x, y, pressure]) => ({
          pressure,
          x: x * POLYGON_SCALE,
          y: y * POLYGON_SCALE,
        })),
        { size: 0, streamline: 0 }
      ),
      {
        ...(flatEnds
          ? { end: { cap: false, taper: 0 }, start: { cap: false, taper: 0 } }
          : {}),
        last,
        simulatePressure: false,
        size: size * POLYGON_SCALE,
        smoothing: 0,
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

const lineSide = (from: Place, to: Place, at: Place) =>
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

export const windsAround = (polygon: readonly Place[], at: Place) => {
  let winding = 0;

  for (const [index, from] of polygon.entries()) {
    const to = polygon[(index + 1) % polygon.length];
    const side = lineSide(from, to, at);

    if (from.y <= at.y && to.y > at.y && side > 0) winding += 1;
    if (from.y > at.y && to.y <= at.y && side < 0) winding -= 1;
  }

  return winding !== 0;
};
