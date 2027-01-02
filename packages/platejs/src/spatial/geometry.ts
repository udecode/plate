export type Vec2 = Readonly<Record<'x' | 'y', number>>;
export type AABB = Readonly<Record<'minX' | 'minY' | 'maxX' | 'maxY', number>>;

export type Rect = Vec2 & Readonly<{ height: number; width: number }>;

const GEOMETRY_EPS = 1e-9;

export const isFiniteAabb = ({ minX, minY, maxX, maxY }: AABB) =>
  Number.isFinite(minX) &&
  Number.isFinite(minY) &&
  Number.isFinite(maxX) &&
  Number.isFinite(maxY) &&
  minX <= maxX &&
  minY <= maxY;

export const aabbFromRect = (rect: Rect): AABB => ({
  maxX: rect.x + rect.width,
  maxY: rect.y + rect.height,
  minX: rect.x,
  minY: rect.y,
});

export const rectFromAabb = (bounds: AABB): Rect => ({
  height: bounds.maxY - bounds.minY,
  width: bounds.maxX - bounds.minX,
  x: bounds.minX,
  y: bounds.minY,
});

export const aabbEquals = (a: AABB, b: AABB): boolean =>
  a.minX === b.minX &&
  a.minY === b.minY &&
  a.maxX === b.maxX &&
  a.maxY === b.maxY;

export const aabbIntersects = (a: AABB, b: AABB): boolean =>
  a.minX <= b.maxX && b.minX <= a.maxX && a.minY <= b.maxY && b.minY <= a.maxY;

export const aabbContains = (outer: AABB, inner: AABB): boolean =>
  outer.minX <= inner.minX &&
  outer.minY <= inner.minY &&
  outer.maxX >= inner.maxX &&
  outer.maxY >= inner.maxY;

export const aabbExpand = (bounds: AABB, margin: number): AABB => ({
  maxX: bounds.maxX + margin,
  maxY: bounds.maxY + margin,
  minX: bounds.minX - margin,
  minY: bounds.minY - margin,
});

const distancePointToSegment = (point: Vec2, a: Vec2, b: Vec2): number => {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;

  if (lenSq === 0) return Math.hypot(point.x - a.x, point.y - a.y);

  const t = Math.max(
    0,
    Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / lenSq)
  );

  return Math.hypot(point.x - (a.x + t * dx), point.y - (a.y + t * dy));
};

export const lineSide = (from: Vec2, to: Vec2, at: Vec2) =>
  (to.x - from.x) * (at.y - from.y) - (to.y - from.y) * (at.x - from.x);

const crosses = (a: Vec2, b: Vec2, c: Vec2, d: Vec2) =>
  lineSide(c, d, a) * lineSide(c, d, b) < 0 &&
  lineSide(a, b, c) * lineSide(a, b, d) < 0;

export const segmentGap = (from: Vec2, to: Vec2, start: Vec2, end: Vec2) =>
  crosses(from, to, start, end)
    ? 0
    : Math.min(
        distancePointToSegment(from, start, end),
        distancePointToSegment(to, start, end),
        distancePointToSegment(start, from, to),
        distancePointToSegment(end, from, to)
      );
function pointInPolygon(point: Vec2, polygon: readonly Vec2[]) {
  let inside = false;
  let a = polygon.at(-1);
  if (!a) return false;
  for (const b of polygon) {
    if (distancePointToSegment(point, a, b) <= GEOMETRY_EPS) return true;
    if (
      a.y > point.y !== b.y > point.y &&
      point.x < ((b.x - a.x) * (point.y - a.y)) / (b.y - a.y) + a.x
    ) {
      inside = !inside;
    }
    a = b;
  }
  return inside;
}
function clip(a: Vec2, b: Vec2, box: AABB, strict = false) {
  let enter = 0;
  let exit = 1;
  for (const axis of ['x', 'y'] as const) {
    const lo = axis === 'x' ? box.minX : box.minY;
    const hi = axis === 'x' ? box.maxX : box.maxY;
    const d = b[axis] - a[axis];
    if (!d) {
      if (a[axis] < lo || a[axis] > hi) return false;
      continue;
    }
    const inv = 1 / d;
    const u = (lo - a[axis]) * inv;
    const v = (hi - a[axis]) * inv;
    enter = Math.max(enter, Math.min(u, v));
    exit = Math.min(exit, Math.max(u, v));
    if (exit < enter) return false;
  }
  if (!strict) return true;
  const mid = (enter + exit) / 2;
  const x = a.x + (b.x - a.x) * mid;
  const y = a.y + (b.y - a.y) * mid;
  return (
    x > box.minX + GEOMETRY_EPS &&
    x < box.maxX - GEOMETRY_EPS &&
    y > box.minY + GEOMETRY_EPS &&
    y < box.maxY - GEOMETRY_EPS
  );
}
export const segmentIntersectsAabb = (a: Vec2, b: Vec2, box: AABB) =>
  clip(a, b, box);
export function boundsOf<T>(
  items: Iterable<T>,
  boxOf: (item: T) => AABB
): AABB {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const item of items) {
    const b = boxOf(item);
    minX = Math.min(minX, b.minX);
    minY = Math.min(minY, b.minY);
    maxX = Math.max(maxX, b.maxX);
    maxY = Math.max(maxY, b.maxY);
  }
  return { minX, minY, maxX, maxY };
}
export const polygonBounds = (points: readonly Vec2[]) =>
  boundsOf(points, ({ x, y }) => ({ minX: x, minY: y, maxX: x, maxY: y }));

function segmentContainedInPolygon(a: Vec2, b: Vec2, polygon: readonly Vec2[]) {
  if (!pointInPolygon(a, polygon) || !pointInPolygon(b, polygon)) return false;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  if (Math.hypot(dx, dy) <= GEOMETRY_EPS) return true;
  const cuts = [0, 1];
  let prev = polygon.at(-1);
  if (!prev) return false;
  for (const d of polygon) {
    const c = prev;
    prev = d;
    const denom = dx * (d.y - c.y) - dy * (d.x - c.x);
    if (Math.abs(denom) <= GEOMETRY_EPS) continue;
    const t = lineSide(c, d, a) / denom;
    const u = -lineSide(a, b, c) / denom;
    if (
      t > GEOMETRY_EPS &&
      t < 1 - GEOMETRY_EPS &&
      u >= -GEOMETRY_EPS &&
      u <= 1 + GEOMETRY_EPS
    ) {
      cuts.push(t);
    }
  }
  cuts.sort((p, q) => p - q);
  for (let i = 1; i < cuts.length; i += 1) {
    const mid = (cuts[i - 1] + cuts[i]) / 2;
    if (!pointInPolygon({ x: a.x + dx * mid, y: a.y + dy * mid }, polygon)) {
      return false;
    }
  }
  return true;
}
export function polygonMatches(
  polygon: readonly Vec2[],
  bounds: AABB,
  contain: boolean
) {
  const { minX: x, minY: y, maxX: right, maxY: bottom } = bounds;
  const corners = [
    { x, y },
    { x: right, y },
    { x: right, y: bottom },
    { x, y: bottom },
  ];
  if (!contain && corners.some((p) => pointInPolygon(p, polygon))) return true;
  if (contain && (right - x <= GEOMETRY_EPS || bottom - y <= GEOMETRY_EPS)) {
    return segmentContainedInPolygon(corners[0], corners[2], polygon);
  }
  let prev = polygon.at(-1);
  if (!prev) return false;
  for (const p of polygon) {
    if (clip(prev, p, bounds, contain)) return !contain;
    prev = p;
  }
  return (
    contain &&
    corners.every((p, i) =>
      segmentContainedInPolygon(p, corners[(i + 1) % 4], polygon)
    )
  );
}
