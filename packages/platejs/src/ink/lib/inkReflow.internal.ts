import type {
  InkBox,
  InkCopy,
  InkLine,
  InkMark,
  InkMarkBlock,
  InkPassageMark,
  InkRun,
  InkSample,
} from '../types';
import {
  averageHeight,
  boundsOf,
  clamp,
  densify,
  distance,
  FAR,
  type InkRect,
  isEmpty,
  isOneWay,
  mapSamples,
  shifted,
  unionOf,
} from './inkGeometry.internal';
import {
  gapAround,
  holdsText,
  INK_VOID,
  type InkText,
  isTypoEdit,
  lineOf,
  lineStart,
  mapCopyText,
  mapSpan,
  SEGMENTED_SCRIPT,
} from './inkText.internal';

type InkMatchedRun = InkRun & Readonly<{ copyEnd: number; copyStart: number }>;
type Offsets = readonly [start: number, end: number];
const isWord = (char = '') => /[\p{L}\p{N}_]/u.test(char);
const isSegmented = (char = '') => SEGMENTED_SCRIPT.test(char);
const voidsIn = (text: string, from: number, to?: number) =>
  text.slice(from, to).split(INK_VOID).length - 1;
const splitsCharacter = (text: string, at: number) =>
  at > 0 && /^[\p{M}\uDC00-\uDFFF]/u.test(text.slice(at, at + 1));
const touchesVoid = (text: string, [start, end]: Offsets) =>
  text.slice(Math.max(0, start - 1), end + 1).includes(INK_VOID);
const longestOf = (length: number) => Math.max(length * 2.5, length + 40);
const finderOf = (copy: InkCopy, now: InkText) => {
  const saved = copy.text;
  const live = now.text;
  const map = mapCopyText(copy, now);
  const edgeHolds = (at: number, liveAt: number, side: -1 | 0) =>
    !splitsCharacter(live, liveAt) &&
    (isWord(saved[at + side]) || !isWord(live[liveAt + side])) &&
    (!isSegmented(saved[at - 1]) ||
      !isSegmented(saved[at]) ||
      (map[at - 1] >= 0 && map[at] === map[at - 1] + 1));
  const holds = (from: Offsets, to: Offsets) => {
    const count = voidsIn(saved, ...from);
    const isPlain =
      count === 0 && !touchesVoid(saved, from) && !touchesVoid(live, to);
    return (
      edgeHolds(from[0], to[0], -1) &&
      edgeHolds(from[1], to[1], 0) &&
      count === voidsIn(live, ...to) &&
      (isPlain || voidsIn(saved, 0, from[0]) === voidsIn(live, 0, to[0]))
    );
  };
  const after = (at: number) => (at === 0 ? 0 : map[at - 1] + 1 || -1);
  const until = (at: number) => (at === saved.length ? live.length : map[at]);
  const caret = (offset: number): Offsets | null => {
    const gap = gapAround(saved, offset);
    const [from, to] = [after(gap[0]), until(gap[1])];
    const at = Math.min(to, from + offset - gap[0]);
    return from >= 0 &&
      to >= from &&
      !live.slice(from, to).trim() &&
      !splitsCharacter(live, at) &&
      (!touchesVoid(saved, gap) ||
        voidsIn(saved, 0, offset) === voidsIn(live, 0, at))
      ? [at, at]
      : null;
  };
  return (start: number, end: number): Offsets | null => {
    if (start === end) return caret(start);
    const words = saved.slice(start, end);
    const isOnce = (text: string) =>
      text.includes(words) && !text.includes(words, text.indexOf(words) + 1);
    // A phrase that both texts have once is found even where the map is not sure.
    const at =
      mapSpan(map, start, end) ??
      (words.trim().length > 1 && isOnce(saved) && isOnce(live)
        ? live.indexOf(words)
        : -1);
    const same: Offsets = [at, at + words.length];
    if (at >= 0 && holds([start, end], same)) return same;
    let kept = start;
    while (kept > 0 && map[kept - 1] < 0) kept -= 1;
    const low = after(kept);
    const high = until(end);
    const pushed: Offsets = [high - words.length, high];
    // Text typed against the first word is not a part of it yet: "sketch" in "resketch".
    if (
      pushed[0] > low &&
      !(map[start] >= 0) &&
      isWord(words[0]) &&
      !isWord(saved[start - 1]) &&
      isWord(live[pushed[0] - 1]) &&
      !isSegmented(words[0]) &&
      live.slice(...pushed) === words &&
      holds([start + 1, end], [pushed[0] + 1, high]) &&
      !live.slice(low, pushed[0]).includes(INK_VOID)
    ) {
      return pushed;
    }
    // Words typed into the phrase or respelled, but none taken out.
    const from = map[start] >= 0 ? map[start] : after(start);
    const to = map[end - 1] >= 0 ? map[end - 1] + 1 : high;
    const found = live.slice(Math.max(0, from), Math.max(0, to)).trim();
    const seen = found.split(/\s+/u);
    const wanted = words.trim().split(/\s+/u);
    const isSame = (word = '', other = '') =>
      word === other || isTypoEdit(word, other);
    let next = 0;
    return from >= 0 &&
      found &&
      to - from <= longestOf(words.length) &&
      holds([start, end], [from, to]) &&
      isSame(wanted[0], seen[0]) &&
      isSame(wanted.at(-1), seen.at(-1)) &&
      wanted.every((word) => {
        while (next < seen.length && !isSame(word, seen[next])) next += 1;
        next += 1;
        return next <= seen.length;
      })
      ? [from, to]
      : null;
  };
};
const spanned = (first: InkMatchedRun, last: InkMatchedRun): InkMatchedRun => {
  const left = Math.min(first.left, last.left);
  return {
    copyEnd: last.copyEnd,
    copyStart: first.copyStart,
    end: last.end,
    left,
    start: first.start,
    width: Math.max(first.left + first.width, last.left + last.width) - left,
  };
};
export const matchRuns = (
  copy: InkCopy,
  { runs }: InkMarkBlock,
  now: InkText
): readonly InkMatchedRun[] | null => {
  const saved = runs.map((run) => ({
    ...run,
    copyEnd: run.end,
    copyStart: run.start,
  }));
  if (holdsText(copy, now)) return saved;
  if (saved.length === 0) return null;
  const { lines, text } = copy;
  const find = finderOf(copy, now);
  const matched: InkMatchedRun[] = [];
  for (let from = 0; from < saved.length;) {
    // Runs that one line break of the copy cut are one phrase again.
    let to = from + 1;
    while (
      saved[to - 1].end > saved[to - 1].start &&
      saved[to]?.start === saved[to - 1].end &&
      saved[to].end > saved[to].start
    ) {
      to += 1;
    }
    const phrase = saved.slice(from, to);
    const first = saved[from];
    const last = saved[to - 1];
    const [start, end] = [first.start, last.end];
    const around: Offsets =
      start === end ? gapAround(text, start) : [start, end];
    const at =
      now.voids !== copy.voids && touchesVoid(text, around)
        ? null
        : find(start, end);
    if (!at) return null;
    from = to;
    if (at[1] - at[0] === end - start) {
      const shift = at[0] - start;
      for (const run of phrase) {
        matched.push({
          ...run,
          end: run.end + shift,
          start: run.start + shift,
        });
      }
    } else {
      matched.push({ ...spanned(first, last), end: at[1], start: at[0] });
    }
  }
  // "quick fox" marked as two words takes in "brown" when it is typed between them.
  const joined: InkMatchedRun[] = [];
  for (const run of matched) {
    const last = joined.at(-1);
    const between = last ? now.text.slice(last.end, run.start) : '';
    if (
      last &&
      between.trim() &&
      last.end > last.start &&
      run.end > run.start &&
      run.copyStart > last.copyEnd &&
      !text.slice(last.copyEnd, run.copyStart).trim() &&
      !between.includes(INK_VOID) &&
      lineOf(lines, last.copyStart) === lineOf(lines, run.copyEnd - 1) &&
      run.end - last.start <= longestOf(run.copyEnd - last.copyStart)
    ) {
      joined[joined.length - 1] = spanned(last, run);
    } else {
      joined.push(run);
    }
  }
  return joined;
};
export const marginLinesOf = (
  lines: readonly InkLine[],
  { samples }: InkMark,
  blockTop: number
): Readonly<{ anchor: number; from: number; to: number }> => {
  const { bottom, top } = shifted(boundsOf([samples]), 0, -blockTop);
  const beside: number[] = [];
  let anchor = 0;
  let [most, nearest] = [-FAR, 0];
  for (const [index, line] of lines.entries()) {
    // A negative overlap is the gap to a line the note does not reach.
    const overlap =
      Math.min(bottom, line.top + line.height) - Math.max(top, line.top);
    const away = Math.abs(line.top + line.height / 2 - (top + bottom) / 2);
    if (
      overlap > most + 0.5 ||
      (Math.abs(overlap - most) <= 0.5 && away < nearest)
    ) {
      [anchor, most, nearest] = [index, overlap, away];
    }
    if (overlap > 0 && overlap >= Math.min(bottom - top, line.height) * 0.25) {
      beside.push(index);
    }
  }
  return { anchor, from: beside[0] ?? anchor, to: beside.at(-1) ?? anchor };
};
export const matchMargin = (
  copy: InkCopy,
  { top }: InkMarkBlock,
  mark: InkMark,
  now: InkText
): ReturnType<typeof marginLinesOf> &
  Readonly<{ line?: Offsets; span?: Offsets }> => {
  const lines = marginLinesOf(copy.lines, mark, top);
  if (copy.lines.length === 0) return lines;
  const place = (index: number): Offsets | undefined => {
    const from = lineStart(copy.lines, index);
    const raw = copy.text.slice(from, copy.lines[index].end);
    const start = from + raw.length - raw.trimStart().length;
    const end = start + raw.trim().length;
    if (start === end) {
      return copy.text === now.text ? [from, from + raw.length] : undefined;
    }
    const at = mapSpan(mapCopyText(copy, now), start, end);
    return at === undefined ? undefined : [at, at + end - start];
  };
  const [first, last] = [place(lines.from), place(lines.to)];
  return {
    ...lines,
    line: place(lines.anchor),
    ...(first && last && last[1] >= first[0] && { span: [first[0], last[1]] }),
  };
};
/** A block as it is laid out now. Lines and measures are inside its box, the box is in the ink layer. */
export type InkLiveBlock = InkText &
  Readonly<{
    box: InkBox;
    line: (offset: number) => InkLine | undefined;
    measure: (start: number, end: number) => InkBox | undefined;
  }>;
type Shift = Readonly<{ dx: number; dy: number }>;

/**
 * Where a mark is painted: its samples, or `strokes` when they were laid out
 * again, moved by `dx` and `dy`. A mark is `drifted` when its words changed
 * too much to say where it belongs; it then stays whole and is dimmed.
 */
export type InkPlacement = Shift &
  Readonly<{
    drifted?: true;
    strokes?: ReadonlyArray<readonly InkSample[]>;
  }>;

/** A block of a mark: how it was, and how it is now. */
type Held = Readonly<{ block: InkMarkBlock; copy: InkCopy; now: InkLiveBlock }>;
const hasWords = ({ end, start }: Readonly<{ end: number; start: number }>) =>
  end > start;
const isMedia = ({ lines }: InkCopy) => lines.length === 0;
const savedLine = ({ lines }: InkCopy, offset: number) =>
  lines[lineOf(lines, offset)];
const savedBox = (copy: InkCopy, runs: InkMarkBlock['runs']) =>
  unionOf(
    runs.map(({ left, start, width }) => ({
      ...savedLine(copy, start),
      left,
      width,
    }))
  );

/** A line drawn down a margin, over more than one line of text. */
const isSpan = ({ samples }: InkMark, lineHeight: number) => {
  const { height, width } = boundsOf([samples]);
  return (
    lineHeight > 0 &&
    height >= 1.6 * lineHeight &&
    width <= 0.5 * height &&
    isOneWay(samples, 1, 0.7, lineHeight)
  );
};

/** A line that closes around some words. An inline void may stick out of it. */
const isLoopAround = (
  samples: InkMark['samples'],
  words: InkRect,
  hasVoid: boolean
) => {
  const loop = boundsOf([samples]);
  const middleX = (words.left + words.right) / 2;
  const middleY = (words.top + words.bottom) / 2;
  const shared =
    Math.min(loop.right, words.right) - Math.max(loop.left, words.left);
  return (
    distance(samples[0], samples.at(-1) ?? samples[0]) <=
      0.55 * Math.hypot(loop.width, loop.height) &&
    loop.top < middleY &&
    loop.bottom > middleY &&
    loop.height >= (hasVoid ? 0.65 : 0.7) * words.height &&
    loop.width >= (hasVoid ? 0.45 : 0.8) * words.width &&
    (hasVoid
      ? shared >= 0.45 * Math.min(loop.width, words.width)
      : loop.left < middleX && loop.right > middleX)
  );
};

/** How a drawn line follows its words. Only `flow` and `span` ever bend. */
export const classifyInkMark = (
  mark: InkMark,
  copy: InkCopy,
  { left, runs, top }: InkMarkBlock
): InkPassageMark['shape'] => {
  const { blocks, brush, margin, samples } = mark;
  if (samples.length < 2 || isMedia(copy)) return 'rigid';
  if (margin) return isSpan(mark, averageHeight(copy.lines)) ? 'span' : 'rigid';
  const words = savedBox(copy, runs);
  if (blocks.length !== 1 || !runs.some(hasWords) || !words) return 'rigid';
  const { end: lineEnd, height: lineHeight } = savedLine(copy, runs[0].start);
  const last = samples.at(-1) ?? samples[0];
  const { height, width } = boundsOf([samples]);
  const isUnderline = runs.length === 1 && height <= 0.45 * lineHeight;
  const shortest = isUnderline
    ? Math.max(8, 0.5 * lineHeight)
    : (runs.length > 1 ? 0.8 : 1.2) * lineHeight;
  const isFlow =
    runs.every(({ end }) => end <= lineEnd) &&
    height <= (brush.opacity < 1 ? 1.25 : 0.95) * lineHeight &&
    width >= shortest &&
    Math.abs(last[1] - samples[0][1]) <=
      0.25 * Math.abs(last[0] - samples[0][0]) &&
    isOneWay(samples, 0, 0.75, lineHeight);
  if (isFlow) return 'flow';
  const hasVoid = runs.some(({ end, start }) =>
    copy.text.slice(start, end).includes(INK_VOID)
  );
  return isLoopAround(samples, shifted(words, left, top), hasVoid)
    ? 'box'
    : 'rigid';
};
const blockShift = ({ block, now }: Held): Shift => ({
  dx: now.box.left - block.left,
  dy: now.box.top - block.top,
});

/** The shift of a block with its words. What is less than an eighth of a line is not a move. */
const wordShift = (
  held: Held,
  dx: number,
  dy: number,
  lineHeight: number,
  slack = lineHeight / 8
): Shift => {
  const shift = blockShift(held);
  return {
    dx: shift.dx + (Math.abs(dx) <= slack ? 0 : dx),
    dy: shift.dy + (Math.abs(dy) <= lineHeight / 8 ? 0 : dy),
  };
};
type Segment = Readonly<{ box: InkBox; end: number; line: InkLine }>;

/** The live words of a mark, one box for each line they stand on. */
const segmentsOf = (
  now: InkLiveBlock,
  runs: readonly InkMatchedRun[]
): readonly Segment[] => {
  const segments: Segment[] = [];
  for (const run of runs.filter(hasWords).sort((a, b) => a.start - b.start)) {
    for (let at = run.start; at < run.end;) {
      const line = now.line(at);
      const end = Math.min(run.end, line?.end ?? 0);
      const box = end > at ? now.measure(at, end) : undefined;
      if (!line || !box) return [];
      const last = segments.at(-1);
      const isJoined =
        last?.line.end === line.end && !now.text.slice(last.end, at).trim();
      if (isJoined) segments.pop();
      const whole = (isJoined && unionOf([last.box, box])) || box;
      segments.push({ box: whole, end, line });
      at = end;
    }
  }
  return segments;
};
const RTL_LETTER = /[\u0591-\u07FF\uFB1D-\uFDFD\uFE70-\uFEFC]/;
const LTR_LETTER =
  /[\p{Nd}A-Za-z\u00C0-\u02B8\u0370-\u058F\u0900-\u1FFF\u2C00-\uD7FF\uF900-\uFAFF]/u;

/** Whether the marked words ran right to left when they were drawn on. */
const runsRightToLeft = (
  { direction }: InkMark,
  { block: { runs }, copy: { text } }: Held
) => {
  const words = runs.filter(hasWords).sort((a, b) => a.start - b.start);
  const [first] = words;
  const last = words.at(-1) ?? first;
  const turn = last.left + last.width / 2 - first.left - first.width / 2;
  if (Math.abs(turn) > 1) return turn < 0;
  const marked = words.map(({ end, start }) => text.slice(start, end)).join('');
  const hasRtl = RTL_LETTER.test(marked);
  return hasRtl === LTR_LETTER.test(marked) ? direction === 'rtl' : hasRtl;
};

/** Lays an underline, strike or highlight along its words again, cut where they wrap. */
const reflowFlow = (
  mark: InkMark,
  held: Held,
  runs: readonly InkMatchedRun[]
): InkPlacement | undefined => {
  const { block, copy, now } = held;
  const segments = segmentsOf(now, runs);
  const saved = savedBox(copy, block.runs);
  if (segments.length === 0 || !saved || isEmpty(saved)) return undefined;
  const line = savedLine(copy, block.runs[0].start);
  const [first] = segments;
  const slack = line.height / 8;
  if (
    segments.length === 1 &&
    Math.abs(first.box.width - saved.width) <= slack &&
    Math.abs(first.line.height - line.height) <= slack
  ) {
    const [dx, dy] = [
      first.box.left - saved.left,
      first.line.top - line.top,
    ] as const;
    return wordShift(held, dx, dy, line.height);
  }
  const total = segments.reduce((sum, { box }) => sum + box.width, 0);
  const isRtl = runsRightToLeft(mark, held);
  const { bottom, top } = boundsOf([mark.samples]);
  const isUnder =
    (top + bottom) / 2 - block.top >= line.top + 0.65 * line.height;
  /** How far along the words a sample is, in live pixels. */
  const alongOf = ([x]: InkSample) => {
    const inset = x - block.left - saved.left;
    return ((isRtl ? saved.width - inset : inset) / saved.width) * total;
  };
  const samples = densify(mark.samples, 1);
  const strokes: InkSample[][] = [];
  let from = 0;
  for (const [index, { box, line: live }] of segments.entries()) {
    const start = from;
    from += box.width;
    const low = index === 0 ? -FAR : start;
    const high = index === segments.length - 1 ? FAR : from;
    let isOpen = false;
    for (const sample of samples) {
      const along = alongOf(sample);
      const isHere = along >= low && along <= high;
      if (isHere && !isOpen) strokes.push([]);
      isOpen = isHere;
      if (!isHere) continue;
      const [, y, pressure, time] = sample;
      const over = line.height / 2;
      const across = clamp(along - start, -over, box.width + over);
      const below = y - block.top - line.top;
      const liveBelow = isUnder
        ? live.height + below - line.height
        : (below / line.height) * live.height;
      strokes
        .at(-1)
        ?.push([
          block.left + box.left + (isRtl ? box.width - across : across),
          block.top + live.top + liveBelow,
          pressure,
          time,
        ]);
    }
  }
  const drawn = strokes.filter((stroke) => stroke.length > 1);
  return drawn.length > 0 ? { ...blockShift(held), strokes: drawn } : undefined;
};
const countLines = (lines: ReadonlyArray<Pick<InkBox, 'top'>>) =>
  new Set(lines.map(({ top }) => Math.round(top))).size;

/** Moves a circle, arrow or note with its words when they still stand as they did, or grew with their font. */
const reflowRigid = (
  mark: InkMark,
  held: Held,
  runs: readonly InkMatchedRun[]
): InkPlacement | undefined => {
  const { block, copy, now } = held;
  const words = runs.filter(hasWords);
  const pairs = words.flatMap(({ copyStart, end, left, start, width }) => {
    const was: InkBox = { ...savedLine(copy, copyStart), left, width };
    const line = now.line(start);
    const is = now.measure(start, end);
    return line && is && line.end >= end ? [{ is, line, was }] : [];
  });
  const lines = pairs.map(({ line }) => line);
  const saved = unionOf(pairs.map(({ was }) => was));
  const live = unionOf(pairs.map(({ is }) => is));
  if (
    !saved ||
    !live ||
    pairs.length < words.length ||
    countLines(lines) !== countLines(pairs.map(({ was }) => was))
  ) {
    return undefined;
  }
  const lineHeight = averageHeight(pairs.map(({ was }) => was));
  const scale = averageHeight(lines) / lineHeight;
  /** Whether each word sits inside the group as it did, after the group was scaled. */
  const isSame = (sx: number, sy: number, slack: number) =>
    pairs.every(({ is, was }) =>
      [
        is.left - live.left - (was.left - saved.left) * sx,
        is.top - live.top - (was.top - saved.top) * sy,
        is.width - was.width * sx,
        is.height - was.height * sy,
      ].every((off) => Math.abs(off) <= slack)
    );
  const [dx, dy] = [live.left - saved.left, live.top - saved.top];
  const [sx, sy] = [live.width / saved.width, live.height / saved.height];
  if (isSame(1, 1, lineHeight / 4)) return wordShift(held, dx, dy, lineHeight);
  if (Math.abs(scale - 1) <= 1 / 8) {
    // An arrow or a note on one phrase stays over its middle when a word in it is respelled.
    const isRespelled =
      classifyInkMark(mark, copy, block) === 'rigid' &&
      pairs.length === 1 &&
      sx >= 0.5 &&
      sx <= 1.8;
    const grown = (live.width - saved.width) / 2;
    return isRespelled
      ? wordShift(held, dx + grown, dy, lineHeight)
      : undefined;
  }
  if (
    mark.blocks.length !== 1 ||
    !(scale >= 0.25 && scale <= 4) ||
    !(Math.max(sx / sy, sy / sx) <= 1.8) ||
    Math.abs(sx - scale) > 0.6 * scale ||
    Math.abs(sy - scale) > 0.45 * scale ||
    !isSame(sx, sy, (Math.max(scale, 1) * lineHeight) / 3)
  ) {
    return undefined;
  }
  const strokes = [
    mapSamples(mark.samples, ([x, y]) => [
      block.left + live.left + (x - block.left - saved.left) * sx,
      block.top + live.top + (y - block.top - saved.top) * sy,
    ]),
  ];
  return { ...blockShift(held), strokes };
};

/** Media that changed its size takes the ink on it along. */
const reflowMedia = (mark: InkMark, held: Held): InkPlacement | undefined => {
  const { block, copy, now } = held;
  const { box, voids } = now;
  if (copy.voids && voids && copy.voids !== voids) return undefined;
  const isSame =
    Math.abs(box.width - copy.width) <= 0.5 &&
    Math.abs(box.height - copy.height) <= 0.5;
  if (isSame) return blockShift(held);
  const strokes = [
    mapSamples(mark.samples, ([x, y]) => [
      box.left + ((x - block.left) * box.width) / copy.width,
      box.top + ((y - block.top) * box.height) / copy.height,
    ]),
  ];
  return { dx: 0, dy: 0, strokes };
};

/**
 * Where a mark goes on one block, or nothing when its words no longer hold it:
 * a circle whose words wrapped apart is never bent or cut to fit them.
 */
const placeOnBlock = (mark: InkMark, held: Held): InkPlacement | undefined => {
  const { block, copy, now } = held;
  if (isMedia(copy)) return reflowMedia(mark, held);
  const runs = matchRuns(copy, block, now);
  if (!runs) return undefined;
  if (runs.some(hasWords)) {
    const isFlow = classifyInkMark(mark, copy, block) === 'flow';
    return (isFlow ? reflowFlow : reflowRigid)(mark, held, runs);
  }
  const [caret] = runs;
  if (!caret) return blockShift(held);
  const gap = now.measure(...gapAround(now.text, caret.start));
  const { height, top } = savedLine(copy, caret.copyStart);
  if (!gap) return undefined;
  const dx = gap.left + gap.width / 2 - caret.left - caret.width / 2;
  const dy = gap.top + gap.height / 2 - top - height / 2;
  const slack = Math.max(gap.width / 2, height / 8);
  return wordShift(held, dx, dy, height, slack);
};

/** The shift that keeps a mark over the first line of its first words. */
const pinToWords = ({ direction }: InkMark, held: Held): Shift => {
  const { block, copy, now } = held;
  const run = matchRuns(copy, block, now)?.find(hasWords);
  const line = run && now.line(run.start);
  const live = line && now.measure(run.start, Math.min(run.end, line.end));
  const { dx, dy } = blockShift(held);
  if (!live) return { dx, dy };
  const grown = direction === 'rtl' ? live.width - run.width : 0;
  return {
    dx: dx + live.left + grown - run.left,
    dy: dy + live.top - savedLine(copy, run.copyStart).top,
  };
};

/** Moves a margin note with its nearest line, and stretches a line drawn down the margin. */
const reflowMargin = (
  mark: InkMark,
  blocks: readonly Held[],
  lineHeight: number
): InkPlacement => {
  const isRight = mark.margin?.side === 'right';
  const edgeOf = (boxes: readonly InkBox[]) =>
    unionOf(boxes)?.[isRight ? 'right' : 'left'] ?? 0;
  const dx =
    edgeOf(blocks.map(({ now }) => now.box)) -
    edgeOf(blocks.map(({ block, copy }) => ({ ...copy, ...block })));
  const matches = blocks.map((each) => ({
    ...each,
    match: matchMargin(each.copy, each.block, mark, each.now),
  }));
  const spans = matches.flatMap(({ block, copy, match, now }) => {
    const { from, span, to } = match;
    const first = span && now.line(span[0]);
    const last = span && now.line(Math.max(span[0], span[1] - 1));
    if (!first || !last) return [];
    const box = unionOf([first, last]) ?? first;
    const was = unionOf([copy.lines[from], copy.lines[to]]) ?? copy.lines[from];
    return [
      {
        is: { ...box, top: now.box.top + box.top },
        was: { ...was, top: block.top + was.top },
      },
    ];
  });
  const live = unionOf(spans.map(({ is }) => is));
  const saved = unionOf(spans.map(({ was }) => was));
  if (live && saved && isSpan(mark, lineHeight)) {
    const scale = live.height / saved.height;
    const isStretched =
      Math.abs(live.height - saved.height) > lineHeight / 8 &&
      scale >= 0.35 &&
      scale <= 4;
    const strokes = [
      mapSamples(mark.samples, ([x, y]) => [
        x,
        y + (scale - 1) * clamp(y - saved.top, 0, saved.height),
      ]),
    ];
    return { dx, dy: live.top - saved.top, ...(isStretched && { strokes }) };
  }
  const [{ copy, match, now }] = matches;
  const words = match.line ?? match.span;
  const isAtEnd = isRight !== (mark.direction === 'rtl');
  const line =
    words && now.line(isAtEnd ? Math.max(words[0], words[1] - 1) : words[0]);
  const { dy } = blockShift(matches[0]);
  const wasTop = copy.lines[match.anchor]?.top ?? 0;
  return { dx, dy: dy + (line ? line.top - wasTop : 0) };
};

/** Paint starts this far inside the ink layer. */
const LAYER_INSET = 4;

/** Moves a mark sideways until it is inside some bounds. A wider one starts at their left edge. */
const keepInside = (
  { brush, samples }: InkMark,
  placement: InkPlacement,
  min: number,
  max: number
): InkPlacement => {
  const strokes = placement.strokes ?? [samples];
  const { left, right } = boundsOf(strokes, brush.size / 2);
  const over = Math.max(0, right + placement.dx - max);
  const under = Math.max(0, min - left - placement.dx + over);
  return { ...placement, dx: placement.dx - over + under };
};

/**
 * Where a mark is painted now, or null when one of its blocks has no box.
 * `layer` holds the left and right edge of what margin notes must stay inside.
 */
export const placeMark = ({
  copies,
  layer = { left: -FAR, right: FAR },
  live,
  mark,
}: Readonly<{
  copies: readonly InkCopy[];
  layer?: Readonly<{ left: number; right: number }>;
  live: ReadonlyArray<InkLiveBlock | null>;
  mark: InkMark;
}>): InkPlacement | null => {
  const blocks = mark.blocks.flatMap((block, index): Held[] => {
    const now = live[index];
    const copy = copies[index];
    // Ink on media keeps its place by the size of both boxes.
    const hasSize = isMedia(copy) && !mark.margin;
    return !now || (hasSize && (isEmpty(now.box) || isEmpty(copy)))
      ? []
      : [{ block, copy, now }];
  });
  if (blocks.length < mark.blocks.length) return null;
  const [min, max] = [layer.left + LAYER_INSET, layer.right - LAYER_INSET];
  const lineHeight = averageHeight(blocks.flatMap(({ copy }) => copy.lines));
  if (mark.margin) {
    const placement = reflowMargin(mark, blocks, lineHeight);
    return max > min ? keepInside(mark, placement, min, max) : placement;
  }
  const slack = Math.max(1, lineHeight / 8);
  const [first, ...others] = blocks.map((each) => placeOnBlock(mark, each));
  const isTogether = others.every(
    (each) =>
      first &&
      each &&
      !(each.strokes ?? first.strokes) &&
      Math.abs(each.dx - first.dx) <= slack &&
      Math.abs(each.dy - first.dy) <= slack
  );
  if (first && isTogether) return first;
  // Out of place, it stays whole where its first words are.
  const { box } = blocks[0].now;
  const pinned = { ...pinToWords(mark, blocks[0]), drifted: true as const };
  return keepInside(mark, pinned, min, Math.min(max, box.left + box.width));
};
