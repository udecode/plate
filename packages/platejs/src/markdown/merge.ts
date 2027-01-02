import { match } from './grammar/text';
import type { IrNode, IrRoot } from './types';
import type { TagLayout, WriterStyleOptions } from './write';

const longestRun = (pairs: ReadonlyArray<readonly [a: number, b: number]>) => {
  const ends: number[] = [];
  const before: number[] = [];
  for (const [i, [a]] of pairs.entries()) {
    let low = 0;
    let high = ends.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (pairs[ends[mid]][0] < a) low = mid + 1;
      else high = mid;
    }
    before.push(low > 0 ? ends[low - 1] : -1);
    ends[low] = i;
  }
  const run: Array<readonly [number, number]> = [];
  for (let at = ends.at(-1) ?? -1; at >= 0; at = before[at]) {
    run.push(pairs[at]);
  }
  return run.reverse();
};

export const align = (
  olds: readonly string[],
  news: readonly string[]
): number[] => {
  const found = new Array<number>(news.length).fill(-1);
  const work: Array<[number, number, number, number]> = [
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
    const places = new Map<string, { a: number; b: number }>();
    for (let at = a; at < aEnd; at += 1) {
      const p = places.get(olds[at]);
      if (p) p.a = -1;
      else if (olds[at]) places.set(olds[at], { a: at, b: -2 });
    }
    for (let at = b; at < bEnd; at += 1) {
      const p = places.get(news[at]);
      if (p) p.b = p.b === -2 ? at : -1;
    }
    const pairs = [...places.values()]
      .filter((p) => p.a >= 0 && p.b >= 0)
      .map((p) => [p.a, p.b] as const)
      .sort((l, r) => l[1] - r[1]);
    for (const [oa, nb] of longestRun(pairs)) {
      found[nb] = oa;
      work.push([a, oa, b, nb]);
      a = oa + 1;
      b = nb + 1;
    }
    if (pairs.length) work.push([a, aEnd, b, bEnd]);
  }
  return found;
};

const pairUp = (olds: readonly string[], news: readonly string[]): number[] => {
  const found = align(olds, news);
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
    const even =
      (end < news.length ? found[end] : olds.length) - old === end - at;
    for (; at < end; at += 1) {
      if (even) {
        found[at] = old;
        old += 1;
      }
    }
  }
  return found;
};

type Line = Readonly<{ above: string; from: number; text: string }>;
const BREAK_TAGS = /<br[ \t]*\/?>/gi;
const LINE =
  /((?:(?!<br[ \t]*\/?>)[^\r\n])*(?:<br[ \t]*\/?>)?)(?:\r\n?|\n|$)?/iy;
const NUMBER = /^((?:[ \t>]|[-+*][ \t])*)\d{1,9}(?=[.)](?:[ \t]|$))/;
const TOKEN = /[\p{L}\p{N}]+|[^\p{L}\p{N}]/gu;
const LEAD = /(?:[ \t>]|(?:[-+*]|\d{1,9}[.)])[ \t]+)*/y;

const linesOf = (text: string) => {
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

const breaksIn = (t: string) => t.match(/\r\n?|\n/g)?.length ?? 0;
const withoutNum = (t: string) => t.replace(NUMBER, '$1#');
const lettersOf = (t: string) =>
  t
    .replace(NUMBER, '')
    .replace(BREAK_TAGS, '')
    .replace(/[^\p{L}\p{N}]+/gu, '');
const leadOf = (t: string) => match(LEAD, t, 0)?.[0] ?? '';
const sizeOf = (tokens: readonly string[]) =>
  tokens.reduce((s, t) => s + t.length, 0);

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
  let idx = 0;
  let start = 0;
  while (idx < tokens.length && start + tokens[idx].length <= head) {
    start += tokens[idx].length;
    idx += 1;
  }
  const at = found[idx] ?? -1;
  const above = start === head && idx > 0 ? found[idx - 1] : -1;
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

export type Manner = 'gathered' | 'merged' | 'plain';
export type Change = Readonly<{
  base: string;
  hasAbove: boolean;
  hasBelow: boolean;
  manner?: Manner;
  newline: string;
  ours: readonly string[];
  theirs: string;
}>;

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
  const apart = newline + newline;
  const written = (text: string) =>
    linesOf(text.replaceAll('\n', newline)).lines.map((l, i) => ({
      above: i > 0 ? l.above : hasAbove ? apart : '',
      text: l.text,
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
  const content = [...lines.keys()].filter((i) => !extras[i]);
  const oldOf = pairUp(
    olds.map(({ text }) => withoutNum(text)),
    news.map(({ text }) => withoutNum(text))
  );
  const ownOf = pairUp(
    content.map((i) => lettersOf(lines[i].text)),
    olds.map(({ text }) => lettersOf(text))
  ).map((i) => content[i] ?? -1);
  const paired = new Set(ownOf);
  const belongsAbove = (i: number) =>
    !isPlain && i < lines.length && !extras[i] && !paired.has(i);
  const top = lines[0]?.above ?? rest;
  const wider = (o: string, a: string) => (breaksIn(o) >= breaksIn(a) ? o : a);
  let out = '';
  let isEmpty = true;
  let last = -1;
  let next = 0;
  const put = (text: string, at: number, above: string) => {
    out += (isEmpty && !hasAbove ? top : above) + text;
    isEmpty = false;
    last = at;
  };
  const keep = (text: string, at: number, above: string) => {
    const own = lines[at].above;
    put(
      text,
      at,
      at === last + 1 && (!isPlain || last < 0 || extras[last])
        ? own
        : wider(own, above)
    );
    next = at + 1;
  };
  const keepExtras = (end: number) => {
    for (let at = next; at < end; at += 1) {
      if (extras[at]) keep(lines[at].text, at, apart);
    }
  };
  if (!hasAbove || content.length) {
    keepExtras(content.at(manner === 'gathered' ? -1 : 0) ?? lines.length);
  }
  for (const [i, { above, text }] of news.entries()) {
    const old = manner === 'gathered' ? undefined : olds[oldOf[i]];
    const at = old ? ownOf[oldOf[i]] : -1;
    if (at >= 0) keepExtras(at);
    const belowExtra = extras[last];
    const space = belowExtra ? wider(apart, above) : above;
    if (!old || at < 0) {
      if (!isPlain && old?.text === text) continue;
      put(text, Number.NaN, space);
      continue;
    }
    if (isPlain) {
      const own = lines[at].above;
      put(
        text,
        at,
        above === old.above &&
          breaksIn(space) > 1 &&
          breaksIn(own) > breaksIn(space)
          ? own
          : space
      );
    } else {
      const own = mergeLine(lines[at].text, old.text, text);
      if (above === old.above || belowExtra) keep(own, at, space);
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

const ITEM_RE = /(?:([-+*])|(\d{1,9})([.)]))([ \t]*)/y;

export const styleOf = (tree: IrRoot, source: string): WriterStyleOptions => {
  const style: {
    -readonly [K in keyof WriterStyleOptions]: WriterStyleOptions[K];
  } = {};
  const tags = new Map<string, TagLayout>();
  const visit = (node: IrNode, quotes: number) => {
    const raw = source
      .slice(node.position?.start.offset ?? 0, node.position?.end.offset ?? 0)
      .trimEnd();
    const [mark] = raw;
    if (node.type === 'code' && (mark === '`' || mark === '~')) {
      style.fence ??= mark;
    } else if (
      (node.type === 'emphasis' || node.type === 'strong') &&
      (mark === '*' || mark === '_')
    ) {
      style[node.type] ??= mark;
    } else if (node.type === 'heading') {
      const under = mark !== '#';
      if ((node.depth ?? 1) < 3) style.setext ??= under;
      if (!under) style.closeAtx ??= /[ \t]#+$/.test(raw);
    } else if (node.type === 'list') {
      const marks = (node.children ?? [])
        .slice(0, 2)
        .map((it) => match(ITEM_RE, source, it.position?.start.offset ?? 0));
      const [mRaw = '', bullet, , delim, space] = marks[0] ?? [];
      if (bullet) style.bullet ??= bullet as '*' | '+' | '-';
      if (delim) style.bulletOrdered ??= delim as ')' | '.';
      if (space) {
        style.listItemIndent ??=
          space.length > 1 && mRaw.length % 4 === 0 ? 'tab' : 'one';
      }
      if (delim && marks[1]) {
        style.incrementListMarker ??= marks[0]?.[2] !== marks[1][2];
      }
    } else if (
      node.type === 'mdxJsxFlowElement' ||
      node.type === 'mdxJsxTextElement'
    ) {
      const start = node.children?.[0]?.position?.start;
      const name = node.name ?? '';
      if (start && node.position && !tags.has(name)) {
        const lines = source
          .slice(node.position.start.offset, start.offset)
          .split(/\r\n?|\n/)
          .map((l) => l.replace(new RegExp(`^(?:[ \\t]*>){0,${quotes}}`), ''));
        const [above, own] = lines.slice(-2);
        if (own === undefined || own.trim()) {
          tags.set(name, { gap: '', indent: '' });
        } else {
          const w = Math.max(0, start.column - node.position.start.column);
          tags.set(name, {
            gap: above.trim() ? '\n' : '\n\n',
            indent: own.slice(own.length - Math.min(w, own.length)),
          });
        }
      }
    } else if (node.type === 'table') {
      const rows = raw.split(/\r\n?|\n/).map((r) => r.trim().length);
      style.tablePipeAlign ??= rows.every((len) => len === rows[0]);
    } else if (
      node.type === 'thematicBreak' &&
      (mark === '*' || mark === '-' || mark === '_')
    ) {
      style.rule ??= mark;
      style.ruleRepetition ??= raw.split(mark).length - 1;
      style.ruleSpaces ??= /[ \t]/.test(raw);
    }
    const inner = quotes + (node.type === 'blockquote' ? 1 : 0);
    for (const c of node.children ?? []) visit(c, inner);
  };
  visit(tree, 0);
  if (tags.size) style.tags = Object.fromEntries(tags);
  return style;
};
