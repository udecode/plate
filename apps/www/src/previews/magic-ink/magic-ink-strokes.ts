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

/** The word a strike covers, or the closest one when it lands between words. */
export const strikeWord = ({ mark }: Stroke, readCopy: ReadCopy) => {
  for (const { copy: copyId, left, runs } of mark.blocks) {
    const copy = readCopy(copyId);
    if (!copy) continue;
    let start = runs[0]?.start;
    let end = runs.at(-1)?.end;
    if (start === undefined || end === undefined) {
      if (copy.width <= 0) continue;
      const midX =
        mark.samples.reduce((sum, [x]) => sum + x, 0) / mark.samples.length;
      start = Math.round(
        clamp01((midX - left) / copy.width) * copy.text.length
      );
      end = start + 1;
    }
    const [from, to] = [start, end];
    const word = nearestBy(
      matchSpans(copy.text, /\p{L}[\p{L}\p{N}'-]*/gu),
      (span) => {
        const overlap = Math.min(span.end, to) - Math.max(span.start, from);
        return overlap > 0
          ? -overlap
          : Math.abs(span.start + span.end - from - to);
      }
    );
    if (word) return { ...word, blockId: copy.block };
  }
  return null;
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
