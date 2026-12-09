import type {
  InkCopy,
  InkLine,
  InkMark,
  InkMarkBlock,
  InkSample,
} from './BaseInkPlugin';
import { type InkMatchedRun, lineOf } from './inkAnchor.internal';
import type { InkBox, InkLiveBlock } from './inkMatch.internal';

export type InkLiveSegment = Readonly<{
  box: InkBox;
  end: number;
  line: InkLine;
  start: number;
}>;

export type InkReflowResult = Readonly<{
  dx: number;
  dy: number;
  strokes?: ReadonlyArray<readonly InkSample[]>;
}>;

type Bounds = Readonly<{
  height: number;
  maxX: number;
  maxY: number;
  minX: number;
  minY: number;
  width: number;
}>;

export const buildSegmentLayout = (segs: readonly InkLiveSegment[]) => {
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

export const splitSamplesAcrossSegments = ({
  block,
  densifySamples,
  lh,
  mapAxis,
  samples,
  savedBox,
  segs,
}: Readonly<{
  block: InkMarkBlock;
  densifySamples: (
    samples: readonly InkSample[],
    maxStep: number
  ) => InkSample[];
  lh: number;
  mapAxis: (
    value: number,
    savedStart: number,
    savedSize: number,
    liveStart: number,
    liveSize: number
  ) => number;
  samples: readonly InkSample[];
  savedBox: InkBox;
  segs: readonly InkLiveSegment[];
}>): InkSample[][] | undefined => {
  const { cumStarts, segmentOf, totalLiveWidth } = buildSegmentLayout(segs);

  if (totalLiveWidth <= 0 || savedBox.width <= 0 || savedBox.height <= 0) {
    return undefined;
  }

  const dense = densifySamples(samples, Math.max(2, lh / 2));
  const savedRight = savedBox.left + savedBox.width;
  const lastSegIndex = segs.length - 1;

  const mapPoint = (
    sample: InkSample,
    segIndex: number,
    dist: number
  ): InkSample => {
    const seg = segs[segIndex];
    const relX = sample[0] - block.left;
    let localX: number;

    if (segIndex === 0 && dist < 0) {
      localX = relX - savedBox.left;
    } else if (segIndex === lastSegIndex && dist > totalLiveWidth) {
      localX = seg.box.width + (relX - savedRight);
    } else {
      localX = Math.min(seg.box.width, Math.max(0, dist - cumStarts[segIndex]));
    }

    return [
      seg.box.left + localX + block.left,
      mapAxis(
        sample[1] - block.top,
        savedBox.top,
        savedBox.height,
        seg.box.top,
        seg.box.height
      ) + block.top,
      sample[2],
      sample[3],
    ];
  };

  const strokes: InkSample[][] = [];
  let currentStroke: InkSample[] = [];
  let prevSeg = -1;
  let prevDist = 0;
  let prevSample: InkSample | undefined;

  for (const sample of dense) {
    const u = (sample[0] - block.left - savedBox.left) / savedBox.width;
    const dist = u * totalLiveWidth;
    const segIndex = segmentOf(dist);

    if (prevSeg !== -1 && segIndex !== prevSeg && prevSample) {
      const forward = segIndex > prevSeg;
      const boundary = forward
        ? cumStarts[prevSeg] + segs[prevSeg].box.width
        : cumStarts[prevSeg];
      const span = dist - prevDist;
      const ratio =
        span === 0
          ? 0.5
          : Math.min(1, Math.max(0, (boundary - prevDist) / span));
      const edgeSample: InkSample = [
        prevSample[0] + (sample[0] - prevSample[0]) * ratio,
        prevSample[1] + (sample[1] - prevSample[1]) * ratio,
        prevSample[2] + (sample[2] - prevSample[2]) * ratio,
        prevSample[3] + (sample[3] - prevSample[3]) * ratio,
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

  return strokes.length > 0 ? strokes : undefined;
};

export const detectMarginCalloutSide = ({
  avgLh,
  block,
  bounds,
  copy,
  mark,
  savedBox,
}: Readonly<{
  avgLh: number;
  block: InkMarkBlock;
  bounds: Bounds;
  copy: InkCopy;
  mark: InkMark;
  savedBox: InkBox;
}>): 'left' | 'right' | null => {
  if (mark.blocks.length !== 1 || copy.lines.length === 0) return null;

  const lh = avgLh || 1;
  const edgeThreshold = Math.max(10, 0.45 * lh);
  const runThreshold = Math.max(14, 0.65 * lh);
  const relMinX = bounds.minX - block.left;
  const relMaxX = bounds.maxX - block.left;
  const reachesRight =
    relMaxX > copy.width + edgeThreshold &&
    relMaxX - (savedBox.left + savedBox.width) >= runThreshold;
  const reachesLeft =
    relMinX < -edgeThreshold && savedBox.left - relMinX >= runThreshold;

  if (reachesRight === reachesLeft) return null;

  return reachesRight ? 'right' : 'left';
};

export const projectMarginCallout = ({
  avgLh,
  block,
  copy,
  densifySamples,
  mapAxis,
  mark,
  measureLiveRunSegments,
  now,
  runs,
  savedBox,
  savedLineCount,
  side,
  unionBoxes,
}: Readonly<{
  avgLh: number;
  block: InkMarkBlock;
  copy: InkCopy;
  densifySamples: (
    samples: readonly InkSample[],
    maxStep: number
  ) => InkSample[];
  mapAxis: (
    value: number,
    savedStart: number,
    savedSize: number,
    liveStart: number,
    liveSize: number
  ) => number;
  mark: InkMark;
  measureLiveRunSegments: (
    live: InkLiveBlock,
    runs: readonly InkMatchedRun[]
  ) => InkLiveSegment[] | undefined;
  now: InkLiveBlock;
  runs: readonly InkMatchedRun[];
  savedBox: InkBox;
  savedLineCount: number;
  side: 'left' | 'right';
  unionBoxes: (boxes: readonly InkBox[]) => InkBox;
}>): InkReflowResult | undefined => {
  const segs = measureLiveRunSegments(now, runs);

  if (!segs || savedBox.width <= 0 || savedBox.height <= 0) return undefined;

  const liveLineTops = new Set(segs.map((seg) => Math.round(seg.line.top)));

  if (liveLineTops.size > savedLineCount && savedLineCount !== 1) {
    return undefined;
  }

  const lh = avgLh || 1;
  const blockDx = now.box.left - block.left;
  const blockDy = now.box.top - block.top;
  const isRight = side === 'right';

  let anchorSegIndex = isRight ? segs.length - 1 : 0;

  for (let i = 0; i < segs.length; i += 1) {
    const seg = segs[i];
    const best = segs[anchorSegIndex];

    if (
      isRight
        ? seg.box.left + seg.box.width > best.box.left + best.box.width
        : seg.box.left < best.box.left
    ) {
      anchorSegIndex = i;
    }
  }

  const anchorSeg = segs[anchorSegIndex];
  const savedAnchorLine = copy.lines[lineOf(copy.lines, block.runs[0].start)];

  if (!savedAnchorLine) return undefined;

  const marginYShift = anchorSeg.line.top - savedAnchorLine.top;
  const savedTextEdge = isRight
    ? savedBox.left + savedBox.width
    : savedBox.left;
  const liveTextEdge = isRight
    ? anchorSeg.box.left + anchorSeg.box.width
    : anchorSeg.box.left;
  const savedMarginEdge = isRight ? copy.width : 0;
  const liveMarginEdge = isRight ? now.box.width : 0;

  const mapMarginZoneSample = (
    [x, y, p, t]: InkSample,
    atTextBoundary = false
  ): InkSample => {
    const relX = x - block.left;
    const relY = y - block.top;
    let liveRelX: number;

    if (atTextBoundary) {
      liveRelX = liveTextEdge;
    } else if (isRight) {
      if (relX >= savedMarginEdge) {
        liveRelX = liveMarginEdge + (relX - savedMarginEdge);
      } else {
        const savedSpan = savedMarginEdge - savedTextEdge;
        const liveSpan = Math.max(0, liveMarginEdge - liveTextEdge);
        const ratio = savedSpan > 0 ? (relX - savedTextEdge) / savedSpan : 1;

        liveRelX = liveTextEdge + ratio * liveSpan;
      }
    } else if (relX <= savedMarginEdge) {
      liveRelX = liveMarginEdge + (relX - savedMarginEdge);
    } else {
      const savedSpan = savedTextEdge - savedMarginEdge;
      const liveSpan = Math.max(0, liveTextEdge - liveMarginEdge);
      const ratio = savedSpan > 0 ? (savedTextEdge - relX) / savedSpan : 1;

      liveRelX = liveTextEdge - ratio * liveSpan;
    }

    return [liveRelX + block.left, relY + marginYShift + block.top, p, t];
  };

  const dense = densifySamples(mark.samples, Math.max(2, lh / 2));
  const inMarginZone = (sample: InkSample) => {
    const relX = sample[0] - block.left;

    return isRight ? relX > savedTextEdge : relX < savedTextEdge;
  };

  const rawChunks: Array<{ margin: boolean; samples: InkSample[] }> = [];

  for (const sample of dense) {
    const margin = inMarginZone(sample);
    const prevChunk = rawChunks.at(-1);

    if (!prevChunk) {
      rawChunks.push({ margin, samples: [sample] });
      continue;
    }
    if (prevChunk.margin === margin) {
      prevChunk.samples.push(sample);
      continue;
    }

    const prevSample = prevChunk.samples.at(-1);

    if (!prevSample) {
      rawChunks.push({ margin, samples: [sample] });
      continue;
    }

    const boundaryAbsX = savedTextEdge + block.left;
    const spanX = sample[0] - prevSample[0];
    const ratio =
      spanX === 0
        ? 0.5
        : Math.min(1, Math.max(0, (boundaryAbsX - prevSample[0]) / spanX));
    const edgeSample: InkSample = [
      boundaryAbsX,
      prevSample[1] + (sample[1] - prevSample[1]) * ratio,
      prevSample[2] + (sample[2] - prevSample[2]) * ratio,
      prevSample[3] + (sample[3] - prevSample[3]) * ratio,
    ];

    prevChunk.samples.push(edgeSample);
    rawChunks.push({ margin, samples: [edgeSample, sample] });
  }

  // Keep small loop overhangs past savedTextEdge (like the right cap of an oval)
  // in the text chunk so wrapping doesn't detach the cap into the margin line.
  const maxLoopOverhang = Math.max(12, 0.65 * lh);
  const maxMarginCap = Math.max(8, 0.35 * lh);
  const chunks: Array<{ margin: boolean; samples: InkSample[] }> = [];

  for (const chunk of rawChunks) {
    const isLoopOverhang =
      chunk.margin &&
      chunk.samples.every((sample) => {
        const relX = sample[0] - block.left;
        const pastText = isRight ? relX - savedTextEdge : savedTextEdge - relX;
        const pastMargin = isRight
          ? relX - savedMarginEdge
          : savedMarginEdge - relX;

        return pastText <= maxLoopOverhang && pastMargin <= maxMarginCap;
      });
    const margin = isLoopOverhang ? false : chunk.margin;
    const prev = chunks.at(-1);

    if (prev && prev.margin === margin) {
      prev.samples.push(...chunk.samples.slice(1));
    } else {
      chunks.push({ margin, samples: [...chunk.samples] });
    }
  }

  const liveBox = unionBoxes(segs.map((seg) => seg.box));
  const mapSingleLineText = (samples: readonly InkSample[]): InkSample[] =>
    samples.map(([x, y, p, t]) => [
      mapAxis(
        x - block.left,
        savedBox.left,
        savedBox.width,
        liveBox.left,
        liveBox.width
      ) + block.left,
      mapAxis(
        y - block.top,
        savedBox.top,
        savedBox.height,
        liveBox.top,
        liveBox.height
      ) + block.top,
      p,
      t,
    ]);

  const strokes: InkSample[][] = [];

  for (const [chunkIndex, chunk] of chunks.entries()) {
    if (chunk.samples.length < 2) continue;

    if (chunk.margin) {
      const startsAtText = chunkIndex > 0 && !chunks[chunkIndex - 1].margin;
      const endsAtText =
        chunkIndex < chunks.length - 1 && !chunks[chunkIndex + 1].margin;
      const lastIndex = chunk.samples.length - 1;

      strokes.push(
        chunk.samples.map((sample, index) =>
          mapMarginZoneSample(
            sample,
            (startsAtText && index === 0) || (endsAtText && index === lastIndex)
          )
        )
      );
    } else if (liveLineTops.size > 1) {
      const split = splitSamplesAcrossSegments({
        block,
        densifySamples,
        lh,
        mapAxis,
        samples: chunk.samples,
        savedBox,
        segs,
      });

      if (split) strokes.push(...split);
    } else {
      strokes.push(mapSingleLineText(chunk.samples));
    }
  }

  return strokes.length > 0 ? { dx: blockDx, dy: blockDy, strokes } : undefined;
};
