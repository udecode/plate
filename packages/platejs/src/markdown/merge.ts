import { match } from './grammar/text';

/** Pairs that grow in both numbers, as many of them as possible. */
const longestRun = (
  pairs: ReadonlyArray<readonly [a: number, b: number]>
): Array<readonly [a: number, b: number]> => {
  /** The pair with the smallest end for a run of each length. */
  const ends: number[] = [];
  const before: number[] = [];

  for (const [index, [a]] of pairs.entries()) {
    let low = 0;
    let high = ends.length;

    while (low < high) {
      const middle = (low + high) >> 1;

      if (pairs[ends[middle]][0] < a) low = middle + 1;
      else high = middle;
    }
    before.push(low > 0 ? ends[low - 1] : -1);
    ends[low] = index;
  }
  const run: Array<readonly [a: number, b: number]> = [];

  for (let at = ends.at(-1) ?? -1; at >= 0; at = before[at]) {
    run.push(pairs[at]);
  }

  return run.reverse();
};

/**
 * For each item of `news`, the index of the equal item of `olds` that it is, or
 * -1. The indexes only grow. An empty string only matches beside other matches.
 */
export const align = (
  olds: readonly string[],
  news: readonly string[]
): number[] => {
  const found = new Array<number>(news.length).fill(-1);
  const work: Array<[a: number, aEnd: number, b: number, bEnd: number]> = [
    [0, olds.length, 0, news.length],
  ];

  for (let range = work.pop(); range; range = work.pop()) {
    let [a, aEnd, b, bEnd] = range;

    while (a < aEnd && b < bEnd && olds[a] === news[b]) {
      found[b] = a;
      a += 1;
      b += 1;
    }
    while (a < aEnd && b < bEnd && olds[aEnd - 1] === news[bEnd - 1]) {
      aEnd -= 1;
      bEnd -= 1;
      found[bEnd] = aEnd;
    }
    if (a === aEnd || b === bEnd) continue;
    // Items that both sides have once surely belong together.
    const places = new Map<string, { a: number; b: number }>();

    for (let at = a; at < aEnd; at += 1) {
      const place = places.get(olds[at]);

      if (place) place.a = -1;
      else if (olds[at]) places.set(olds[at], { a: at, b: -2 });
    }
    for (let at = b; at < bEnd; at += 1) {
      const place = places.get(news[at]);

      if (place) place.b = place.b === -2 ? at : -1;
    }
    const pairs = [...places.values()]
      .filter((place) => place.a >= 0 && place.b >= 0)
      .map((place) => [place.a, place.b] as const)
      .sort((left, right) => left[1] - right[1]);

    for (const [oldAt, newAt] of longestRun(pairs)) {
      found[newAt] = oldAt;
      work.push([a, oldAt, b, newAt]);
      a = oldAt + 1;
      b = newAt + 1;
    }
    if (pairs.length > 0) work.push([a, aEnd, b, bEnd]);
  }

  return found;
};

/** Aligns, and pairs what is left between two matches when both sides have as many. */
const pairUp = (olds: readonly string[], news: readonly string[]): number[] => {
  const found = align(olds, news);
  /** The first old item behind the last match. */
  let old = 0;
  let at = 0;

  while (at < news.length) {
    if (found[at] >= 0) {
      old = found[at] + 1;
      at += 1;
      continue;
    }
    let end = at;

    while (end < news.length && found[end] < 0) end += 1;
    const oldEnd = end < news.length ? found[end] : olds.length;
    const isEven = oldEnd - old === end - at;

    for (; at < end; at += 1) {
      if (!isEven) continue;
      found[at] = old;
      old += 1;
    }
  }

  return found;
};

/**
 * A line with text in it, behind the line endings and blank lines `above`. A break
 * tag ends a line too, because the writer may put a line ending in its place.
 */
type Line = Readonly<{ above: string; from: number; text: string }>;

const BREAK_TAGS = /<br[ \t]*\/?>/gi;
const LINE =
  /((?:(?!<br[ \t]*\/?>)[^\r\n])*(?:<br[ \t]*\/?>)?)(?:\r\n?|\n|$)?/iy;

const linesOf = (text: string): { lines: Line[]; rest: string } => {
  const lines: Line[] = [];
  let end = 0;

  LINE.lastIndex = 0;
  while (LINE.lastIndex < text.length) {
    const from = LINE.lastIndex;
    const line = LINE.exec(text)?.[1] ?? '';

    if (/^[ \t]*$/.test(line)) continue;
    lines.push({ above: text.slice(end, from), from, text: line });
    end = from + line.length;
  }

  return { lines, rest: text.slice(end) };
};

const breaksIn = (text: string): number => text.match(/\r\n?|\n/g)?.length ?? 0;

const NUMBER = /^((?:[ \t>]|[-+*][ \t])*)\d{1,9}(?=[.)](?:[ \t]|$))/;

/** What a line says, without the numbers that a list gives its items. */
const withoutNumber = (text: string): string => text.replace(NUMBER, '$1#');

/** The letters and digits of a line, which every way to write it has. */
const lettersOf = (text: string): string =>
  text
    .replace(NUMBER, '')
    .replace(BREAK_TAGS, '')
    .replace(/[^\p{L}\p{N}]+/gu, '');

const TOKEN = /[\p{L}\p{N}]+|[^\p{L}\p{N}]/gu;
/** The indent and the marks of the blocks that a line stands in. */
const LEAD = /(?:[ \t>]|(?:[-+*]|\d{1,9}[.)])[ \t]+)*/y;

const leadOf = (text: string): string => match(LEAD, text, 0)?.[0] ?? '';

const sizeOf = (tokens: readonly string[]): number =>
  tokens.reduce((sum, { length }) => sum + length, 0);

/**
 * Makes the change from `base` to `theirs` in `ours`, which says the same as `base`
 * in another way. When the place of the change is not clear, only what stands in
 * front of the text stays, because the lines below depend on its width.
 */
const mergeLine = (ours: string, base: string, theirs: string): string => {
  if (base === theirs) return ours;
  if (base === ours) return theirs;
  const most = Math.min(base.length, theirs.length);
  let head = 0;
  let tail = 0;

  while (head < most && base[head] === theirs[head]) head += 1;
  while (tail < most - head && base.at(-1 - tail) === theirs.at(-1 - tail)) {
    tail += 1;
  }
  const old = base.slice(head, base.length - tail);
  const tokens = base.match(TOKEN) ?? [];
  const own = ours.match(TOKEN) ?? [];
  const found = align(own, tokens);
  let index = 0;
  let start = 0;

  // The token in which the change starts, or the one that ends there.
  while (index < tokens.length && start + tokens[index].length <= head) {
    start += tokens[index].length;
    index += 1;
  }
  const at = found[index] ?? -1;
  const above = start === head && index > 0 ? found[index - 1] : -1;
  const place =
    at >= 0
      ? sizeOf(own.slice(0, at)) + head - start
      : above >= 0
        ? sizeOf(own.slice(0, above + 1))
        : -1;

  if (place >= 0 && ours.startsWith(old, place)) {
    return (
      ours.slice(0, place) +
      theirs.slice(head, theirs.length - tail) +
      ours.slice(place + old.length)
    );
  }
  const lead = leadOf(theirs);

  return lead === leadOf(base)
    ? leadOf(ours) + theirs.slice(lead.length)
    : theirs;
};

/**
 * How to make a change: line by line in the source, with every line as it was
 * written and only the text of no block in its place, or with all that text on top.
 */
export type Manner = 'merged' | 'plain' | 'gathered';

export type Change = Readonly<{
  /** What a writer makes of the blocks in `ours`. */
  base: string;
  /** Whether other text stands above and below `ours`. */
  hasAbove: boolean;
  hasBelow: boolean;
  manner?: Manner;
  newline: string;
  /**
   * The source to change: text of no block, then text of blocks, by turns. It
   * starts and ends with text of no block, and a line is never of both kinds.
   */
  ours: readonly string[];
  /** What the writer makes of the blocks that replace those in `ours`. */
  theirs: string;
}>;

/**
 * Makes the change from `base` to `theirs` in `ours`. A line that the change does not
 * touch keeps its bytes, and so does text of no block, such as a comment. This only
 * compares characters, so the caller has to read the result.
 */
export const applyChange = ({
  base,
  hasAbove,
  hasBelow,
  manner = 'merged',
  newline,
  ours,
  theirs,
}: Change): string => {
  const { lines, rest } = linesOf(ours.join(''));
  const isPlain = manner !== 'merged';
  /** A blank line, which keeps two blocks apart. */
  const apart = newline + newline;
  const written = (text: string) =>
    linesOf(text.replaceAll('\n', newline)).lines.map((line, at) => ({
      above: at > 0 ? line.above : hasAbove ? apart : '',
      text: line.text,
    }));
  const olds = written(base);
  const news = written(theirs);
  let piece = 0;
  let pieceEnd = ours[0].length;
  const extras = lines.map(({ from }) => {
    while (pieceEnd <= from) {
      piece += 1;
      pieceEnd += ours[piece].length;
    }

    return piece % 2 === 0;
  });
  const content = [...lines.keys()].filter((at) => !extras[at]);
  const oldOf = pairUp(
    olds.map(({ text }) => withoutNumber(text)),
    news.map(({ text }) => withoutNumber(text))
  );
  const ownOf = pairUp(
    content.map((at) => lettersOf(lines[at].text)),
    olds.map(({ text }) => lettersOf(text))
  ).map((at) => content[at] ?? -1);
  const paired = new Set(ownOf);
  /** Whether the writer has no line for this one, as for an underline. */
  const belongsAbove = (at: number): boolean =>
    !isPlain && at < lines.length && !extras[at] && !paired.has(at);
  /** What stands above the first line, whichever that is. */
  const top = lines[0]?.above ?? rest;
  const wider = (own: string, above: string) =>
    breaksIn(own) >= breaksIn(above) ? own : above;
  let out = '';
  let isEmpty = true;
  /** The line of the source that was written last, or NaN behind a new line. */
  let last = -1;
  /** The first line of the source that is not passed yet. */
  let next = 0;
  /** `at` is the line of the source that `text` stands for, or NaN. */
  const put = (text: string, at: number, above: string) => {
    out += (isEmpty && !hasAbove ? top : above) + text;
    isEmpty = false;
    last = at;
  };
  /** Writes a line of the source, at least as far from the line above as `above`. */
  const keep = (text: string, at: number, above: string) => {
    const own = lines[at].above;
    // A definition right below new text would read as more of that text.
    const isBelowOwn =
      at === last + 1 && (!isPlain || last < 0 || extras[last]);

    put(text, at, isBelowOwn ? own : wider(own, above));
    next = at + 1;
  };
  /** Writes what belongs to no block above the line `end`. */
  const keepExtras = (end: number) => {
    for (let at = next; at < end; at += 1) {
      if (extras[at]) keep(lines[at].text, at, apart);
    }
  };

  // New blocks go behind the block above them, but below the top of a file.
  if (!hasAbove || content.length > 0) {
    keepExtras(content.at(manner === 'gathered' ? -1 : 0) ?? lines.length);
  }
  for (const [index, { above, text }] of news.entries()) {
    const old = manner === 'gathered' ? undefined : olds[oldOf[index]];
    const at = old ? ownOf[oldOf[index]] : -1;

    if (at >= 0) keepExtras(at);
    const isBelowExtra = extras[last];
    const space = isBelowExtra ? wider(apart, above) : above;

    if (!old || at < 0) {
      // The source says this without a line of its own, as an underlined heading does.
      if (!isPlain && old?.text === text) continue;
      put(text, Number.NaN, space);
      continue;
    }
    if (isPlain) {
      const own = lines[at].above;
      // Spaces in a blank line would become a part of fenced code, so the source
      // only gives more blank lines than the writer, and only between two blocks.
      const isWider =
        above === old.above &&
        breaksIn(space) > 1 &&
        breaksIn(own) > breaksIn(space);

      put(text, at, isWider ? own : space);
    } else {
      const own = mergeLine(lines[at].text, old.text, text);

      if (above === old.above || isBelowExtra) keep(own, at, space);
      else put(own, at, above);
    }
    next = at + 1;
    while (belongsAbove(next)) keep(lines[next].text, next, newline);
  }
  keepExtras(lines.length);
  if (!hasBelow || (last === lines.length - 1 && (!isPlain || extras[last]))) {
    return out + rest;
  }

  return isEmpty && !hasAbove ? top : out + wider(rest, apart);
};
