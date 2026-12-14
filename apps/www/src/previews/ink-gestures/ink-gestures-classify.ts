import type { InkCopy, InkMark } from 'platejs/ink';

import {
  avgLineHeightOf,
  type Bounds,
  boundsOf,
  type ClassifyInkGestureInput,
  countHorizontalReversals,
  hasSelfIntersection,
  type InkGestureMatch,
  type InkGestureWord,
  isPointInPolygon,
  netWindingAround,
  overlapFraction,
  pathLengthOf,
  strokeCrossesBox,
  toLocalPoints,
  trimEdgePunctuation,
  unionBoxes,
  type Vec2,
} from './ink-gestures-geometry';

const MIN_STROKE_LENGTH = 16;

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
