import { getEditableElement, getEditorRootElement } from '../../../core';
import type {
  InkBox,
  InkBrush,
  InkMarkInput,
  InkRun,
  InkSample,
} from '../../../features/ink';
import {
  avgLineHeightOf,
  boundsOfSamples,
  isMonotoneAxis,
  pathLengthOf,
  pointInPolygon2D,
  segmentsCross2D,
  signedPolygonArea,
} from '../../../features/ink/lib/inkGeometry.internal';
import {
  footprintEnters,
  gapAround,
  inkTouchedWords,
  inkWords,
  lineStart,
} from '../../../features/ink/lib/inkMatch.internal';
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
import {
  clipCandidateBox,
  type InkElementBoxes,
} from './inkScrollClip.internal';
import type { Editor } from './vnextCompat.internal';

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

type MeasuredTextCandidate = Readonly<{
  block: InkTextBlock;
  box: ReturnType<typeof inkBoxOf>;
}>;

type AnchoredCaptureResult = Readonly<{
  flashRects: readonly InkBox[];
  input: InkMarkInput;
  isEnclosure: boolean;
}>;

const UNDERLINE_MAX_HEIGHT = 16;
const UNDERLINE_MAX_UPWARD_REACH = 22;
const MAX_LOOP_VERTICES = 48;
const MARGIN_MAX_REACH = 160;

export const pointInBox = (
  [x, y]: InkPoint2D,
  box: ReturnType<typeof inkBoxOf>
) =>
  x >= box.left &&
  x <= box.left + box.width &&
  y >= box.top &&
  y <= box.top + box.height;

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

const loopPolygonOf = (
  points: readonly InkPoint2D[],
  avgLh: number,
  requireClosedPerimeter = false
): readonly InkPoint2D[] | undefined => {
  if (points.length < 4 || avgLh <= 0) return undefined;

  const verts = thinPoints(points);
  const bounds = boundsOfSamples(verts);
  const diag = Math.hypot(bounds.width, bounds.height);
  const first = verts[0];
  const last = verts.at(-1);

  if (!first || !last) return undefined;

  const wholeLen = requireClosedPerimeter ? pathLengthOf(verts) : 0;

  if (
    diag > 0 &&
    bounds.height >= 0.45 * avgLh &&
    bounds.width >= 0.5 * avgLh &&
    Math.hypot(last[0] - first[0], last[1] - first[1]) <=
      (requireClosedPerimeter ? 0.45 : 0.55) * diag &&
    (!requireClosedPerimeter || wholeLen >= 1.95 * diag) &&
    Math.abs(signedPolygonArea(verts)) >= 0.2 * bounds.width * bounds.height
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
      const subBounds = boundsOfSamples(sub);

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
        segmentsCross2D(verts[i], verts[i + 1], verts[j - 1], verts[j]);

      if (!closes) continue;

      const area = Math.abs(signedPolygonArea(sub));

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
  const { maxY, minY } = boundsOfSamples(poly);
  const runs: InkRun[] = [];
  const words = inkWords(live.text);

  for (const [index, line] of live.lines.entries()) {
    const lineTop = live.box.top + line.top;

    if (lineTop > maxY || lineTop + line.height < minY) continue;

    const startOfLine = lineStart(live.lines, index);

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

      if (pointInPolygon2D(center[0], center[1], poly)) {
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
  const targetStart = lineStart(live.lines, lineIndex);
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
  } = boundsOfSamples(points);
  const avgLh = avgLineHeightOf(live.lines);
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
  const start = lineStart(live.lines, index);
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
  radius: number,
  direction: InkMarkInput['direction']
): Readonly<{ isEnclosure: boolean; runs: InkRun[] }> => {
  const avgLh = avgLineHeightOf(live.lines);
  const loopPoly = loopPolygonOf(points, avgLh);

  if (loopPoly) {
    const enclosed = enclosedWordRuns(live, loopPoly);

    if (enclosed.length > 0) return { isEnclosure: true, runs: enclosed };
  }

  const runs = (inkTouchedWords(live, points, radius) ?? []).flatMap(
    ([start, end]) =>
      live.lines.flatMap((line, index) => {
        const from = Math.max(start, lineStart(live.lines, index));
        const to = Math.min(end, line.end);
        const box = from < to ? live.measure(from, to) : undefined;

        return box
          ? [{ end: to, left: box.left, start: from, width: box.width }]
          : [];
      })
  );

  if (runs.length > 0) {
    if (avgLh > 0) {
      const bounds = boundsOfSamples(points);
      const maxHeight = Math.max(UNDERLINE_MAX_HEIGHT, 0.75 * avgLh);

      if (
        bounds.height < maxHeight &&
        bounds.width > bounds.height * 2 &&
        isMonotoneAxis(points, 0, 0.35 * avgLh)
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
  let offset = lineStart(live.lines, index);

  for (const { offset: after, word } of placesOnLine(live, index)) {
    if (
      word &&
      (direction === 'rtl'
        ? word.left + word.width / 2 > middle
        : word.left + word.width / 2 < middle)
    ) {
      offset = after;
    }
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
  const { maxX, minX } = boundsOfSamples(points);
  const left = minX - radius;
  const right = maxX + radius;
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
  voidBlocks,
}: Readonly<{
  allowMargin: boolean;
  at: number;
  blocksAtOrigin: () => readonly MeasuredTextCandidate[];
  brush: InkBrush;
  enterBlock: (block: InkTextBlock) => EnteredTextBlock | undefined;
  entered: readonly EnteredTextBlock[];
  samples: readonly InkSample[];
  voidBlock?: EnteredVoidBlock;
  voidBlocks?: readonly EnteredVoidBlock[];
}>): AnchoredCaptureResult | undefined => {
  if (voidBlock && entered.length === 0) {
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
          ...(block.voids !== undefined ? { voids: block.voids } : {}),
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
    const bounds = boundsOfSamples(points);
    const spanned: EnteredTextBlock[] = [];

    if (Number.isFinite(bounds.minY)) {
      const candidates = blocksAtOrigin()
        .filter(
          ({ box }) =>
            box.top <= bounds.maxY + radius &&
            box.top + box.height >= bounds.minY - radius &&
            box.left < first.live.box.left + first.live.box.width &&
            box.left + box.width > first.live.box.left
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

    const marginEntries = spanned.includes(first) ? spanned : entered;

    captured = marginEntries.map((entry) => ({ entry, runs: [] }));
  } else if (entered.length > 1) {
    const enclosedEntries = entered.map((entry) => {
      const poly = loopPolygonOf(
        points,
        avgLineHeightOf(entry.live.lines),
        true
      );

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
        runs: runsOf(entry.live, points, radius, entry.direction).runs,
      }));
      const withWords = raw.filter(({ runs }) =>
        runs.some((run) => run.end > run.start)
      );

      captured = withWords.length > 0 ? withWords : raw;
    }
  } else {
    const { isEnclosure: enclosed, runs } = runsOf(
      first.live,
      points,
      radius,
      first.direction
    );

    isEnclosure = enclosed;
    captured = [{ entry: first, runs }];
  }

  const [primary] = captured;

  if (!primary) return undefined;

  const resolvedMargin =
    margin && primary.entry !== first
      ? (marginOf(primary.entry.live, points, radius) ?? margin)
      : margin;
  const extraVoids = (voidBlocks ?? []).map(({ block, box }) => ({
    block: block.id,
    height: box.height,
    left: box.left,
    lines: [] as const,
    runs: [] as const,
    text: '',
    top: box.top,
    ...(block.voids !== undefined ? { voids: block.voids } : {}),
    width: box.width,
  }));
  const input: InkMarkInput = {
    at,
    blocks: [
      ...captured.map(({ entry: { block, live }, runs }) => ({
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
      ...extraVoids,
    ],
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

const overlapArea = (a: InkBox, b: InkBox) => {
  const w =
    Math.min(a.left + a.width, b.left + b.width) - Math.max(a.left, b.left);
  const h =
    Math.min(a.top + a.height, b.top + b.height) - Math.max(a.top, b.top);

  return w > 0 && h > 0 ? w * h : 0;
};

const directionOf = (element: HTMLElement): InkMarkInput['direction'] =>
  getComputedStyle(element).direction === 'rtl' ? 'rtl' : 'ltr';

export const createDocumentAnchorResolver = (
  view: Editor,
  origin: InkLayerOrigin
) => {
  const mounted =
    getEditableElement(view) ?? getEditorRootElement(view) ?? null;
  const editable = mounted instanceof HTMLElement ? mounted : null;
  const clipCache = new Map<Element, InkElementBoxes>();
  const voidTargets = inkVoidBlocks(view).flatMap((block) => {
    const rawBox = inkVoidBoxOf(block.element, origin);
    const hitBox =
      rawBox &&
      clipCandidateBox(block.element, rawBox, origin, editable, clipCache);

    return rawBox && hitBox ? [{ block, box: rawBox, hitBox }] : [];
  });
  const textCandidates: MeasuredTextCandidate[] = inkTextBlocks(view).flatMap(
    (block) => {
      const box = clipCandidateBox(
        block.element,
        inkBoxOf(block.element, origin),
        origin,
        editable,
        clipCache
      );

      return box ? [{ block, box }] : [];
    }
  );
  const enteredCache = new Map<string, EnteredTextBlock | undefined>();

  const enterBlock = (block: InkTextBlock): EnteredTextBlock | undefined => {
    if (enteredCache.has(block.id)) return enteredCache.get(block.id);

    const live = measureInkBlock(block.element, block.text, origin);
    const entry =
      live &&
      ({
        block,
        direction: directionOf(block.element),
        live,
      } satisfies EnteredTextBlock);

    enteredCache.set(block.id, entry);

    return entry;
  };

  const anchor = ({
    at,
    brush,
    samples,
  }: Readonly<{
    at: number;
    brush: InkBrush;
    samples: readonly InkSample[];
  }>): AnchoredCaptureResult | undefined => {
    if (samples.length === 0) return undefined;

    const points = samples.map(([x, y]): InkPoint2D => [x, y]);
    const radius = brush.size / 2;
    const bounds = boundsOfSamples(points);

    if (!Number.isFinite(bounds.minX)) return undefined;

    const captureText = (
      entries: readonly EnteredTextBlock[],
      allowMargin: boolean,
      extraVoidBlocks?: readonly EnteredVoidBlock[]
    ) =>
      buildAnchoredCapture({
        allowMargin,
        at,
        blocksAtOrigin: () => textCandidates,
        brush,
        enterBlock,
        entered: entries,
        samples,
        voidBlocks: extraVoidBlocks,
      });

    const strokeBox: InkBox = {
      height: Math.max(1, bounds.maxY - bounds.minY),
      left: bounds.minX,
      top: bounds.minY,
      width: Math.max(1, bounds.maxX - bounds.minX),
    };

    const hitVoids = voidTargets
      .filter((target) => footprintEnters(points, radius, target.hitBox))
      .map((target) => ({
        area: overlapArea(strokeBox, target.hitBox),
        pointsInside: points.filter((pt) => pointInBox(pt, target.hitBox))
          .length,
        target,
      }))
      .sort((a, b) => b.pointsInside - a.pointsInside || b.area - a.area);
    const [bestVoid] = hitVoids;

    const entered: EnteredTextBlock[] = [];

    for (const candidate of textCandidates) {
      if (!footprintEnters(points, radius, candidate.box)) continue;
      const entry = enterBlock(candidate.block);

      if (entry) entered.push(entry);
    }

    if (bestVoid) {
      const textEntriesWithPoints = entered.filter((entry) =>
        points.some((pt) => pointInBox(pt, entry.live.box))
      );
      const voidsWithPoints = hitVoids.filter((item) => item.pointsInside > 0);

      if (textEntriesWithPoints.length > 0 && voidsWithPoints.length > 0) {
        return captureText(
          textEntriesWithPoints,
          false,
          voidsWithPoints.map(({ target }) => ({
            block: target.block,
            box: target.box,
            direction: directionOf(target.block.element),
          }))
        );
      }

      const textPoints =
        entered.length > 0
          ? points.filter((pt) =>
              entered.some((entry) => pointInBox(pt, entry.live.box))
            ).length
          : 0;
      const textArea = entered.reduce(
        (sum, entry) => sum + overlapArea(strokeBox, entry.live.box),
        0
      );

      if (
        entered.length === 0 ||
        bestVoid.pointsInside > textPoints ||
        (bestVoid.pointsInside === textPoints && bestVoid.area > textArea)
      ) {
        return buildAnchoredCapture({
          allowMargin: false,
          at,
          blocksAtOrigin: () => [],
          brush,
          enterBlock: () => undefined,
          entered: [],
          samples,
          voidBlock: {
            block: bestVoid.target.block,
            box: bestVoid.target.box,
            direction: directionOf(bestVoid.target.block.element),
          },
        });
      }
    }

    if (textCandidates.length === 0) return undefined;
    if (entered.length > 0) return captureText(entered, false);

    const midX = (bounds.minX + bounds.maxX) / 2;
    const midY = (bounds.minY + bounds.maxY) / 2;

    // Off-block underline directly below a block's last line (within UNDERLINE_MAX_UPWARD_REACH)
    const belowCandidates = textCandidates
      .filter(({ box }) => {
        const belowGap = bounds.minY - (box.top + box.height);

        return (
          belowGap >= 0 &&
          belowGap <= UNDERLINE_MAX_UPWARD_REACH &&
          bounds.maxX + radius >= box.left &&
          bounds.minX - radius <= box.left + box.width
        );
      })
      .sort(
        (a, b) =>
          bounds.minY -
            (a.box.top + a.box.height) -
            (bounds.minY - (b.box.top + b.box.height)) ||
          Math.abs(a.box.left + a.box.width / 2 - midX) -
            Math.abs(b.box.left + b.box.width / 2 - midX)
      );

    for (const candidate of belowCandidates) {
      const entry = enterBlock(candidate.block);
      const resolved = entry && captureText([entry], false);

      if (resolved?.input.blocks.some((block) => block.runs.length > 0)) {
        return resolved;
      }
    }

    // Off-block margin note: vertically aligned within 24px, tie-broken horizontally
    // across columns, and near-edge gap within MARGIN_MAX_REACH.
    const marginCandidates = textCandidates
      .map((candidate) => {
        const { box } = candidate;

        return {
          candidate,
          horizDist: Math.max(
            box.left - bounds.maxX,
            bounds.minX - (box.left + box.width),
            0
          ),
          midDist: Math.abs(box.top + box.height / 2 - midY),
          midXDist: Math.abs(box.left + box.width / 2 - midX),
          verticalDist: Math.max(
            box.top - bounds.maxY,
            bounds.minY - (box.top + box.height),
            0
          ),
        };
      })
      .filter(({ verticalDist }) => verticalDist <= 24)
      .sort(
        (a, b) =>
          a.verticalDist - b.verticalDist ||
          a.horizDist - b.horizDist ||
          a.midDist - b.midDist ||
          a.midXDist - b.midXDist
      );

    for (const { candidate } of marginCandidates) {
      const entry = enterBlock(candidate.block);
      const margin = entry && marginOf(entry.live, points, radius);

      if (!entry || !margin) continue;

      const nearEdgeGap =
        margin.side === 'left'
          ? Math.max(0, entry.live.box.left - (bounds.maxX + radius))
          : Math.max(
              0,
              bounds.minX -
                radius -
                (entry.live.box.left + entry.live.box.width)
            );

      if (nearEdgeGap <= MARGIN_MAX_REACH) return captureText([entry], true);
    }

    return undefined;
  };

  return { anchor };
};
