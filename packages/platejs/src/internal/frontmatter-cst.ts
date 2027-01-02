import { canonicalJson, isReserved } from './engine-kit';
import { type DecimalWire, exactNumber } from './exact-number';

export const MAX_YAML_BYTES = 65_536;
const MAX_YAML_DEPTH = 16;
/** A number that a double cannot hold comes from `exactNumber`, so that every digit of the file stays. */
type Scalar = boolean | number | string | DecimalWire | null;
type YamlMap = { readonly [key: string]: YamlValue };
type YamlValue = Scalar | YamlMap | readonly YamlValue[];
type YamlProblem =
  | 'ALIAS'
  | 'DUPLICATE_KEY'
  | 'MULTILINE'
  | 'RESERVED_KEY'
  | 'SYNTAX'
  | 'TAB'
  | 'TAG'
  | 'TOO_DEEP'
  | 'TOO_LARGE'
  | 'UNSUPPORTED';
export type YamlFailure = Readonly<{
  ok: false;
  /** `unsupported` is a header in another language, such as TOML. Nothing writes into either of them. */
  status: 'malformed' | 'unsupported';
  code: YamlProblem;
  message: string;
  /** Where it is, in UTF-16 units from the start of the file. */
  offset: number;
  /** Where the key is that a `DUPLICATE_KEY` repeats. */
  first?: number;
}>;
/** What a reader of hand-written files allows. */
interface YamlOptions {
  /** Takes `a` and `A` for two keys. */
  readonly isCaseExact?: boolean;
}

/** A value and where its text is. Everything outside of the spans stays as it is. */
interface Node {
  readonly kind: 'list' | 'map' | 'scalar';
  readonly value: YamlValue;
  readonly from: number;
  readonly to: number;
  readonly isFlow: boolean;
  readonly entries: readonly Entry[];
}
interface Entry {
  /** Null in a list. */
  readonly key: string | null;
  readonly node: Node;
  /** Where the key or the dash is. */
  readonly from: number;
  /** After the colon or the dash. */
  readonly mark: number;
  /** After the line break that ends it. */
  readonly to: number;
}
export interface Frontmatter {
  readonly ok: true;
  readonly status: 'absent' | 'valid';
  readonly data: YamlMap;
  /** Where the closing fence starts. */
  readonly end: number;
  /** Where the text after the front matter starts. */
  readonly body: number;
  /** Null when the file has no front matter. */
  readonly root: Node | null;
}

class YamlError extends Error {
  readonly failure: YamlFailure;
  constructor(code: YamlProblem, message: string, offset = 0, first?: number) {
    super(message);
    this.name = 'YamlError';
    const status = code === 'UNSUPPORTED' ? 'unsupported' : 'malformed';
    this.failure = { ok: false, status, code, message, offset, first };
  }
}
function guarded<T>(run: () => T): T | YamlFailure {
  try {
    return run();
  } catch (error) {
    if (error instanceof YamlError) return error.failure;
    throw error;
  }
}
/** The core schema of YAML 1.2, in which `no`, `on` and `yes` are text. */
function scalar(text: string, at = 0): Scalar {
  if (/^(?:~|null|Null|NULL)?$/.test(text)) return null;
  if (/^(?:true|True|TRUE)$/.test(text)) return true;
  if (/^(?:false|False|FALSE)$/.test(text)) return false;
  const isWhole = /^0(?:o[0-7]+|x[\dA-Fa-f]+)$/.test(text);
  if (isWhole || /^[-+]?(?:\.\d+|\d+(?:\.\d*)?)(?:[eE][-+]?\d+)?$/.test(text)) {
    const value = exactNumber(isWhole ? String(BigInt(text)) : text);
    if (value !== null) return value;
    throw new YamlError('SYNTAX', 'A number with too many digits', at);
  }
  if (/^[-+]?\.(?:inf|Inf|INF)$/.test(text)) {
    return text.startsWith('-') ? -Infinity : Infinity;
  }
  return /^\.(?:nan|NaN|NAN)$/.test(text) ? Number.NaN : text;
}
/** What each character after a backslash stands for, in the same place. */
const ESCAPED = '0abtnvfre "/\\N_LP';
const MEANT = '\0\u0007\b\t\n\v\f\r\u001B "/\\\u0085\u00A0\u2028\u2029';
/** Joins lines with a space, and blank lines become line breaks. Nothing changes around a line that is further right. */
const fold = (text: string) =>
  text.replaceAll(
    /(?<=^[^ \t\n][^\n]*)\n(\n*)(?![ \t\n])/gm,
    (_, blanks: string) => blanks || ' '
  );

/** Text without quotes, from its start or from a later line. A comment ends it, and a colon with a space behind it. */
const plainText = (stop: string, isMore = false) => {
  const first = `(?:[^-?:,[\\]{}#&*!|>'"%@\` \\t\\r\\n]|[-?:](?![ \\t\\r\\n${stop}]))`;
  const rest = `(?:[ \\t]*(?:[^ \\t\\r\\n:#${stop}]|:(?![ \\t\\r\\n${stop}])|(?<=[^ \\t\\n])#))*`;
  return new RegExp(isMore ? rest : first + rest, 'y');
};
const PLAIN =
  /*#__PURE__*/
  plainText('');
const PLAIN_FLOW =
  /*#__PURE__*/
  plainText(',[\\]{}');
const PLAIN_MORE =
  /*#__PURE__*/
  plainText('', true);
const SPACES = /[ \t]*/y;
const LINE = /[ \t]*(?:(?<=[ \t\n])#[^\n]*)?\r?\n/y;

/** A `#` where a value starts, as in `#deal`. YAML takes it for a comment, but people write their tags like that. */
const HASH_VALUE = /(?<=[:-][ \t]+|[[,][ \t]*(?:\r?\n[ \t]+)*)#(?=[^\s#])/g;
/** Stands for such a `#` while YAML is read. Unicode promises that no text has it. */
export const HASH = '\uFFFF';
/** Keeps `#deal` as text. `showHashes` puts the `#` back into each text that was read. */
export const hideHashes = (yaml: string): string =>
  yaml.replaceAll(HASH_VALUE, HASH);
export const showHashes = (text: string): string => text.replaceAll(HASH, '#');

/** Every line of the text ends with a line break, because the closing fence comes after it. */
class Parser {
  readonly #text: string;
  readonly #isCaseExact: boolean;
  #at: number;

  constructor(text: string, from: number, isCaseExact: boolean) {
    [this.#text, this.#at, this.#isCaseExact] = [text, from, isCaseExact];
  }
  root(): Node {
    const from = this.#at;
    const indent = this.#nextLine();
    if (indent < 0) return this.#collection(from, [], false, false, from);
    const node = this.#block(indent, 0, -1);
    if (node.kind !== 'map') this.#fail('SYNTAX', 'It has to be a map', from);
    if (this.#nextLine() >= 0) {
      this.#fail('SYNTAX', 'This line is not valid YAML');
    }
    return node;
  }

  #fail(
    code: YamlProblem,
    message: string,
    at = this.#at,
    first?: number
  ): never {
    throw new YamlError(code, message, at, first);
  }
  /** Passes what the pattern matches here. */
  #eat(pattern: RegExp): string {
    pattern.lastIndex = this.#at;
    const text = pattern.exec(this.#text)?.[0] ?? '';
    this.#at += text.length;
    return text;
  }
  /** Whether the next character is one of these. */
  #is(pattern: RegExp): boolean {
    return pattern.test(this.#text.charAt(this.#at));
  }
  #isItem(): boolean {
    return /^-[ \t\r\n]/.test(this.#text.slice(this.#at, this.#at + 2));
  }
  #finishLine(): void {
    if (!this.#eat(LINE)) this.#fail('SYNTAX', 'This line is not valid YAML');
  }
  /** Goes to the next line with content, and gives its indent. -1 when there is none. */
  #nextLine(): number {
    this.#eat(/(?: *(?:#[^\n]*)?\r?\n)*/y);
    const indent = this.#eat(/ */y).length;
    if (this.#is(/\t/)) this.#fail('TAB', 'Use spaces, not tabs');
    return this.#at < this.#text.length ? indent : -1;
  }
  #scalar(value: YamlValue, from: number, to = this.#at): Node {
    return { kind: 'scalar', value, from, to, isFlow: false, entries: [] };
  }
  #collection(
    from: number,
    entries: readonly Entry[],
    isList: boolean,
    isFlow: boolean,
    to = this.#at
  ): Node {
    const values = entries.map(({ node }) => node.value);
    if (isList) {
      return { kind: 'list', value: values, from, to, isFlow, entries };
    }
    const seen = new Map<string, number>();
    const pairs = entries.map(({ key, from: at }, place) => {
      const name = this.#isCaseExact ? String(key) : String(key).toLowerCase();
      const first = seen.get(name);
      if (first !== undefined) {
        this.#fail('DUPLICATE_KEY', `"${key}" repeats`, at, first);
      }
      seen.set(name, at);
      return [key, values[place]];
    });
    const value = Object.fromEntries(pairs);
    return { kind: 'map', value, from, to, isFlow, entries };
  }

  /** What starts here, at the column `indent`. It belongs to something at `parent`. */
  #block(indent: number, depth: number, parent: number): Node {
    if (depth > MAX_YAML_DEPTH) this.#fail('TOO_DEEP', 'It nests too deep');
    const start = this.#at;
    const isList = this.#isItem();
    if (!isList) {
      const key = this.#key();
      this.#at = start;
      if (key === null) return this.#inline(parent, depth);
    }
    const entries: Entry[] = [];
    for (;;) {
      const from = this.#at;
      const key = isList ? null : this.#key();
      if (isList) this.#at += 1;
      else if (key === null) this.#fail('SYNTAX', 'A key is missing', from);
      const mark = this.#at;
      const node = this.#after(indent, depth, isList);
      const to = this.#at;
      entries.push({ key, node, from, mark, to });
      const next = this.#nextLine();
      if (next > indent) this.#fail('SYNTAX', 'This line is not valid YAML');
      if (next < indent || (isList && !this.#isItem())) {
        this.#at = to;
        return this.#collection(start, entries, isList, false, node.to);
      }
    }
  }
  /** The key here, with its colon. Null when it is something else. */
  #key(isFlow = false): string | null {
    const from = this.#at;
    if (this.#is(/[[{|>]/)) return null;
    const isQuoted = this.#is(/["']/);
    const key = isQuoted ? this.#quoted() : this.#plain(isFlow);
    // Text without quotes only ends at a colon that has a space behind it.
    const isAny = isFlow || !isQuoted;
    if (!this.#eat(isAny ? /[ \t]*:/y : /[ \t]*:(?=[ \t\r\n])/y)) return null;
    if (key === '<<') this.#fail('ALIAS', 'Merge keys are refused', from);
    if (isReserved(key)) this.#fail('RESERVED_KEY', 'It is reserved', from);
    // Readers disagree about the text of keys such as `null`, `True` and `1.0`.
    const value = isQuoted ? key : scalar(key, from);
    if (!key || typeof value === 'object' || String(value) !== key) {
      this.#fail('SYNTAX', 'A key has to be text', from);
    }
    return key;
  }
  /** The value after a colon or a dash, on the same line or below. */
  #after(indent: number, depth: number, isList: boolean): Node {
    const mark = this.#at;
    const gap = this.#eat(SPACES);
    if (!this.#is(/[\r\n#]/)) {
      if (!isList) return this.#inline(indent, depth);
      if (gap.includes('\t')) this.#fail('TAB', 'Use spaces, not tabs');
      const line = this.#text.lastIndexOf('\n', mark) + 1;
      return this.#block(this.#at - line, depth + 1, indent);
    }
    this.#finishLine();
    const below = this.#at;
    const next = this.#nextLine();
    // A list may start right below its key.
    if (next > indent || (!isList && next === indent && this.#isItem())) {
      return this.#block(next, depth + 1, indent);
    }
    this.#at = below;
    return this.#scalar(null, mark, mark);
  }
  /** A value that starts on this line. The lines after it belong to it when they are right of `indent`. */
  #inline(indent: number, depth: number): Node {
    if (this.#is(/[|>]/)) return this.#blockText(indent);
    const from = this.#at;
    const node = this.#is(/[[{]/)
      ? this.#flow(indent, depth + 1, true)
      : this.#is(/["']/)
        ? this.#scalar(this.#quoted(), from)
        : this.#lines(indent);
    this.#finishLine();
    return node;
  }
  /** Text without quotes, over any number of lines. */
  #lines(indent: number): Node {
    const from = this.#at;
    let text = this.#plain(false);
    let isLong = false;
    for (;;) {
      const to = this.#at;
      const gap = this.#eat(/[ \t]*(?:\r?\n[ \t]*)+/y);
      const breaks = gap.slice(gap.indexOf('\n')).replaceAll(/[ \r]/g, '');
      const column = gap.length - gap.lastIndexOf('\n') - 1;
      if (!gap || column <= indent || this.#is(/^$|#/)) {
        this.#at = to;
        return this.#scalar(isLong ? fold(text) : scalar(text, from), from);
      }
      if (breaks.includes('\t')) this.#fail('TAB', 'Use spaces, not tabs');
      text += breaks + this.#eat(PLAIN_MORE);
      isLong = true;
    }
  }
  #plain(isFlow: boolean): string {
    const text = this.#eat(isFlow ? PLAIN_FLOW : PLAIN);
    if (text) return text;
    if (this.#is(/[&*]/)) this.#fail('ALIAS', 'Anchors are refused');
    if (this.#is(/!/)) this.#fail('TAG', 'Tags are refused');
    return this.#fail('SYNTAX', 'Text cannot start like this');
  }
  #quoted(): string {
    const from = this.#at;
    const text = this.#eat(/'(?:[^'\n]|'')*'|"(?:[^"\\\n]|\\[^\n])*"/y);
    if (!text) this.#fail('SYNTAX', 'The quote does not end on its line');
    if (text.startsWith("'")) return text.slice(1, -1).replaceAll("''", "'");
    return text
      .slice(1, -1)
      .replaceAll(
        /\\(?:x([\da-f]{2})|u([\da-f]{4})|U([\da-f]{8})|(.))/gi,
        (all, two?: string, four?: string, eight?: string, name = '') => {
          const code = Number.parseInt(two ?? four ?? eight ?? '', 16);
          const at = ESCAPED.indexOf(name);
          if (name ? at === -1 : code > 1_114_111 || !/^\\[xuU]/.test(all)) {
            this.#fail('SYNTAX', 'There is no such escape', from);
          }
          if (name) return MEANT.charAt(at);
          return eight ? String.fromCodePoint(code) : String.fromCharCode(code);
        }
      );
  }
  /** Passes spaces, line breaks and comments between the parts of a flow collection. */
  #skipFlow(indent: number, isOuter: boolean): void {
    while (this.#eat(LINE)) {
      const next = this.#nextLine();
      // The last bracket may be right below the key.
      const isLast = isOuter && this.#is(/[\]}]/);
      if (next < indent + Number(!isLast)) {
        this.#fail('SYNTAX', 'This line is not valid YAML');
      }
    }
    this.#eat(SPACES);
  }
  #flow(indent: number, depth: number, isOuter = false): Node {
    if (depth > MAX_YAML_DEPTH) this.#fail('TOO_DEEP', 'It nests too deep');
    const start = this.#at;
    const isList = this.#is(/\[/);
    const close = isList ? /\]/y : /\}/y;
    const entries: Entry[] = [];
    this.#at += 1;
    for (;;) {
      this.#skipFlow(indent, isOuter);
      if (this.#eat(close)) break;
      const from = this.#at;
      const key = isList ? null : this.#key(true);
      if (!isList && key === null) this.#fail('SYNTAX', 'A colon is missing');
      this.#skipFlow(indent, isOuter);
      const mark = this.#at;
      const node = this.#is(/[[{]/)
        ? this.#flow(indent, depth + 1)
        : this.#is(/["']/)
          ? this.#scalar(this.#quoted(), mark)
          : !isList && this.#is(/[,}]/)
            ? this.#scalar(null, mark)
            : this.#scalar(scalar(this.#plain(true), mark), mark);
      this.#skipFlow(indent, isOuter);
      entries.push({ key, node, from, mark, to: this.#at });
      if (!this.#eat(/,/y) && !this.#is(isList ? /\]/ : /\}/)) {
        this.#fail('SYNTAX', 'A comma is missing');
      }
    }
    return this.#collection(start, entries, isList, true);
  }
  /** Text after `|` or `>`. */
  #blockText(indent: number): Node {
    const from = this.#at;
    const head = this.#eat(/[|>][-+]?(?=[ \t\r\n])/y);
    if (!head) this.#fail('SYNTAX', 'A width after | or > is refused');
    let to = this.#at;
    this.#finishLine();
    const lines: string[] = [];
    let margin = 0;
    let widest = 0;
    for (;;) {
      const start = this.#at;
      const line = this.#eat(/[^\n]*\n/y).replace(/\r?\n$/, '');
      const spaces = line.search(/[^ ]|$/);
      const isBlank = spaces === line.length;
      if (!isBlank) margin ||= Math.max(spaces, indent + 1);
      if (this.#at === start || (!isBlank && spaces < margin)) {
        this.#at = start;
        break;
      }
      if (!margin) widest = Math.max(widest, spaces);
      lines.push(line.slice(margin || spaces));
      if (line.length > margin || head[1] === '+') to = start + line.length;
    }
    const all = lines.join('\n');
    if (widest > margin) this.#fail('SYNTAX', 'A blank line is too wide');
    const [content = '', blanks = ''] = all.split(/(?<!\n)(\n*)$/);
    let text = head.startsWith('>') ? fold(content) : content;
    if (head[1] === '+') text += lines.length ? `${blanks}\n` : '';
    else if (text && head[1] !== '-') text += '\n';
    return this.#scalar(text, from, to);
  }
}

/** What a fence opens, and the lines that end it. */
const OPEN = /^\uFEFF?(---|\+\+\+)[ \t]*(?:(\r\n?|\n)|(?![^]))/;
const CLOSE = {
  '---': /(?<=\n)(---|\.\.\.)[ \t]*(?:\r?\n|(?![^]))/g,
  '+++': /(?<=\n)(\+\+\+)[ \t]*(?:\r?\n|(?![^]))/g,
};
/** A line that says that an open fence was meant as front matter, and not as a rule between two texts. */
const SETTING = {
  '---':
    /^[ \t]*(?:"[^"\n]*"|'[^'\n]*'|[^\s#\-?:,[\]{}&*!|>'"%@`<+=~][^\n]*:(?=[ \t\r\n]|(?![^]))|\{|<<[ \t]*:|[?&*!|>])/m,
  '+++': /^[ \t]*[\w.-]+[ \t]*=/m,
};
/** The same text with one kind of line break less. Every character stays in its place. */
const withoutLoneReturns = (source: string) =>
  source.replaceAll(/\r(?!\n)/g, '\n');
const absent = (source: string): Frontmatter => {
  const body = Number(source.startsWith('\uFEFF'));
  return { ok: true, status: 'absent', data: {}, end: body, body, root: null };
};
/**
 * Reads the front matter of a Markdown file. It says first what the file has, so that nobody puts a second header in
 * front of one that it cannot read. It refuses whatever two YAML readers could read in two ways.
 */
export function parseFrontmatter(
  source: string,
  { isCaseExact = false }: YamlOptions = {}
): Frontmatter | YamlFailure {
  return guarded(() => read(withoutLoneReturns(source), isCaseExact));
}
function read(source: string, isCaseExact: boolean): Frontmatter {
  if (/^\uFEFF?[ \t]*%(?:YAML|TAG)\b/i.test(source)) {
    throw new YamlError('SYNTAX', 'Directives are refused');
  }
  const open = OPEN.exec(source);
  if (!open) return absent(source);
  const from = open[0].length;
  const fence = open[1] as '---' | '+++';
  const pattern = CLOSE[fence];
  pattern.lastIndex = from;
  const close = pattern.exec(source);
  if (!close) {
    if (!SETTING[fence].test(source.slice(from))) return absent(source);
    throw new YamlError('SYNTAX', 'The front matter does not end');
  }
  const end = close.index;
  if (close[1] === '...') {
    throw new YamlError('SYNTAX', 'Three dots cannot end it', end);
  }
  if (fence === '+++') {
    throw new YamlError('UNSUPPORTED', 'TOML is not supported');
  }
  const yaml = source.slice(from, end);
  if (new TextEncoder().encode(yaml).length > MAX_YAML_BYTES) {
    throw new YamlError('TOO_LARGE', 'The front matter is too large', from);
  }
  const bad = yaml.search(/[^\P{Cc}\t\n\r\u0080-\u009F]/u);
  if (bad >= 0) {
    throw new YamlError('SYNTAX', 'A control character', from + bad);
  }
  const root = new Parser(source.slice(0, end), from, isCaseExact).root();
  const data = root.value as YamlMap;
  const body = end + close[0].length;
  return { ok: true, status: 'valid', data, end, body, root };
}

/** What YAML 1.1 takes for something other than text. Other tools still use it. */
const AMBIGUOUS =
  /^(?:|y|yes|n|no|on|off|true|false|null|[~=]|0\d+|0x[\da-f_]+|0o[0-7_]+|0b[01_]+|[-+]?(?:\d[\d_]*\.?[\d_]*|\.\d[\d_]*)(?:e[-+]?\d+)?|[-+]?\.(?:inf|nan)|\d{4}-\d\d?-\d\d?(?:[t ].*)?)$/i;
const NOT_PLAIN = /^\s|\s$|^[-?](?:\s|$)|[:#[\]{},&*!|>'"%@`]/;
/** Characters that a file must not hold as they are. */
const INVISIBLE = /[\p{Cc}\u2028\u2029\uFEFF]/u;
type PlainValue = boolean | number | string;
/** The text of a value, with the quote that the old value had. */
function write(value: PlainValue, quote = ''): string {
  if (typeof value !== 'string') return String(value);
  if (!INVISIBLE.test(value)) {
    if (quote === "'") return `'${value.replaceAll("'", "''")}'`;
    const isPlain = !AMBIGUOUS.test(value) && !NOT_PLAIN.test(value);
    if (quote !== '"' && isPlain) return value;
  }
  return JSON.stringify(value).replaceAll(
    /[\u007F-\u009F\u2028\u2029\uFEFF]/g,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`
  );
}
/**
 * Sets keys at the top of the front matter, and removes those whose value is undefined. All other characters stay, and
 * `changed` has the keys whose text is new. It refuses to change a value of more than one line.
 */
export function patchFrontmatter(
  source: string,
  changes: Readonly<Record<string, PlainValue | undefined>>
):
  | Readonly<{ ok: true; text: string; changed: ReadonlySet<string> }>
  | YamlFailure {
  return guarded(() => {
    const plain = withoutLoneReturns(source);
    const { data, end, root } = read(plain, false);
    if (!root || root.isFlow) {
      throw new YamlError('SYNTAX', 'There is no front matter with lines');
    }
    const lineStart = (at: number) => plain.lastIndexOf('\n', at - 1) + 1;
    const fresh = new Map(Object.entries(changes));
    const changed = new Set<string>();
    let [text, at] = ['', 0];
    const edit = (from: number, to: number, added: string) => {
      text += source.slice(at, from) + added;
      at = to;
    };
    for (const { from, key, mark, node, to } of root.entries) {
      if (key === null || !fresh.has(key)) continue;
      const value = fresh.get(key);
      fresh.delete(key);
      const raw = plain.slice(node.from, node.to);
      // Other readers don't take a bare `NO` for text, so whoever asks for that text gets quotes around it.
      const isBare = raw === value && AMBIGUOUS.test(raw);
      if (value === node.value && !isBare) continue;
      changed.add(key);
      if (plain.slice(mark, node.to).includes('\n')) {
        throw new YamlError('MULTILINE', `"${key}" has many lines`, from);
      }
      if (value === undefined) {
        edit(lineStart(from), to, '');
      } else {
        const isEmpty = node.from === node.to;
        const next = write(value, plain.charAt(node.from));
        edit(node.from, node.to, isEmpty ? ` ${next}` : next);
      }
    }
    // The line break of the header, which is the first one of the file.
    const line = /\r\n?|\n/.exec(source)?.[0] ?? '\n';
    const first = root.entries[0]?.from ?? 0;
    const indent = ' '.repeat(first - lineStart(first));
    let added = '';
    for (const [key, value] of fresh) {
      if (value === undefined) continue;
      changed.add(key);
      added += `${indent}${write(key)}: ${write(value)}${line}`;
    }
    edit(end, end, added);
    text += source.slice(at);
    const { data: result } = read(withoutLoneReturns(text), false);
    if (canonicalJson(result) !== canonicalJson({ ...data, ...changes })) {
      throw new YamlError('SYNTAX', 'This change would alter another key');
    }
    return { ok: true, text, changed };
  });
}
