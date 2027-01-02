import { braceMatcher, pieceAfter, pieceAt } from './grammar/jsx';
import {
  isPunct,
  kindAt,
  match,
  PUNCT,
  skipBlank,
  SPACE,
  type Syntax,
} from './grammar/text';

export type UnsafePattern = Readonly<{
  after?: string | null;
  atBreak?: boolean | null;
  before?: string | null;
  character: string;
  inConstruct?: readonly string[] | string | null;
  notInConstruct?: readonly string[] | string | null;
}>;
export type SafeConfig = Readonly<{
  after?: string;
  before?: string;
  encode?: readonly string[];
}>;
export type EscapeStyle = 'every' | 'needed';

const LINE_REST = /[ \t]*(?:[\r\n]|$)/y;

export const keepTagsInLine = (text: string): string => {
  if (!/[\r\n](?:[<{]|$)/.test(text)) return text;
  const braces = braceMatcher(text);
  const parts: string[] = [];
  let done = text.length;
  for (const { 0: ending, index } of [
    ...text.matchAll(/\r\n?|\n/g),
  ].reverse()) {
    const from = index + ending.length;
    let end = from;
    let piece = pieceAt(text, from, braces);
    while (piece.to > 0 && piece.to <= done) {
      end = piece.to;
      piece = pieceAfter(text, piece, braces);
    }
    if (
      skipBlank(text, end) !== done &&
      !(end > from && match(LINE_REST, text, end))
    ) {
      continue;
    }
    let first = index;
    while (text[first - 1] === '\\') first -= 1;
    const isBr = (index - first) % 2 === 1;
    parts.push(text.slice(from, done), isBr ? '<br />' : '&#xA;');
    done = isBr ? index - 1 : index;
  }
  return text.slice(0, done) + parts.reverse().join('');
};

const SPANS = [
  'autolink',
  'destinationLiteral',
  'destinationRaw',
  'reference',
  'titleApostrophe',
  'titleQuote',
];
const LANGS = ['codeFencedLangGraveAccent', 'codeFencedLangTilde'];
const METAS = ['codeFencedMetaGraveAccent', 'codeFencedMetaTilde'];
const ONE_LINE = [...LANGS, ...METAS, 'destinationLiteral', 'headingAtx'];
const TITLES = ['titleApostrophe', 'titleQuote'];
const INDENTED = ['blockquote', 'footnoteDefinition', 'listItem'];

type Sides = Readonly<{ after?: string; before?: string }>;
const inText = (character: string, sides?: Sides): UnsafePattern => ({
  ...sides,
  character,
  inConstruct: 'phrasing',
});
const inMarkup = (character: string, sides?: Sides): UnsafePattern => ({
  ...inText(character, sides),
  notInConstruct: SPANS,
});
const onLine = (character: string, sides?: Sides): UnsafePattern => ({
  ...sides,
  atBreak: true,
  character,
});
const within = (
  inConstruct: readonly string[] | string,
  chars: string,
  sides?: Sides
): UnsafePattern[] =>
  chars.split('').map((character) => ({ ...sides, character, inConstruct }));

const NL = String.raw`[\r\n]`;
const TAG_START = '[!/?A-Za-z]';
let commonmarkCache: readonly UnsafePattern[] | null = null;
const commonmarkPatterns = (): readonly UnsafePattern[] =>
  (commonmarkCache ??= [
    ...within('phrasing', '\t\n ', { after: NL }),
    ...within('phrasing', '\t\r ', { before: NL }),
    inText('\n', { before: String.raw`\n` }),
    inText('\r', { after: String.raw`\r` }),
    ...within(LANGS, '\t '),
    ...within(ONE_LINE, '\r\n'),
    ...within('headingAtx', '#', { after: `(?:${NL}|$)` }),
    ...within(
      [
        ...LANGS,
        ...METAS,
        ...TITLES,
        'destinationLiteral',
        'destinationRaw',
        'phrasing',
      ],
      '&',
      { after: '[#A-Za-z]' }
    ),
    ...within('titleQuote', '"'),
    ...within('titleApostrophe', "'"),
    ...within('destinationRaw', '()'),
    ...within('destinationRaw', '<', { before: '[( ]' }),
    ...within('destinationLiteral', '<>'),
    ...within(['label', 'reference'], '[]'),
    ...within(['codeFencedLangGraveAccent', 'codeFencedMetaGraveAccent'], '`'),
    ...within(
      'autolink',
      `${Array.from({ length: 33 }, (_, c) => String.fromCharCode(c)).join('')}<>\u007F`
    ),
    inText('\\', { after: NL }),
    inMarkup('!', { after: String.raw`\[` }),
    inMarkup('(', { before: String.raw`\]` }),
    inMarkup('<', { after: TAG_START }),
    ...'*[_`'.split('').map((c) => inMarkup(c)),
    ...'#=>[_`~'.split('').map((c) => onLine(c)),
    onLine('<', { after: TAG_START }),
    onLine('*', { after: String.raw`[ \t\r\n*]` }),
    onLine('+', { after: String.raw`[ \t\r\n]` }),
    onLine('-', { after: String.raw`[ \t\r\n-]` }),
    onLine(')', { before: String.raw`\d+` }),
    onLine('.', {
      after: String.raw`(?:[ \t\r\n]|$)`,
      before: String.raw`\d+`,
    }),
  ]);
const inAddress = (character: string, sides: Sides): UnsafePattern => ({
  ...inText(character, sides),
  notInConstruct: ['autolink', 'image', 'label', 'link'],
});

export const unsafeIn = (syntax: Syntax): UnsafePattern[] => [
  ...commonmarkPatterns(),
  ...(syntax.autolinks
    ? [
        inAddress('@', {
          after: String.raw`[\-.\w]`,
          before: String.raw`[+\-.\w]`,
        }),
        inAddress(':', { after: '/', before: '[ps]' }),
        inAddress('.', { after: String.raw`[\-.\w]`, before: '[Ww]' }),
        inAddress('.', { before: '(?:^|[^A-Za-z0-9])[Ww]{3}' }),
      ]
    : []),
  ...(syntax.math
    ? [
        inText('$'),
        onLine('$', { after: String.raw`\$` }),
        ...within('mathFlowMeta', '\r\n$'),
      ]
    : []),
  ...(syntax.mdx
    ? [
        inMarkup('{'),
        inMarkup('<'),
        { ...onLine('i', { after: 'mport ' }), notInConstruct: INDENTED },
        { ...onLine('e', { after: 'xport ' }), notInConstruct: INDENTED },
      ]
    : []),
  ...(syntax.strike ? [inMarkup('~')] : []),
  ...(syntax.tables
    ? [
        ...within('tableCell', '\r\n|'),
        onLine('|', { after: String.raw`[\t :-]` }),
        onLine(':', { after: '-' }),
        onLine('-', { after: '[:|-]' }),
      ]
    : []),
  ...(syntax.wikilinks ? [inText('[', { after: String.raw`\[` })] : []),
];

const listed = (v: readonly string[] | string | null | undefined) =>
  typeof v === 'string' ? [v] : (v ?? []);
export const isInScope = (
  stack: readonly string[],
  { inConstruct, notInConstruct }: UnsafePattern
): boolean => {
  const wanted = listed(inConstruct);
  return (
    (!wanted.length || wanted.some((n) => stack.includes(n))) &&
    !listed(notInConstruct).some((n) => stack.includes(n))
  );
};

type Probe = Readonly<{
  after: RegExp | null;
  before: RegExp | null;
  pattern: UnsafePattern;
}>;
const AT_BREAK = String.raw`[\r\n][\t ]*`;
const probes =
  /*#__PURE__*/
  new WeakMap<UnsafePattern, Probe>();
const probeOf = (pattern: UnsafePattern): Probe => {
  let p = probes.get(pattern);
  if (!p) {
    const start =
      (pattern.atBreak ? AT_BREAK : '') +
      (pattern.before ? `(?:${pattern.before})` : '');
    p = {
      after: pattern.after ? new RegExp(`(?:${pattern.after})`, 'y') : null,
      before: start ? new RegExp(`(?<=${start})`, 'y') : null,
      pattern,
    };
    probes.set(pattern, p);
  }
  return p;
};

export const asReference = (ch: string): string =>
  `&#x${(ch.codePointAt(0) ?? 0).toString(16).toUpperCase()};`;
const SHORTCODE = /:(\+1|[\w-]+):/y;

export const createEscaper = (
  { emoji }: Syntax,
  unsafe: readonly UnsafePattern[]
) => {
  const byCode = new Map<number, Probe[]>();
  for (const p of unsafe) {
    const k = p.character.charCodeAt(0);
    const list = byCode.get(k);
    if (list) list.push(probeOf(p));
    else byCode.set(k, [probeOf(p)]);
  }
  return (
    input: string | null | undefined,
    { after = '', before = '', encode }: SafeConfig,
    stack: readonly string[],
    style: EscapeStyle
  ): string => {
    const value = before + (input ?? '') + after;
    const from = before.length;
    const end = value.length - after.length;
    const inAutolink = stack.includes('autolink');
    const isPlain =
      stack.includes('phrasing') && !SPANS.some((n) => stack.includes(n));
    const isEvery = style === 'every' && isPlain;
    const marks: Array<{ at: number; next: boolean; prev: boolean }> = [];
    for (let at = from; at < end; at += 1) {
      const code = value.charCodeAt(at);
      let mark: { at: number; next: boolean; prev: boolean } | null = null;
      for (const { after: next, before: prev, pattern } of byCode.get(code) ??
        []) {
        if (
          !value.startsWith(pattern.character, at) ||
          !isInScope(stack, pattern) ||
          (prev && !match(prev, value, at)) ||
          (next && !match(next, value, at + pattern.character.length))
        ) {
          continue;
        }
        mark ??= { at, next: true, prev: true };
        mark.next &&= !!next;
        mark.prev &&= !!prev;
      }
      if (
        (isEvery && isPunct(code)) ||
        (code === 58 &&
          emoji &&
          isPlain &&
          emoji(match(SHORTCODE, value, at)?.[1] ?? ''))
      ) {
        mark = { at, next: false, prev: false };
      }
      if (mark) marks.push(mark);
    }
    if (!marks.length && !value.includes('\\')) return input ?? '';
    const isLetter = (at: number) => !(kindAt(value, at) & (PUNCT | SPACE));
    const plain = (s: number, to: number, next: string) => {
      const part = value.slice(s, to);
      return inAutolink
        ? part
        : part.replace(/\\/g, (sl, at: number) =>
            isPunct(
              (at + 1 < part.length ? part : next).charCodeAt(
                at + 1 < part.length ? at + 1 : 0
              )
            )
              ? '\\\\'
              : sl
          );
    };
    let out = '';
    let start = from;
    for (let i = 0; i < marks.length; i += 1) {
      const { at, next, prev } = marks[i];
      const ch = value[at];
      if (at < start) continue;
      if (ch === '_' && !isEvery) {
        let to = at + 1;
        while (to < end && value[to] === '_') to += 1;
        if (
          at > 0 &&
          isLetter(at - 1) &&
          marks[i - 1]?.at !== at - 1 &&
          !(at - 1 === from && /[*_]/.test(value.charAt(from - 1))) &&
          marks[i + to - at - 1]?.at === to - 1 &&
          to < value.length &&
          isLetter(to) &&
          marks[i + to - at]?.at !== to &&
          !(to === end - 1 && /[*_]/.test(value.charAt(end)))
        ) {
          i += to - at - 1;
          continue;
        }
      }
      const fol = marks[i + 1];
      const prv = marks[i - 1];
      if (
        (next && fol?.at === at + 1 && !fol.next && !fol.prev) ||
        (prev && prv?.at === at - 1 && !prv.next && !prv.prev)
      ) {
        continue;
      }
      out += plain(start, at, '\\');
      start = at + 1;
      out += inAutolink
        ? `%${value.charCodeAt(at).toString(16).toUpperCase().padStart(2, '0')}`
        : isPunct(ch.charCodeAt(0)) && !encode?.includes(ch)
          ? `\\${ch}`
          : asReference(ch);
    }
    return out + plain(start, end, after);
  };
};
