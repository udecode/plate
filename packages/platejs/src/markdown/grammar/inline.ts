import * as J from './jsx';
import * as T from './text';

/** Marks that pair only with a run of the same size. */
const EQUAL = { '=': 'highlight', '~': 'strike' } as const;
type EqualMark = keyof typeof EQUAL;
export type SpanKind =
  | (typeof EQUAL)[EqualMark]
  | 'bold'
  | 'image'
  | 'italic'
  | 'link'
  | 'tag';
type Standard = 'autolink' | 'break' | 'char' | 'code' | 'html' | 'tag';
export type AtomKind = 'expression' | 'math' | 'note' | 'wikilink' | Standard;
type Range = { from: number; tag?: T.Tag; to: number };

/** A token with no Markdown inside. Only `open` to `close` stays visible. */
export type Atom = Range & {
  close: number;
  kind: AtomKind;
  open: number;
  value: string;
};

/** One end of a span. `label` is set when the text is its own label. */
export type Edge = Partial<T.Definition> &
  Range & {
    kind: SpanKind;
    label?: string;
    opens: boolean;
  };

/** Every consumer of inline Markdown receives the same ordered events. */
export type InlineSink = {
  atom: (atom: Atom) => void;
  close: (edge: Edge) => void;
  open: (edge: Edge) => void;
  text: (from: number, to: number) => void;
};

/** One delimiter run. Closers use it from the left, openers from the right. */
type Run = {
  readonly canClose: boolean;
  readonly canOpen: boolean;
  readonly edges: Edge[];
  readonly from: number;
  left: number;
  readonly mark: string;
  next: Run | null;
  prev: Run | null;
  right: number;
  readonly size: number;
};

type Opener = { run: Run | null; token: number };
type OpenTag = Opener & { edge: Edge; name: string };
/** An opening bracket. `nested` text cannot be a link label. */
type Bracket = Opener & { from: number; image: boolean; nested?: boolean };

/** What a formula has and prose does not: a command, or something set high or low. */
const LATEX = /\\[a-z]|\^|_\{/i;

/**
 * Whether two single dollar signs around `value` are text, such as two prices. A
 * formula has a space inside of both signs or of none, unless it has some LaTeX.
 */
const isProse = (before: string, value: string, after: string): boolean => {
  const first = /^[\t-\r ]/.test(value);
  const last = /[\t-\r ]$/.test(value);

  if (/^\d/.test(after)) return true;
  if (first !== last) return !LATEX.test(value);

  return first && (/\w/.test(before) || /^(?:\w|[ \t]\d)/.test(after));
};

/** Text behind a dollar sign that is a formula, although nothing ends it yet. */
const OPEN_MATH = /^(?=[a-z\d(\\[{-])(?=.*[a-z\\]).*\S$/i;
const PRICE =
  /^\d[\d,]*(?:\.\d+)?(?:[kmbt%]|\s*[-–/]\s*\d[\d,]*(?:\.\d+)?[kmbt%]?)?(?=[\s.,;:!?)/-]|$)/i;

/** Whether asterisks between two characters multiply or stand for a file name. */
const isLiteral = (before: string, after: string): boolean =>
  before === '/' || after === '/' || (/\d/.test(before) && /\d/.test(after));

/** A token that math may hide only together with its `mate`, or never without one. */
type Hidden = { at: number; mate: number };

const ANGLE_LINK =
  /<(?:([a-z][a-z\d.+-]{1,31}:[^<>\0-\u0020]*)|([\w.!#$%&'*+/=?^`{|}~-]+@[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?(?:\.[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?)*))>/iy;
const VOID_TAG = /^(?:br|hr|img|input|wbr)$/;
const DESTINATION = /<((?:\\.|[^\\<>\n])*)>/y;
const TITLE = /"(?:\\.|[^\\"])*"|'(?:\\.|[^\\'])*'|\((?:\\.|[^\\()])*\)/sy;
const LABEL = /\[((?:\\.|[^\\[\]]){0,999})\]/sy;
/** The target of a link up to the end of the text, with a title or without. */
const OPEN_TARGET =
  /\(\s*(?:<[^<>\n]*|[^\s<>]*(?:\s+(?:"(?:\\.|[^\\"])*(?:"\s*)?|'(?:\\.|[^\\'])*(?:'\s*)?|\((?:\\.|[^\\()])*(?:\)\s*)?)?)?)$/sy;
/** A title behind an address, without its end. */
const OPEN_TITLE = /^[ \t]+["'(][^\n]*$/;
const OPEN_ANGLE_LINK = /<[a-z][a-z\d.+-]{1,31}:[^<>\0-\u0020]*$/iy;
const SHORTCODE = /:(\+1|[\w-]+):/y;
/** `[target]]` or `[target|alias]]`, but not the text of a normal link. */
const WIKILINK =
  /\[((?:\\[^\0\t\n\r[\]`]|[^\0\t\n\r\\[\]`])+)\]\](?!\(|\[(?!\[))/y;

/** The parts of a wikilink, and where its alias starts. */
type WikiTarget = Readonly<{
  alias?: string;
  /** Where the alias starts, or 0 without one. */
  aliasFrom: number;
  blockId?: string;
  heading?: string;
  target: string;
}>;

/** Reads what stands between the brackets. A blank part makes it text. */
export const readWikilink = (raw: string): WikiTarget | null => {
  // A table escapes its pipes, so either form starts the alias.
  const pipe = /\\?\|/.exec(raw);
  const path = pipe ? raw.slice(0, pipe.index) : raw;
  const aliasFrom = pipe ? pipe.index + pipe[0].length : 0;
  const alias = pipe ? raw.slice(aliasFrom).trim() : undefined;
  const hash = path.indexOf('#');
  const target = (hash === -1 ? path : path.slice(0, hash)).trim();
  const place = hash === -1 ? undefined : path.slice(hash + 1).trim();
  const isBlock = place?.startsWith('^');
  const name = place?.replace(/^\^\s*/, '');

  if (!target || alias === '' || name === '' || alias?.includes('|')) {
    return null;
  }

  return {
    ...(alias === undefined ? {} : { alias }),
    aliasFrom,
    ...(name === undefined ? {} : { [isBlock ? 'blockId' : 'heading']: name }),
    target,
  };
};

const targetAt = (s: string, at: number) => {
  const angle = T.match(DESTINATION, s, at);

  if (angle) return { to: at + angle[0].length, url: T.unescape(angle[1]) };
  let to = at;

  for (let depth = 0; ; to += 1) {
    const c = s.charCodeAt(to);

    if (c === 92 && T.isPunct(s.charCodeAt(to + 1))) to += 1;
    else if (c === 40) {
      depth += 1;
      if (depth > 32) return null;
    } else if (c === 41 && depth) depth -= 1;
    else if (c === 41 || !(c > 32 && c !== 127)) {
      if (depth || (to === at && c !== 41) || s[at] === '<') return null;

      return { to, url: T.unescape(s.slice(at, to)) };
    }
  }
};

const titleAt = (s: string, at: number) => {
  const [raw] = T.match(TITLE, s, at) ?? [];

  if (!raw) return null;
  // Live text still has the indent that blocks take off a line.
  const title = T.unescape(raw.slice(1, -1).replace(/\n[ \t]+/g, '\n'));

  // An empty title says as much as none.
  return { title: title || undefined, to: at + raw.length };
};

const skipWhite = (s: string, at: number) => at + T.sizeAt(/[ \t\n]*/y, s, at);

/** With `open`, more text may follow on the last line, so its address may change. */
const readDefinition = (
  s: string,
  links: T.References['links'],
  open?: T.OpenLinks
) => {
  const [head = '', name = ''] = T.match(LABEL, s, 0) ?? [];
  const label = T.normalizeLabel(name);

  if (!label || s[head.length] !== ':') return 0;
  const target = targetAt(s, skipWhite(s, head.length + 1));

  if (!target || /[^ \t\n]/.test(s[target.to] ?? ' ')) return 0;
  const lineEnd = (from: number) =>
    from + (T.match(/[ \t]*(?:\n|$)/y, s, from)?.[0].length ?? -from);
  const at = skipWhite(s, target.to);
  const title = at > target.to ? titleAt(s, at) : null;
  // A bad title on its own line is content, so the definition ends before it.
  const full = title ? lineEnd(title.to) : 0;
  const to = full || lineEnd(target.to);

  // A title that has no end yet belongs to the address on its line.
  const isOpen =
    !!open && (to === s.length || (!to && OPEN_TITLE.test(s.slice(target.to))));
  const definition = isOpen
    ? open === 'placeholder' && { url: '#' }
    : to && { ...(full ? { title: title?.title } : {}), url: target.url };

  if (definition && !links.get(label)) links.set(label, definition);

  return isOpen ? s.length : to;
};

export const readDefinitions = (
  s: string,
  links: T.References['links'],
  open?: T.OpenLinks
) => {
  for (let at = 0; ;) {
    const from = T.skipBlank(s, at);
    const size =
      s[from] === '[' ? readDefinition(s.slice(from), links, open) : 0;

    if (!size) return at;
    at = from + size;
  }
};

/** Records what a text opens with, as the block parser would. */
export const readHead = (
  s: string,
  syntax: T.Syntax,
  { links, notes }: T.References
) => {
  // Deeper text is code, but not in MDX.
  if (!syntax.mdx && /^(?: {4}| {0,3}\t)/.test(s)) return 0;
  for (let at = 0; ;) {
    const from = T.skipBlank(s, at);
    const note = syntax.footnotes && T.match(T.NOTE_MARK, s, from);

    if (!note) return at + readDefinitions(s.slice(at), links);
    const label = note[1];
    const key = T.normalizeLabel(label);

    links.set(key, T.NOTE);
    if (!notes.has(key)) notes.set(key, label.slice(1));
    at = T.skipBlank(s, from + note[0].length);
  }
};

const isEqualMark = (mark: string): mark is EqualMark => mark in EQUAL;

/** Equal sizes, or CommonMark's rule of three for emphasis. */
const fits = (opener: Run, closer: Run): boolean => {
  if (opener.mark !== closer.mark || !opener.canOpen) return false;
  if (isEqualMark(opener.mark)) return opener.size === closer.size;
  const isFree = !(closer.canOpen || opener.canClose) || closer.size % 3 === 0;

  return isFree || (opener.size + closer.size) % 3 !== 0;
};

export type InlineScanner = Readonly<{
  refs: T.References;
  /** With `unfinished`, more text may follow, so what is open ends at the end. */
  scan: (text: string, sink: InlineSink, unfinished?: T.OpenLinks) => void;
  syntax: T.Syntax;
}>;

/**
 * The single inline grammar. A sink decides what its events become. With `inMath`, a
 * brace that is LaTeX starts no expression.
 */
export const inlineScanner = (
  syntax: T.Syntax,
  refs: T.References,
  inMath = false
): InlineScanner => {
  let s = '';
  let unfinished: T.OpenLinks | undefined;
  let tokens: Array<Atom | Edge | Run | null> = [];
  let first: Run | null = null;
  let last: Run | null = null;
  let brackets: Bracket[] = [];
  /** Brackets below this index stand before a link, so they cannot open one. */
  let linked = 0;
  let tags: OpenTag[] = [];
  /** How many tags of each name are open, so a stray end costs no search. */
  let names = new Map<string, number>();
  /** End of the last token that is not a delimiter run. */
  let floor = 0;
  /** No address starts before this mark in a host. */
  let spoiled = 0;
  /** Marks of addresses that wait until the marks and brackets around them pair. */
  let late: number[] = [];
  /** Terminators that this text does not contain after the scan position. */
  let missing = new Set<unknown>();
  let lastTicks: Map<number, number> | null = null;
  let braces: J.Braces | null = null;
  /** Dollar signs that would end math, if their first one were no price. */
  let seconds = new Set<number>();
  let groups: ReturnType<typeof readGroups> | null = null;
  let hidden: Hidden[] | null = null;
  /** This grammar without math. */
  let plain: InlineScanner | null = null;
  const { autolinks, emoji, footnotes, literalStars, mdx, strike } = syntax;
  const wide = syntax.cjk ? T.CJK : 0;

  const push = (token: Atom | Edge | null, to: number): number => {
    tokens.push(token);
    floor = to;

    return to;
  };
  const atom = (
    kind: AtomKind,
    from: number,
    to: number,
    value = s.slice(from, to),
    open = from,
    close = to,
    tag?: T.Tag
  ) => push({ close, from, kind, open, tag, to, value }, to);
  /** Shows nothing for the rest of the text, which means nothing yet. */
  const hide = (from: number): number => atom('char', from, s.length, '');
  const lineBreak = (start: number, newline = start): number => {
    const isEscaped = newline > start;
    let from = start;

    if (!isEscaped) {
      while (from > floor && T.isBlank(s.charCodeAt(from - 1))) from -= 1;
    }
    const to = T.skipBlank(s, newline + 1);
    const isHard = isEscaped || / {2}$/.test(s.slice(from, newline));

    return atom(
      isHard ? 'break' : 'char',
      from,
      to,
      '\n',
      newline,
      newline + 1
    );
  };
  const backslash = (at: number): number => {
    if (unfinished && at + 1 === s.length) return hide(at);
    if (s[at + 1] === '\n') return lineBreak(at, at + 1);
    if (!T.isPunct(s.charCodeAt(at + 1))) return at + 1;

    return atom('char', at, at + 2, s[at + 1], at + 1);
  };
  const delimiters = (from: number): number => {
    const mark = s[from];
    let to = from + 1;

    while (s[to] === mark) to += 1;
    if (mark === '~' && to - from > 2) return to;
    if (mark === '=' && to - from !== 2) return to;
    if (
      literalStars &&
      mark === '*' &&
      isLiteral(s.charAt(from - 1), s.charAt(to))
    ) {
      return to;
    }
    let left = from;
    let right = to;

    // Strike marks are transparent to the emphasis marks beside them.
    if (strike && mark !== '~') {
      while (s[left - 1] === '~') left -= 1;
      while (s[right] === '~') right += 1;
    }
    const before = T.kindAt(s, left - 1);
    const after = T.kindAt(s, right);
    const opens = T.flanks(after, before, wide);
    const closes = T.flanks(before, after, wide);
    const isWord = mark === '_';
    const canOpen = opens && (!isWord || !closes || (before & T.PUNCT) !== 0);
    const canClose = closes && (!isWord || !opens || (after & T.PUNCT) !== 0);

    if (!canOpen && !canClose && !(unfinished && to === s.length)) return to;
    const run: Run = {
      canClose,
      canOpen,
      edges: [],
      from,
      left: from,
      mark,
      next: null,
      prev: last,
      right: to,
      size: to - from,
    };

    if (last) last.next = run;
    else first = run;
    last = run;
    tokens.push(run);

    return to;
  };
  const unlink = ({ next, prev }: Run): void => {
    if (prev) prev.next = next;
    else first = next;
    if (next) next.prev = prev;
    else last = prev;
  };
  /** Pairs the runs after `bottom`, then forgets them. Returns those still open. */
  const pair = (bottom: Run | null): Run | null => {
    // Where the search for an opener stops, for each kind of closer.
    const floors: number[] = [];
    let closer = bottom ? bottom.next : first;

    while (closer) {
      const { canClose, canOpen, left, mark, next, size }: Run = closer;
      const kinds = (mark === '*' ? 0 : 6) + (canOpen ? 3 : 0);
      const slot =
        mark === '=' ? 15 : mark === '~' ? 12 + size : kinds + (size % 3);
      const least = floors[slot] ?? 0;
      let opener: Run | null = canClose ? closer.prev : null;

      while (opener && opener !== bottom && opener.from >= least) {
        if (fits(opener, closer)) break;
        opener = opener.prev;
      }
      if (!opener || opener === bottom || opener.from < least) {
        // Nothing before this run can open for a closer of the same shape.
        if (canClose) floors[slot] = closer.from;
        if (!canOpen) unlink(closer);
        closer = next;
        continue;
      }
      const room = opener.right - opener.left;
      // The other mark of a strong end may still follow.
      const equal = isEqualMark(mark) ? EQUAL[mark] : null;
      const isCut =
        !!unfinished &&
        !equal &&
        size === 1 &&
        opener.size === 2 &&
        room === 2 &&
        closer.right === s.length;
      const isStrong = isCut || (room > 1 && closer.right - left > 1);
      const width = equal ? size : isStrong ? 2 : 1;
      const kind = equal ?? (isStrong ? 'bold' : 'italic');
      const to = opener.right;

      opener.right -= width;
      closer.left += isCut ? 1 : width;
      opener.edges.push({ from: opener.right, kind, opens: true, to });
      closer.edges.push({ from: left, kind, opens: false, to: closer.left });
      // Runs between a pair can never match, so drop them all at once.
      opener.next = closer;
      closer.prev = opener;
      if (opener.left === opener.right) unlink(opener);
      if (closer.left < closer.right) continue;
      unlink(closer);
      closer = next;
    }
    const open = bottom ? bottom.next : first;

    if (bottom) bottom.next = null;
    else first = null;
    last = bottom;

    return open;
  };
  /** Ends what the text leaves open, and hides the marks at its end. */
  const finish = (): void => {
    const open: Array<OpenTag | Run> = [];
    const closers: Edge[] = [];
    const settle = (bottom: Run | null): void => {
      const runs: Run[] = [];

      for (let run = pair(bottom); run; run = run.next) runs.push(run);
      open.push(...runs.reverse());
    };
    let end = s.length;
    let count = tokens.length;

    for (const tag of tags.reverse()) {
      settle(tag.run);
      open.push(tag);
    }
    settle(null);
    for (; count > 0; count -= 1) {
      const token = tokens[count - 1];

      if (!token || end === 0) break;
      if ('edges' in token) {
        const isInWord =
          token.mark === '_' &&
          !(T.kindAt(s, token.left - 1) & (T.SPACE | T.PUNCT));

        if (token.right !== end || token.left === end || isInWord) break;
        end = token.left;
        if (end > token.from) break;
      } else if ('value' in token && !token.value && token.to === end) {
        end = token.from;
      } else break;
    }
    tokens.length = count;
    const stop = T.trimEnd(s.slice(0, end)).length;

    for (const entry of open) {
      if ('edge' in entry) {
        tokens[entry.token] = entry.edge;
        closers.push({ ...entry.edge, from: stop, opens: false, to: stop });
        continue;
      }
      const { edges, left, mark, size } = entry;

      // Prose has single tildes, and nobody opens four marks at once.
      if (entry.right >= stop || size > 3 || (mark === '~' && size < 2)) {
        continue;
      }
      while (entry.right > left) {
        const to = entry.right;
        const from = Math.max(left, to - 2);
        const kind = isEqualMark(mark)
          ? EQUAL[mark]
          : to - from > 1
            ? 'bold'
            : 'italic';

        edges.push({ from, kind, opens: true, to });
        closers.push({ from: stop, kind, opens: false, to: stop });
        entry.right = from;
      }
    }
    // Spaces before the hidden marks end the text, so they are hidden as well.
    while (count > 0 && (tokens[count - 1]?.from ?? -1) >= stop) count -= 1;
    tokens.splice(count, tokens.length, ...closers);
    if (stop < s.length) hide(stop);
  };
  /** Code that nothing ends yet. */
  const openCode = (from: number, start: number): number => {
    if (!unfinished) return start;
    if (start === s.length) return hide(from);
    if (start - from > 1) return start;
    const body = s.slice(start);
    const isWord = /[a-z\d]/i.test(s.charAt(from - 1));

    // Over several lines, a stray mark is more likely than long code.
    if (
      /`|^ |\n {0,3}-/.test(body) ||
      (body.includes('\n') && (isWord || body.length > 200))
    ) {
      return start;
    }

    return atom('code', from, s.length, body.replace(/\n[ \t]*/g, ' '), start);
  };
  const code = (from: number): number => {
    const runEnd = (at: number) => at + T.sizeAt(/`+/y, s, at);
    const start = runEnd(from);
    const size = start - from;

    if (lastTicks && (lastTicks.get(size) ?? -1) < start) {
      return openCode(from, start);
    }
    let end = start;

    for (let i = s.indexOf('`', end); i >= 0; i = s.indexOf('`', end)) {
      end = runEnd(i);
      if (end - i !== size) continue;
      const value = s.slice(start, i).replace(/\n[ \t]*/g, ' ');
      const pad = T.isPadded(value) ? 1 : 0;
      const inner = value.slice(pad, value.length - pad);

      return atom('code', from, end, inner, start + pad, i - pad);
    }
    // One failed search indexes every later run, so failures stay linear.
    const runs = [...s.matchAll(/`+/g)];

    lastTicks = new Map(runs.map((run) => [run[0].length, run.index]));

    return openCode(from, start);
  };
  /** For each brace of LaTeX, how many are open after it and where its group ends. */
  const readGroups = () => {
    const depths = new Map<number, number>();
    const ends = new Map<number, number>();
    const starts = new Map<number, number>();
    let depth = 0;

    for (const { 0: brace, index } of s.matchAll(/\\.|[{}]/gs)) {
      if (brace === '{') {
        starts.set(depth, index);
        depth += 1;
      } else if (brace === '}') {
        depth -= 1;
        ends.set(starts.get(depth) ?? -1, index + 1);
      }
      depths.set(index, depth);
    }

    return { depths, ends };
  };
  /** Whether the brace at `at` is LaTeX, as in `x^{'}`. To a script, that prime opens a string. */
  const isGroup = (at: number): boolean =>
    /(?:\\[a-z]+|[_^])$/i.test(s.slice(Math.max(0, at - 20), at));
  /** Where math goes on after the brace at `at`, or -1 before a script with a `$`. */
  const leap = (at: number): number => {
    const to = (braces ??= J.braceMatcher(s))(at + 1);

    if (to < 0) return at + 1;
    if (!s.slice(at, to).includes('$')) return to;
    groups ??= readGroups();
    const { depths, ends } = groups;
    const end = ends.get(at) ?? -1;

    if (isGroup(at)) return end;
    // To a script, two primes are one string that hides what stands between them.
    const isLevel = depths.get(to - 1) === (depths.get(at) ?? 0) - 1;

    return isLevel && end < to ? end : -1;
  };
  /** The tokens that stand here if a dollar sign is only text, the last one first. */
  const readHidden = (): Hidden[] => {
    const found: Hidden[] = [];
    const opened: Hidden[] = [];
    const add = (at: number, mate: number): number => found.push({ at, mate });

    plain ??= inlineScanner({ ...syntax, math: false }, refs, true);
    plain.scan(s, {
      atom({ from, kind, tag, to }) {
        // A tag without its partner may be a sign of less and a sign of more.
        const isFirm = kind === 'code' || (kind === 'tag' && tag?.empty);
        const isLatex = kind === 'expression' || kind === 'html';

        if (kind !== 'char') add(from, isFirm ? -1 : isLatex ? from : to - 1);
      },
      close({ from, kind }) {
        const edge = opened.pop() ?? { at: from, mate: from };
        const isLink = kind === 'link' || kind === 'image';

        if (isLink) edge.mate = from;
        add(from, isLink ? edge.at : kind === 'tag' ? -1 : from);
      },
      open({ from, kind }) {
        opened.push(found[add(from, kind === 'tag' ? -1 : from) - 1]);
      },
      text() {},
    });

    return found.reverse();
  };
  /** Whether math here hides a tag or code, cuts a link, or hides any token if `isLate`. */
  const hides = (from: number, to: number, isLate: boolean): boolean => {
    if (!isLate && !/[<`[\]:@]/.test(s.slice(from, to))) return false;
    hidden ??= readHidden();
    while ((hidden.at(-1)?.at ?? from) < from) hidden.pop();
    for (let i = hidden.length - 1; i >= 0 && hidden[i].at < to; i -= 1) {
      const { mate } = hidden[i];

      if (isLate || mate < from || mate >= to) return true;
    }

    return false;
  };
  /**
   * Pairs a dollar sign with the next one, as other readers do. Prices stay text.
   * Then the second sign is `late`: it may still open LaTeX, or math that hides no token.
   */
  const math = (from: number): number => {
    const start = from + T.sizeAt(/\$+/y, s, from);
    const mark = s.slice(from, start);

    if (mark.length > 2 || missing.has(mark)) return start;
    if (mark === '$' && !syntax.singleDollar) return start;
    const stop = mdx ? /\\.|\$+|\{/gs : /\\.|\$+/gs;
    let end = T.match(stop, s, start);

    while (end && end[0] !== mark) {
      const next = end[0] === '{' ? leap(end.index) : stop.lastIndex;

      if (next < 0) return start;
      stop.lastIndex = next;
      end = stop.exec(s);
    }
    if (!end) {
      const body = s.slice(start);

      missing.add(mark);
      if (
        !unfinished ||
        seconds.has(from) ||
        !OPEN_MATH.test(body) ||
        PRICE.test(body) ||
        hides(from, s.length, false)
      ) {
        return start;
      }

      return atom('math', from, s.length, body, start);
    }
    const { index } = end;
    const isLate = seconds.has(from);
    const inner = s.slice(start, index);
    const value = T.trim(inner);
    const before = s.charAt(from - 1);
    const after = s.slice(index + 1, index + 3);
    const isText =
      mark === '$' &&
      (isProse(before, inner, after) || (isLate && /^\d/.test(value)));

    if (value && !isText && !hides(from, index, isLate && !LATEX.test(value))) {
      return atom('math', from, index + mark.length, value, start, index);
    }
    if (!isLate) seconds.add(index);

    return start;
  };
  const angle = (from: number): number => {
    if (unfinished) {
      if (T.mayBecomeTag(s, from, syntax)) return hide(from);
      // Its marks belong to the address.
      if (T.match(OPEN_ANGLE_LINK, s, from)) return s.length;
    }
    if (mdx) {
      const tag = J.jsxTagAt(s, from, (braces ??= J.braceMatcher(s)));

      if (tag) return tagAt(from, tag);
    } else {
      const tag = T.registeredTagAt(s, from, syntax);

      // Registered tags pair among the nodes of one parent, after the marks do.
      if (tag) {
        return atom('tag', from, tag.to, undefined, from, tag.to, tag);
      }
      const html = T.match(T.HTML_TAG, s, from);

      if (html) return atom('html', from, from + html[0].length);
    }
    const [raw = '', url, email] = T.match(ANGLE_LINK, s, from) ?? [];
    const end = from + raw.length;

    if (raw) {
      const href = url ?? `mailto:${email}`;

      return atom('autolink', from, end, href, from + 1, end - 1);
    }
    const markup = T.MARKUP.find(([start]) => T.match(start, s, from));

    if (!markup || missing.has(markup)) return from + 1;
    // The dashes of `<!-->` both open and close it.
    if (T.match(markup[1], s, from + 2)) {
      return atom('html', from, markup[1].lastIndex);
    }
    missing.add(markup);

    return from + 1;
  };
  const span = (
    { run, token }: Opener,
    open: Edge,
    from: number,
    to: number
  ): number => {
    pair(run);
    tokens[token] = open;

    return push({ ...open, from, opens: false, to }, to);
  };
  const dropTags = (length: number): void => {
    for (const { name } of tags.splice(length)) {
      names.set(name, (names.get(name) ?? 0) - 1);
    }
  };
  /** Pairs tags. One without the other stays opaque source. */
  const tagAt = (from: number, tag: T.Tag): number => {
    const { closing, empty, name, to } = tag;
    const isAlone = !closing && (empty || VOID_TAG.test(name));
    const edge: Edge = { from, kind: 'tag', opens: true, tag, to };

    if (!closing && !isAlone) {
      tags.push({ edge, name, run: last, token: tokens.length });
      names.set(name, (names.get(name) ?? 0) + 1);
    }
    if (!closing || !names.get(name)) {
      const kind = isAlone ? 'tag' : 'html';

      return atom(kind, from, to, undefined, from, to, tag);
    }
    const depth = tags.findLastIndex((open) => open.name === name);
    const opener = tags[depth];

    dropTags(depth);
    while ((brackets.at(-1)?.token ?? 0) > opener.token) brackets.pop();

    return span(opener, opener.edge, from, to);
  };
  const wikilinkAt = (from: number, to: number): number => {
    const [raw, body = ''] = T.match(WIKILINK, s, to) ?? [];
    const wiki = raw && readWikilink(body);

    if (!wiki) return 0;
    const isPlain = s[from] === '[' && !wiki.aliasFrom && !body.includes('#');

    // `[[x]]` with a definition of `x` is a link in brackets.
    if (isPlain) {
      const label = T.normalizeLabel(wiki.target);

      refs.seen?.(label);
      if (refs.links.has(label)) return 0;
    }
    const end = to + raw.length;

    return atom('wikilink', from, end, body, to + 1 + wiki.aliasFrom, end - 2);
  };
  const openBracket = (from: number, to = from + 1): number => {
    const wiki = syntax.wikilinks && wikilinkAt(from, to);

    if (wiki) return wiki;
    const outer = brackets.at(-1);

    if (outer) outer.nested = true;
    linked = Math.min(linked, brackets.length);
    const image = to > from + 1;

    brackets.push({ from, image, run: last, token: tokens.length });

    return push(null, to);
  };
  const closeBracket = (at: number): number => {
    const bracket = brackets.pop();

    if (!bracket) return at + 1;
    const { from, image, nested, run, token } = bracket;
    const start = from + (image ? 2 : 1);
    const text = s.slice(start, at);
    const key =
      footnotes && T.NOTE_TEXT.test(text) ? T.normalizeLabel(text) : '';

    if (key) refs.seen?.(key);
    const note = key && refs.links.get(key) === T.NOTE;
    const isInert = !image && brackets.length < linked;
    // Only the text of an image may look like a note.
    const link = (note && !image) || isInert ? null : linkAt(at, text, nested);

    if (!note && !link) {
      return unfinished && !isInert && T.match(OPEN_TARGET, s, at + 1)
        ? openLink(bracket, at)
        : at + 1;
    }
    dropTags(tags.findLastIndex((open) => open.token <= token) + 1);
    if (!link) {
      pair(run);
      tokens.length = token;

      return atom('note', start - 1, at + 1, text.slice(1), start + 1, at);
    }
    // Links do not nest, but an image may hold one.
    if (!image) linked = brackets.length;
    const kind = image ? 'image' : 'link';
    const edge = { ...link, from, kind, opens: true, to: start } as const;

    return span(bracket, edge, at, link.to);
  };
  /** A link without its end. Its target is not whole, so nothing may load it. */
  const openLink = (bracket: Bracket, at: number): number => {
    const { from, image, run, token } = bracket;
    const to = from + (image ? 2 : 1);

    if (image) {
      pair(run);
      tokens.length = token;

      return hide(from);
    }
    if (to === at) return at + 1;
    linked = brackets.length;
    if (unfinished === 'placeholder') {
      const edge: Edge = { from, kind: 'link', opens: true, to, url: '#' };

      return span(bracket, edge, at, s.length);
    }
    pair(run);
    tokens[token] = {
      close: to,
      from,
      kind: 'char',
      open: from,
      to,
      value: '',
    };

    return hide(at);
  };
  const linkAt = (at: number, text: string, nested?: boolean) => {
    if (s[at + 1] === '(') {
      const target = targetAt(s, skipWhite(s, at + 2));
      let to = target ? skipWhite(s, target.to) : 0;
      const title = target && to > target.to ? titleAt(s, to) : null;

      if (title) to = skipWhite(s, title.to);
      if (target && s[to] === ')') {
        return { title: title?.title, to: to + 1, url: target.url };
      }
    }
    const [raw = '', name] = T.match(LABEL, s, at + 1) ?? [];
    const label = T.normalizeLabel(name || (nested ? '' : text));

    if (!label) return null;
    refs.seen?.(label);
    const found = refs.links.get(label);

    if (!found || found === T.NOTE) return null;

    return {
      ...found,
      label: name ? undefined : label,
      to: at + 1 + raw.length,
    };
  };
  const waits = (at: number): number => {
    late.push(at);

    return at + 1;
  };
  const literalLink = (at: number): number => {
    // A bracket may still become a link, and links do not nest.
    if (brackets.length) return waits(at);
    const link = at < spoiled ? null : T.autolinkAt(s, at, floor);

    if (typeof link === 'number') spoiled = link;
    if (!link || typeof link === 'number') return at + 1;
    for (let run = last; run && run.from >= link.from; run = run.prev) {
      tokens.pop();
      unlink(run);
    }

    return atom('autolink', link.from, link.to, link.url);
  };
  const colon = (at: number): number => {
    const to = autolinks ? literalLink(at) : at + 1;

    if (!emoji || to > at + 1) return to;
    const [raw = '', name = ''] = T.match(SHORTCODE, s, at) ?? [];
    const value = raw && emoji(name);

    return value ? atom('char', at, at + raw.length, value) : at + 1;
  };
  const entity = (at: number): number => {
    const found = T.entityAt(s, at);

    return found ? atom('char', at, found.to, found.value) : at + 1;
  };
  const expression = (at: number): number => {
    if (inMath && isGroup(at)) return at + 1;
    const to = (braces ??= J.braceMatcher(s))(at + 1);

    return to > 0 ? atom('expression', at, to) : at + 1;
  };
  const steps: Record<string, ((at: number) => number) | false | undefined> = {
    '!': (at) => (s[at + 1] === '[' ? openBracket(at, at + 2) : at + 1),
    $: syntax.math && math,
    '&': entity,
    '*': delimiters,
    '.': autolinks && literalLink,
    ':': (autolinks || !!emoji) && colon,
    '<': angle,
    '=': syntax.highlight && delimiters,
    '@': autolinks && waits,
    '[': openBracket,
    '\\': backslash,
    '\n': lineBreak,
    ']': closeBracket,
    _: delimiters,
    '`': code,
    '{': mdx && expression,
    '~': strike && delimiters,
  };
  const byCode = Array.from(
    { length: 128 },
    (_, index) => steps[String.fromCharCode(index)] || null
  );
  const emit = (sink: InlineSink): void => {
    let at = 0;
    let links = 0;
    let next = 0;
    /** The next token that an address cannot hold, and where it starts. */
    let wall = -1;
    let limit = 0;
    const limitFrom = (index: number): number => {
      if (index <= wall) return limit;
      limit = s.length;
      for (wall = index; wall < tokens.length; wall += 1) {
        const token = tokens[wall];
        const edge = token && 'edges' in token ? token.edges[0] : token;

        if (!edge || ('value' in edge && edge.kind === 'char')) continue;
        limit = edge.from;
        break;
      }

      return limit;
    };
    const flush = (end: number, index: number) => {
      // Emphasis is settled by now, so an address never takes its marks.
      for (; next < late.length && late[next] < end; next += 1) {
        const mark = late[next];

        if (links || mark < at) continue;
        const link =
          s[mark] === '@'
            ? T.emailAt(s, mark, at, end)
            : mark < spoiled
              ? null
              : T.autolinkAt(s, mark, at, limitFrom(index));

        if (typeof link === 'number') spoiled = link;
        if (!link || typeof link === 'number') continue;
        const { from, to, url: value } = link;

        if (from > at) sink.text(at, from);
        sink.atom({ close: to, from, kind: 'autolink', open: from, to, value });
        at = to;
      }
      if (end > at) sink.text(at, end);
    };
    const event = (token: Atom | Edge, index: number) => {
      // Links do not nest, so inside one a wikilink is only its source.
      if (links && token.kind === 'wikilink') return;
      flush(token.from, index);
      // An address in brackets has taken it.
      if (token.from < at) return;
      at = token.to;
      if ('value' in token) {
        // Inside a link the outer target wins, so an address is only text.
        const isInner = links > 0 && autolinks && token.kind === 'autolink';

        sink.atom(isInner ? { ...token, value: '' } : token);

        return;
      }
      if (token.kind === 'link') links += token.opens ? 1 : -1;
      if (token.opens) sink.open(token);
      else sink.close(token);
    };

    for (const token of tokens) {
      if (token && 'edges' in token) {
        token.edges.sort((a, b) => a.from - b.from);
      }
    }
    for (const [index, token] of tokens.entries()) {
      if (token && 'edges' in token) {
        for (const edge of token.edges) event(edge, index);
      } else if (token) event(token, index);
    }
    flush(s.length, tokens.length);
  };
  const scan: InlineScanner['scan'] = (text, sink, openLinks) => {
    s = text;
    unfinished = openLinks;
    tokens = [];
    brackets = [];
    tags = [];
    names = new Map();
    missing = new Set();
    seconds = new Set();
    first = null;
    last = null;
    lastTicks = null;
    braces = null;
    groups = null;
    hidden = null;
    floor = 0;
    linked = 0;
    spoiled = 0;
    late = [];
    for (let i = 0; i < s.length;) {
      const step = byCode[s.charCodeAt(i)];

      i = step ? step(i) : i + 1;
    }
    if (unfinished) finish();
    else pair(null);
    spoiled = 0;
    emit(sink);
  };

  return { refs, scan, syntax };
};
