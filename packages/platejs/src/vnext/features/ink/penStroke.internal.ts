// Vendored perfect-freehand core (MIT, Copyright (c) 2021 Stephen Ruiz Ltd)
// plus Plate's pen-stroke polygon/geometry helpers. Kept dependency-free so
// `build-vnext.mjs` emits types cleanly without external staging symlinks.

type Vec = number[];

type StrokeInputPoint =
  | readonly [number, number, number?]
  | Readonly<{ pressure?: number; x: number; y: number }>;

type StrokePoint = {
  distance: number;
  point: Vec;
  pressure: number;
  runningLength: number;
  vector: Vec;
};

type StrokeOptions = Readonly<{
  easing?: (t: number) => number;
  end?: Readonly<{
    cap?: boolean;
    easing?: (t: number) => number;
    taper?: boolean | number;
  }>;
  last?: boolean;
  simulatePressure?: boolean;
  size?: number;
  smoothing?: number;
  start?: Readonly<{
    cap?: boolean;
    easing?: (t: number) => number;
    taper?: boolean | number;
  }>;
  streamline?: number;
  thinning?: number;
}>;

const RATE_OF_PRESSURE_CHANGE = 0.275;
const FIXED_PI = Math.PI + 0.0001;

const getStrokeRadius = (
  size: number,
  thinning: number,
  pressure: number,
  easing: (t: number) => number = (t) => t
) => size * easing(0.5 - thinning * (0.5 - pressure));

const neg = (a: Vec): Vec => [-a[0], -a[1]];
const add = (a: Vec, b: Vec): Vec => [a[0] + b[0], a[1] + b[1]];
const sub = (a: Vec, b: Vec): Vec => [a[0] - b[0], a[1] - b[1]];
const mul = (a: Vec, n: number): Vec => [a[0] * n, a[1] * n];
const div = (a: Vec, n: number): Vec => [a[0] / n, a[1] / n];
const per = (a: Vec): Vec => [a[1], -a[0]];
const dpr = (a: Vec, b: Vec): number => a[0] * b[0] + a[1] * b[1];
const isEqual = (a: Vec, b: Vec): boolean => a[0] === b[0] && a[1] === b[1];
const len = (a: Vec): number => Math.hypot(a[0], a[1]);
const len2 = (a: Vec): number => a[0] * a[0] + a[1] * a[1];
const dist2 = (a: Vec, b: Vec): number => len2(sub(a, b));
const uni = (a: Vec): Vec => div(a, len(a));
const dist = (a: Vec, b: Vec): number => Math.hypot(a[1] - b[1], a[0] - b[0]);
const rotAround = (a: Vec, c: Vec, r: number): Vec => {
  const s = Math.sin(r);
  const co = Math.cos(r);
  const px = a[0] - c[0];
  const py = a[1] - c[1];
  const nx = px * co - py * s;
  const ny = px * s + py * co;

  return [nx + c[0], ny + c[1]];
};
const lrp = (a: Vec, b: Vec, t: number): Vec => add(a, mul(sub(b, a), t));
const prj = (a: Vec, b: Vec, c: number): Vec => add(a, mul(b, c));

function getStrokePoints(
  points: readonly StrokeInputPoint[],
  options: StrokeOptions = {}
): StrokePoint[] {
  const { last = false, size = 16, streamline = 0.5 } = options;

  if (points.length === 0) return [];

  const t = 0.15 + (1 - streamline) * 0.85;
  let pts: number[][] = Array.isArray(points[0])
    ? (points as ReadonlyArray<readonly number[]>).map((p) => [...p])
    : (
        points as ReadonlyArray<
          Readonly<{ pressure?: number; x: number; y: number }>
        >
      ).map(({ pressure = 0.5, x, y }) => [x, y, pressure]);

  if (pts.length === 2) {
    const lastPt = pts[1];

    pts = pts.slice(0, -1);
    for (let i = 1; i < 5; i += 1) {
      pts.push(lrp(pts[0], lastPt, i / 4));
    }
  }
  if (pts.length === 1) {
    pts = [...pts, [...add(pts[0], [1, 1]), ...pts[0].slice(2)]];
  }

  const strokePoints: StrokePoint[] = [
    {
      distance: 0,
      point: [pts[0][0], pts[0][1]],
      pressure: pts[0][2] >= 0 ? pts[0][2] : 0.25,
      runningLength: 0,
      vector: [1, 1],
    },
  ];

  let hasReachedMinimumLength = false;
  let runningLength = 0;
  let prev = strokePoints[0];
  const max = pts.length - 1;

  for (let i = 1; i < pts.length; i += 1) {
    const point =
      last && i === max ? pts[i].slice(0, 2) : lrp(prev.point, pts[i], t);

    if (isEqual(prev.point, point)) continue;

    const distance = dist(point, prev.point);

    runningLength += distance;
    if (i < max && !hasReachedMinimumLength) {
      if (runningLength < size) continue;
      hasReachedMinimumLength = true;
    }

    prev = {
      distance,
      point,
      pressure: pts[i][2] >= 0 ? pts[i][2] : 0.5,
      runningLength,
      vector: uni(sub(prev.point, point)),
    };
    strokePoints.push(prev);
  }

  strokePoints[0].vector = strokePoints[1]?.vector ?? [0, 0];

  return strokePoints;
}

function getStrokeOutlinePoints(
  points: readonly StrokePoint[],
  options: StrokeOptions = {}
): Vec[] {
  const {
    easing = (t) => t,
    end = {},
    last = false,
    simulatePressure = true,
    size = 16,
    smoothing = 0.5,
    start = {},
    thinning = 0.5,
  } = options;
  const { cap: capStart = true, easing: taperStartEase = (t) => t * (2 - t) } =
    start;
  const {
    cap: capEnd = true,
    easing: taperEndEase = (t) => {
      const u = t - 1;
      return u * u * u + 1;
    },
  } = end;

  const lastStrokePoint = points.at(-1);
  if (!lastStrokePoint || size <= 0) return [];

  const totalLength = lastStrokePoint.runningLength;
  const taperStart =
    start.taper === false
      ? 0
      : start.taper === true
        ? Math.max(size, totalLength)
        : (start.taper ?? 0);
  const taperEnd =
    end.taper === false
      ? 0
      : end.taper === true
        ? Math.max(size, totalLength)
        : (end.taper ?? 0);
  const minDistance = (size * smoothing) ** 2;

  const leftPts: Vec[] = [];
  const rightPts: Vec[] = [];

  let prevPressure = points.slice(0, 10).reduce((acc, curr) => {
    let { pressure } = curr;

    if (simulatePressure) {
      const sp = Math.min(1, curr.distance / size);
      const rp = Math.min(1, 1 - sp);

      pressure = Math.min(1, acc + (rp - acc) * (sp * RATE_OF_PRESSURE_CHANGE));
    }

    return (acc + pressure) / 2;
  }, points[0].pressure);

  let radius = getStrokeRadius(
    size,
    thinning,
    lastStrokePoint.pressure,
    easing
  );
  let firstRadius: number | undefined;
  let prevVector = points[0].vector;
  let pl = points[0].point;
  let pr = pl;
  let tl = pl;
  let tr = pr;
  let isVerySharpCorner = false;

  for (let i = 0; i < points.length; i += 1) {
    let { pressure } = points[i];
    const { distance, point, runningLength, vector } = points[i];

    if (i < points.length - 1 && totalLength - runningLength < 3) continue;

    if (thinning) {
      if (simulatePressure) {
        const sp = Math.min(1, distance / size);
        const rp = Math.min(1, 1 - sp);

        pressure = Math.min(
          1,
          prevPressure + (rp - prevPressure) * (sp * RATE_OF_PRESSURE_CHANGE)
        );
      }
      radius = getStrokeRadius(size, thinning, pressure, easing);
    } else {
      radius = size / 2;
    }

    if (firstRadius === undefined) firstRadius = radius;

    const ts =
      runningLength < taperStart
        ? taperStartEase(runningLength / taperStart)
        : 1;
    const te =
      totalLength - runningLength < taperEnd
        ? taperEndEase((totalLength - runningLength) / taperEnd)
        : 1;

    radius = Math.max(0.01, radius * Math.min(ts, te));

    const nextVector = (i < points.length - 1 ? points[i + 1] : points[i])
      .vector;
    const nextDpr = i < points.length - 1 ? dpr(vector, nextVector) : 1;
    const prevDpr = dpr(vector, prevVector);
    const isPointSharpCorner = prevDpr < 0 && !isVerySharpCorner;
    const isNextPointSharpCorner = nextDpr !== null && nextDpr < 0;

    if (isPointSharpCorner || isNextPointSharpCorner) {
      const offset = mul(per(prevVector), radius);

      for (let step = 1 / 13, t = 0; t <= 1; t += step) {
        tl = rotAround(sub(point, offset), point, FIXED_PI * t);
        leftPts.push(tl);
        tr = rotAround(add(point, offset), point, FIXED_PI * -t);
        rightPts.push(tr);
      }
      pl = tl;
      pr = tr;
      if (isNextPointSharpCorner) isVerySharpCorner = true;
      continue;
    }

    isVerySharpCorner = false;
    if (i === points.length - 1) {
      const offset = mul(per(vector), radius);

      leftPts.push(sub(point, offset));
      rightPts.push(add(point, offset));
      continue;
    }

    const offset = mul(per(lrp(nextVector, vector, nextDpr)), radius);

    tl = sub(point, offset);
    if (i <= 1 || dist2(pl, tl) > minDistance) {
      leftPts.push(tl);
      pl = tl;
    }
    tr = add(point, offset);
    if (i <= 1 || dist2(pr, tr) > minDistance) {
      rightPts.push(tr);
      pr = tr;
    }

    prevPressure = pressure;
    prevVector = vector;
  }

  const firstPoint = points[0].point.slice(0, 2);
  const lastPoint =
    points.length > 1
      ? lastStrokePoint.point.slice(0, 2)
      : add(points[0].point, [1, 1]);
  const startCap: Vec[] = [];
  const endCap: Vec[] = [];

  if (points.length === 1) {
    if (!(taperStart || taperEnd) || last) {
      const startPt = prj(
        firstPoint,
        uni(per(sub(firstPoint, lastPoint))),
        -(firstRadius || radius)
      );
      const dotPts: Vec[] = [];

      for (let step = 1 / 13, t = step; t <= 1; t += step) {
        dotPts.push(rotAround(startPt, firstPoint, FIXED_PI * 2 * t));
      }

      return dotPts;
    }
  } else {
    if (!(taperStart || (taperEnd && points.length === 1))) {
      if (capStart) {
        for (let step = 1 / 13, t = step; t <= 1; t += step) {
          startCap.push(rotAround(rightPts[0], firstPoint, FIXED_PI * t));
        }
      } else {
        const cornersVector = sub(leftPts[0], rightPts[0]);
        const offsetA = mul(cornersVector, 0.5);
        const offsetB = mul(cornersVector, 0.51);

        startCap.push(
          sub(firstPoint, offsetA),
          sub(firstPoint, offsetB),
          add(firstPoint, offsetB),
          add(firstPoint, offsetA)
        );
      }
    }

    const direction = per(neg(lastStrokePoint.vector));

    if (taperEnd || (taperStart && points.length === 1)) {
      endCap.push(lastPoint);
    } else if (capEnd) {
      const startPt = prj(lastPoint, direction, radius);

      for (let step = 1 / 29, t = step; t < 1; t += step) {
        endCap.push(rotAround(startPt, lastPoint, FIXED_PI * 3 * t));
      }
    } else {
      endCap.push(
        add(lastPoint, mul(direction, radius)),
        add(lastPoint, mul(direction, radius * 0.99)),
        sub(lastPoint, mul(direction, radius * 0.99)),
        sub(lastPoint, mul(direction, radius))
      );
    }
  }

  return leftPts.concat(endCap, rightPts.reverse(), startCap);
}

function getStroke(
  points: readonly StrokeInputPoint[],
  options: StrokeOptions = {}
): Vec[] {
  return getStrokeOutlinePoints(getStrokePoints(points, options), options);
}

/** A point of a pen line, with its pressure from 0 to 1. */
export type PenPoint = readonly [x: number, y: number, pressure: number];

export type PenShape = Readonly<{
  size: number;
  streamline: number;
  thinning: number;
}>;

const round = (value: number) => Math.round(value * 100) / 100;

const curvedPathOf = (outline: readonly number[][]) => {
  const [first] = outline;

  if (!first) return '';

  let path = `M${round(first[0])},${round(first[1])}Q`;

  for (let at = 0; at < outline.length - 1; at += 1) {
    const [ax, ay] = outline[at];
    const [bx, by] = outline[at + 1];

    path += `${round(ax)},${round(ay)} ${round((ax + bx) / 2)},${round(
      (ay + by) / 2
    )} `;
  }

  return `${path}Z`;
};

const polygonPathOf = (outline: ReadonlyArray<readonly number[]>) =>
  outline.length === 0
    ? ''
    : `M${outline.map(([x, y]) => `${round(x)},${round(y)}`).join('L')}Z`;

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
