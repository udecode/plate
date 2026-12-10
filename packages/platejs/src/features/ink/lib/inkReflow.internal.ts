import type {
  InkCopy,
  InkLine,
  InkMark,
  InkMarkBlock,
  InkSample,
} from './BaseInkPlugin';
import {
  INK_VOID,
  type InkMarginAnchor,
  type InkMatchedRun,
  lineOf,
} from './inkAnchor.internal';
import { projectTopologicalBox } from './inkFieldReflow.internal';
import {
  type InkBox,
  type InkLiveBlock,
  type InkLiveSegment,
  type InkReflowResult,
  avgLineHeightOf,
  boundsOfSamples,
  clamp,
  densifySamples,
  isBoxShapedStroke,
  isMonotoneAxis,
  isVerticalSpanStroke,
  lerpSample,
  measureLiveRunSegments,
  pathLengthOf,
  primaryRunAnchorDelta,
  savedRunsBoxOf,
  sqDistToBox,
  stretchVerticalSpan,
  unionBoxes,
} from './inkGeometry.internal';

export type { InkReflowResult };

const RTL_CHAR = /[\u0591-\u07FF\uFB1D-\uFDFD\uFE70-\uFEFC]/;
const LTR_CHAR =
  /[\p{Nd}A-Za-z\u00C0-\u02B8\u0370-\u058F\u0900-\u1FFF\u2C00-\uD7FF\uF900-\uFAFF]/u;

const isRtlText = (text: string, fallbackRtl: boolean) => {
  const hasRtl = RTL_CHAR.test(text);
  const hasLtr = LTR_CHAR.test(text);

  if (hasRtl && !hasLtr) return true;
  if (hasLtr && !hasRtl) return false;

  return fallbackRtl;
};

const isSavedRunsRtl = (
  copy: InkCopy,
  block: InkMarkBlock,
  blockIsRtl: boolean
): boolean => {
  const ordered = block.runs
    .filter((r) => r.end > r.start)
    .sort((a, b) => a.start - b.start);

  if (ordered.length >= 2) {
    const first = ordered[0];
    const last = ordered.at(-1);

    if (last) {
      const firstMid = first.left + first.width / 2;
      const lastMid = last.left + last.width / 2;

      if (Math.abs(lastMid - firstMid) > 1) {
        return lastMid < firstMid;
      }
    }
  }

  return isRtlText(
    ordered.map((r) => copy.text.slice(r.start, r.end)).join(''),
    blockIsRtl
  );
};

const buildSegmentLayout = (segs: readonly InkLiveSegment[]) => {
  const cumStarts: number[] = [];
  let totalLiveWidth = 0;

  for (const seg of segs) {
    cumStarts.push(totalLiveWidth);
    totalLiveWidth += seg.box.width;
  }

  const segmentOf = (dist: number) => {
    if (dist <= 0) return 0;
    for (let i = 0; i < segs.length; i += 1) {
      if (dist <= cumStarts[i] + segs[i].box.width) return i;
    }

    return segs.length - 1;
  };

  return { cumStarts, segmentOf, totalLiveWidth };
};

export type InkShapeFamily = 'box' | 'flow' | 'rigid' | 'span';

const savedRunLineSet = (copy: InkCopy, block: InkMarkBlock) => {
  const lines = new Set<number>();

  for (const run of block.runs) {
    lines.add(lineOf(copy.lines, run.start));
    if (run.end > run.start) lines.add(lineOf(copy.lines, run.end - 1));
  }

  return lines;
};

export const classifyInkMark = (
  mark: InkMark,
  copy: InkCopy,
  block: InkMarkBlock
): InkShapeFamily => {
  const { samples } = mark;

  if (samples.length < 2 || copy.lines.length === 0) return 'rigid';

  const firstSample = samples[0];
  const lastSample = samples.at(-1);

  if (!lastSample) return 'rigid';
  if (mark.margin) {
    return isVerticalSpanStroke(samples, avgLineHeightOf(copy.lines))
      ? 'span'
      : 'rigid';
  }

  const bounds = boundsOfSamples(samples);
  const pathLen = pathLengthOf(samples);

  if (
    mark.blocks.length !== 1 ||
    block.runs.length === 0 ||
    block.runs.every((run) => run.start === run.end)
  ) {
    return 'rigid';
  }

  const runLines = savedRunLineSet(copy, block);
  const runsBox = savedRunsBoxOf(copy, block);

  if (!runsBox) return 'rigid';

  if (runLines.size === 1) {
    const [lineIndex] = runLines;
    const lh = copy.lines[lineIndex].height;
    const maxFlowHeight = mark.brush.opacity < 1 ? 1.25 * lh : 0.95 * lh;
    const isFlatSingleWordUnderline =
      block.runs.length === 1 &&
      bounds.height <= 0.45 * lh &&
      bounds.width >= Math.max(8, 0.5 * lh);
    const minFlowWidth = isFlatSingleWordUnderline
      ? Math.max(8, 0.5 * lh)
      : block.runs.length >= 2
        ? 0.8 * lh
        : 1.2 * lh;

    const spanX = Math.abs(lastSample[0] - firstSample[0]);
    const spanY = Math.abs(lastSample[1] - firstSample[1]);

    if (
      lh > 0 &&
      bounds.height <= maxFlowHeight &&
      bounds.width >= minFlowWidth &&
      pathLen > 0 &&
      spanX >= 0.75 * pathLen &&
      spanY <= 0.25 * spanX &&
      isMonotoneAxis(samples, 0, 0.35 * lh)
    ) {
      return 'flow';
    }
  }

  const hasInlineVoid = block.runs.some(
    (run) =>
      run.end > run.start &&
      copy.text.slice(run.start, run.end).includes(INK_VOID)
  );

  if (
    isBoxShapedStroke(
      samples,
      {
        height: runsBox.height,
        left: block.left + runsBox.left,
        top: block.top + runsBox.top,
        width: runsBox.width,
      },
      { partialInlineVoid: hasInlineVoid }
    )
  ) {
    return 'box';
  }

  return 'rigid';
};

const isBelowBaseline = (
  samples: readonly InkSample[],
  blockTop: number,
  savedLine: InkLine
) => {
  const meanRelY =
    samples.reduce((sum, [, y]) => sum + (y - blockTop), 0) / samples.length;

  return meanRelY >= savedLine.top + 0.65 * savedLine.height;
};

const projectFlow = (
  mark: InkMark,
  copy: InkCopy,
  block: InkMarkBlock,
  now: InkLiveBlock,
  runs: readonly InkMatchedRun[]
): InkReflowResult | undefined => {
  const segs = measureLiveRunSegments(now, runs);
  const runsBox = savedRunsBoxOf(copy, block);

  if (!segs || !runsBox) return undefined;

  const savedLine = copy.lines[lineOf(copy.lines, block.runs[0].start)];
  const lh = savedLine.height;
  const blockDx = now.box.left - block.left;
  const blockDy = now.box.top - block.top;

  if (
    segs.length === 1 &&
    Math.abs(segs[0].box.width - runsBox.width) <= lh / 8 &&
    Math.abs(segs[0].line.height - lh) <= lh / 8
  ) {
    return {
      dx: blockDx + (segs[0].box.left - runsBox.left),
      dy: blockDy + (segs[0].line.top - savedLine.top),
    };
  }

  const { cumStarts, segmentOf, totalLiveWidth } = buildSegmentLayout(segs);

  if (totalLiveWidth <= 0 || runsBox.width <= 0) return undefined;

  const dense = densifySamples(mark.samples, Math.max(2, lh / 2));
  const blockIsRtl = mark.direction === 'rtl';
  const savedIsRtl = isSavedRunsRtl(copy, block, blockIsRtl);
  const anchorToBottom = isBelowBaseline(dense, block.top, savedLine);
  const savedBottom = savedLine.top + lh;
  const maxOverhang = 0.5 * lh;

  const mapY = (sampleY: number, seg: InkLiveSegment) => {
    const relY = sampleY - block.top;
    const liveY = anchorToBottom
      ? seg.line.top + seg.line.height + (relY - savedBottom)
      : seg.line.top + ((relY - savedLine.top) / lh) * seg.line.height;

    return liveY + block.top;
  };

  const mapPoint = (
    sample: InkSample,
    segIndex: number,
    dist: number
  ): InkSample => {
    const seg = segs[segIndex];
    const local = clamp(
      dist - cumStarts[segIndex],
      -maxOverhang,
      seg.box.width + maxOverhang
    );
    const x = savedIsRtl
      ? seg.box.left + seg.box.width - local + block.left
      : seg.box.left + local + block.left;

    return [x, mapY(sample[1], seg), sample[2], sample[3]];
  };

  const strokes: InkSample[][] = [];
  let currentStroke: InkSample[] = [];
  let prevSeg = -1;
  let prevDist = 0;
  let prevSample: InkSample | undefined;

  for (const sample of dense) {
    const u = savedIsRtl
      ? (runsBox.left + runsBox.width - (sample[0] - block.left)) /
        runsBox.width
      : (sample[0] - block.left - runsBox.left) / runsBox.width;
    const dist = u * totalLiveWidth;
    const segIndex = segmentOf(dist);

    if (prevSeg !== -1 && segIndex !== prevSeg && prevSample) {
      const forward = segIndex > prevSeg;
      const boundary = forward
        ? cumStarts[prevSeg] + segs[prevSeg].box.width
        : cumStarts[prevSeg];
      const span = dist - prevDist;
      const ratio =
        span === 0 ? 0.5 : clamp((boundary - prevDist) / span, 0, 1);
      const lerped = lerpSample(prevSample, sample, ratio);
      const edgeSample: InkSample = [
        sample[0],
        lerped[1],
        lerped[2],
        lerped[3],
      ];

      currentStroke.push(mapPoint(edgeSample, prevSeg, boundary));
      if (currentStroke.length >= 2) strokes.push(currentStroke);

      const stepDir = forward ? 1 : -1;

      for (let mid = prevSeg + stepDir; mid !== segIndex; mid += stepDir) {
        const startEdge = forward
          ? cumStarts[mid]
          : cumStarts[mid] + segs[mid].box.width;
        const endEdge = forward
          ? cumStarts[mid] + segs[mid].box.width
          : cumStarts[mid];

        strokes.push([
          mapPoint(edgeSample, mid, startEdge),
          mapPoint(edgeSample, mid, endEdge),
        ]);
      }

      const enterBoundary = forward
        ? cumStarts[segIndex]
        : cumStarts[segIndex] + segs[segIndex].box.width;

      currentStroke = [mapPoint(edgeSample, segIndex, enterBoundary)];
    }

    currentStroke.push(mapPoint(sample, segIndex, dist));
    prevSeg = segIndex;
    prevDist = dist;
    prevSample = sample;
  }

  if (currentStroke.length >= 2) strokes.push(currentStroke);
  if (strokes.length === 0) return undefined;

  return { dx: blockDx, dy: blockDy, strokes };
};

const projectRigidInline = (
  mark: InkMark,
  copy: InkCopy,
  block: InkMarkBlock,
  now: InkLiveBlock,
  runs: readonly InkMatchedRun[],
  family: InkShapeFamily
): InkReflowResult | undefined => {
  const nonEmptyRuns = runs.filter((run) => run.end > run.start);

  if (nonEmptyRuns.length === 0) return undefined;

  const pairs: Array<
    Readonly<{
      liveBox: InkBox;
      liveLine: InkLine;
      savedBox: InkBox;
      savedLine: InkLine;
    }>
  > = [];
  const liveLineTops = new Set<number>();

  for (const run of nonEmptyRuns) {
    const savedLine = copy.lines[lineOf(copy.lines, run.copyStart)];

    if (!savedLine) return undefined;

    const liveStartLine = now.line(run.start);
    const liveEndLine = now.line(run.end - 1);

    if (
      !liveStartLine ||
      !liveEndLine ||
      liveStartLine.end !== liveEndLine.end ||
      Math.abs(liveStartLine.top - liveEndLine.top) > 0.5
    ) {
      return undefined;
    }

    const liveRunBox = now.measure(run.start, run.end);

    if (!liveRunBox) return undefined;

    liveLineTops.add(Math.round(liveStartLine.top));
    pairs.push({
      liveBox: liveRunBox,
      liveLine: liveStartLine,
      savedBox: {
        height: savedLine.height,
        left: run.left,
        top: savedLine.top,
        width: run.width,
      },
      savedLine,
    });
  }

  const savedLineCount = savedRunLineSet(copy, block).size;

  if (liveLineTops.size !== savedLineCount) return undefined;

  const savedBox = unionBoxes(pairs.map((pair) => pair.savedBox));
  const liveBox = unionBoxes(pairs.map((pair) => pair.liveBox));

  if (!savedBox || !liveBox) return undefined;
  const savedLh =
    pairs.reduce((sum, pair) => sum + pair.savedLine.height, 0) / pairs.length;
  const liveLh =
    pairs.reduce((sum, pair) => sum + pair.liveLine.height, 0) / pairs.length;

  if (savedLh <= 0 || liveLh <= 0) return undefined;

  const blockDx = now.box.left - block.left;
  const blockDy = now.box.top - block.top;
  const translateTol = savedLh / 4;

  const fitsPureTranslate =
    Math.abs(liveBox.width - savedBox.width) <= translateTol &&
    Math.abs(liveBox.height - savedBox.height) <= translateTol &&
    pairs.every(({ liveBox: liveRun, savedBox: savedRun }) => {
      const savedRelLeft = savedRun.left - savedBox.left;
      const savedRelTop = savedRun.top - savedBox.top;
      const liveRelLeft = liveRun.left - liveBox.left;
      const liveRelTop = liveRun.top - liveBox.top;

      return (
        Math.abs(liveRelLeft - savedRelLeft) <= translateTol &&
        Math.abs(liveRelTop - savedRelTop) <= translateTol &&
        Math.abs(liveRun.width - savedRun.width) <= translateTol &&
        Math.abs(liveRun.height - savedRun.height) <= translateTol
      );
    });

  if (fitsPureTranslate) {
    return {
      dx: blockDx + (liveBox.left - savedBox.left),
      dy: blockDy + (liveBox.top - savedBox.top),
    };
  }

  if (
    family === 'rigid' &&
    savedLineCount === 1 &&
    pairs.length === 1 &&
    savedBox.width > 0 &&
    Math.abs(liveLh - savedLh) <= savedLh / 8
  ) {
    const widthRatio = liveBox.width / savedBox.width;

    if (widthRatio >= 0.5 && widthRatio <= 1.8) {
      return {
        dx:
          blockDx +
          (liveBox.left +
            liveBox.width / 2 -
            (savedBox.left + savedBox.width / 2)),
        dy: blockDy + (liveBox.top - savedBox.top),
      };
    }
  }

  if (
    mark.blocks.length !== 1 ||
    savedBox.width <= 0 ||
    savedBox.height <= 0 ||
    liveBox.width <= 0 ||
    liveBox.height <= 0
  ) {
    return undefined;
  }

  if (Math.abs(liveLh - savedLh) <= savedLh / 8) return undefined;

  const lineScale = liveLh / savedLh;

  if (lineScale < 0.25 || lineScale > 4) return undefined;

  const sx = liveBox.width / savedBox.width;
  const sy = liveBox.height / savedBox.height;

  if (
    sx < 0.25 ||
    sx > 4 ||
    sy < 0.25 ||
    sy > 4 ||
    Math.max(sx / sy, sy / sx) > 1.8 ||
    Math.abs(sx - lineScale) / lineScale > 0.6 ||
    Math.abs(sy - lineScale) / lineScale > 0.45
  ) {
    return undefined;
  }

  const zoomTol = Math.max(savedLh, liveLh) / 3;
  const fitsFontZoom = pairs.every(
    ({ liveBox: liveRun, savedBox: savedRun }) => {
      if (savedRun.width <= 0 || liveRun.width <= 0) return false;

      const runScaleX = liveRun.width / savedRun.width;

      if (
        Math.abs(runScaleX - sx) / sx > 0.25 ||
        Math.abs(runScaleX - lineScale) / lineScale > 0.6
      ) {
        return false;
      }

      const expectedRelLeft = (savedRun.left - savedBox.left) * sx;
      const expectedRelTop = (savedRun.top - savedBox.top) * sy;
      const expectedWidth = savedRun.width * sx;
      const expectedHeight = savedRun.height * sy;
      const liveRelLeft = liveRun.left - liveBox.left;
      const liveRelTop = liveRun.top - liveBox.top;

      return (
        Math.abs(liveRelLeft - expectedRelLeft) <= zoomTol &&
        Math.abs(liveRelTop - expectedRelTop) <= zoomTol &&
        Math.abs(liveRun.width - expectedWidth) <= zoomTol &&
        Math.abs(liveRun.height - expectedHeight) <= zoomTol
      );
    }
  );

  if (!fitsFontZoom) return undefined;

  const scaled: InkSample[] = mark.samples.map(([x, y, p, t]) => [
    liveBox.left + (x - block.left - savedBox.left) * sx + block.left,
    liveBox.top + (y - block.top - savedBox.top) * sy + block.top,
    p,
    t,
  ]);

  return { dx: blockDx, dy: blockDy, strokes: [scaled] };
};

export const reflowInlineMark = ({
  block,
  copy,
  mark,
  now,
  runs,
  words,
}: Readonly<{
  block: InkMarkBlock;
  copy: InkCopy;
  mark: InkMark;
  now: InkLiveBlock;
  runs: readonly InkMatchedRun[];
  words?: ReadonlyArray<readonly [start: number, end: number]>;
}>): InkReflowResult | undefined => {
  const family = classifyInkMark(mark, copy, block);

  if (family === 'flow') return projectFlow(mark, copy, block, now, runs);

  const rigid = projectRigidInline(mark, copy, block, now, runs, family);

  if (rigid) return rigid;

  if (words && mark.blocks.length === 1) {
    const segs = measureLiveRunSegments(now, runs);
    const savedBox = savedRunsBoxOf(copy, block);

    if (segs && savedBox) {
      return projectTopologicalBox({
        avgLh: avgLineHeightOf(copy.lines),
        block,
        copy,
        isPureBox: family === 'box',
        mark,
        now,
        runs,
        savedBox,
        segs,
        words,
      });
    }
  }

  return undefined;
};

export const reflowMarginMark = ({
  anchors,
  blocks,
  marginDx,
  mark,
}: Readonly<{
  anchors: readonly InkMarginAnchor[];
  blocks: ReadonlyArray<
    Readonly<{ block: InkMarkBlock; copy: InkCopy; now: InkLiveBlock }>
  >;
  marginDx: number;
  mark: InkMark;
}>): InkReflowResult => {
  const [{ block, copy, now }] = blocks;
  const [anchor] = anchors;
  const { samples } = mark;
  const tryVerticalSpan = (
    subset: ReadonlyArray<(typeof blocks)[number]>,
    subsetAnchors: readonly InkMarginAnchor[],
    singleBlock: boolean
  ): InkReflowResult | undefined => {
    const avgLh = avgLineHeightOf(subset.flatMap((b) => b.copy.lines));

    if (!isVerticalSpanStroke(samples, avgLh)) return undefined;

    const [{ block: firstBlock, now: firstNow }] = subset;
    const blockTop = singleBlock ? firstBlock.top : 0;
    const blockDy = singleBlock ? firstNow.box.top - firstBlock.top : 0;
    let savedTop = Number.POSITIVE_INFINITY;
    let savedBottom = Number.NEGATIVE_INFINITY;
    let liveTop = Number.POSITIVE_INFINITY;
    let liveBottom = Number.NEGATIVE_INFINITY;

    for (let i = 0; i < subset.length; i += 1) {
      const b = subset[i];
      const a = subsetAnchors[i];

      if (
        !a ||
        b.copy.lines.length === 0 ||
        a.liveStart === undefined ||
        a.liveEnd === undefined
      ) {
        continue;
      }
      const fromSaved = b.copy.lines[a.fromLine];
      const toSaved = b.copy.lines[a.toLine];
      const firstLive = b.now.line(a.liveStart);
      const lastLive = b.now.line(Math.max(a.liveStart, a.liveEnd - 1));

      if (!fromSaved || !toSaved || !firstLive || !lastLive) continue;
      const savedBase = singleBlock ? 0 : b.block.top;
      const liveBase = singleBlock ? 0 : b.now.box.top;

      savedTop = Math.min(savedTop, savedBase + fromSaved.top);
      savedBottom = Math.max(
        savedBottom,
        savedBase + toSaved.top + toSaved.height
      );
      liveTop = Math.min(liveTop, liveBase + firstLive.top);
      liveBottom = Math.max(
        liveBottom,
        liveBase + lastLive.top + lastLive.height
      );
    }

    if (Number.isFinite(savedTop) && Number.isFinite(liveTop)) {
      return stretchVerticalSpan(
        samples,
        savedTop,
        savedBottom,
        liveTop,
        liveBottom,
        avgLh || 1,
        marginDx,
        blockTop,
        blockDy
      );
    }

    return singleBlock ? { dx: marginDx, dy: blockDy } : undefined;
  };

  if (blocks.length > 1) {
    const multi = tryVerticalSpan(blocks, anchors, false);

    if (multi) return multi;
  }

  const single = tryVerticalSpan([blocks[0]], [anchor], true);

  if (single) return single;

  const blockDy = now.box.top - block.top;
  const anchorStart = anchor.liveAnchorStart ?? anchor.liveStart;
  const anchorEnd = anchor.liveAnchorEnd ?? anchor.liveEnd;

  if (anchorStart !== undefined && copy.lines.length > 0) {
    const useLineEnd =
      (mark.margin?.side === 'right') !== (mark.direction === 'rtl');
    const offset =
      useLineEnd && anchorEnd !== undefined && anchorEnd > anchorStart
        ? anchorEnd - 1
        : anchorStart;
    const liveLine = now.line(offset);
    const savedLine =
      copy.lines[anchor.anchorLine] ?? copy.lines[anchor.fromLine];

    if (liveLine && savedLine) {
      return {
        dx: marginDx,
        dy: blockDy + (liveLine.top - savedLine.top),
      };
    }
  }

  return { dx: marginDx, dy: blockDy };
};

export const reflowMixedTextVoidMark = ({
  blocks,
  mark,
}: Readonly<{
  blocks: ReadonlyArray<
    Readonly<{
      block: InkMarkBlock;
      copy: InkCopy;
      now: InkLiveBlock;
      runs: readonly InkMatchedRun[];
    }>
  >;
  mark: InkMark;
}>): InkReflowResult => {
  const mappers = blocks.map(({ block, copy, now, runs }) => {
    const savedBox = {
      height: Math.max(1, copy.height),
      left: block.left,
      top: block.top,
      width: Math.max(1, copy.width),
    };

    if (copy.lines.length === 0) {
      const sx = now.box.width / savedBox.width;
      const sy = now.box.height / savedBox.height;

      return {
        map: (x: number, y: number): readonly [number, number] => [
          now.box.left + (x - block.left) * sx,
          now.box.top + (y - block.top) * sy,
        ],
        savedBox,
      };
    }

    const { dx, dy } = primaryRunAnchorDelta(
      runs,
      copy,
      block,
      now,
      mark.direction,
      false
    ) ?? {
      dx: now.box.left - block.left,
      dy: now.box.top - block.top,
    };

    return {
      map: (x: number, y: number): readonly [number, number] => [
        x + dx,
        y + dy,
      ],
      savedBox,
    };
  });

  const mapped: InkSample[] = mark.samples.map(([x, y, p, t]) => {
    let sumX = 0;
    let sumY = 0;
    let sumW = 0;

    for (const { map, savedBox } of mappers) {
      const w = 1 / (sqDistToBox(x, y, savedBox) + 1);
      const [nx, ny] = map(x, y);

      sumX += w * nx;
      sumY += w * ny;
      sumW += w;
    }

    return [sumW > 0 ? sumX / sumW : x, sumW > 0 ? sumY / sumW : y, p, t];
  });

  return { dx: 0, dy: 0, strokes: [mapped] };
};
