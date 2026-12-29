import { namedEntity } from '#markdown-entities-source';

export const [SPACE, PUNCT, CJK] = [1, 2, 4];
const WIDE =
  /[\u{E0100}-\u{E01EF}\p{scx=Han}\p{scx=Hira}\p{scx=Kana}\p{scx=Hang}\p{scx=Bopo}\u3000-\u303F\uFF00-\uFFEF]/u;

/** Class of one code point: whitespace or punctuation, plus a CJK bit. */
const classOf = (code: number): number => {
  const ch = String.fromCodePoint(code);

  if (/\s/.test(ch)) return SPACE;

  return (/[\p{P}\p{S}]/u.test(ch) ? PUNCT : 0) | (WIDE.test(ch) ? CJK : 0);
};
const ascii = Array.from({ length: 128 }, (_, code) =>
  /*#__PURE__*/
  classOf(code)
);
const classify = (code: number) => ascii[code] ?? classOf(code);

/** The class of the character that starts or ends at `at`, or of a space. */
export const kindAt = (s: string, at: number): number => {
  const pair = s.codePointAt(at - 1) ?? 0;

  return classify(pair > 0xff_ff ? pair : (s.codePointAt(at) ?? 10));
};

/** Whether a mark can open before `own`, or close after it. */
export const flanks = (own: number, other: number, wide: number): boolean =>
  !(own & SPACE) &&
  (!(own & PUNCT) || !!((own & wide) | (other & (SPACE | PUNCT | wide))));

export const isBlank = (code: number) => code === 32 || code === 9;
export const isPunct = (code: number) => ascii[code] === PUNCT;
export const isAlpha = (code: number) => (code | 32) > 96 && (code | 32) < 123;

export const match = (pattern: RegExp, s: string, at: number) => {
  pattern.lastIndex = at;

  return pattern.exec(s);
};

/** How many characters a pattern takes at `at`. */
export const sizeAt = (pattern: RegExp, s: string, at: number): number =>
  match(pattern, s, at)?.[0].length ?? 0;

export const skipBlank = (s: string, at: number): number => {
  let to = at;

  while (isBlank(s.charCodeAt(to))) to += 1;

  return to;
};

/** Layout is ASCII. Any other space, such as U+00A0, is text. */
const isLayout = (code: number) =>
  code === 32 || code === 9 || code === 10 || code === 13;

export const trimEnd = (s: string): string => {
  let to = s.length;

  while (isLayout(s.charCodeAt(to - 1))) to -= 1;

  return s.slice(0, to);
};

export const trim = (s: string): string => {
  let from = 0;

  while (isLayout(s.charCodeAt(from))) from += 1;

  return trimEnd(s.slice(from));
};

/** Whether code drops one space at each end. */
export const isPadded = (s: string): boolean =>
  s.startsWith(' ') && s.endsWith(' ') && /[^ ]/.test(s);

/** Controls, surrogates and noncharacters, which no document may hold. */
const UNUSABLE = /[^\P{Cc}\t\n\f\r]|[\p{Cs}\p{Noncharacter_Code_Point}]/u;
const ENTITY = /&(?:#x([\da-f]{1,6})|#(\d{1,7})|([a-z][a-z\d]{1,31}));/iy;

/** What was asked before, because a browser is slow to look up an entity. */
const known = new Map<string, string | null>();

export const entityAt = (s: string, at: number) => {
  const found = match(ENTITY, s, at);

  if (!found) return null;
  const [raw, hex, decimal, name] = found;
  const to = at + raw.length;

  if (!name) {
    const code = hex ? Number.parseInt(hex, 16) : Number(decimal);
    const value = code <= 0x10_ff_ff ? String.fromCodePoint(code) : '\0';

    return { to, value: UNUSABLE.test(value) ? '\uFFFD' : value };
  }
  let value = known.get(name);

  if (value === undefined) {
    value = namedEntity(name);
    // No document has this many names, so only noise can fill the table.
    if (known.size < 4096) known.set(name, value);
  }

  return value === null ? null : { to, value };
};

export const unescape = (s: string): string =>
  s.replace(
    /\\([!-/:-@[-`{-~])|&[#\w]+;/g,
    (raw, mark) => mark ?? entityAt(raw, 0)?.value ?? raw
  );

/** Labels match without case, and with inner whitespace collapsed. */
export const normalizeLabel = (label: string): string =>
  trim(label.replace(/[ \t\r\n]+/g, ' '))
    .toLowerCase()
    .toUpperCase();

export type TagKind = 'block' | 'inline';

/** How a link without its end shows while more source may follow. */
export type OpenLinks = 'placeholder' | 'text';

/** Grammar switches. Every sink reads the same record, so none can drift. */
export type Syntax = Readonly<{
  autolinks?: boolean;
  cjk?: boolean;
  /** The text for a shortcode, given its name without the colons. */
  emoji?: (name: string) => string | undefined;
  footnotes?: boolean;
  /** Two equal signs around a text highlight it. */
  highlight?: boolean;
  /** An asterisk between digits or beside a slash is text, as in `2*3` or `src/*`. */
  literalStars?: boolean;
  math?: boolean;
  mdx?: boolean;
  /** Whether one dollar sign may open math. Two always may. */
  singleDollar?: boolean;
  strike?: boolean;
  tables?: boolean;
  /** Names that features registered as tags. Every other `<` is CommonMark. */
  tags?: ReadonlyMap<string, TagKind>;
  tasks?: boolean;
  wikilinks?: boolean;
}>;

export const commonmark: Syntax = {};

/** HTML that is not a tag, for blocks and for inline text: start and end. */
export const MARKUP: ReadonlyArray<readonly [RegExp, RegExp]> = [
  [/<!--/y, /-->/g],
  [/<\?/y, /\?>/g],
  [/<![a-z]/iy, />/g],
  [/<!\[CDATA\[/y, /\]\]>/g],
];

export type Definition = Readonly<{ title?: string; url: string }>;

/** What a footnote label such as `^1` stands for among the links. */
export const NOTE: Definition = { url: '' };

/** What inline text may refer to. `seen` hears each label a scan asks for. */
export type References = {
  links: Map<string, Definition>;
  /** The spelling of each footnote label where it is defined. */
  notes: Map<string, string>;
  seen?: (label: string) => void;
};

/** What a text defines itself, behind what the text above it defines. */
class Layer<TValue> extends Map<string, TValue> {
  private readonly above: ReadonlyMap<string, TValue>;

  constructor(above: ReadonlyMap<string, TValue>) {
    super();
    this.above = above;
  }

  override get(key: string) {
    return this.above.get(key) ?? super.get(key);
  }

  override has(key: string) {
    return this.above.has(key) || super.has(key);
  }
}

/** Definitions of a text, which stands below the text that defines `above`. */
export const references = (above?: References): References => ({
  links: above ? new Layer(above.links) : new Map(),
  notes: above ? new Layer(above.notes) : new Map(),
});

/** What stands between the brackets of a footnote, its caret included. */
const NOTE_LABEL = String.raw`\^(?:\\[[\]\\]|\\(?![[\]\\])|[^\\[\] \t\r\n]){1,999}`;
export const NOTE_MARK = new RegExp(String.raw`\[(${NOTE_LABEL})\]:`, 'y');
export const NOTE_TEXT = new RegExp(`^${NOTE_LABEL}$`);

/** Where the line of `at` starts. */
export const lineStart = (text: string, at: number): number => {
  let from = at;

  while (from > 0 && !/[\n\r]/.test(text[from - 1])) from -= 1;

  return from;
};

/** Source over several lines, with the line endings of a document. */
export const unixLines = (s: string): string =>
  s.replace(/\r\n?/g, '\n').replaceAll('\0', '\uFFFD');

export type TagAttribute =
  | Readonly<{
      name: string;
      type: 'mdxJsxAttribute';
      value:
        | Readonly<{
            type: 'mdxJsxAttributeValueExpression';
            value: string;
          }>
        | string
        | null;
    }>
  | Readonly<{ type: 'mdxJsxExpressionAttribute'; value: string }>;

export type Tag = Readonly<{
  attributes: TagAttribute[];
  closing: boolean;
  empty: boolean;
  /** Empty for a fragment. */
  name: string;
  to: number;
}>;

/** The character references that the attribute writer emits. */
const ATTRIBUTE_ENTITY =
  /&(?:#(\d+)|#[xX]([\dA-Fa-f]+)|(amp|apos|gt|lt|quot));/g;
const ATTRIBUTE_NAMES: Readonly<Record<string, string>> = {
  amp: '&',
  apos: "'",
  gt: '>',
  lt: '<',
  quot: '"',
};
const decodeAttribute = (value: string) =>
  value.replace(ATTRIBUTE_ENTITY, (raw, decimal, hex, name) => {
    if (name) return ATTRIBUTE_NAMES[name] ?? raw;
    const code = decimal
      ? Number.parseInt(decimal, 10)
      : Number.parseInt(hex, 16);

    return code <= 0x10_ff_ff ? String.fromCodePoint(code) : raw;
  });
const REGISTERED_HEAD = /<(\/)?([A-Za-z][\w-]*)(?=[ \t\r\n/>]|$)/y;
const REGISTERED_ATTRIBUTE =
  /[ \t]+(?:([A-Za-z_:][\w:.-]*)(?:[ \t]*=[ \t]*(?:"([^"\r\n]*)"|'([^'\r\n]*)'|([^ \t\r\n"'<=>`]+)))?)?/y;

/** Whether a registered name stands behind the `<` at `at`, even in no whole tag. */
export const isTagAhead = (s: string, at: number, { tags }: Syntax): boolean =>
  !!tags?.has(match(REGISTERED_HEAD, s, at)?.[2] ?? '');

const TAG_NAME = /<\/?([A-Za-z][\w-]*)?/y;

/** Whether the text from `at` to its end may still become a tag. */
export const mayBecomeTag = (
  s: string,
  at: number,
  { mdx, tags }: Syntax
): boolean => {
  if (s.length - at > 256 || /[\r\n>]/.test(s.slice(at))) return false;
  const [head = '', name = ''] = match(TAG_NAME, s, at) ?? [];

  if (!head) return false;
  if (at + head.length < s.length) {
    return !!name && (!!mdx || !!tags?.has(name));
  }

  return !!mdx || [...(tags?.keys() ?? [])].some((tag) => tag.startsWith(name));
};

/** Reads a registered tag, which stands on one line and has no expressions. */
export const registeredTagAt = (
  s: string,
  at: number,
  { tags }: Syntax
): Tag | null => {
  const [head = '', slash, name = ''] = match(REGISTERED_HEAD, s, at) ?? [];

  if (!tags?.has(name)) return null;
  const attributes: TagAttribute[] = [];
  let to = at + head.length;

  for (;;) {
    const found = match(REGISTERED_ATTRIBUTE, s, to);

    if (!found) break;
    const [raw, key, double, single, bare] = found;

    to += raw.length;
    if (!key) continue;
    if (slash) return null;
    const value = double ?? single ?? bare;

    attributes.push({
      name: key,
      type: 'mdxJsxAttribute',
      value: value === undefined ? null : decodeAttribute(value),
    });
  }
  const empty = !slash && s[to] === '/';

  if (empty) to += 1;
  if (s[to] !== '>') return null;

  return { attributes, closing: !!slash, empty, name, to: to + 1 };
};

export const VALUE_TEXT = String.raw`"[^"]*"|'[^']*'|[^\s"'=<>\x60]+?(?=\s|\/?>)`;
/** A whole HTML tag. Its attributes stay source text, so they need no names. */
export const HTML_TAG = new RegExp(
  String.raw`<(?:[a-z][a-z\d-]*(?:[ \t\n]+[a-z_:][\w.:-]*(?:[ \t\n]*=[ \t\n]*(?:${VALUE_TEXT}))?){0,9999}[ \t\n]*\/?|\/[a-z][a-z\d-]*[ \t\n]*)>`,
  'iy'
);

const EMAIL_DOMAIN = /[\w-]*(?:\.[a-z\d][\w-]*)+/iy;

/** The address around the `@` at `at`, inside the plain text `[lo, hi)`. */
export const emailAt = (s: string, at: number, lo: number, hi: number) => {
  let from = at;

  while (from > lo && /[\w.+-]/.test(s[from - 1])) from -= 1;
  const domain = match(EMAIL_DOMAIN, s.slice(at + 1, hi), 0)?.[0];

  if (from === at || !domain) return null;
  let to = at + 1 + domain.length;

  if (!isAlpha(s.charCodeAt(to - 1))) return null;
  const before = s.slice(Math.max(lo, from - 8), from);
  const scheme = /(?:^|[^a-z\d])(mailto:|xmpp:)$/i.exec(before)?.[1];

  if (!scheme) return { from, to, url: `mailto:${s.slice(from, to)}` };
  from -= scheme.length;
  // Only a chat address has a resource after its host.
  if (scheme.length < 6) {
    to += sizeAt(/\/[\w@.-]*[a-z\d]/iy, s.slice(to, hi), 0);
  }

  return { from, to, url: s.slice(from, to) };
};

/** Other parsers stop their check of the host at the first other letter. */
const HOST = /[\w.-]*/y;
/** Punctuation up to the end of the word belongs to the sentence. */
const TRAILING = /[?!.,:;*_~"')]*(?=[\s<]|$)/y;

/** The underscore in the last two segments of a host, which GFM forbids. */
const badMark = (s: string, from: number): number => {
  const host = s.slice(from, from + sizeAt(HOST, s, from));
  let to = host.length;

  // A final dot counts as a segment only when the address goes on after it.
  if (match(TRAILING, s, from + to)) {
    while (host[to - 1] === '.') to -= 1;
    while (host[to - 1] === '_') to -= 1;
  }
  const last = host.slice(0, to).split('.').slice(-2).join('.');
  const mark = last.lastIndexOf('_');

  return mark === -1 ? -1 : from + to - last.length + mark;
};

/** Drops punctuation, closing brackets and entities that end a sentence. */
const trimTail = (text: string): string => {
  let to = text.length;
  let extra = text.split(')').length - text.split('(').length;

  for (;;) {
    const end = text.slice(Math.max(0, to - 40), to);
    const [mark] = /(?:&[a-z]+;|[?!.,:;*_~"')])$/i.exec(end) ?? [];

    if (!mark || (mark === ')' && extra < 1)) return text.slice(0, to);
    if (mark === ')') extra -= 1;
    to -= mark.length;
  }
};

/** A text up to a bracket that closes one before it. */
const beforeBracket = (text: string): string => {
  let depth = 0;

  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === '[') depth += 1;
    else if (text[i] === ']') {
      if (!depth) return text.slice(0, i);
      depth -= 1;
    }
  }

  return text;
};

/**
 * The GFM literal link around the mark at `at`, or the mark that spoils it. With
 * `hi`, it stands in brackets and ends before both.
 */
export const autolinkAt = (s: string, at: number, lo: number, hi?: number) => {
  const isColon = s[at] === ':';

  if (isColon && !s.startsWith('//', at + 1)) return null;
  const start = isColon
    ? /(?:^|[^a-z])(https?|ftp)$/i
    : /(?:^|[\s(*[_~])(www)$/i;
  const head = start.exec(s.slice(Math.max(0, at - 6), at));
  const from = at - (head?.[1].length ?? 0);
  const host = at + (isColon ? 3 : 1);
  const starts = isColon ? /^[^\s\p{P}$+<=>^`|~]/u : /^[^\n]/;

  if (!head || from < lo || !starts.test(s.slice(host, host + 2))) return null;
  const bad = badMark(s, host);

  if (bad >= 0) return bad;
  const raw = s.slice(from, from + sizeAt(/[^\s<]*/y, s, from));
  const text = trimTail(
    hi === undefined ? raw : beforeBracket(raw.slice(0, hi - from))
  );

  if (from + text.length < host) return null;

  return {
    from,
    to: from + text.length,
    url: isColon ? text : `http://${text}`,
  };
};
