import {
  type Editor,
  type Element,
  ElementApi,
  HistoryPlugin,
  NodeApi,
  type Path,
  PathApi,
  type Point,
  TextApi,
} from 'platejs';
import { AuthoredPlugin } from 'platejs/authored';
import {
  BaseInkPlugin,
  type InkCopy,
  type InkLine,
  type InkMark,
  type InkSample,
} from 'platejs/ink';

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

/** One deterministic offline rewrite option shown in the circle-to-edit popover. */
export type InkInlineSuggestion = Readonly<{
  description: string;
  label: string;
  replacement: string;
}>;

type Vec2 = readonly [x: number, y: number];

type Bounds = Readonly<{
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

const MIN_STROKE_LENGTH = 16;

const LEADING_PUNCTUATION = /^["'([{“‘]+/;
const TRAILING_PUNCTUATION = /[.,!?;:)\]}”’]+$/;

const trimEdgePunctuation = (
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

const avgLineHeightOf = (lines: readonly InkLine[]): number => {
  if (lines.length === 0) return 24;

  let sum = 0;

  for (const line of lines) sum += line.height;

  return sum / lines.length || 24;
};

const toLocalPoints = (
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

const boundsOf = (points: readonly Vec2[]): Bounds => {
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

const pathLengthOf = (points: readonly Vec2[]): number => {
  let total = 0;

  for (let i = 1; i < points.length; i += 1) {
    total += Math.hypot(
      points[i][0] - points[i - 1][0],
      points[i][1] - points[i - 1][1]
    );
  }

  return total;
};

const countHorizontalReversals = (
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

const netWindingAround = (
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

const hasSelfIntersection = (points: readonly Vec2[]): boolean => {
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

const isPointInPolygon = (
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

const strokeCrossesBox = (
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

const unionBoxes = (boxes: readonly InkGestureBox[]): InkGestureBox => {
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

const overlapFraction = (word: InkGestureWord, bounds: Bounds): number => {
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

const matchVerticalSplit = ({
  avgLh,
  blockId,
  bounds,
  copy,
  endGap,
  markId,
  pathLen,
  points,
  words,
  xReversals,
}: {
  avgLh: number;
  blockId: string;
  bounds: Bounds;
  copy: InkCopy;
  endGap: number;
  markId: string;
  pathLen: number;
  points: readonly Vec2[];
  words: readonly InkGestureWord[];
  xReversals: number;
}): InkGestureMatch | null => {
  const first = points[0];
  const last = points.at(-1);

  if (!last) return null;

  const verticalSpan = Math.abs(last[1] - first[1]);

  if (
    bounds.height < Math.max(18, 0.85 * avgLh) ||
    bounds.height > 2.8 * avgLh ||
    bounds.width > Math.max(22, 0.55 * bounds.height) ||
    verticalSpan < 0.72 * pathLen ||
    endGap < 0.65 * bounds.height ||
    xReversals > 1
  ) {
    return null;
  }

  let bestLineIndex = -1;
  let bestOverlap = 0;

  for (let i = 0; i < copy.lines.length; i += 1) {
    const line = copy.lines[i];
    const overlap =
      Math.min(bounds.maxY, line.top + line.height) -
      Math.max(bounds.minY, line.top);

    if (overlap > bestOverlap) {
      bestOverlap = overlap;
      bestLineIndex = i;
    }
  }

  if (bestLineIndex === -1) return null;

  const targetLine = copy.lines[bestLineIndex];

  if (bestOverlap < 0.45 * targetLine.height) return null;

  const bandPoints = points.filter(
    ([, y]) =>
      y >= targetLine.top - 4 && y <= targetLine.top + targetLine.height + 4
  );
  const splitX =
    bandPoints.length > 0
      ? bandPoints.reduce((sum, [x]) => sum + x, 0) / bandPoints.length
      : bounds.centerX;

  if (
    splitX < targetLine.left - 16 ||
    splitX > targetLine.left + targetLine.width + 16
  ) {
    return null;
  }

  const lineWords = words.filter((word) => word.lineIndex === bestLineIndex);

  if (lineWords.length === 0) return null;

  type SplitCandidate = Readonly<{
    distance: number;
    offset: number;
    trimEnd: number;
    trimStart: number;
  }>;

  const candidates: SplitCandidate[] = [];

  for (let i = 0; i < lineWords.length - 1; i += 1) {
    const leftWord = lineWords[i];
    const rightWord = lineWords[i + 1];
    const gapX = (leftWord.left + leftWord.width + rightWord.left) / 2;

    candidates.push({
      distance: Math.abs(splitX - gapX),
      offset: rightWord.start,
      trimEnd: rightWord.start,
      trimStart: leftWord.end,
    });
  }

  // Allow slicing right before the first word on a wrapped line (splitting
  // between the previous line's final word and this line's first word).
  const firstOnLine = lineWords[0];
  const firstGlobalIndex = words.indexOf(firstOnLine);

  if (firstGlobalIndex > 0) {
    const prevGlobal = words[firstGlobalIndex - 1];

    candidates.push({
      distance: Math.abs(splitX - firstOnLine.left),
      offset: firstOnLine.start,
      trimEnd: firstOnLine.start,
      trimStart: prevGlobal.end,
    });
  }

  if (candidates.length === 0) return null;

  candidates.sort((a, b) => a.distance - b.distance);

  const [best] = candidates;

  if (best.offset <= 0 || best.offset >= copy.text.length) return null;

  return {
    blockId,
    kind: 'split',
    markId,
    offset: best.offset,
    trimEnd: best.trimEnd,
    trimStart: best.trimStart,
  };
};

const matchCircle = ({
  avgLh,
  blockId,
  bounds,
  copy,
  endGap,
  markId,
  points,
  words,
  xReversals,
}: {
  avgLh: number;
  blockId: string;
  bounds: Bounds;
  copy: InkCopy;
  endGap: number;
  markId: string;
  points: readonly Vec2[];
  words: readonly InkGestureWord[];
  xReversals: number;
}): InkGestureMatch | null => {
  if (
    bounds.width < Math.max(20, 0.75 * avgLh) ||
    bounds.height < Math.max(15, 0.65 * avgLh) ||
    xReversals > 3
  ) {
    return null;
  }

  const closed =
    (bounds.diag > 0 && endGap <= 0.62 * bounds.diag) ||
    hasSelfIntersection(points);

  if (!closed) return null;

  const winding = Math.abs(
    netWindingAround(points, bounds.centerX, bounds.centerY)
  );

  if (winding < 3.5) return null;

  const enclosed = words.filter((word) => {
    const center: Vec2 = [
      word.left + word.width / 2,
      word.top + word.height / 2,
    ];

    return (
      isPointInPolygon(center, points) || overlapFraction(word, bounds) >= 0.55
    );
  });

  if (enclosed.length === 0) return null;

  const sorted = [...enclosed].sort((a, b) => a.start - b.start);
  const first = sorted[0];
  const last = sorted.at(-1);

  if (!last) return null;

  const [start, end] = trimEdgePunctuation(copy.text, first.start, last.end);

  return {
    blockId,
    end,
    kind: 'circle',
    markId,
    rect: unionBoxes(sorted),
    start,
    text: copy.text.slice(start, end),
  };
};

const PUNCTUATION_AFTER_DELETE = /^[.,!?;:)\]]/;

const expandDeleteSpanWithSingleSpace = (
  text: string,
  rawStart: number,
  rawEnd: number
): readonly [start: number, end: number] => {
  let [start, end] = trimEdgePunctuation(text, rawStart, rawEnd);

  if (text[end] === ' ' && (start === 0 || text[start - 1] === ' ')) {
    end += 1;
  } else if (
    start > 0 &&
    text[start - 1] === ' ' &&
    (end === text.length || PUNCTUATION_AFTER_DELETE.test(text[end] ?? ''))
  ) {
    start -= 1;
  }

  return [start, end];
};

const matchScratchOut = ({
  avgLh,
  blockId,
  bounds,
  brushSize,
  copy,
  markId,
  pathLen,
  points,
  words,
  xReversals,
}: {
  avgLh: number;
  blockId: string;
  bounds: Bounds;
  brushSize: number;
  copy: InkCopy;
  markId: string;
  pathLen: number;
  points: readonly Vec2[];
  words: readonly InkGestureWord[];
  xReversals: number;
}): InkGestureMatch | null => {
  const pad = Math.max(2, brushSize / 2);
  const directHits = words.filter((word) =>
    strokeCrossesBox(points, word, pad)
  );

  if (directHits.length === 0) return null;

  // Fill any intermediate word sitting between the leftmost and rightmost hit
  // words on the same line so a quick diagonal zigzag never skips a short word.
  const lineRanges = new Map<number, { maxX: number; minX: number }>();

  for (const word of directHits) {
    const existing = lineRanges.get(word.lineIndex);
    const wordRight = word.left + word.width;

    if (!existing) {
      lineRanges.set(word.lineIndex, { maxX: wordRight, minX: word.left });
    } else {
      existing.minX = Math.min(existing.minX, word.left);
      existing.maxX = Math.max(existing.maxX, wordRight);
    }
  }

  const covered = words.filter((word) => {
    if (directHits.includes(word)) return true;

    const range = lineRanges.get(word.lineIndex);

    if (!range) return false;

    const midX = word.left + word.width / 2;

    return midX >= range.minX && midX <= range.maxX;
  });

  const sorted = [...covered].sort((a, b) => a.start - b.start);
  const first = sorted[0];
  const last = sorted.at(-1);

  if (!last) return null;

  const coveredBox = unionBoxes(sorted);
  const inTextBandCount = points.filter(
    ([, y]) =>
      y >= coveredBox.top - 0.25 * avgLh &&
      y <= coveredBox.top + coveredBox.height + 0.15 * avgLh
  ).length;
  const isZigzag =
    (xReversals >= 2 || pathLen / Math.max(1, bounds.width) >= 1.85) &&
    inTextBandCount / points.length >= 0.35;

  const firstPoint = points[0];
  const lastPoint = points.at(-1);
  const lineIndices = new Set(sorted.map((word) => word.lineIndex));
  let isHorizontalStrike = false;

  if (!isZigzag && lastPoint && lineIndices.size === 1) {
    const [lineIndex] = lineIndices;
    const line = copy.lines[lineIndex];
    const horizontalSpan = Math.abs(lastPoint[0] - firstPoint[0]);
    const meanY = points.reduce((sum, [, y]) => sum + y, 0) / points.length;

    // Require meanY through the text body (<= 0.72 of line height) so an
    // underline drawn below the baseline stays normal ink.
    if (
      line &&
      bounds.width >= Math.max(22, 1.8 * bounds.height) &&
      bounds.height <= 1.05 * line.height &&
      horizontalSpan >= 0.72 * pathLen &&
      meanY >= line.top + 0.12 * line.height &&
      meanY <= line.top + 0.72 * line.height
    ) {
      isHorizontalStrike = true;
    }
  }

  if (!isZigzag && !isHorizontalStrike) return null;

  const [start, end] = expandDeleteSpanWithSingleSpace(
    copy.text,
    first.start,
    last.end
  );

  return {
    blockId,
    end,
    kind: 'scratch-out',
    markId,
    start,
    text: copy.text.slice(start, end),
  };
};

/**
 * Pick the dominant text block for a committed pen mark, allowing a stroke on
 * the first or last line of a paragraph whose tip slightly grazes an adjacent
 * paragraph's padding to still resolve to its primary target block.
 */
export const pickDominantInkBlock = (
  mark: InkMark,
  readCopy: (copyId: string) => InkCopy | undefined
): Readonly<{ block: InkMark['blocks'][number]; copy: InkCopy }> | null => {
  if (mark.blocks.length === 0 || mark.blocks.length > 2) return null;

  if (mark.blocks.length === 1) {
    const [block] = mark.blocks;
    const copy = readCopy(block.copy);

    return copy ? { block, copy } : null;
  }

  let best: Readonly<{
    block: InkMark['blocks'][number];
    copy: InkCopy;
    hits: number;
  }> | null = null;
  let totalHits = 0;

  for (const block of mark.blocks) {
    const copy = readCopy(block.copy);

    if (!copy) continue;

    let hits = 0;

    for (const [x, y] of mark.samples) {
      if (
        x >= block.left - 4 &&
        x <= block.left + copy.width + 4 &&
        y >= block.top &&
        y <= block.top + copy.height
      ) {
        hits += 1;
      }
    }

    totalHits += hits;
    if (!best || hits > best.hits) {
      best = { block, copy, hits };
    }
  }

  if (!best || totalHits === 0 || best.hits / totalHits < 0.6) return null;

  return { block: best.block, copy: best.copy };
};

/**
 * Classify a committed opaque pen `InkMark` on a live text block into a
 * zero-server tablet editing gesture (`split`, `circle`, or `scratch-out`), or
 * `null` when the stroke should remain normal ink.
 */
export const classifyInkGesture = ({
  blockId,
  blockLeft,
  blockTop,
  copy,
  mark,
  words,
}: ClassifyInkGestureInput): InkGestureMatch | null => {
  if (
    mark.brush.opacity < 1 ||
    mark.margin !== undefined ||
    mark.blocks.length === 0 ||
    mark.blocks.length > 2 ||
    words.length === 0 ||
    copy.lines.length === 0
  ) {
    return null;
  }

  const points = toLocalPoints(mark.samples, blockLeft, blockTop);

  if (points.length < 3) return null;

  const pathLen = pathLengthOf(points);

  if (pathLen < MIN_STROKE_LENGTH) return null;

  const bounds = boundsOf(points);
  const first = points[0];
  const last = points.at(-1);

  if (!last) return null;

  const endGap = Math.hypot(last[0] - first[0], last[1] - first[1]);
  const avgLh = avgLineHeightOf(copy.lines);
  const xReversals = countHorizontalReversals(
    points,
    Math.max(6, 0.25 * avgLh)
  );

  const split = matchVerticalSplit({
    avgLh,
    blockId,
    bounds,
    copy,
    endGap,
    markId: mark.id,
    pathLen,
    points,
    words,
    xReversals,
  });

  if (split) return split;

  const circle = matchCircle({
    avgLh,
    blockId,
    bounds,
    copy,
    endGap,
    markId: mark.id,
    points,
    words,
    xReversals,
  });

  if (circle) return circle;

  return matchScratchOut({
    avgLh,
    blockId,
    bounds,
    brushSize: mark.brush.size,
    copy,
    markId: mark.id,
    pathLen,
    points,
    words,
    xReversals,
  });
};

const CURATED_REWRITES: ReadonlyArray<
  readonly [pattern: RegExp, options: readonly InkInlineSuggestion[]]
> = [
  [
    /awkward lines/i,
    [
      {
        description: 'Crisper editorial wording',
        label: 'Tighten',
        replacement: 'rough spots',
      },
      {
        description: 'Product-focused phrasing',
        label: 'Sharper',
        replacement: 'clunky copy',
      },
    ],
  ],
  [
    /completely unnecessary legacy/i,
    [
      {
        description: 'Cut stacked modifiers',
        label: 'Tighten',
        replacement: 'legacy',
      },
      {
        description: 'Direct phrasing',
        label: 'Sharper',
        replacement: 'outdated',
      },
    ],
  ],
  [
    /legacy toolbar/i,
    [
      {
        description: 'Focus on the tablet canvas',
        label: 'Tighten',
        replacement: 'floating dock',
      },
      {
        description: 'Simpler wording',
        label: 'Sharper',
        replacement: 'minimal pen dock',
      },
    ],
  ],
  [
    /dense paragraphs/i,
    [
      {
        description: 'Shorter phrasing',
        label: 'Tighten',
        replacement: 'long blocks',
      },
      {
        description: 'Active rhythm',
        label: 'Sharper',
        replacement: 'walls of text',
      },
    ],
  ],
  [
    /mark up drafts/i,
    [
      {
        description: 'Direct action verb',
        label: 'Tighten',
        replacement: 'edit drafts',
      },
      {
        description: 'Tactile phrasing',
        label: 'Sharper',
        replacement: 'redline docs',
      },
    ],
  ],
  [
    /100% client-side/i,
    [
      {
        description: 'Zero-latency framing',
        label: 'Tighten',
        replacement: 'locally in the browser',
      },
      {
        description: 'Device-first phrasing',
        label: 'Sharper',
        replacement: 'on-device with zero server',
      },
    ],
  ],
];

const FILLER_WORDS =
  /\b(?:actually|basically|completely|extremely|just|literally|really|simply|totally|very)\s+/giu;

const preserveLeadingCase = (source: string, replacement: string): string => {
  const first = source[0];

  if (!first || !replacement) return replacement;
  if (first === first.toUpperCase() && first !== first.toLowerCase()) {
    return replacement[0].toUpperCase() + replacement.slice(1);
  }

  return replacement;
};

/**
 * Generate instant zero-server inline edit suggestions for a circled phrase.
 */
export const suggestInlineEdits = (
  selectedText: string
): readonly InkInlineSuggestion[] => {
  const trimmed = selectedText.trim();

  if (!trimmed) return [];

  for (const [pattern, options] of CURATED_REWRITES) {
    if (pattern.test(trimmed)) {
      return options.map((option) => ({
        ...option,
        replacement: preserveLeadingCase(trimmed, option.replacement),
      }));
    }
  }

  const tightened = trimmed
    .replace(FILLER_WORDS, '')
    .replace(/\s{2,}/g, ' ')
    .trim();

  if (tightened && tightened.toLowerCase() !== trimmed.toLowerCase()) {
    return [
      {
        description: 'Drop filler modifiers',
        label: 'Tighten',
        replacement: preserveLeadingCase(trimmed, tightened),
      },
    ];
  }

  return [
    {
      description: 'Uppercase emphasis',
      label: 'UPPERCASE',
      replacement: trimmed.toUpperCase(),
    },
  ];
};

const isInsideVoidDescendant = (
  editor: Editor,
  rootNode: Element,
  relativePath: Path
): boolean => {
  let current: Element = rootNode;

  for (let i = 0; i < relativePath.length - 1; i += 1) {
    const child = current.children[relativePath[i]];

    if (!child || !ElementApi.isElement(child)) break;
    if (editor.read.schema.isVoid(child)) return true;

    current = child;
  }

  return false;
};

/**
 * Resolve a block-local character offset into a Slate leaf `Point`, skipping
 * inline void descendants so offsets stay aligned with `InkCopy.text`.
 */
export const resolveInkOffsetToPoint = (
  editor: Editor,
  node: Element,
  blockPath: Path,
  charOffset: number,
  affinity: 'end' | 'start' = 'start'
): Point | null => {
  const texts = [...NodeApi.texts(node)].filter(
    ([, relativePath]) => !isInsideVoidDescendant(editor, node, relativePath)
  );
  let remaining = charOffset;

  for (let i = 0; i < texts.length; i += 1) {
    const [textNode, relativePath] = texts[i];
    const isLast = i === texts.length - 1;
    const matches =
      affinity === 'end'
        ? remaining <= textNode.text.length
        : remaining < textNode.text.length ||
          (isLast && remaining <= textNode.text.length);

    if (matches) {
      return {
        offset: Math.max(0, Math.min(remaining, textNode.text.length)),
        path: [...blockPath, ...relativePath],
      };
    }

    remaining -= textNode.text.length;
  }

  return null;
};

/**
 * Remove a transient gesture stroke cleanly from both the document and the undo
 * stack so a single Cmd+Z undoes the resulting suggestion without reviving ink.
 */
export const consumeGestureMark = (editor: Editor, markId: string): void => {
  const ink = editor.plugin(BaseInkPlugin);

  if (!ink.read.mark(markId)) return;

  const history = editor.plugin(HistoryPlugin);

  if (history.installed && editor.read.history().undos.length > 0) {
    history.api.undo();
  }

  if (ink.read.mark(markId)) {
    editor.update((tx) => {
      tx.history.skip();
      tx.plugin(BaseInkPlugin).remove([markId]);
    });
  }
};

/**
 * Apply a `scratch-out` gesture as a tracked `AuthoredPlugin` deletion after
 * removing the transient stroke so one Cmd+Z restores the original draft.
 */
export const applyScratchOutGesture = (
  editor: Editor,
  match: Extract<InkGestureMatch, { kind: 'scratch-out' }>
): boolean => {
  consumeGestureMark(editor, match.markId);

  let applied = false;

  editor.update((tx) => {
    const entry = tx.nodes.byId(match.blockId);

    if (!entry || !ElementApi.isElement(entry.node)) return;

    const start = resolveInkOffsetToPoint(
      editor,
      entry.node,
      entry.path,
      match.start,
      'start'
    );
    const end = resolveInkOffsetToPoint(
      editor,
      entry.node,
      entry.path,
      match.end,
      'end'
    );

    if (!start || !end) return;

    tx.plugin(AuthoredPlugin).propose({
      data: { reason: 'Scratched out with ink gesture' },
    });
    tx.text.delete({ at: { anchor: start, focus: end } });
    applied = true;
  });

  return applied;
};

/**
 * Apply a vertical-line `split` gesture as a tracked `AuthoredPlugin`
 * paragraph split after removing the transient stroke.
 */
export const applySplitGesture = (
  editor: Editor,
  match: Extract<InkGestureMatch, { kind: 'split' }>
): boolean => {
  consumeGestureMark(editor, match.markId);

  let applied = false;

  editor.update((tx) => {
    const entry = tx.nodes.byId(match.blockId);

    if (!entry || !ElementApi.isElement(entry.node)) return;

    tx.plugin(AuthoredPlugin).propose({
      data: { reason: 'Split paragraph with ink gesture' },
    });

    if (match.trimEnd > match.trimStart) {
      const trimStart = resolveInkOffsetToPoint(
        editor,
        entry.node,
        entry.path,
        match.trimStart,
        'start'
      );
      const trimEnd = resolveInkOffsetToPoint(
        editor,
        entry.node,
        entry.path,
        match.trimEnd,
        'end'
      );

      if (trimStart && trimEnd) {
        tx.text.delete({ at: { anchor: trimStart, focus: trimEnd } });
      }
    }

    const latest = tx.nodes.byId(match.blockId);

    if (!latest || !ElementApi.isElement(latest.node)) return;

    // `tx.text.delete` removes the separator space in the transaction's draft
    // state before commit, so splitting at `trimStart` lands right before the
    // next word and AuthoredPlugin records both the deleted space and the split.
    const splitOffset =
      match.trimEnd > match.trimStart ? match.trimStart : match.offset;
    const splitPoint = resolveInkOffsetToPoint(
      editor,
      latest.node,
      latest.path,
      splitOffset,
      'start'
    );

    if (!splitPoint) return;

    tx.nodes.split({
      always: true,
      at: splitPoint,
      match: (_node, path) => PathApi.equals(path, latest.path),
    });
    applied = true;
  });

  return applied;
};

/** Propose a tracked text replacement for a circled span. */
export const applyCircleReplace = (
  editor: Editor,
  target: Readonly<{ blockId: string; end: number; start: number }>,
  replacement: string,
  reason: string
): boolean => {
  let applied = false;

  editor.update((tx) => {
    const entry = tx.nodes.byId(target.blockId);

    if (!entry || !ElementApi.isElement(entry.node)) return;

    const start = resolveInkOffsetToPoint(
      editor,
      entry.node,
      entry.path,
      target.start,
      'start'
    );
    const end = resolveInkOffsetToPoint(
      editor,
      entry.node,
      entry.path,
      target.end,
      'end'
    );

    if (!start || !end) return;

    tx.plugin(AuthoredPlugin).propose({ data: { reason } });
    tx.text.delete({ at: { anchor: start, focus: end } });

    const afterDelete = tx.nodes.byId(target.blockId);

    if (!afterDelete || !ElementApi.isElement(afterDelete.node)) return;

    const insertAt = resolveInkOffsetToPoint(
      editor,
      afterDelete.node,
      afterDelete.path,
      target.start,
      'start'
    );

    if (!insertAt) return;

    tx.text.insert(replacement, { at: insertAt });
    applied = true;
  });

  return applied;
};

/** Propose tracked bold formatting for a circled span. */
export const applyCircleBold = (
  editor: Editor,
  target: Readonly<{ blockId: string; end: number; start: number }>
): boolean => {
  let applied = false;

  editor.update((tx) => {
    const entry = tx.nodes.byId(target.blockId);

    if (!entry || !ElementApi.isElement(entry.node)) return;

    const start = resolveInkOffsetToPoint(
      editor,
      entry.node,
      entry.path,
      target.start,
      'start'
    );
    const end = resolveInkOffsetToPoint(
      editor,
      entry.node,
      entry.path,
      target.end,
      'end'
    );

    if (!start || !end) return;

    tx.plugin(AuthoredPlugin).propose({
      data: { reason: 'Bolded circled span with ink gesture' },
    });
    tx.nodes.set(
      { bold: true },
      {
        at: { anchor: start, focus: end },
        match: TextApi.isText,
        split: true,
      }
    );
    applied = true;
  });

  return applied;
};

/** Propose a tracked deletion for a circled span. */
export const applyCircleDelete = (
  editor: Editor,
  target: Readonly<{ blockId: string; end: number; start: number }>
): boolean => {
  let applied = false;

  editor.update((tx) => {
    const entry = tx.nodes.byId(target.blockId);

    if (!entry || !ElementApi.isElement(entry.node)) return;

    const start = resolveInkOffsetToPoint(
      editor,
      entry.node,
      entry.path,
      target.start,
      'start'
    );
    const end = resolveInkOffsetToPoint(
      editor,
      entry.node,
      entry.path,
      target.end,
      'end'
    );

    if (!start || !end) return;

    tx.plugin(AuthoredPlugin).propose({
      data: { reason: 'Deleted circled span with ink gesture' },
    });
    tx.text.delete({ at: { anchor: start, focus: end } });
    applied = true;
  });

  return applied;
};
