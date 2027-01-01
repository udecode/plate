import type { InkBox, InkSample } from '../types';

export type InkXY = readonly [x: number, y: number, ...rest: number[]];
export type InkRect = InkBox & Readonly<{ bottom: number; right: number }>;
export const FAR = Number.POSITIVE_INFINITY;
export const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value));
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
export const distance = ([ax, ay]: InkXY, [bx, by]: InkXY) =>
  Math.hypot(bx - ax, by - ay);
export const edges = (
  left: number,
  top: number,
  right: number,
  bottom: number
): InkRect => ({
  bottom,
  height: bottom - top,
  left,
  right,
  top,
  width: right - left,
});
export const rectOf = ({ height, left, top, width }: InkBox): InkRect =>
  edges(left, top, left + width, top + height);
export const boundsOf = (
  strokes: ReadonlyArray<readonly InkXY[]>,
  radius = 0
): InkRect => {
  let [left, top, right, bottom] = [FAR, FAR, -FAR, -FAR];
  for (const stroke of strokes) {
    for (const [x, y] of stroke) {
      left = Math.min(left, x);
      top = Math.min(top, y);
      right = Math.max(right, x);
      bottom = Math.max(bottom, y);
    }
  }
  return edges(left - radius, top - radius, right + radius, bottom + radius);
};
export const shifted = (
  { bottom, left, right, top }: InkRect,
  dx: number,
  dy: number
): InkRect => edges(left + dx, top + dy, right + dx, bottom + dy);
export const unionOf = (boxes: readonly InkBox[]): InkRect | null =>
  boxes.length === 0
    ? null
    : edges(
        Math.min(...boxes.map(({ left }) => left)),
        Math.min(...boxes.map(({ top }) => top)),
        Math.max(...boxes.map(({ left, width }) => left + width)),
        Math.max(...boxes.map(({ height, top }) => top + height))
      );
export const intersect = (a: InkRect, b: InkRect): InkRect =>
  edges(
    Math.max(a.left, b.left),
    Math.max(a.top, b.top),
    Math.min(a.right, b.right),
    Math.min(a.bottom, b.bottom)
  );
export const isEmpty = ({ height, width }: Pick<InkBox, 'height' | 'width'>) =>
  !(width > 0 && height > 0);
export const isWithin = (inner: InkRect, outer: InkRect) =>
  inner.left >= outer.left &&
  inner.right <= outer.right &&
  inner.top >= outer.top &&
  inner.bottom <= outer.bottom;
export const distanceToRect = (
  [x, y]: InkXY,
  { bottom, left, right, top }: InkRect
) =>
  Math.hypot(
    Math.max(left - x, 0, x - right),
    Math.max(top - y, 0, y - bottom)
  );
export const distanceToSegment = (
  [x, y]: InkXY,
  [ax, ay]: InkXY,
  [bx, by]: InkXY
) => {
  const [vx, vy] = [bx - ax, by - ay];
  const length = vx * vx + vy * vy;
  const t =
    length === 0 ? 0 : clamp(((x - ax) * vx + (y - ay) * vy) / length, 0, 1);
  return Math.hypot(x - ax - vx * t, y - ay - vy * t);
};
export const segmentGap = (a: InkXY, b: InkXY, c: InkXY, d: InkXY) => {
  const side = (p: InkXY, q: InkXY, r: InkXY) =>
    (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  return side(c, d, a) * side(c, d, b) < 0 && side(a, b, c) * side(a, b, d) < 0
    ? 0
    : Math.min(
        distanceToSegment(a, c, d),
        distanceToSegment(b, c, d),
        distanceToSegment(c, a, b),
        distanceToSegment(d, a, b)
      );
};
export const strokeEnters = (
  points: readonly InkXY[],
  radius: number,
  bounds: InkRect
) => {
  const { bottom, left, right, top } = bounds;
  const corners: readonly InkXY[] = [
    [left, top],
    [right, top],
    [right, bottom],
    [left, bottom],
  ];
  return points.some((a, at) => {
    const b = points[at + 1] ?? a;
    const isAway =
      Math.max(a[0], b[0]) <= left - radius ||
      Math.min(a[0], b[0]) >= right + radius ||
      Math.max(a[1], b[1]) <= top - radius ||
      Math.min(a[1], b[1]) >= bottom + radius;
    if (isAway) return false;
    return (
      distanceToRect(a, bounds) < radius ||
      corners.some(
        (corner, side) =>
          segmentGap(a, b, corner, corners[(side + 1) % 4]) < radius
      )
    );
  });
};
export const isInside = (polygon: readonly InkXY[], [x, y]: InkXY) => {
  let winding = 0;
  for (const [index, [ax, ay]] of polygon.entries()) {
    const [bx, by] = polygon[(index + 1) % polygon.length];
    const side = (bx - ax) * (y - ay) - (by - ay) * (x - ax);
    if (ay <= y && by > y && side > 0) winding += 1;
    if (ay > y && by <= y && side < 0) winding -= 1;
  }
  return winding !== 0;
};
export const pathLength = (points: readonly InkXY[]) =>
  points.reduce(
    (sum, point, at) => sum + distance(points[Math.max(0, at - 1)], point),
    0
  );
export const densify = (
  samples: readonly InkSample[],
  step: number
): InkSample[] =>
  samples.flatMap((sample, at) => {
    const last = samples[Math.max(0, at - 1)];
    const count = Math.max(1, Math.ceil(distance(last, sample) / step));
    return Array.from({ length: count }, (_, i): InkSample => {
      const t = (i + 1) / count;
      return [
        lerp(last[0], sample[0], t),
        lerp(last[1], sample[1], t),
        lerp(last[2], sample[2], t),
        lerp(last[3], sample[3], t),
      ];
    });
  });

/**
 * Whether a stroke goes one way along an axis: straight for most of its
 * length, and never back further than a third of a line of text.
 */
export const isOneWay = (
  points: readonly InkXY[],
  axis: 0 | 1,
  share: number,
  lineHeight: number
) => {
  const span = (points.at(-1)?.[axis] ?? 0) - points[0][axis];
  let furthest = -FAR;
  return (
    span !== 0 &&
    Math.abs(span) >= share * pathLength(points) &&
    points.every((point) => {
      const at = point[axis] * Math.sign(span);
      furthest = Math.max(furthest, at);
      return furthest - at <= 0.35 * lineHeight;
    })
  );
};
/** Moves samples, with their pressure and time. */
export const mapSamples = (
  samples: readonly InkSample[],
  to: (at: InkSample) => InkXY
): InkSample[] =>
  samples.map((at) => {
    const [x, y] = to(at);
    return [x, y, at[2], at[3]];
  });
export const averageHeight = (lines: readonly InkBox[]) =>
  lines.reduce((sum, { height }) => sum + height, 0) / (lines.length || 1);
