import type {
  InkBox,
  InkCopy,
  InkDirection,
  InkLine,
  InkMarkBlock,
  InkSample,
} from '../types';
import { type InkMatchedRun, lineOf } from './inkAnchor.internal';

export type { InkBox };

export type Point2D = readonly [x: number, y: number];

/** Minimum horizontal inset inside the ink layer used when clamping strokes. */
export const LAYER_CLAMP_INSET = 4;

export type InkLiveBlock = Readonly<{
  box: InkBox;
  line: (offset: number) => InkLine | undefined;
  measure: (start: number, end: number) => InkBox | undefined;
  text: string;
  voids?: string;
}>;

export type InkLiveSegment = Readonly<{
  box: InkBox;
  end: number;
  line: InkLine;
  start: number;
}>;

export type InkReflowResult = Readonly<{
  dx: number;
  dy: number;
  resynthesized?: true;
  strokes?: ReadonlyArray<readonly InkSample[]>;
}>;

export type SampleBounds = Readonly<{
  height: number;
  maxX: number;
  maxY: number;
  minX: number;
  minY: number;
  width: number;
}>;

export const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value));

export const lerp2d = (a: Point2D, b: Point2D, t: number): Point2D => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
];

export const lerpSample = (
  a: InkSample,
  b: InkSample,
  t: number
): InkSample => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t,
  a[3] + (b[3] - a[3]) * t,
];

type Coordinates = readonly [number, number, ...unknown[]];
export type Polyline = readonly Coordinates[];

export const boundsOfSamples = (samples: Polyline): SampleBounds =>
  boundsOfPolylines([samples]) ?? {
    height: 0,
    maxX: 0,
    maxY: 0,
    minX: 0,
    minY: 0,
    width: 0,
  };

export const boundsOfPolylines = (
  polylines: readonly Polyline[],
  radius = 0,
  dx = 0,
  dy = 0
): SampleBounds | null => {
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  for (const poly of polylines) {
    for (const [px, py] of poly) {
      const x = px + dx;
      const y = py + dy;
      if (x - radius < minX) minX = x - radius;
      if (x + radius > maxX) maxX = x + radius;
      if (y - radius < minY) minY = y - radius;
      if (y + radius > maxY) maxY = y + radius;
    }
  }

  return Number.isFinite(minX)
    ? {
        height: maxY - minY,
        maxX,
        maxY,
        minX,
        minY,
        width: maxX - minX,
      }
    : null;
};

export const unionBoxes = (boxes: readonly InkBox[]): InkBox | null => {
  let left = Number.POSITIVE_INFINITY;
  let top = Number.POSITIVE_INFINITY;
  let right = Number.NEGATIVE_INFINITY;
  let bottom = Number.NEGATIVE_INFINITY;

  for (const { height, left: bx, top: by, width } of boxes) {
    if (bx < left) left = bx;
    if (by < top) top = by;
    if (bx + width > right) right = bx + width;
    if (by + height > bottom) bottom = by + height;
  }

  return Number.isFinite(left)
    ? { height: bottom - top, left, top, width: right - left }
    : null;
};

export const sqDistToBox = (x: number, y: number, box: InkBox): number => {
  const dx = Math.max(box.left - x, 0, x - (box.left + box.width));
  const dy = Math.max(box.top - y, 0, y - (box.top + box.height));

  return dx * dx + dy * dy;
};

export const pointToBox = ([x, y]: Point2D, box: InkBox): number =>
  Math.sqrt(sqDistToBox(x, y, box));

export const projectPointToSegment = (
  [x, y]: Point2D,
  [ax, ay]: Point2D,
  [bx, by]: Point2D
) => {
  const vx = bx - ax;
  const vy = by - ay;
  const lenSq = vx * vx + vy * vy;
  const t =
    lenSq === 0 ? 0 : clamp(((x - ax) * vx + (y - ay) * vy) / lenSq, 0, 1);
  const px = ax + vx * t;
  const py = ay + vy * t;

  return {
    distSq: (x - px) ** 2 + (y - py) ** 2,
    point: [px, py] as Point2D,
    segLen: Math.sqrt(lenSq),
    t,
  };
};

export const pointToSegment = (pt: Point2D, a: Point2D, b: Point2D): number =>
  Math.sqrt(projectPointToSegment(pt, a, b).distSq);

export type InkClipRect = Readonly<{
  bottom: number;
  left: number;
  right: number;
  top: number;
}>;

export type InkPointXY = Readonly<{ x: number; y: number }>;

export const pointInClipRect = (x: number, y: number, clip: InkClipRect) =>
  x >= clip.left && x <= clip.right && y >= clip.top && y <= clip.bottom;

// Liang-Barsky gives both the intersection test and the clipped endpoints.
const clipInterval = (
  ax: number,
  ay: number,
  bx: number,
  by: number,
  left: number,
  top: number,
  right: number,
  bottom: number
): readonly [number, number] | null => {
  let low = 0;
  let high = 1;
  for (const [p, q] of [
    [ax - bx, ax - left],
    [bx - ax, right - ax],
    [ay - by, ay - top],
    [by - ay, bottom - ay],
  ]) {
    if (p === 0) {
      if (q < 0) return null;
      continue;
    }
    const t = q / p;
    if (p < 0) low = Math.max(low, t);
    else high = Math.min(high, t);
    if (low > high) return null;
  }
  return [low, high];
};

export const placedSegment = (
  a: InkSample,
  b: InkSample,
  dx: number,
  dy: number,
  clip?: InkClipRect
) => {
  const p = { x: a[0] + dx, y: a[1] + dy };
  const q = { x: b[0] + dx, y: b[1] + dy };
  return clip ? clipSegmentToRect(p, q, clip) : ([p, q] as const);
};

export const segmentCrossesBox = (
  [ax, ay]: Point2D,
  [bx, by]: Point2D,
  { left, top, width, height }: InkBox
) =>
  clipInterval(ax, ay, bx, by, left, top, left + width, top + height) !== null;

export const clipSegmentToRect = (
  a: InkPointXY,
  b: InkPointXY,
  { left, top, right, bottom }: InkClipRect
): readonly [InkPointXY, InkPointXY] | null => {
  if (right <= left || bottom <= top) return null;
  const span = clipInterval(a.x, a.y, b.x, b.y, left, top, right, bottom);
  if (!span) return null;
  const point = (t: number) => ({
    x: a.x + (b.x - a.x) * t,
    y: a.y + (b.y - a.y) * t,
  });
  return [point(span[0]), point(span[1])];
};

export const pathLengthOf = (samples: Polyline) => {
  let total = 0;

  for (let i = 1; i < samples.length; i += 1) {
    total += Math.hypot(
      samples[i][0] - samples[i - 1][0],
      samples[i][1] - samples[i - 1][1]
    );
  }

  return total;
};

export const densifySamples = (
  samples: readonly InkSample[],
  maxStep: number
): InkSample[] => {
  if (samples.length <= 1 || maxStep <= 0) return [...samples];

  const out: InkSample[] = [samples[0]];

  for (let i = 1; i < samples.length; i += 1) {
    const a = samples[i - 1];
    const b = samples[i];
    const steps = Math.max(
      1,
      Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / maxStep)
    );

    for (let s = 1; s <= steps; s += 1) {
      out.push(lerpSample(a, b, s / steps));
    }
  }

  return out;
};

export const resampleByArc = <T extends readonly [number, number, ...number[]]>(
  items: readonly T[],
  countOrStep: { count: number } | { step: number },
  closed: boolean,
  lerp: (a: T, b: T, t: number) => T
): T[] => {
  if (items.length < 2) return [...items];

  const src = closed ? [...items, items[0]] : items;
  const cum: number[] = [0];

  for (let i = 1; i < src.length; i += 1) {
    cum.push(
      cum[i - 1] +
        Math.hypot(src[i][0] - src[i - 1][0], src[i][1] - src[i - 1][1])
    );
  }

  const total = cum.at(-1) ?? 0;

  if (total <= 1e-6) return [...items];

  const count =
    'count' in countOrStep
      ? countOrStep.count
      : Math.max(
          closed ? 16 : 6,
          Math.min(180, Math.round(total / countOrStep.step))
        );
  const denom = closed ? count : Math.max(1, count - 1);
  const out: T[] = [];
  let seg = 1;

  for (let k = 0; k < count; k += 1) {
    const target = (k / denom) * total;

    while (seg < cum.length - 1 && cum[seg] < target) seg += 1;

    const segLen = cum[seg] - cum[seg - 1];
    const t = segLen > 1e-6 ? clamp((target - cum[seg - 1]) / segLen, 0, 1) : 0;

    out.push(lerp(src[seg - 1], src[seg], t));
  }

  return out;
};

export const pointInPolygon2D = (
  px: number,
  py: number,
  poly: readonly Point2D[]
) => {
  let inside = false;

  for (let i = 0, j = poly.length - 1; i < poly.length; j = i, i += 1) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];

    if (yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }

  return inside;
};

export const signedPolygonArea = (poly: readonly Point2D[]) => {
  let area = 0;

  for (let i = 0, j = poly.length - 1; i < poly.length; j = i, i += 1) {
    area += poly[j][0] * poly[i][1] - poly[i][0] * poly[j][1];
  }

  return area * 0.5;
};

export const segmentsCross2D = (
  a: Point2D,
  b: Point2D,
  c: Point2D,
  d: Point2D
) => {
  const ccw = (p: Point2D, q: Point2D, r: Point2D) =>
    (r[1] - p[1]) * (q[0] - p[0]) - (q[1] - p[1]) * (r[0] - p[0]);
  const d1 = ccw(a, b, c);
  const d2 = ccw(a, b, d);
  const d3 = ccw(c, d, a);
  const d4 = ccw(c, d, b);

  return (
    ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) &&
    ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))
  );
};

export const isMonotoneAxis = (
  samples: Polyline,
  axis: 0 | 1,
  maxReversal: number
) => {
  if (samples.length < 2) return false;

  const first = samples[0][axis];
  const lastSample = samples.at(-1);

  if (!lastSample) return false;

  const last = lastSample[axis];
  const dir = last >= first ? 1 : -1;
  let extreme = first * dir;

  for (let i = 1; i < samples.length; i += 1) {
    const val = samples[i][axis] * dir;

    if (val > extreme) extreme = val;
    else if (extreme - val > maxReversal) return false;
  }

  return true;
};

export const avgLineHeightOf = (lines: readonly InkLine[]) => {
  if (lines.length === 0) return 0;

  let sum = 0;

  for (const line of lines) sum += line.height;

  return sum / lines.length;
};

export const savedRunsBoxOf = (
  copy: InkCopy,
  block: InkMarkBlock
): InkBox | null => {
  const boxes: InkBox[] = [];

  for (const run of block.runs) {
    const line = copy.lines[lineOf(copy.lines, run.start)];

    if (line) {
      boxes.push({
        height: line.height,
        left: run.left,
        top: line.top,
        width: run.width,
      });
    }
  }

  return unionBoxes(boxes);
};

export const isBoxShapedStroke = (
  samples: readonly InkSample[],
  targetBox: InkBox,
  options: Readonly<{
    minHeightFloor?: number;
    minHeightRatio?: number;
    minWidthRatio?: number;
    partialInlineVoid?: boolean;
  }> = {}
): boolean => {
  const first = samples[0];
  const last = samples.at(-1);

  if (samples.length < 2 || !first || !last) return false;

  const bounds = boundsOfSamples(samples);
  const diag = Math.hypot(bounds.width, bounds.height);
  const endGap = Math.hypot(last[0] - first[0], last[1] - first[1]);
  const centerX = targetBox.left + targetBox.width / 2;
  const centerY = targetBox.top + targetBox.height / 2;

  if (
    diag <= 0 ||
    endGap > 0.55 * diag ||
    bounds.minY >= centerY ||
    bounds.maxY <= centerY
  ) {
    return false;
  }

  if (options.partialInlineVoid) {
    const overlapX =
      Math.min(bounds.maxX, targetBox.left + targetBox.width) -
      Math.max(bounds.minX, targetBox.left);

    return (
      bounds.height >= 0.65 * targetBox.height &&
      bounds.width >= 0.45 * targetBox.width &&
      overlapX >= 0.45 * Math.min(bounds.width, targetBox.width)
    );
  }

  const effectiveHeight = Math.max(
    options.minHeightFloor ?? 0,
    targetBox.height
  );

  return (
    bounds.height >= (options.minHeightRatio ?? 0.7) * effectiveHeight &&
    bounds.width >= (options.minWidthRatio ?? 0.8) * targetBox.width &&
    bounds.minX < centerX &&
    bounds.maxX > centerX
  );
};

export const primaryRunAnchorDelta = (
  runs: readonly InkMatchedRun[],
  copy: InkCopy,
  block: InkMarkBlock,
  now: InkLiveBlock,
  direction: InkDirection,
  strictLine = true
): Readonly<{ dx: number; dy: number }> | null => {
  const primaryRun = runs.find((run) => run.end > run.start);

  if (!primaryRun) return null;

  const firstLiveLine = now.line(primaryRun.start);

  if (strictLine && (!firstLiveLine || firstLiveLine.end <= primaryRun.start)) {
    return null;
  }

  const segEnd = firstLiveLine
    ? Math.min(primaryRun.end, firstLiveLine.end)
    : primaryRun.end;
  const liveRun =
    segEnd > primaryRun.start ? now.measure(primaryRun.start, segEnd) : null;
  const savedLine =
    copy.lines[lineOf(copy.lines, primaryRun.copyStart)] ??
    (strictLine ? undefined : copy.lines[0]);

  if (!liveRun || !savedLine) return null;

  const anchorDx =
    direction === 'rtl'
      ? liveRun.left + liveRun.width - (primaryRun.left + primaryRun.width)
      : liveRun.left - primaryRun.left;

  return {
    dx: now.box.left - block.left + anchorDx,
    dy: now.box.top - block.top + (liveRun.top - savedLine.top),
  };
};

export const isVerticalSpanStroke = (
  samples: readonly InkSample[],
  avgLh: number
) => {
  const first = samples[0];
  const last = samples.at(-1);

  if (samples.length < 2 || !first || !last || avgLh <= 0) return false;

  const bounds = boundsOfSamples(samples);
  const pathLen = pathLengthOf(samples);

  return (
    bounds.height >= 1.6 * avgLh &&
    bounds.width <= 0.5 * bounds.height &&
    pathLen > 0 &&
    Math.abs(last[1] - first[1]) >= 0.7 * pathLen &&
    isMonotoneAxis(samples, 1, 0.35 * avgLh)
  );
};

const mapAxis = (
  value: number,
  savedStart: number,
  savedSize: number,
  liveStart: number,
  liveSize: number
) => {
  if (value < savedStart) return liveStart + (value - savedStart);
  if (value > savedStart + savedSize) {
    return liveStart + liveSize + (value - (savedStart + savedSize));
  }

  return liveStart + ((value - savedStart) / savedSize) * liveSize;
};

export const stretchVerticalSpan = (
  samples: readonly InkSample[],
  savedTop: number,
  savedBottom: number,
  liveTop: number,
  liveBottom: number,
  avgLh: number,
  marginDx: number,
  blockTop = 0,
  blockDy = 0
): InkReflowResult => {
  const savedH = Math.max(1, savedBottom - savedTop);
  const liveH = Math.max(1, liveBottom - liveTop);
  const scale = liveH / savedH;

  if (Math.abs(liveH - savedH) <= avgLh / 8 || scale < 0.35 || scale > 4) {
    return { dx: marginDx, dy: blockDy + (liveTop - savedTop) };
  }

  const stretched: InkSample[] = samples.map(([x, y, p, t]) => [
    x,
    mapAxis(y - blockTop, savedTop, savedH, liveTop, liveH) + blockTop,
    p,
    t,
  ]);

  return { dx: marginDx, dy: blockDy, strokes: [stretched] };
};

export const measureLiveRunSegments = (
  live: InkLiveBlock,
  runs: readonly InkMatchedRun[]
): InkLiveSegment[] | undefined => {
  const raw: InkLiveSegment[] = [];

  for (const run of runs) {
    if (run.end <= run.start) continue;

    let cursor = run.start;

    while (cursor < run.end) {
      const line = live.line(cursor);

      if (!line || line.end <= cursor) return undefined;

      const segEnd = Math.min(run.end, line.end);
      const box = live.measure(cursor, segEnd);

      if (!box) return undefined;

      raw.push({ box, end: segEnd, line, start: cursor });
      cursor = segEnd;
    }
  }

  if (raw.length === 0) return undefined;

  raw.sort((a, b) => a.start - b.start || a.end - b.end);

  const merged: InkLiveSegment[] = [];

  for (const seg of raw) {
    const prev = merged.at(-1);

    if (
      prev &&
      prev.line.end === seg.line.end &&
      Math.abs(prev.line.top - seg.line.top) <= 0.5 &&
      seg.start >= prev.end &&
      /^\s*$/u.test(live.text.slice(prev.end, seg.start))
    ) {
      const mergedBox = unionBoxes([prev.box, seg.box]);

      if (mergedBox) {
        merged[merged.length - 1] = {
          box: mergedBox,
          end: seg.end,
          line: prev.line,
          start: prev.start,
        };
      }
    } else {
      merged.push(seg);
    }
  }

  return merged;
};
