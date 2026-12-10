import type {
  InkBox,
  InkCopy,
  InkLine,
  InkMarkBlock,
  InkSample,
} from './BaseInkPlugin';
import { type InkMatchedRun, lineOf } from './inkAnchor.internal';

export type { InkBox };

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

export const boundsOfSamples = (
  samples: ReadonlyArray<readonly [number, number, ...unknown[]]>
): SampleBounds => {
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  for (const [x, y] of samples) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }

  if (!Number.isFinite(minX)) {
    return { height: 0, maxX: 0, maxY: 0, minX: 0, minY: 0, width: 0 };
  }

  return {
    height: maxY - minY,
    maxX,
    maxY,
    minX,
    minY,
    width: maxX - minX,
  };
};

export const pathLengthOf = (
  samples: ReadonlyArray<readonly [number, number, ...unknown[]]>
) => {
  let total = 0;

  for (let i = 1; i < samples.length; i += 1) {
    total += Math.hypot(
      samples[i][0] - samples[i - 1][0],
      samples[i][1] - samples[i - 1][1]
    );
  }

  return total;
};

export const pointInPolygon2D = (
  px: number,
  py: number,
  poly: ReadonlyArray<readonly [number, number]>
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

export const signedPolygonArea = (
  poly: ReadonlyArray<readonly [number, number]>
) => {
  let area = 0;

  for (let i = 0, j = poly.length - 1; i < poly.length; j = i, i += 1) {
    area += poly[j][0] * poly[i][1] - poly[i][0] * poly[j][1];
  }

  return area * 0.5;
};

export const segmentsCross2D = (
  a: readonly [number, number],
  b: readonly [number, number],
  c: readonly [number, number],
  d: readonly [number, number]
) => {
  const ccw = (
    p: readonly [number, number],
    q: readonly [number, number],
    r: readonly [number, number]
  ) => (r[1] - p[1]) * (q[0] - p[0]) - (q[1] - p[1]) * (r[0] - p[0]);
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
  samples: ReadonlyArray<readonly [number, number, ...unknown[]]>,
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
  let left = Number.POSITIVE_INFINITY;
  let top = Number.POSITIVE_INFINITY;
  let right = Number.NEGATIVE_INFINITY;
  let bottom = Number.NEGATIVE_INFINITY;

  for (const run of block.runs) {
    const line = copy.lines[lineOf(copy.lines, run.start)];

    if (!line) continue;
    left = Math.min(left, run.left);
    right = Math.max(right, run.left + run.width);
    top = Math.min(top, line.top);
    bottom = Math.max(bottom, line.top + line.height);
  }

  return Number.isFinite(left)
    ? { height: bottom - top, left, top, width: right - left }
    : null;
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
      const left = Math.min(prev.box.left, seg.box.left);
      const right = Math.max(
        prev.box.left + prev.box.width,
        seg.box.left + seg.box.width
      );
      const top = Math.min(prev.box.top, seg.box.top);
      const bottom = Math.max(
        prev.box.top + prev.box.height,
        seg.box.top + seg.box.height
      );

      merged[merged.length - 1] = {
        box: { height: bottom - top, left, top, width: right - left },
        end: seg.end,
        line: prev.line,
        start: prev.start,
      };
    } else {
      merged.push(seg);
    }
  }

  return merged;
};
