/** Two-dimensional point or vector in canvas coordinates. */
export type Vec2 = Readonly<{
  x: number;
  y: number;
}>;

/** Axis-aligned bounding box defined by inclusive minimum and maximum coordinates. */
export type AABB = Readonly<{
  maxX: number;
  maxY: number;
  minX: number;
  minY: number;
}>;

/** Rectangle defined by top-left origin `(x, y)` and non-negative `width` and `height`. */
export type Rect = Readonly<{
  height: number;
  width: number;
  x: number;
  y: number;
}>;

/** Axis-aligned side of a bounding box used for connector ports and routing stubs. */
export type CardinalSide = 'bottom' | 'left' | 'right' | 'top';

/** Closed 2D shape outline supported for nearest-point projection and connector outline snapping. */
export type OutlineShape =
  | Readonly<{ bounds: AABB; kind: 'diamond' }>
  | Readonly<{ bounds: AABB; kind: 'ellipse' }>
  | Readonly<{ bounds: AABB; kind: 'rect' }>
  | Readonly<{ bounds: AABB; kind: 'triangle' }>
  | Readonly<{ kind: 'polygon'; points: readonly Vec2[] }>;

/** Closest point projected onto a shape outline along with its Euclidean distance from the query point. */
export type NearestOutlinePoint = Readonly<{
  distance: number;
  point: Vec2;
}>;

const GEOMETRY_EPS = 1e-9;

/** Return whether both coordinates of a 2D point are finite numbers. */
export const isFiniteVec2 = (point: Vec2): boolean =>
  Number.isFinite(point.x) && Number.isFinite(point.y);

/** Return whether an AABB has finite coordinates with `minX <= maxX` and `minY <= maxY`. */
export const isFiniteAabb = (bounds: AABB): boolean =>
  Number.isFinite(bounds.minX) &&
  Number.isFinite(bounds.minY) &&
  Number.isFinite(bounds.maxX) &&
  Number.isFinite(bounds.maxY) &&
  bounds.minX <= bounds.maxX &&
  bounds.minY <= bounds.maxY;

/** Convert an origin-and-size rectangle into an axis-aligned bounding box. */
export const aabbFromRect = (rect: Rect): AABB => ({
  maxX: rect.x + rect.width,
  maxY: rect.y + rect.height,
  minX: rect.x,
  minY: rect.y,
});

/** Convert an axis-aligned bounding box into an origin-and-size rectangle. */
export const rectFromAabb = (bounds: AABB): Rect => ({
  height: bounds.maxY - bounds.minY,
  width: bounds.maxX - bounds.minX,
  x: bounds.minX,
  y: bounds.minY,
});

/** Return whether two AABBs have identical min and max coordinates. */
export const aabbEquals = (a: AABB, b: AABB): boolean =>
  a.minX === b.minX &&
  a.minY === b.minY &&
  a.maxX === b.maxX &&
  a.maxY === b.maxY;

/** Return whether two AABBs overlap, including shared edges or corners. */
export const aabbIntersects = (a: AABB, b: AABB): boolean =>
  a.minX <= b.maxX && b.minX <= a.maxX && a.minY <= b.maxY && b.minY <= a.maxY;

/** Return whether `outer` fully encloses `inner`, including touching boundaries. */
export const aabbContains = (outer: AABB, inner: AABB): boolean =>
  outer.minX <= inner.minX &&
  outer.minY <= inner.minY &&
  outer.maxX >= inner.maxX &&
  outer.maxY >= inner.maxY;

/** Inflate an AABB outward on all four sides by `margin` (or inset when negative). */
export const aabbExpand = (bounds: AABB, margin: number): AABB => ({
  maxX: bounds.maxX + margin,
  maxY: bounds.maxY + margin,
  minX: bounds.minX - margin,
  minY: bounds.minY - margin,
});

/** Return the smallest AABB enclosing both input boxes. */
export const aabbUnion = (a: AABB, b: AABB): AABB => ({
  maxX: Math.max(a.maxX, b.maxX),
  maxY: Math.max(a.maxY, b.maxY),
  minX: Math.min(a.minX, b.minX),
  minY: Math.min(a.minY, b.minY),
});

/** Compute the area of an AABB, clamping degenerate negative spans to zero. */
export const aabbArea = (bounds: AABB): number =>
  Math.max(0, bounds.maxX - bounds.minX) *
  Math.max(0, bounds.maxY - bounds.minY);

/** Return whether a point lies inside or on the boundary of an AABB. */
export const pointInAabb = (point: Vec2, bounds: AABB): boolean =>
  point.x >= bounds.minX &&
  point.x <= bounds.maxX &&
  point.y >= bounds.minY &&
  point.y <= bounds.maxY;

const closestPointOnSegment = (
  point: Vec2,
  a: Vec2,
  b: Vec2
): NearestOutlinePoint => {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;

  if (lenSq === 0) {
    return {
      distance: Math.hypot(point.x - a.x, point.y - a.y),
      point: a,
    };
  }

  const t = Math.max(
    0,
    Math.min(1, ((point.x - a.x) * dx + (point.y - a.y) * dy) / lenSq)
  );
  const cx = a.x + t * dx;
  const cy = a.y + t * dy;

  return {
    distance: Math.hypot(point.x - cx, point.y - cy),
    point: { x: cx, y: cy },
  };
};

/** Compute the shortest Euclidean distance from a point to the finite segment `[a, b]`. */
export const distancePointToSegment = (point: Vec2, a: Vec2, b: Vec2): number =>
  closestPointOnSegment(point, a, b).distance;

const pointOnSegment = (point: Vec2, a: Vec2, b: Vec2): boolean => {
  const minX = Math.min(a.x, b.x) - GEOMETRY_EPS;
  const maxX = Math.max(a.x, b.x) + GEOMETRY_EPS;
  const minY = Math.min(a.y, b.y) - GEOMETRY_EPS;
  const maxY = Math.max(a.y, b.y) + GEOMETRY_EPS;

  if (point.x < minX || point.x > maxX || point.y < minY || point.y > maxY) {
    return false;
  }

  return distancePointToSegment(point, a, b) <= GEOMETRY_EPS;
};

/** Return whether a point lies inside or on the boundary of a closed polygon. */
export const pointInPolygon = (
  point: Vec2,
  polygon: readonly Vec2[]
): boolean => {
  const count = polygon.length;

  if (count < 3) return false;

  let inside = false;
  let j = count - 1;

  for (let i = 0; i < count; i += 1) {
    const a = polygon[i];
    const b = polygon[j];

    if (pointOnSegment(point, a, b)) return true;

    const crosses =
      a.y > point.y !== b.y > point.y &&
      point.x < ((b.x - a.x) * (point.y - a.y)) / (b.y - a.y) + a.x;

    if (crosses) inside = !inside;
    j = i;
  }

  return inside;
};

const clipSegmentToAabb = (
  from: Vec2,
  to: Vec2,
  bounds: AABB
): readonly [number, number] | null => {
  let tMin = 0;
  let tMax = 1;
  const dx = to.x - from.x;
  const dy = to.y - from.y;

  if (dx === 0) {
    if (from.x < bounds.minX || from.x > bounds.maxX) return null;
  } else {
    const inv = 1 / dx;
    const t1 = (bounds.minX - from.x) * inv;
    const t2 = (bounds.maxX - from.x) * inv;

    tMin = Math.max(tMin, Math.min(t1, t2));
    tMax = Math.min(tMax, Math.max(t1, t2));

    if (tMin > tMax) return null;
  }

  if (dy === 0) {
    if (from.y < bounds.minY || from.y > bounds.maxY) return null;
  } else {
    const inv = 1 / dy;
    const t1 = (bounds.minY - from.y) * inv;
    const t2 = (bounds.maxY - from.y) * inv;

    tMin = Math.max(tMin, Math.min(t1, t2));
    tMax = Math.min(tMax, Math.max(t1, t2));

    if (tMin > tMax) return null;
  }

  return [tMin, tMax];
};

/** Return whether the finite segment `[from, to]` intersects or touches an AABB. */
export const segmentIntersectsAabb = (
  from: Vec2,
  to: Vec2,
  bounds: AABB
): boolean => clipSegmentToAabb(from, to, bounds) !== null;

const cross2 = (a: Vec2, b: Vec2, c: Vec2): number =>
  (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);

/** Return whether two finite line segments intersect or share a boundary point. */
export const segmentIntersectsSegment = (
  a1: Vec2,
  a2: Vec2,
  b1: Vec2,
  b2: Vec2
): boolean => {
  if (
    Math.max(a1.x, a2.x) < Math.min(b1.x, b2.x) - GEOMETRY_EPS ||
    Math.max(b1.x, b2.x) < Math.min(a1.x, a2.x) - GEOMETRY_EPS ||
    Math.max(a1.y, a2.y) < Math.min(b1.y, b2.y) - GEOMETRY_EPS ||
    Math.max(b1.y, b2.y) < Math.min(a1.y, a2.y) - GEOMETRY_EPS
  ) {
    return false;
  }

  const o1 = cross2(a1, a2, b1);
  const o2 = cross2(a1, a2, b2);
  const o3 = cross2(b1, b2, a1);
  const o4 = cross2(b1, b2, a2);

  if (
    ((o1 > 0 && o2 < 0) || (o1 < 0 && o2 > 0)) &&
    ((o3 > 0 && o4 < 0) || (o3 < 0 && o4 > 0))
  ) {
    return true;
  }

  return (
    pointOnSegment(b1, a1, a2) ||
    pointOnSegment(b2, a1, a2) ||
    pointOnSegment(a1, b1, b2) ||
    pointOnSegment(a2, b1, b2)
  );
};

/** Compute the tightest AABB enclosing a polygon's vertices, or `null` when empty. */
export const polygonBounds = (polygon: readonly Vec2[]): AABB | null => {
  if (polygon.length === 0) return null;

  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  for (const point of polygon) {
    if (point.x < minX) minX = point.x;
    if (point.y < minY) minY = point.y;
    if (point.x > maxX) maxX = point.x;
    if (point.y > maxY) maxY = point.y;
  }

  return { maxX, maxY, minX, minY };
};

/** Return whether a polygon (or degenerate 1-2 vertex path) overlaps an AABB. */
export const polygonIntersectsAabb = (
  polygon: readonly Vec2[],
  bounds: AABB
): boolean => {
  const count = polygon.length;

  if (count === 0) return false;
  if (count === 1) return pointInAabb(polygon[0], bounds);
  if (count === 2) return segmentIntersectsAabb(polygon[0], polygon[1], bounds);

  const polyBox = polygonBounds(polygon);

  if (!polyBox || !aabbIntersects(polyBox, bounds)) return false;

  for (const vertex of polygon) {
    if (pointInAabb(vertex, bounds)) return true;
  }

  const corners: readonly Vec2[] = [
    { x: bounds.minX, y: bounds.minY },
    { x: bounds.maxX, y: bounds.minY },
    { x: bounds.maxX, y: bounds.maxY },
    { x: bounds.minX, y: bounds.maxY },
  ];

  for (const corner of corners) {
    if (pointInPolygon(corner, polygon)) return true;
  }

  let j = count - 1;

  for (let i = 0; i < count; i += 1) {
    if (segmentIntersectsAabb(polygon[j], polygon[i], bounds)) return true;
    j = i;
  }

  return false;
};

const segmentCrossesStrictAabbInterior = (
  a: Vec2,
  b: Vec2,
  bounds: AABB
): boolean => {
  const clipped = clipSegmentToAabb(a, b, bounds);

  if (!clipped) return false;

  const [tMin, tMax] = clipped;
  const tMid = (tMin + tMax) / 2;
  const mx = a.x + (b.x - a.x) * tMid;
  const my = a.y + (b.y - a.y) * tMid;

  return (
    mx > bounds.minX + GEOMETRY_EPS &&
    mx < bounds.maxX - GEOMETRY_EPS &&
    my > bounds.minY + GEOMETRY_EPS &&
    my < bounds.maxY - GEOMETRY_EPS
  );
};

const segmentContainedInPolygon = (
  a: Vec2,
  b: Vec2,
  polygon: readonly Vec2[]
): boolean => {
  if (!pointInPolygon(a, polygon) || !pointInPolygon(b, polygon)) return false;

  const dx = b.x - a.x;
  const dy = b.y - a.y;

  if (Math.hypot(dx, dy) <= GEOMETRY_EPS) return true;

  const cuts: number[] = [0, 1];
  const count = polygon.length;
  let j = count - 1;

  for (let i = 0; i < count; i += 1) {
    const c = polygon[j];
    const d = polygon[i];
    const ex = d.x - c.x;
    const ey = d.y - c.y;
    const denom = dx * ey - dy * ex;

    j = i;

    if (Math.abs(denom) <= GEOMETRY_EPS) continue;

    const t = ((c.x - a.x) * ey - (c.y - a.y) * ex) / denom;
    const u = ((c.x - a.x) * dy - (c.y - a.y) * dx) / denom;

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

  for (let i = 0; i < cuts.length - 1; i += 1) {
    const mid = (cuts[i] + cuts[i + 1]) / 2;

    if (!pointInPolygon({ x: a.x + dx * mid, y: a.y + dy * mid }, polygon)) {
      return false;
    }
  }

  return true;
};

/** Return whether a closed polygon completely encloses an AABB, including boundary contact. */
export const polygonContainsAabb = (
  polygon: readonly Vec2[],
  bounds: AABB
): boolean => {
  const count = polygon.length;

  if (count < 3) return false;

  const polyBox = polygonBounds(polygon);

  if (!polyBox || !aabbContains(polyBox, bounds)) return false;

  const width = bounds.maxX - bounds.minX;
  const height = bounds.maxY - bounds.minY;

  if (width <= GEOMETRY_EPS && height <= GEOMETRY_EPS) {
    return pointInPolygon({ x: bounds.minX, y: bounds.minY }, polygon);
  }
  if (width <= GEOMETRY_EPS) {
    return segmentContainedInPolygon(
      { x: bounds.minX, y: bounds.minY },
      { x: bounds.minX, y: bounds.maxY },
      polygon
    );
  }
  if (height <= GEOMETRY_EPS) {
    return segmentContainedInPolygon(
      { x: bounds.minX, y: bounds.minY },
      { x: bounds.maxX, y: bounds.minY },
      polygon
    );
  }

  const c0: Vec2 = { x: bounds.minX, y: bounds.minY };
  const c1: Vec2 = { x: bounds.maxX, y: bounds.minY };
  const c2: Vec2 = { x: bounds.maxX, y: bounds.maxY };
  const c3: Vec2 = { x: bounds.minX, y: bounds.maxY };

  if (
    !pointInPolygon(c0, polygon) ||
    !pointInPolygon(c1, polygon) ||
    !pointInPolygon(c2, polygon) ||
    !pointInPolygon(c3, polygon)
  ) {
    return false;
  }

  let j = count - 1;

  for (let i = 0; i < count; i += 1) {
    const a = polygon[j];
    const b = polygon[i];

    j = i;

    if (
      a.x > bounds.minX + GEOMETRY_EPS &&
      a.x < bounds.maxX - GEOMETRY_EPS &&
      a.y > bounds.minY + GEOMETRY_EPS &&
      a.y < bounds.maxY - GEOMETRY_EPS
    ) {
      return false;
    }

    if (segmentCrossesStrictAabbInterior(a, b, bounds)) {
      return false;
    }
  }

  return (
    segmentContainedInPolygon(c0, c1, polygon) &&
    segmentContainedInPolygon(c1, c2, polygon) &&
    segmentContainedInPolygon(c2, c3, polygon) &&
    segmentContainedInPolygon(c3, c0, polygon)
  );
};

const nearestPointOnClosedPolygon = (
  points: readonly Vec2[],
  point: Vec2
): NearestOutlinePoint => {
  const count = points.length;

  if (count === 0) {
    return { distance: Number.POSITIVE_INFINITY, point };
  }
  if (count === 1) {
    const [only] = points;

    return {
      distance: Math.hypot(point.x - only.x, point.y - only.y),
      point: only,
    };
  }
  if (count === 2) {
    return closestPointOnSegment(point, points[0], points[1]);
  }

  let best: NearestOutlinePoint = {
    distance: Number.POSITIVE_INFINITY,
    point: points[0],
  };
  let j = count - 1;

  for (let i = 0; i < count; i += 1) {
    const candidate = closestPointOnSegment(point, points[j], points[i]);

    if (candidate.distance < best.distance) {
      best = candidate;
    }
    j = i;
  }

  return best;
};

const nearestPointOnCanonicalEllipse = (
  e0: number,
  e1: number,
  y0: number,
  y1: number
): readonly [number, number] => {
  if (y1 > 0) {
    if (y0 > 0) {
      const z0 = y0 / e0;
      const z1 = y1 / e1;
      const g = z0 * z0 + z1 * z1 - 1;

      if (g === 0) return [y0, y1];

      const r0 = (e0 / e1) * (e0 / e1);
      let s0 = -1 + z1;
      let s1 = g < 0 ? 0 : Math.hypot(r0 * z0, z1) - 1;
      let s = 0;

      for (let i = 0; i < 64; i += 1) {
        s = (s0 + s1) / 2;

        if (s === s0 || s === s1) break;

        const ratio0 = (r0 * z0) / (s + r0);
        const ratio1 = z1 / (s + 1);
        const value = ratio0 * ratio0 + ratio1 * ratio1 - 1;

        if (value > 0) {
          s0 = s;
        } else if (value < 0) {
          s1 = s;
        } else {
          break;
        }
      }

      return [(r0 * y0) / (s + r0), y1 / (s + 1)];
    }

    return [0, e1];
  }

  const numer0 = e0 * y0;
  const denom0 = e0 * e0 - e1 * e1;

  if (numer0 < denom0) {
    const xde0 = numer0 / denom0;

    return [e0 * xde0, e1 * Math.sqrt(Math.max(0, 1 - xde0 * xde0))];
  }

  return [e0, 0];
};

const nearestPointOnEllipse = (
  bounds: AABB,
  point: Vec2
): NearestOutlinePoint => {
  const cx = (bounds.minX + bounds.maxX) / 2;
  const cy = (bounds.minY + bounds.maxY) / 2;
  const rx = (bounds.maxX - bounds.minX) / 2;
  const ry = (bounds.maxY - bounds.minY) / 2;

  if (rx <= 0 && ry <= 0) {
    return {
      distance: Math.hypot(point.x - cx, point.y - cy),
      point: { x: cx, y: cy },
    };
  }
  if (rx <= 0) {
    const py = Math.max(bounds.minY, Math.min(bounds.maxY, point.y));

    return {
      distance: Math.hypot(point.x - cx, point.y - py),
      point: { x: cx, y: py },
    };
  }
  if (ry <= 0) {
    const px = Math.max(bounds.minX, Math.min(bounds.maxX, point.x));

    return {
      distance: Math.hypot(point.x - px, point.y - cy),
      point: { x: px, y: cy },
    };
  }

  const dx = point.x - cx;
  const dy = point.y - cy;
  const sx = dx < 0 ? -1 : 1;
  const sy = dy < 0 ? -1 : 1;
  const ax = Math.abs(dx);
  const ay = Math.abs(dy);

  let ex: number;
  let ey: number;

  if (rx >= ry) {
    [ex, ey] = nearestPointOnCanonicalEllipse(rx, ry, ax, ay);
  } else {
    [ey, ex] = nearestPointOnCanonicalEllipse(ry, rx, ay, ax);
  }

  const snapped: Vec2 = { x: cx + sx * ex, y: cy + sy * ey };

  return {
    distance: Math.hypot(point.x - snapped.x, point.y - snapped.y),
    point: snapped,
  };
};

/** Project a point onto the closest point on a closed outline shape and report the distance. */
export const nearestPointOnOutline = (
  shape: OutlineShape,
  point: Vec2
): NearestOutlinePoint => {
  switch (shape.kind) {
    case 'rect': {
      const { maxX, maxY, minX, minY } = shape.bounds;

      return nearestPointOnClosedPolygon(
        [
          { x: minX, y: minY },
          { x: maxX, y: minY },
          { x: maxX, y: maxY },
          { x: minX, y: maxY },
        ],
        point
      );
    }
    case 'diamond': {
      const { maxX, maxY, minX, minY } = shape.bounds;
      const cx = (minX + maxX) / 2;
      const cy = (minY + maxY) / 2;

      return nearestPointOnClosedPolygon(
        [
          { x: cx, y: minY },
          { x: maxX, y: cy },
          { x: cx, y: maxY },
          { x: minX, y: cy },
        ],
        point
      );
    }
    case 'triangle': {
      const { maxX, maxY, minX, minY } = shape.bounds;
      const cx = (minX + maxX) / 2;

      return nearestPointOnClosedPolygon(
        [
          { x: cx, y: minY },
          { x: maxX, y: maxY },
          { x: minX, y: maxY },
        ],
        point
      );
    }
    case 'ellipse': {
      return nearestPointOnEllipse(shape.bounds, point);
    }
    default: {
      return nearestPointOnClosedPolygon(shape.points, point);
    }
  }
};
