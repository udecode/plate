import type { InkCopy, InkLine, InkMark, InkSample } from 'platejs/ink';

/** Gesture classes recognized from a single opaque pen `InkMark`. */
export type InkGestureKind = 'circle' | 'scratch-out' | 'split';

/** Bounding box in block-local coordinates. */
export type InkGestureBox = Readonly<{
  height: number;
  left: number;
  top: number;
  width: number;
}>;

/** One measured word inside a live text block, in block-local coordinates. */
export type InkGestureWord = Readonly<{
  end: number;
  height: number;
  left: number;
  lineIndex: number;
  start: number;
  text: string;
  top: number;
  width: number;
}>;

/** Discriminated gesture match produced by `classifyInkGesture`. */
export type InkGestureMatch =
  | Readonly<{
      blockId: string;
      end: number;
      kind: 'scratch-out';
      markId: string;
      start: number;
      text: string;
    }>
  | Readonly<{
      blockId: string;
      kind: 'split';
      markId: string;
      offset: number;
      trimEnd: number;
      trimStart: number;
    }>
  | Readonly<{
      blockId: string;
      end: number;
      kind: 'circle';
      markId: string;
      rect: InkGestureBox;
      start: number;
      text: string;
    }>;

/** Inputs required to classify one committed pen mark on a live block. */
export type ClassifyInkGestureInput = Readonly<{
  blockId: string;
  blockLeft: number;
  blockTop: number;
  copy: InkCopy;
  mark: InkMark;
  words: readonly InkGestureWord[];
}>;

export type Vec2 = readonly [x: number, y: number];

export type Bounds = Readonly<{
  centerX: number;
  centerY: number;
  diag: number;
  height: number;
  maxX: number;
  maxY: number;
  minX: number;
  minY: number;
  width: number;
}>;

const LEADING_PUNCTUATION = /^["'([{“‘]+/;
const TRAILING_PUNCTUATION = /[.,!?;:)\]}”’]+$/;

export const trimEdgePunctuation = (
  text: string,
  rawStart: number,
  rawEnd: number
): readonly [start: number, end: number] => {
  const slice = text.slice(rawStart, rawEnd);
  const lead = slice.match(LEADING_PUNCTUATION)?.[0].length ?? 0;
  const trail = slice.match(TRAILING_PUNCTUATION)?.[0].length ?? 0;
  const start = rawStart + lead;
  const end = rawEnd - trail;

  return start < end ? [start, end] : [rawStart, rawEnd];
};

export const avgLineHeightOf = (lines: readonly InkLine[]): number => {
  if (lines.length === 0) return 24;

  let sum = 0;

  for (const line of lines) sum += line.height;

  return sum / lines.length || 24;
};

export const toLocalPoints = (
  samples: readonly InkSample[],
  blockLeft: number,
  blockTop: number
): Vec2[] => {
  const points: Vec2[] = [];

  for (const [x, y] of samples) {
    const lx = x - blockLeft;
    const ly = y - blockTop;
    const prev = points.at(-1);

    if (prev && Math.hypot(lx - prev[0], ly - prev[1]) < 0.5) continue;
    points.push([lx, ly]);
  }

  return points;
};

export const boundsOf = (points: readonly Vec2[]): Bounds => {
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  for (const [x, y] of points) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }

  const width = maxX - minX;
  const height = maxY - minY;

  return {
    centerX: minX + width / 2,
    centerY: minY + height / 2,
    diag: Math.hypot(width, height),
    height,
    maxX,
    maxY,
    minX,
    minY,
    width,
  };
};

export const pathLengthOf = (points: readonly Vec2[]): number => {
  let total = 0;

  for (let i = 1; i < points.length; i += 1) {
    total += Math.hypot(
      points[i][0] - points[i - 1][0],
      points[i][1] - points[i - 1][1]
    );
  }

  return total;
};

export const countHorizontalReversals = (
  points: readonly Vec2[],
  minTurnDistance: number
): number => {
  if (points.length < 3) return 0;

  let direction = 0;
  let extremeX = points[0][0];
  let reversals = 0;

  for (let i = 1; i < points.length; i += 1) {
    const x = points[i][0];

    if (direction === 0) {
      if (Math.abs(x - extremeX) >= minTurnDistance) {
        direction = x > extremeX ? 1 : -1;
        extremeX = x;
      }
      continue;
    }

    if (direction > 0) {
      if (x > extremeX) {
        extremeX = x;
      } else if (extremeX - x >= minTurnDistance) {
        reversals += 1;
        direction = -1;
        extremeX = x;
      }
    } else if (x < extremeX) {
      extremeX = x;
    } else if (x - extremeX >= minTurnDistance) {
      reversals += 1;
      direction = 1;
      extremeX = x;
    }
  }

  return reversals;
};

export const netWindingAround = (
  points: readonly Vec2[],
  centerX: number,
  centerY: number
): number => {
  let total = 0;
  let prevAngle: number | null = null;

  for (const [x, y] of points) {
    const dx = x - centerX;
    const dy = y - centerY;

    if (Math.hypot(dx, dy) < 2) continue;

    const angle = Math.atan2(dy, dx);

    if (prevAngle !== null) {
      let delta = angle - prevAngle;

      if (delta > Math.PI) delta -= Math.PI * 2;
      else if (delta < -Math.PI) delta += Math.PI * 2;
      total += delta;
    }

    prevAngle = angle;
  }

  return total;
};

const orientation = (a: Vec2, b: Vec2, c: Vec2) =>
  (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);

const segmentsIntersect = (a1: Vec2, a2: Vec2, b1: Vec2, b2: Vec2) => {
  const o1 = orientation(a1, a2, b1);
  const o2 = orientation(a1, a2, b2);
  const o3 = orientation(b1, b2, a1);
  const o4 = orientation(b1, b2, a2);

  return (
    ((o1 > 0 && o2 < 0) || (o1 < 0 && o2 > 0)) &&
    ((o3 > 0 && o4 < 0) || (o3 < 0 && o4 > 0))
  );
};

export const hasSelfIntersection = (points: readonly Vec2[]): boolean => {
  // Decimate long strokes so checking self-intersection stays O(1) per gesture.
  const stride = Math.max(1, Math.floor(points.length / 48));
  const sampled: Vec2[] = [];

  for (let i = 0; i < points.length; i += stride) {
    sampled.push(points[i]);
  }
  const last = points.at(-1);

  if (last && sampled.at(-1) !== last) sampled.push(last);

  for (let i = 0; i < sampled.length - 3; i += 1) {
    for (let j = i + 2; j < sampled.length - 1; j += 1) {
      if (
        segmentsIntersect(
          sampled[i],
          sampled[i + 1],
          sampled[j],
          sampled[j + 1]
        )
      ) {
        return true;
      }
    }
  }

  return false;
};

export const isPointInPolygon = (
  [px, py]: Vec2,
  polygon: readonly Vec2[]
): boolean => {
  let inside = false;

  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i, i += 1) {
    const [xi, yi] = polygon[i];
    const [xj, yj] = polygon[j];

    if (yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }

  return inside;
};

const segmentCrossesBox = (
  [ax, ay]: Vec2,
  [bx, by]: Vec2,
  box: InkGestureBox,
  pad = 0
): boolean => {
  const left = box.left - pad;
  const right = box.left + box.width + pad;
  const top = box.top - pad;
  const bottom = box.top + box.height + pad;
  let low = 0;
  let high = 1;

  for (const [p, q] of [
    [ax - bx, ax - left],
    [bx - ax, right - ax],
    [ay - by, ay - top],
    [by - ay, bottom - ay],
  ]) {
    if (p === 0) {
      if (q < 0) return false;
      continue;
    }

    const t = q / p;

    if (p < 0) low = Math.max(low, t);
    else high = Math.min(high, t);
    if (low > high) return false;
  }

  return true;
};

export const strokeCrossesBox = (
  points: readonly Vec2[],
  box: InkGestureBox,
  pad: number
): boolean => {
  for (let i = 0; i < points.length; i += 1) {
    const next = points[i + 1] ?? points[i];

    if (segmentCrossesBox(points[i], next, box, pad)) return true;
  }

  return false;
};

export const unionBoxes = (boxes: readonly InkGestureBox[]): InkGestureBox => {
  let left = Number.POSITIVE_INFINITY;
  let top = Number.POSITIVE_INFINITY;
  let right = Number.NEGATIVE_INFINITY;
  let bottom = Number.NEGATIVE_INFINITY;

  for (const box of boxes) {
    left = Math.min(left, box.left);
    top = Math.min(top, box.top);
    right = Math.max(right, box.left + box.width);
    bottom = Math.max(bottom, box.top + box.height);
  }

  return {
    height: bottom - top,
    left,
    top,
    width: right - left,
  };
};

export const overlapFraction = (
  word: InkGestureWord,
  bounds: Bounds
): number => {
  const xOverlap = Math.max(
    0,
    Math.min(word.left + word.width, bounds.maxX) -
      Math.max(word.left, bounds.minX)
  );
  const yOverlap = Math.max(
    0,
    Math.min(word.top + word.height, bounds.maxY) -
      Math.max(word.top, bounds.minY)
  );
  const area = Math.max(1, word.width * word.height);

  return (xOverlap * yOverlap) / area;
};

/**
 * Extract contiguous non-whitespace word tokens for a block, pairing each with
 * the visual line index from `lines`.
 */
export const extractInkWords = (
  text: string,
  lines: readonly InkLine[]
): ReadonlyArray<
  Readonly<{ end: number; lineIndex: number; start: number; text: string }>
> => {
  const out: Array<
    Readonly<{ end: number; lineIndex: number; start: number; text: string }>
  > = [];
  const pattern = /\S+/gu;

  for (const match of text.matchAll(pattern)) {
    const start = match.index;

    if (start === undefined) continue;

    const wordText = match[0];
    const end = start + wordText.length;
    let lineIndex = Math.max(0, lines.length - 1);

    for (let i = 0; i < lines.length; i += 1) {
      if (start < lines[i].end) {
        lineIndex = i;
        break;
      }
    }

    out.push({ end, lineIndex, start, text: wordText });
  }

  return out;
};
