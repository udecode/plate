import type { InkCopy, InkMark } from 'platejs/labs/ink';

type ReadCopy = (id: string) => InkCopy | undefined;
type StrokeShape = 'horizontal' | 'loop' | 'scribble' | 'vertical';

export type Stroke = ReturnType<typeof readStroke>;

/** Counts direction changes along one axis, ignoring jitter shorter than `slack`. */
const countTurns = (positions: readonly number[], slack: number) => {
  let direction = 0;
  let run = 0;
  let turns = 0;
  for (const [i, position] of positions.entries()) {
    const delta = i === 0 ? 0 : position - positions[i - 1];
    if (direction !== 0 && Math.sign(delta) === direction) {
      run = 0;
      continue;
    }
    run += delta;
    if (Math.abs(run) < slack) continue;
    if (direction !== 0) turns += 1;
    direction = Math.sign(run);
    run = 0;
  }
  return turns;
};

export const readStroke = (mark: InkMark, readCopy: ReadCopy) => {
  const { samples } = mark;
  const xs = samples.map(([x]) => x);
  const ys = samples.map(([, y]) => y);
  const [minX, maxX] = [Math.min(...xs), Math.max(...xs)];
  const [minY, maxY] = [Math.min(...ys), Math.max(...ys)];
  const [w, h] = [maxX - minX, maxY - minY];

  let length = 0;
  let doubleArea = 0;
  for (const [i, x] of xs.entries()) {
    const previous = i === 0 ? xs.length - 1 : i - 1;
    doubleArea += xs[previous] * ys[i] - x * ys[previous];
    if (i > 0) length += Math.hypot(x - xs[previous], ys[i] - ys[previous]);
  }
  const [first, last] = [samples[0], samples.at(-1) ?? samples[0]];
  const span = Math.hypot(last[0] - first[0], last[1] - first[1]);
  const turnsX = countTurns(xs, 14);
  const turnsY = countTurns(ys, 10);

  let shape: StrokeShape | null = null;
  if (
    w >= 40 &&
    h >= 22 &&
    turnsX <= 2 &&
    turnsY >= 1 &&
    turnsY <= 2 &&
    span <= Math.max(w, h) * 0.55 &&
    length >= (w + h) * 1.6 &&
    Math.abs(doubleArea) / 2 >= w * h * 0.42
  ) {
    shape = 'loop';
  } else if (turnsX >= 2 && w >= 42) shape = 'scribble';
  else if (w >= 16 && w >= h * 1.55) shape = 'horizontal';
  else if (h >= 18 && h >= w * 1.1) shape = 'vertical';

  return {
    blockId: mark.blocks.map(({ copy }) => readCopy(copy)?.block).find(Boolean),
    h,
    isSlice: shape === 'vertical' && span >= length * 0.72,
    mark,
    maxX,
    maxY,
    minX,
    minY,
    shape,
    w,
  };
};

export const strokesNear = (a: Stroke, b: Stroke, pad: number) =>
  a.minX - pad <= b.maxX &&
  b.minX - pad <= a.maxX &&
  a.minY - pad <= b.maxY &&
  b.minY - pad <= a.maxY;

const clamp01 = (value: number) => Math.max(0, Math.min(1, value));

const nearestBy = <T>(items: readonly T[], distance: (item: T) => number) =>
  [...items].sort((a, b) => distance(a) - distance(b)).at(0);

const matchSpans = (text: string, pattern: RegExp) =>
  [...text.matchAll(pattern)].map((match) => ({
    end: match.index + match[0].length,
    start: match.index,
    text: match[0],
  }));

const WORD_PATTERN = /\p{L}[\p{L}\p{N}'-]*/gu;

const lineOfOffset = (lines: InkCopy['lines'], offset: number) => {
  const index = lines.findIndex((line) => offset < line.end);
  return index === -1 ? lines.length - 1 : index;
};

/** The word a strike covers, or the closest one when it lands between words. */
export const strikeWord = (
  { mark, maxX, maxY, minX, minY }: Stroke,
  readCopy: ReadCopy
) => {
  const radius = mark.brush.size / 2;
  const strokeMidX = (minX + maxX) / 2;
  const strokeMidY = (minY + maxY) / 2;
  const strokeWidth = Math.max(1, maxX - minX);
  let best:
    | {
        blockId: string;
        centerDist: number;
        charOverlap: number;
        distX: number;
        end: number;
        iou: number;
        lineDist: number;
        start: number;
        text: string;
      }
    | undefined;

  const prefer = (candidate: NonNullable<typeof best>) => {
    if (!best) {
      best = candidate;
      return;
    }
    const lineGap = candidate.lineDist - best.lineDist;
    if (Math.abs(lineGap) > 8) {
      if (lineGap < 0) best = candidate;
      return;
    }
    if (
      candidate.iou !== best.iou
        ? candidate.iou > best.iou
        : candidate.distX !== best.distX
          ? candidate.distX < best.distX
          : candidate.lineDist !== best.lineDist
            ? candidate.lineDist < best.lineDist
            : candidate.centerDist !== best.centerDist
              ? candidate.centerDist < best.centerDist
              : candidate.charOverlap > best.charOverlap
    ) {
      best = candidate;
    }
  };

  for (const { copy: copyId, left, runs, top } of mark.blocks) {
    const copy = readCopy(copyId);
    if (!copy) continue;
    const words = matchSpans(copy.text, WORD_PATTERN);
    if (words.length === 0) continue;

    const relMinX = minX - left;
    const relMaxX = maxX - left;
    const relMidX = strokeMidX - left;
    const relMidY = strokeMidY - top;

    const directLineIndex = copy.lines.findIndex(
      (line) => relMidY >= line.top && relMidY <= line.top + line.height
    );

    if (runs.length > 0) {
      const multiLine =
        new Set(runs.map((run) => lineOfOffset(copy.lines, run.start))).size >
        1;
      const bandXForLine = (lineIndex: number): readonly [number, number] => {
        const line = copy.lines[lineIndex];
        if (!multiLine || !line) return [relMinX, relMaxX];
        let lo = Number.POSITIVE_INFINITY;
        let hi = Number.NEGATIVE_INFINITY;
        for (const [sx, sy] of mark.samples) {
          const ly = sy - top;
          if (
            ly >= line.top - radius &&
            ly <= line.top + line.height + radius
          ) {
            const lx = sx - left;
            if (lx < lo) lo = lx;
            if (lx > hi) hi = lx;
          }
        }
        return Number.isFinite(lo) ? [lo, hi] : [relMinX, relMaxX];
      };

      let matchedRun = false;
      let matchedDirectLine = directLineIndex === -1;
      for (const span of words) {
        let wordWidth = 0;
        let pxOverlap = 0;
        let charOverlap = 0;
        let distX = Number.POSITIVE_INFINITY;
        let centerDist = Number.POSITIVE_INFINITY;
        let lineDist = Number.POSITIVE_INFINITY;
        let touchesDirectLine = false;

        for (const run of runs) {
          if (run.end <= run.start) continue;
          const ovStart = Math.max(span.start, run.start);
          const ovEnd = Math.min(span.end, run.end);
          if (ovEnd <= ovStart) continue;

          const runChars = run.end - run.start;
          const segLeft =
            run.left + ((ovStart - run.start) / runChars) * run.width;
          const segRight =
            run.left + ((ovEnd - run.start) / runChars) * run.width;
          const lineIndex = lineOfOffset(copy.lines, run.start);
          if (lineIndex === directLineIndex) touchesDirectLine = true;
          const [bandMinX, bandMaxX] = bandXForLine(lineIndex);
          const line = copy.lines[lineIndex];

          wordWidth += Math.max(0, segRight - segLeft);
          pxOverlap += Math.max(
            0,
            Math.min(bandMaxX, segRight) - Math.max(bandMinX, segLeft)
          );
          charOverlap += ovEnd - ovStart;
          distX = Math.min(
            distX,
            Math.max(segLeft - relMidX, relMidX - segRight, 0)
          );
          centerDist = Math.min(
            centerDist,
            Math.abs((segLeft + segRight) / 2 - relMidX)
          );
          if (line) {
            lineDist = Math.min(
              lineDist,
              Math.abs(line.top + line.height / 2 - relMidY)
            );
          }
        }

        if (charOverlap === 0) continue;
        matchedRun = true;
        if (touchesDirectLine) matchedDirectLine = true;
        prefer({
          blockId: copy.block,
          centerDist,
          charOverlap,
          distX,
          end: span.end,
          iou: pxOverlap / Math.max(1, wordWidth + strokeWidth - pxOverlap),
          lineDist: Number.isFinite(lineDist) ? lineDist : 0,
          start: span.start,
          text: span.text,
        });
      }
      if (matchedRun && matchedDirectLine) continue;
    }

    const fallbackLineIndex =
      directLineIndex !== -1
        ? directLineIndex
        : copy.lines.length > 0
          ? copy.lines.reduce(
              (bestIdx, line, idx) =>
                Math.abs(line.top + line.height / 2 - relMidY) <
                Math.abs(
                  copy.lines[bestIdx].top +
                    copy.lines[bestIdx].height / 2 -
                    relMidY
                )
                  ? idx
                  : bestIdx,
              0
            )
          : -1;
    const fallbackLine =
      fallbackLineIndex >= 0 ? copy.lines[fallbackLineIndex] : undefined;
    const fallbackLineStart =
      fallbackLineIndex > 0 ? copy.lines[fallbackLineIndex - 1].end : 0;
    const fallbackLineEnd = fallbackLine?.end ?? copy.text.length;
    const lineWords =
      fallbackLine !== undefined
        ? words.filter(
            (span) =>
              span.end > fallbackLineStart && span.start < fallbackLineEnd
          )
        : words;
    const candidateWords = lineWords.length > 0 ? lineWords : words;

    let from = -1;
    let to = 0;
    if (fallbackLine && fallbackLine.width > 0) {
      const lineChars = Math.max(1, fallbackLineEnd - fallbackLineStart);
      from =
        fallbackLineStart +
        Math.round(
          clamp01((relMinX - fallbackLine.left) / fallbackLine.width) *
            lineChars
        );
      to = Math.max(
        from + 1,
        fallbackLineStart +
          Math.round(
            clamp01((relMaxX - fallbackLine.left) / fallbackLine.width) *
              lineChars
          )
      );
    } else {
      from =
        runs[0]?.start ??
        (copy.width > 0
          ? Math.round(clamp01(relMidX / copy.width) * copy.text.length)
          : -1);
      to = runs.at(-1)?.end ?? from + 1;
    }
    if (from < 0) continue;
    const word = nearestBy(candidateWords, (span) => {
      const overlap = Math.min(span.end, to) - Math.max(span.start, from);
      return overlap > 0
        ? -overlap
        : Math.abs(span.start + span.end - from - to);
    });
    if (word) {
      prefer({
        blockId: copy.block,
        centerDist: Math.abs(word.start + word.end - from - to),
        charOverlap: Math.max(
          0,
          Math.min(word.end, to) - Math.max(word.start, from)
        ),
        distX: Number.POSITIVE_INFINITY,
        end: word.end,
        iou: 0,
        lineDist: fallbackLine
          ? Math.abs(fallbackLine.top + fallbackLine.height / 2 - relMidY)
          : Number.POSITIVE_INFINITY,
        start: word.start,
        text: word.text,
      });
    }
  }

  return best
    ? {
        blockId: best.blockId,
        end: best.end,
        start: best.start,
        text: best.text,
      }
    : null;
};

/** The word gap a slice lands on, or null when it isn't a cut through one paragraph. */
export const sliceGap = (
  { h, mark, maxX, maxY, minX, minY }: Stroke,
  readCopy: ReadCopy
) => {
  if (mark.margin) return null;
  const [midX, midY] = [(minX + maxX) / 2, (minY + maxY) / 2];
  const crossed = mark.blocks.flatMap((block) => {
    const copy = readCopy(block.copy);
    const x = midX - block.left;
    if (!copy) return [];
    return copy.lines
      .map((line, i) => ({
        block,
        copy,
        distance: Math.abs(block.top + line.top + line.height / 2 - midY),
        line,
        start: copy.lines[i - 1]?.end ?? 0,
        x,
      }))
      .filter(
        ({ line }) => x >= line.left - 12 && x <= line.left + line.width + 12
      );
  });
  const hit = nearestBy(crossed, ({ distance }) => distance);
  if (!hit) return null;

  const { block, copy, line, start, x } = hit;
  const overshoot = line.height * 0.75;
  if (
    hit.distance > h / 2 ||
    minY < block.top - overshoot ||
    maxY > block.top + copy.height + overshoot
  ) {
    return null;
  }

  const span = nearestBy(
    block.runs.filter((run) => run.start >= start && run.end <= line.end),
    (run) => Math.abs(run.left + run.width / 2 - x)
  ) ?? { ...line, start };
  const at =
    span.start +
    clamp01((x - span.left) / (span.width || 1)) * (span.end - span.start);
  const gap = nearestBy(matchSpans(copy.text, /(?<=\S)\s+(?=\S)/gu), (space) =>
    Math.min(Math.abs(space.start - at), Math.abs(space.end - at))
  );
  return gap ? { blockId: copy.block, offset: gap.end, text: copy.text } : null;
};
