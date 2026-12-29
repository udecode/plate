import {
  match,
  skipBlank,
  type Tag,
  type TagAttribute,
  unescape,
  VALUE_TEXT,
} from './text';

/** Names as JSX has them: `a.b.c`, or one `a:b`, with spaces around the marks. */
const ID = String.raw`[$_\p{ID_Start}][$\u200C\u200D\p{ID_Continue}-]*`;
const PAIR = String.raw`${ID}(?:\s*:\s*${ID})?`;
const JSX_NAME = String.raw`${ID}(?:\s*\.\s*${ID}){1,99}|${PAIR}`;
/** One attribute up to its braces, or a brace, or the end of a JSX tag. */
const IN_TAG = new RegExp(
  String.raw`\s*(?:(${PAIR})(\s*=\s*(?:(?=\{)|(${VALUE_TEXT})))?|\{|(?:\/\s*)?>)`,
  'uy'
);
/** Marks in code. A run of `<` is one operator, and a blank line is one mark. */
const CODE = /["'`{}()[\]]|<+|\/[/*]?|(?:\n|\r(?!\n))[ \t]*(?=[\r\n]|$)/g;
/** The code between two marks: numbers, words, line ends, and signs. */
const TOKENS =
  /0[bBoOxX]\w+|(?:\d[\d_]*\.?|\.\d)[\d_]*(?:[eE][+-]?\d+)?n?|async[ \t]+(?=function\b)|[^\s\0-#%-/:-@[-^`{-\u007F]+|[\r\n\u2028\u2029]|\+\+|--|=>|\.{3}|\?(?:\?|\.(?!\d))|\S/g;
const LINE_END = /^[\r\n\u2028\u2029]$/;

/**
 * What stands before a place in code. After a value, a slash divides and `<`
 * compares. A brace opens an object after an operator, and a block elsewhere.
 */
type Before = 0 | 1 | 2 | 3 | 4 | 5 | 6;
const [VALUE, OPERATOR, START, ARROW] = [0, 1, 2, 3] as const;
const [DOT, HEAD, RETURN] = [4, 5, 6] as const;
/** Other words are values, and other signs are operators. */
const AFTER = new Map<string, Before>(
  (
    [
      [
        OPERATOR,
        'await case const default delete extends in instanceof let new throw typeof var void',
      ],
      [START, 'break continue debugger do else finally try'],
      [ARROW, '=>'],
      [DOT, '. ?. #'],
      [HEAD, 'for if while with'],
      [RETURN, 'return yield'],
    ] as const
  ).flatMap(([before, tokens]) =>
    /*#__PURE__*/
    tokens.split(' ').map((token) => [token, before] as const)
  )
);
const QUOTED = /["'\r\n]|\\(?:\r\n|[^])/g;
const PATTERN = /[/[\]\r\n]|\\./g;

/** What a mark does: it opens a part, ends this one (true), or breaks it (false). */
type Steps = Readonly<Record<string, boolean | string>>;
const PAIRS = { '"': '"', '(': ')', '[': ']', '{': '}', '${': '}', "'": "'" };
const OTHERS = { '/': '/', '/*': '*/', '//': 'line', '<': 'tag', '`': '`' };
const ENDS = { ')': false, '/>': true, '</': true, ']': false, '}': false };
const OPENS: Steps = { ...PAIRS, ...OTHERS, ...ENDS };

// Parts of a script that are not code, by the mark that ends each or by a name.
// A row has the marks that count in the part and what they do. The first two
// characters name a mark, without spaces, so a line ending is ''.
type Parts = Readonly<Record<string, readonly [marks: RegExp, steps: Steps]>>;
const PARTS: Parts = {
  '"': [QUOTED, { '': false }],
  "'": [QUOTED, { '': false }],
  '*/': [/\*\/|\/\*/g, {}],
  '/': [PATTERN, { '': false, '[': 'class' }],
  // The attributes of a tag in Markdown.
  attrs: [IN_TAG, { ...OPENS, '>': true }],
  // Statements between braces.
  block: [CODE, { ...OPENS, '}': true }],
  class: [PATTERN, { '': false, ']': true }],
  kids: [/\{|<(?:\s*\/[^>]*>?)?/g, OPENS],
  line: [/$|\/\//gm, { '': true }],
  // The tag of an element, then what the element holds.
  tag: [/"[^"]*"?|'[^']*'?|[{<>]|\/(?:[/*]|\s*>)/g, { ...OPENS, '>': 'kids' }],
  '`': [/`|\${|\\[^]/g, OPENS],
};
/** Each kind of part has a number. A module has no name, and ends at no mark. */
const KINDS = ['', '}', ')', ']', ...Object.keys(PARTS)];

/** A part of a script that is still open. */
class Part {
  kind: string;
  before: Before;
  readonly first: number;
  /** Functions and classes in an expression that wait for their body. */
  private bodies = 0;
  /** Conditions in a statement that wait for their colon. */
  private asks = 0;
  /** Whether this part has statements, where a colon may end a label or a case. */
  private readonly isBlock: boolean;
  constructor(kind: string, first: number) {
    this.kind = kind;
    this.first = first;
    this.isBlock = !kind || kind === 'block';
    this.before = this.isBlock ? START : OPERATOR;
  }
  /** All that decides what the code from here on means, as one small number. */
  get state(): number {
    const { asks, before, bodies, kind } = this;

    return KINDS.indexOf(kind) + 16 * (before + 8 * (bodies + 4 * asks));
  }
  /** What stands before the code after one word or sign. */
  private after(token: string): Before {
    const { asks, before, bodies, isBlock } = this;

    // Nothing on the next line belongs to a `return`.
    if (LINE_END.test(token)) return before === RETURN ? START : before;
    if (/^(?:\+\+|--|async\s.*)$/.test(token)) return before;
    const next = AFTER.get(token);

    if (/^\.?[\w$\u0080-\uFFFF]/.test(token)) {
      if (before === DOT) return VALUE;
      if (token === 'of') return before === VALUE ? OPERATOR : VALUE;
      // As in `for await (`.
      if (token === 'await' && before === HEAD) return HEAD;
      if (
        /^(?:class|function)$/.test(token) &&
        before !== VALUE &&
        before !== START
      ) {
        this.bodies = Math.min(3, bodies + 1);
      }

      return next ?? VALUE;
    }
    if (isBlock && token === ';') return START;
    if (isBlock && token === '?') this.asks = Math.min(3, asks + 1);
    if (isBlock && token === ':') {
      if (!asks) return START;
      this.asks -= 1;
    }

    return next ?? OPERATOR;
  }
  /** Reads code that has no marks. */
  read(code: string): void {
    for (const token of code.match(TOKENS) ?? []) {
      this.before = this.after(token);
    }
  }
  /** Moves behind the part that `mark` opens, and returns the kind of that part. */
  enter(mark: string, kind: string): string {
    const { before, bodies } = this;

    if (mark === '//' || mark === '/*') return kind;
    this.before = before === HEAD && mark === '(' ? START : VALUE;
    if (mark !== '{' || before === OPERATOR || before === RETURN) return kind;
    // Behind its body, a function is a value only in an expression.
    if (before === VALUE && bodies) this.bodies -= 1;
    else this.before = START;

    return 'block';
  }
}

/**
 * Finds where a part of a script ends: at a mark, or '' for a blank line. It is
 * -1 when text below could still end the part, and -2 when nothing can. Each place
 * keeps what it led to, so no search passes one twice in the same state.
 */
export const braceMatcher = (s: string) => {
  const ends = new Map<number, number>();

  return (from: number, kind = '}'): number => {
    const passed: number[] = [];
    /** The parts around `part`, the outer one first. */
    const outer: Part[] = [];
    let part = new Part(kind, 0);

    for (let i = from; ;) {
      const key = 2048 * i + part.state;

      passed.push(key);
      let end = ends.get(key);

      if (end === undefined) {
        const [marks, steps] = PARTS[part.kind] ?? [CODE, OPENS];
        const found = match(marks, s, i);
        const { 0: raw, index } = found ?? { 0: '', index: s.length };

        if (found && marks === CODE) part.read(s.slice(i, index));
        const mark = found?.[1] ? '' : raw.replace(/\s+/g, '').slice(0, 2);
        const step = mark === part.kind || steps[mark];

        i = index + raw.length;
        if (!found) end = part.kind ? -1 : s.length;
        else if (part.before === VALUE && /^(?:\/|<<?)$/.test(mark)) {
          part.before = OPERATOR;
        } else if (step === true) end = i;
        else if (step === false) end = -2;
        else if (step === 'kids') part.kind = step;
        else if (step) {
          const inner = marks === CODE ? part.enter(mark, step) : step;

          outer.push(part);
          part = new Part(inner, passed.length);
        }
      }
      if (end === undefined) continue;
      // What breaks one part breaks all the parts around it.
      const first = end < 0 ? 0 : part.first;
      const next = outer.pop();

      // A short part costs little to pass again.
      if (end > 0 && end - passed[first] / 2048 < 40) passed.length = first;
      for (const place of passed.splice(first)) ends.set(place, end);
      if (end < 0 || !next) return end;
      part = next;
      i = end;
    }
  };
};
export type Braces = ReturnType<typeof braceMatcher>;

/** A tag that text below may still end. */
const TAG_START = new RegExp(
  String.raw`<(?:\/\s*)?(?:(${JSX_NAME})(?=[\s{]|[.:/]?\s*$)|$)`,
  'uy'
);
/** The start of a tag, and whether that is all of it. */
const TAG = new RegExp(String.raw`<(\/\s*)?(${JSX_NAME}|(?=>))(?=(>)?)`, 'uy');
const joined = (name: string): string => name.replace(/\s+/g, '');

const readAttributes = (
  s: string,
  start: number,
  braces: Braces
): TagAttribute[] => {
  const attributes: TagAttribute[] = [];

  for (let at = start; ;) {
    const [raw = '', spaced = '', given, value] = match(IN_TAG, s, at) ?? [];
    const name = joined(spaced);

    at += raw.length;
    if (value) {
      // Quotes are no content, and the indent of a later line is only layout.
      const text = value
        .replace(/^["']|["']$|(?<=\n)[ \t]+/g, '')
        .replace(/&[#\w]+;/g, (entity) => unescape(entity));

      attributes.push({ name, type: 'mdxJsxAttribute', value: text });
    } else if (name && !given) {
      attributes.push({ name, type: 'mdxJsxAttribute', value: null });
    } else if (raw.endsWith('>')) {
      return attributes;
    } else {
      const from = name ? at + 1 : at;

      at = braces(from);
      const source = s.slice(from, at - 1);

      attributes.push(
        name
          ? {
              name,
              type: 'mdxJsxAttribute',
              value: { type: 'mdxJsxAttributeValueExpression', value: source },
            }
          : { type: 'mdxJsxExpressionAttribute', value: source }
      );
    }
  }
};

/** Scans one JSX tag. Its attributes are read only when something asks. */
export const jsxTagAt = (
  s: string,
  at = 0,
  braces = braceMatcher(s)
): Tag | null => {
  const [head = '', slash, name = '', end] = match(TAG, s, at) ?? [];
  const start = at + head.length;
  const to = end ? start + 1 : head ? braces(start, 'attrs') : 0;

  if (to <= 0) return null;
  const rest = s.slice(start, to - 1).trim();

  if (slash && rest) return null;

  return {
    get attributes() {
      return readAttributes(s, start, braces);
    },
    closing: !!slash,
    empty: rest.endsWith('/'),
    name: joined(name),
    to,
  };
};

/** A tag or an expression. Its end is 0 without one, and -1 if text below may end it. */
export type Piece = Readonly<{ at: number; tag: Tag | null; to: number }>;

export const pieceAt = (s: string, at: number, braces: Braces): Piece => {
  if (s[at] === '{') return { at, tag: null, to: braces(at + 1) };
  const tag = jsxTagAt(s, at, braces);

  return { at, tag, to: tag?.to ?? (match(TAG_START, s, at) ? -1 : 0) };
};

/**
 * What stands side by side from `at` to the end of a line. Such a line is a block in
 * MDX. With other text on it, or two expressions beside each other, there is none.
 */
export const pieceAfter = (
  s: string,
  { to }: Pick<Piece, 'to'>,
  braces: Braces
): Piece => {
  const at = skipBlank(s, to);

  return s[at] === '{' && s[to - 1] === '}'
    ? { at, tag: null, to: 0 }
    : pieceAt(s, at, braces);
};
