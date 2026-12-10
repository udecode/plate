import type {
  InkBox,
  InkBrush,
  InkMarkInput,
  InkRun,
  InkSample,
} from '../../../features/ink/lib';
import {
  footprintEnters,
  gapAround,
  inkTouchedWords,
  inkWords,
} from '../../../features/ink/lib/inkMatch.internal';
import type { Editor } from '../../core';
import {
  type InkLayerOrigin,
  type InkMeasuredBlock,
  type InkTextBlock,
  type InkVoidBlock,
  inkBoxOf,
  inkTextBlocks,
  inkVoidBlocks,
  inkVoidBoxOf,
  inkWordBoxes,
  measureInkBlock,
} from './inkMeasure.internal';

export type InkPoint2D = readonly [x: number, y: number];

export type EnteredTextBlock = Readonly<{
  block: InkTextBlock;
  direction: InkMarkInput['direction'];
  live: InkMeasuredBlock;
}>;

export type EnteredVoidBlock = Readonly<{
  block: InkVoidBlock;
  box: ReturnType<typeof inkBoxOf>;
  direction: InkMarkInput['direction'];
}>;

export type MeasuredTextCandidate = Readonly<{
  block: InkTextBlock;
  box: ReturnType<typeof inkBoxOf>;
}>;

export type AnchoredCaptureResult = Readonly<{
  flashRects: readonly InkBox[];
  input: InkMarkInput;
  isEnclosure: boolean;
}>;

const UNDERLINE_MAX_HEIGHT = 16;
const UNDERLINE_MAX_UPWARD_REACH = 22;
const MAX_LOOP_VERTICES = 48;
const MARGIN_MAX_REACH = 160;

const lineStart = (live: InkMeasuredBlock, index: number) =>
  index === 0 ? 0 : live.lines[index - 1].end;

export const pointInBox = (
  [x, y]: InkPoint2D,
  box: ReturnType<typeof inkBoxOf>
) =>
  x >= box.left &&
  x <= box.left + box.width &&
  y >= box.top &&
  y <= box.top + box.height;

const boundsOfPoints = (points: readonly InkPoint2D[]) => {
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  for (const [x, y] of points) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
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

const avgLineHeightOf = (live: InkMeasuredBlock) =>
  live.lines.length === 0
    ? 0
    : live.lines.reduce((sum, line) => sum + line.height, 0) /
      live.lines.length;

const isMonotoneX = (points: readonly InkPoint2D[], maxReversal: number) => {
  if (points.length < 2) return false;

  const first = points[0][0];
  const last = points.at(-1)?.[0] ?? first;
  const dir = last >= first ? 1 : -1;
  let extreme = first * dir;

  for (let i = 1; i < points.length; i += 1) {
    const val = points[i][0] * dir;

    if (val > extreme) extreme = val;
    else if (extreme - val > maxReversal) return false;
  }

  return true;
};

const thinPoints = (points: readonly InkPoint2D[]): readonly InkPoint2D[] => {
  if (points.length <= MAX_LOOP_VERTICES) return points;

  const step = (points.length - 1) / (MAX_LOOP_VERTICES - 1);
  const out: InkPoint2D[] = [];

  for (let i = 0; i < MAX_LOOP_VERTICES - 1; i += 1) {
    out.push(points[Math.round(i * step)]);
  }
  const tail = points.at(-1);

  if (tail) out.push(tail);

  return out;
};

const polygonArea = (poly: readonly InkPoint2D[]) => {
  let sum = 0;

  for (let i = 0; i < poly.length; i += 1) {
    const [x1, y1] = poly[i];
    const [x2, y2] = poly[(i + 1) % poly.length];

    sum += x1 * y2 - x2 * y1;
  }

  return Math.abs(sum) / 2;
};

const segmentsCross = (
  a: InkPoint2D,
  b: InkPoint2D,
  c: InkPoint2D,
  d: InkPoint2D
) => {
  const ccw = (p: InkPoint2D, q: InkPoint2D, r: InkPoint2D) =>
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

const pointInPolygon = ([px, py]: InkPoint2D, poly: readonly InkPoint2D[]) => {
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

const loopPolygonOf = (
  points: readonly InkPoint2D[],
  avgLh: number,
  requireClosedPerimeter = false
): readonly InkPoint2D[] | undefined => {
  if (points.length < 4 || avgLh <= 0) return undefined;

  const verts = thinPoints(points);
  const bounds = boundsOfPoints(verts);
  const diag = Math.hypot(bounds.width, bounds.height);
  const first = verts[0];
  const last = verts.at(-1);

  if (!first || !last) return undefined;

  let wholeLen = 0;

  if (requireClosedPerimeter) {
    for (let i = 1; i < verts.length; i += 1) {
      wholeLen += Math.hypot(
        verts[i][0] - verts[i - 1][0],
        verts[i][1] - verts[i - 1][1]
      );
    }
  }

  if (
    diag > 0 &&
    bounds.height >= 0.45 * avgLh &&
    bounds.width >= 0.5 * avgLh &&
    Math.hypot(last[0] - first[0], last[1] - first[1]) <=
      (requireClosedPerimeter ? 0.45 : 0.55) * diag &&
    (!requireClosedPerimeter || wholeLen >= 1.95 * diag) &&
    polygonArea(verts) >= 0.2 * bounds.width * bounds.height
  ) {
    return verts;
  }

  if (verts.length < 5) return undefined;

  const cumLen = new Float64Array(verts.length);

  for (let i = 1; i < verts.length; i += 1) {
    cumLen[i] =
      cumLen[i - 1] +
      Math.hypot(verts[i][0] - verts[i - 1][0], verts[i][1] - verts[i - 1][1]);
  }

  let best: readonly InkPoint2D[] | undefined;
  let bestArea = 0;

  for (let i = 0; i <= verts.length - 4; i += 1) {
    for (let j = i + 3; j < verts.length; j += 1) {
      const sub = verts.slice(i, j + 1);
      const subBounds = boundsOfPoints(sub);

      if (subBounds.height < 0.45 * avgLh || subBounds.width < 0.5 * avgLh) {
        continue;
      }

      const subDiag = Math.hypot(subBounds.width, subBounds.height);
      const endGap = Math.hypot(
        verts[j][0] - verts[i][0],
        verts[j][1] - verts[i][1]
      );
      const subPathLen = cumLen[j] - cumLen[i];
      const closes =
        (endGap <= 0.45 * subDiag && subPathLen >= 2 * subDiag) ||
        segmentsCross(verts[i], verts[i + 1], verts[j - 1], verts[j]);

      if (!closes) continue;

      const area = polygonArea(sub);

      if (area >= 0.2 * subBounds.width * subBounds.height && area > bestArea) {
        bestArea = area;
        best = sub;
      }
    }
  }

  return best;
};

const enclosedWordRuns = (
  live: InkMeasuredBlock,
  poly: readonly InkPoint2D[]
): InkRun[] => {
  const { maxY, minY } = boundsOfPoints(poly);
  const runs: InkRun[] = [];
  const words = inkWords(live.text);

  for (const [index, line] of live.lines.entries()) {
    const lineTop = live.box.top + line.top;

    if (lineTop > maxY || lineTop + line.height < minY) continue;

    const startOfLine = lineStart(live, index);

    for (const [wordStart, wordEnd] of words) {
      if (wordEnd <= startOfLine) continue;
      if (wordStart >= line.end) break;

      const from = Math.max(wordStart, startOfLine);
      const to = Math.min(wordEnd, line.end);
      const box = from < to ? live.measure(from, to) : undefined;

      if (!box) continue;

      const center: InkPoint2D = [
        live.box.left + box.left + box.width / 2,
        live.box.top + box.top + box.height / 2,
      ];

      if (pointInPolygon(center, poly)) {
        runs.push({ end: to, left: box.left, start: from, width: box.width });
      }
    }
  }

  const isSeparatorToken = (run: InkRun) =>
    /^[\u2014\u2013/]$/u.test(live.text.slice(run.start, run.end));

  while (runs.length > 0 && isSeparatorToken(runs[0])) runs.shift();
  while (runs.length > 0) {
    const tail = runs.at(-1);

    if (!tail || !isSeparatorToken(tail)) break;
    runs.pop();
  }

  return runs;
};

const runsOnLineInXSpan = (
  live: InkMeasuredBlock,
  lineIndex: number,
  points: readonly InkPoint2D[],
  radius: number
): InkRun[] => {
  const targetLine = live.lines[lineIndex];
  const targetStart = lineStart(live, lineIndex);
  const targetMidY = live.box.top + targetLine.top + targetLine.height / 2;
  const shifted: InkPoint2D[] = points.map(([x]) => [x, targetMidY]);

  return (inkTouchedWords(live, shifted, radius) ?? []).flatMap(
    ([start, end]) => {
      const from = Math.max(start, targetStart);
      const to = Math.min(end, targetLine.end);
      const box = from < to ? live.measure(from, to) : undefined;

      return box
        ? [{ end: to, left: box.left, start: from, width: box.width }]
        : [];
    }
  );
};

const underlineFallbackRuns = (
  live: InkMeasuredBlock,
  points: readonly InkPoint2D[],
  radius: number
): InkRun[] => {
  if (points.length === 0 || live.lines.length === 0) return [];

  const {
    height: boundsHeight,
    minY,
    width: boundsWidth,
  } = boundsOfPoints(points);
  const avgLh = avgLineHeightOf(live);
  const maxHeight = Math.max(UNDERLINE_MAX_HEIGHT, 0.75 * avgLh);

  if (boundsHeight >= maxHeight || boundsWidth <= boundsHeight * 2) {
    return [];
  }

  let bestIndex = -1;
  let bestBottom = Number.NEGATIVE_INFINITY;

  for (const [index, line] of live.lines.entries()) {
    const lineTop = live.box.top + line.top;
    const lineBottom = lineTop + line.height;
    const gap = Math.max(0, minY - lineBottom);
    const maxReach = Math.min(UNDERLINE_MAX_UPWARD_REACH, line.height);

    if (lineTop < minY && gap <= maxReach && lineBottom > bestBottom) {
      bestBottom = lineBottom;
      bestIndex = index;
    }
  }

  if (bestIndex === -1) return [];

  return runsOnLineInXSpan(live, bestIndex, points, radius);
};

const placesOnLine = (live: InkMeasuredBlock, index: number) => {
  const start = lineStart(live, index);
  const { end } = live.lines[index];

  return [
    { offset: start, word: undefined },
    ...inkWords(live.text)
      .filter(([from]) => from >= start && from < end)
      .map(([from, to]) => ({
        offset: Math.min(to, end),
        word: live.measure(from, Math.min(to, end)),
      })),
  ];
};

const placeAt = (live: InkMeasuredBlock, offset: number) =>
  live.measure(...gapAround(live.text, offset)) ?? live.measure(offset, offset);

const runsOf = (
  live: InkMeasuredBlock,
  points: readonly InkPoint2D[],
  radius: number
): Readonly<{ isEnclosure: boolean; runs: InkRun[] }> => {
  const avgLh = avgLineHeightOf(live);
  const loopPoly = loopPolygonOf(points, avgLh);

  if (loopPoly) {
    const enclosed = enclosedWordRuns(live, loopPoly);

    if (enclosed.length > 0) return { isEnclosure: true, runs: enclosed };
  }

  const runs = (inkTouchedWords(live, points, radius) ?? []).flatMap(
    ([start, end]) =>
      live.lines.flatMap((line, index) => {
        const from = Math.max(start, lineStart(live, index));
        const to = Math.min(end, line.end);
        const box = from < to ? live.measure(from, to) : undefined;

        return box
          ? [{ end: to, left: box.left, start: from, width: box.width }]
          : [];
      })
  );

  if (runs.length > 0) {
    if (avgLh > 0) {
      const bounds = boundsOfPoints(points);
      const maxHeight = Math.max(UNDERLINE_MAX_HEIGHT, 0.75 * avgLh);

      if (
        bounds.height < maxHeight &&
        bounds.width > bounds.height * 2 &&
        isMonotoneX(points, 0.35 * avgLh)
      ) {
        const lineIndices = new Set(
          runs.map((run) =>
            live.lines.findIndex((line) => run.start < line.end)
          )
        );

        if (lineIndices.size === 1) {
          const [lineIndex] = lineIndices;

          if (lineIndex >= 0) {
            const targetLine = live.lines[lineIndex];
            const meanY =
              points.reduce((sum, [, y]) => sum + y, 0) / points.length;

            if (
              meanY >=
              live.box.top + targetLine.top + 0.6 * targetLine.height
            ) {
              const spanned = runsOnLineInXSpan(
                live,
                lineIndex,
                points,
                radius
              );

              if (spanned.length > runs.length) {
                return { isEnclosure: false, runs: spanned };
              }
            }
          }
        }
      }
    }

    return { isEnclosure: false, runs };
  }

  const underlineRuns = underlineFallbackRuns(live, points, radius);

  if (underlineRuns.length > 0) {
    return { isEnclosure: false, runs: underlineRuns };
  }

  const index = live.lines.findIndex((line) =>
    footprintEnters(points, radius, {
      ...line,
      left: live.box.left + line.left,
      top: live.box.top + line.top,
    })
  );

  if (index === -1) return { isEnclosure: false, runs: [] };

  const middle =
    points.reduce((sum, [x]) => sum + x, 0) / points.length - live.box.left;
  let offset = lineStart(live, index);

  for (const { offset: after, word } of placesOnLine(live, index)) {
    if (word && word.left + word.width / 2 < middle) offset = after;
  }

  const place = placeAt(live, offset);

  return {
    isEnclosure: false,
    runs: place
      ? [{ end: offset, left: place.left, start: offset, width: place.width }]
      : [],
  };
};

export const readSealBoxes = (live: InkMeasuredBlock) => {
  inkWordBoxes(live);
  for (const index of live.lines.keys()) {
    for (const { offset } of placesOnLine(live, index)) placeAt(live, offset);
  }
};

const marginOf = (
  live: InkMeasuredBlock,
  points: readonly InkPoint2D[],
  radius: number
): InkMarkInput['margin'] => {
  const xs = points.map(([x]) => x);
  const left = Math.min(...xs) - radius;
  const right = Math.max(...xs) + radius;
  const blockRight = live.box.left + live.box.width;

  if (right <= live.box.left) {
    return { reach: Math.max(0, live.box.left - left), side: 'left' };
  }
  if (left >= blockRight) {
    return { reach: Math.max(0, right - blockRight), side: 'right' };
  }

  return undefined;
};

const anchorFlashRectsOf = (
  blocks: InkMarkInput['blocks'],
  margin?: InkMarkInput['margin']
): InkBox[] => {
  const rects: InkBox[] = [];

  for (const block of blocks) {
    if (block.lines.length === 0 || (margin && block.runs.length === 0)) {
      if (block.width > 0 && block.height > 0) {
        rects.push({
          height: block.height,
          left: block.left,
          top: block.top,
          width: block.width,
        });
      }
      continue;
    }

    const byLine = new Map<number, InkBox>();

    for (const run of block.runs) {
      if (run.end <= run.start || run.width <= 0) continue;

      const lineIndex = block.lines.findIndex((line) => run.start < line.end);

      if (lineIndex === -1) continue;

      const line = block.lines[lineIndex];
      const left = block.left + run.left;
      const right = left + run.width;
      const top = block.top + line.top;
      const prev = byLine.get(lineIndex);

      if (!prev) {
        byLine.set(lineIndex, {
          height: line.height,
          left,
          top,
          width: run.width,
        });
      } else {
        const mergedLeft = Math.min(prev.left, left);
        const mergedRight = Math.max(prev.left + prev.width, right);

        byLine.set(lineIndex, {
          height: prev.height,
          left: mergedLeft,
          top: prev.top,
          width: mergedRight - mergedLeft,
        });
      }
    }

    for (const box of byLine.values()) rects.push(box);
  }

  return rects;
};

export const buildAnchoredCapture = ({
  allowMargin,
  at,
  blocksAtOrigin,
  brush,
  enterBlock,
  entered,
  samples,
  voidBlock,
}: Readonly<{
  allowMargin: boolean;
  at: number;
  blocksAtOrigin: () => readonly MeasuredTextCandidate[];
  brush: InkBrush;
  enterBlock: (block: InkTextBlock) => EnteredTextBlock | undefined;
  entered: readonly EnteredTextBlock[];
  samples: readonly InkSample[];
  voidBlock?: EnteredVoidBlock;
}>): AnchoredCaptureResult | undefined => {
  if (voidBlock) {
    const { block, box, direction } = voidBlock;
    const input: InkMarkInput = {
      at,
      blocks: [
        {
          block: block.id,
          height: box.height,
          left: box.left,
          lines: [],
          runs: [],
          text: '',
          top: box.top,
          width: box.width,
        },
      ],
      brush,
      direction,
      samples,
    };

    return {
      flashRects: anchorFlashRectsOf(input.blocks),
      input,
      isEnclosure: false,
    };
  }

  const points = samples.map(([x, y]): InkPoint2D => [x, y]);
  const radius = brush.size / 2;
  const [first] = entered;

  if (!first) return undefined;

  const margin = allowMargin ? marginOf(first.live, points, radius) : undefined;
  let captured: Array<Readonly<{ entry: EnteredTextBlock; runs: InkRun[] }>>;
  let isEnclosure = false;

  if (margin) {
    const bounds = boundsOfPoints(points);
    const spanned: EnteredTextBlock[] = [];

    if (Number.isFinite(bounds.minY)) {
      const candidates = blocksAtOrigin()
        .filter(
          ({ box }) =>
            box.top <= bounds.maxY + radius &&
            box.top + box.height >= bounds.minY - radius
        )
        .sort((a, b) => a.box.top - b.box.top);

      for (const candidate of candidates) {
        const entry =
          candidate.block.id === first.block.id
            ? first
            : enterBlock(candidate.block);

        if (
          entry &&
          marginOf(entry.live, points, radius)?.side === margin.side
        ) {
          spanned.push(entry);
        }
      }
    }

    const marginEntries = spanned.length > 0 ? spanned : entered;

    captured = marginEntries.map((entry) => ({ entry, runs: [] }));
  } else if (entered.length > 1) {
    const enclosedEntries = entered.map((entry) => {
      const poly = loopPolygonOf(points, avgLineHeightOf(entry.live), true);

      return {
        entry,
        runs: poly ? enclosedWordRuns(entry.live, poly) : [],
      };
    });
    const withEnclosed = enclosedEntries.filter(({ runs }) => runs.length > 0);

    if (withEnclosed.length > 0) {
      isEnclosure = true;
      captured = withEnclosed;
    } else {
      const raw = entered.map((entry) => ({
        entry,
        runs: runsOf(entry.live, points, radius).runs,
      }));
      const withWords = raw.filter(({ runs }) =>
        runs.some((run) => run.end > run.start)
      );

      captured = withWords.length > 0 ? withWords : raw;
    }
  } else {
    const { isEnclosure: enclosed, runs } = runsOf(first.live, points, radius);

    isEnclosure = enclosed;
    captured = [{ entry: first, runs }];
  }

  const [primary] = captured;

  if (!primary) return undefined;

  const resolvedMargin =
    margin && primary.entry !== first
      ? (marginOf(primary.entry.live, points, radius) ?? margin)
      : margin;
  const input: InkMarkInput = {
    at,
    blocks: captured.map(({ entry: { block, live }, runs }) => ({
      block: block.id,
      height: live.box.height,
      left: live.box.left,
      lines: live.lines,
      runs,
      text: live.text,
      top: live.box.top,
      voids: block.voids,
      width: live.box.width,
    })),
    brush,
    direction: primary.entry.direction,
    ...(resolvedMargin ? { margin: resolvedMargin } : {}),
    samples,
  };

  return {
    flashRects: anchorFlashRectsOf(input.blocks, resolvedMargin),
    input,
    isEnclosure,
  };
};

export const anchorSamplesToDocument = ({
  at,
  brush,
  origin,
  samples,
  view,
}: Readonly<{
  at: number;
  brush: InkBrush;
  origin: InkLayerOrigin;
  samples: readonly InkSample[];
  view: Editor;
}>): AnchoredCaptureResult | undefined => {
  if (samples.length === 0) return undefined;

  const points = samples.map(([x, y]): InkPoint2D => [x, y]);
  const radius = brush.size / 2;
  const bounds = boundsOfPoints(points);

  if (!Number.isFinite(bounds.minX)) return undefined;

  const voidTargets = inkVoidBlocks(view).map((block) => ({
    block,
    box: inkVoidBoxOf(block.element, origin),
  }));
  const hitVoid = voidTargets.find(
    (target) =>
      target.box !== undefined && footprintEnters(points, radius, target.box)
  );

  if (hitVoid?.box) {
    return buildAnchoredCapture({
      allowMargin: false,
      at,
      blocksAtOrigin: () => [],
      brush,
      enterBlock: () => undefined,
      entered: [],
      samples,
      voidBlock: {
        block: hitVoid.block,
        box: hitVoid.box,
        direction:
          getComputedStyle(hitVoid.block.element).direction === 'rtl'
            ? 'rtl'
            : 'ltr',
      },
    });
  }

  const textCandidates = inkTextBlocks(view).map((block) => ({
    block,
    box: inkBoxOf(block.element, origin),
  }));

  if (textCandidates.length === 0) return undefined;

  const enterBlock = (block: InkTextBlock): EnteredTextBlock | undefined => {
    const live = measureInkBlock(block.element, block.text, origin);

    return (
      live && {
        block,
        direction:
          getComputedStyle(block.element).direction === 'rtl' ? 'rtl' : 'ltr',
        live,
      }
    );
  };

  const entered: EnteredTextBlock[] = [];

  for (const candidate of textCandidates) {
    if (!footprintEnters(points, radius, candidate.box)) continue;

    const entry = enterBlock(candidate.block);

    if (entry) entered.push(entry);
  }

  if (entered.length > 0) {
    return buildAnchoredCapture({
      allowMargin: false,
      at,
      blocksAtOrigin: () => textCandidates,
      brush,
      enterBlock,
      entered,
      samples,
    });
  }

  // Off-block drop: only anchor as a margin note if vertically aligned with a block
  // and horizontally within `MARGIN_MAX_REACH` of its margin edge.
  const midY = (bounds.minY + bounds.maxY) / 2;
  const verticallyAligned = textCandidates
    .map((candidate) => ({
      candidate,
      verticalDist: Math.max(
        candidate.box.top - bounds.maxY,
        bounds.minY - (candidate.box.top + candidate.box.height),
        0
      ),
      midDist: Math.abs(candidate.box.top + candidate.box.height / 2 - midY),
    }))
    .filter(({ verticalDist }) => verticalDist <= 24)
    .sort((a, b) => a.verticalDist - b.verticalDist || a.midDist - b.midDist);
  const nearest = verticallyAligned[0]?.candidate;

  if (!nearest) return undefined;

  const entry = enterBlock(nearest.block);

  if (!entry) return undefined;

  const margin = marginOf(entry.live, points, radius);

  if (!margin || margin.reach > MARGIN_MAX_REACH) return undefined;

  return buildAnchoredCapture({
    allowMargin: true,
    at,
    blocksAtOrigin: () => textCandidates,
    brush,
    enterBlock,
    entered: [entry],
    samples,
  });
};
