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
import type { MarkdownUnsafePattern } from './types';

/** Where a character of a text could start markup, or end the markup around it. */
export type UnsafePattern = MarkdownUnsafePattern &
  Readonly<{
    /** Types of the node after a text whose last character this is. */
    afterNode?: readonly string[] | string | null;
    beforeNode?: readonly string[] | string | null;
    unicode?: boolean | null;
  }>;

export type SafeConfig = Readonly<{
  after?: string;
  afterNode?: { type: string };
  before?: string;
  beforeNode?: { type: string };
  /** Characters that take a reference, because a backslash would not help. */
  encode?: readonly string[];
}>;

const LINE_REST = /[ \t]*(?:[\r\n]|$)/y;

/**
 * Keeps the text of a paragraph together in MDX, where a line of tags alone is a
 * block. A break above such a line, or at the end, becomes a tag. A line ending
 * there becomes a reference.
 */
export const keepTagsInLine = (text: string): string => {
  if (!/[\r\n](?:[<{]|$)/.test(text)) return text;
  const braces = braceMatcher(text);
  const endings = [...text.matchAll(/\r\n?|\n/g)];
  const parts: string[] = [];
  /** Where the text starts that is written already, below a break that became a tag. */
  let done = text.length;

  for (const { 0: ending, index } of endings.reverse()) {
    const from = index + ending.length;
    let end = from;
    let piece = pieceAt(text, from, braces);

    while (piece.to > 0 && piece.to <= done) {
      end = piece.to;
      piece = pieceAfter(text, piece, braces);
    }
    const isLine =
      skipBlank(text, end) === done ||
      (end > from && !!match(LINE_REST, text, end));

    if (!isLine) continue;
    let first = index;

    while (text[first - 1] === '\\') first -= 1;
    const isBreak = (index - first) % 2 === 1;

    parts.push(text.slice(from, done), isBreak ? '<br />' : '&#xA;');
    done = isBreak ? index - 1 : index;
  }

  return text.slice(0, done) + parts.reverse().join('');
};

/** Whether `every` punctuation mark gets a backslash, or only the `needed` ones. */
export type EscapeStyle = 'every' | 'needed';

/** Inline markup that holds text without emphasis, links or code in it. */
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
  characters: string,
  sides?: Sides
): UnsafePattern[] =>
  characters
    .split('')
    .map((character) => ({ ...sides, character, inConstruct }));

const LINE_END = String.raw`[\r\n]`;
const TAG_START = '[!/?A-Za-z]';
const listCommonmark = (): readonly UnsafePattern[] => [
  ...within('phrasing', '\t\n ', { after: LINE_END }),
  ...within('phrasing', '\t\r ', { before: LINE_END }),
  inText('\n', { before: String.raw`\n` }),
  inText('\r', { after: String.raw`\r` }),
  ...within(LANGS, '\t '),
  ...within(ONE_LINE, '\r\n'),
  ...within('headingAtx', '#', { after: `(?:${LINE_END}|$)` }),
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
    `${Array.from({ length: 33 }, (_, code) => String.fromCharCode(code)).join('')}<>\u007F`
  ),
  inText('\\', { after: LINE_END }),
  inMarkup('!', { after: String.raw`\[` }),
  inMarkup('(', { before: String.raw`\]` }),
  inMarkup('<', { after: TAG_START }),
  ...'*[_`'.split('').map((character) => inMarkup(character)),
  ...'#=>[_`~'.split('').map((character) => onLine(character)),
  onLine('<', { after: TAG_START }),
  onLine('*', { after: String.raw`[ \t\r\n*]` }),
  onLine('+', { after: String.raw`[ \t\r\n]` }),
  onLine('-', { after: String.raw`[ \t\r\n-]` }),
  onLine(')', { before: String.raw`\d+` }),
  onLine('.', { after: String.raw`(?:[ \t\r\n]|$)`, before: String.raw`\d+` }),
];
/** Shared, so that each pattern compiles once. */
const commonmark =
  /*#__PURE__*/
  listCommonmark();

const inAddress = (character: string, sides: Sides): UnsafePattern => ({
  ...inText(character, sides),
  notInConstruct: ['autolink', 'image', 'label', 'link'],
});

/** What a text must escape, so that `syntax` reads it as the same text. */
export const unsafeIn = (syntax: Syntax): UnsafePattern[] => [
  ...commonmark,
  ...(syntax.autolinks
    ? [
        inAddress('@', {
          after: String.raw`[\-.\w]`,
          before: String.raw`[+\-.\w]`,
        }),
        inAddress(':', { after: '/', before: '[ps]' }),
        inAddress('.', { after: String.raw`[\-.\w]`, before: '[Ww]' }),
        // Before a mark or at the end of a line, `www.` is still an address.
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
        // At the first column, these words open a statement.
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

const listed = (
  list: readonly string[] | string | null | undefined
): readonly string[] => (typeof list === 'string' ? [list] : (list ?? []));

export const isInScope = (
  stack: readonly string[],
  { inConstruct, notInConstruct }: MarkdownUnsafePattern
): boolean => {
  const wanted = listed(inConstruct);

  return (
    (wanted.length === 0 || wanted.some((name) => stack.includes(name))) &&
    !listed(notInConstruct).some((name) => stack.includes(name))
  );
};

type Probe = Readonly<{
  after: RegExp | null;
  before: RegExp | null;
  pattern: UnsafePattern;
}>;

const AT_BREAK = String.raw`[\r\n][\t ]*`;
const probes = new WeakMap<UnsafePattern, Probe>();

const probeOf = (pattern: UnsafePattern): Probe => {
  let probe = probes.get(pattern);

  if (!probe) {
    const { after, atBreak, before, unicode } = pattern;
    const flags = unicode ? 'uy' : 'y';
    const start = (atBreak ? AT_BREAK : '') + (before ? `(?:${before})` : '');

    probe = {
      after: after ? new RegExp(`(?:${after})`, flags) : null,
      before: start ? new RegExp(`(?<=${start})`, flags) : null,
      pattern,
    };
    probes.set(pattern, probe);
  }

  return probe;
};

const compiled = new WeakMap<UnsafePattern, RegExp>();

/** The pattern as one expression, for writers that search with it. */
export const compilePattern = (pattern: UnsafePattern): RegExp => {
  let found = compiled.get(pattern);

  if (!found) {
    const { after, atBreak, before, character, unicode } = pattern;
    const start = (atBreak ? AT_BREAK : '') + (before ? `(?:${before})` : '');

    found = new RegExp(
      (start ? `(${start})` : '') +
        character.replace(/[$()*+.?[\\\]^{|}]/g, String.raw`\$&`) +
        (after ? `(?=${after})` : ''),
      unicode ? 'gu' : 'g'
    );
    compiled.set(pattern, found);
  }

  return found;
};

export const asReference = (character: string): string =>
  `&#x${(character.codePointAt(0) ?? 0).toString(16).toUpperCase()};`;

const SHORTCODE = /:(\+1|[\w-]+):/y;

/** A character to escape. `next` and `prev` say that another one makes it unsafe. */
type Mark = { at: number; next: boolean; prev: boolean };

/** Writes texts so that they read back as text. */
export const createEscaper = (
  { emoji }: Syntax,
  /** Every pattern of the writer, which its own handlers may add to. */
  unsafe: readonly UnsafePattern[]
) => {
  let known = 0;
  const byCode = new Map<number, Probe[]>();
  const probesAt = (code: number): readonly Probe[] | undefined => {
    for (; known < unsafe.length; known += 1) {
      const pattern = unsafe[known];
      const key = pattern.character.charCodeAt(0);

      byCode.set(key, [...(byCode.get(key) ?? []), probeOf(pattern)]);
    }

    return byCode.get(code);
  };

  return (
    input: string | null | undefined,
    { after = '', afterNode, before = '', beforeNode, encode }: SafeConfig,
    stack: readonly string[],
    style: EscapeStyle
  ): string => {
    const value = before + (input ?? '') + after;
    const from = before.length;
    const end = value.length - after.length;
    const inAutolink = stack.includes('autolink');
    const isPlain =
      stack.includes('phrasing') && !SPANS.some((name) => stack.includes(name));
    const isEvery = style === 'every' && isPlain;
    const marks: Mark[] = [];

    for (let at = from; at < end; at += 1) {
      const code = value.charCodeAt(at);
      let mark: Mark | null = null;

      for (const { after: next, before: prev, pattern } of probesAt(code) ??
        []) {
        const { afterNode: right, beforeNode: left, character } = pattern;

        if (
          !value.startsWith(character, at) ||
          (left &&
            (at > from || !listed(left).includes(beforeNode?.type ?? ''))) ||
          (right &&
            (at + character.length < end ||
              !listed(right).includes(afterNode?.type ?? ''))) ||
          !isInScope(stack, pattern) ||
          (prev && !left && !match(prev, value, at)) ||
          (next && !right && !match(next, value, at + character.length))
        ) {
          continue;
        }
        mark ??= { at, next: true, prev: true };
        mark.next &&= !!next;
        mark.prev &&= !!prev;
      }
      if (isEvery && isPunct(code)) mark = { at, next: false, prev: false };
      if (code === 58 && emoji && isPlain) {
        const name = match(SHORTCODE, value, at)?.[1];

        if (name && emoji(name)) mark = { at, next: false, prev: false };
      }
      if (mark) marks.push(mark);
    }
    if (marks.length === 0 && !value.includes('\\')) return input ?? '';
    const isLetter = (at: number) => !(kindAt(value, at) & (PUNCT | SPACE));
    /** Backslashes that would escape the punctuation behind them. */
    const plain = (start: number, to: number, next: string) => {
      const part = value.slice(start, to);

      if (inAutolink) return part;

      return part.replace(/\\/g, (slash, at: number) =>
        isPunct(
          (at + 1 < part.length ? part : next).charCodeAt(
            at + 1 < part.length ? at + 1 : 0
          )
        )
          ? '\\\\'
          : slash
      );
    };
    let out = '';
    let start = from;

    for (let index = 0; index < marks.length; index += 1) {
      const { at, next, prev } = marks[index];
      const character = value[at];

      if (at < start) continue;
      if (character === '_' && !isEvery) {
        let to = at + 1;

        while (to < end && value[to] === '_') to += 1;
        // A letter beside a mark may become a reference, which is no letter.
        const isWord =
          at > 0 &&
          isLetter(at - 1) &&
          marks[index - 1]?.at !== at - 1 &&
          !(at - 1 === from && /[*_]/.test(value.charAt(from - 1))) &&
          marks[index + to - at - 1]?.at === to - 1 &&
          to < value.length &&
          isLetter(to) &&
          marks[index + to - at]?.at !== to &&
          !(to === end - 1 && /[*_]/.test(value.charAt(end)));

        if (isWord) {
          index += to - at - 1;
          continue;
        }
      }
      const following = marks[index + 1];
      const previous = marks[index - 1];
      // The escape beside this mark already breaks what they would make together.
      const isSettled =
        (next &&
          following?.at === at + 1 &&
          !following.next &&
          !following.prev) ||
        (prev && previous?.at === at - 1 && !previous.next && !previous.prev);

      if (isSettled) continue;
      out += plain(start, at, '\\');
      start = at + 1;
      if (inAutolink) {
        out += `%${value.charCodeAt(at).toString(16).toUpperCase().padStart(2, '0')}`;
      } else if (
        isPunct(character.charCodeAt(0)) &&
        !encode?.includes(character)
      ) {
        out += `\\${character}`;
      } else out += asReference(character);
    }

    return out + plain(start, end, after);
  };
};
