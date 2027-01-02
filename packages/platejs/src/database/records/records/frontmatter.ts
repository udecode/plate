import {
  HASH,
  hideHashes,
  MAX_YAML_BYTES,
  parseFrontmatter,
  showHashes,
  type Frontmatter,
} from '../../../internal/frontmatter-cst';
import type {
  FrontmatterBlockInput,
  FrontmatterRecordInput,
  RecordFieldValue,
  WorkspaceRecordResult,
} from './bases-types';
import {
  formatScaledDecimal,
  isBlockedPropertyKey,
  parseDecimalToScaled,
  type DecimalValue,
} from './scalars';

export const MAX_YAML_DEPTH = 16;
/** Each repair reads the text again. */
const MAX_REPAIRS = 100;

interface Line {
  readonly source: string;
  text: string;
  repairs: number;
}
type Node = NonNullable<Frontmatter['root']>;
/** A number of the file. A map with the same two keys is an object of no class, so nothing counts it. */
export class YamlDecimal implements DecimalValue {
  readonly kind = 'decimal';
  readonly value: string;
  constructor(value: string) {
    this.value = value;
  }
}

const LITERAL = /^(?:"((?:\\[^]|[^"\\])*)"|'((?:[^']|'')*)')$/;
const ESCAPES: Readonly<Record<string, string>> = { n: '\n', r: '\r', t: '\t' };
function unquote(raw: string): string {
  const [, double, single] = LITERAL.exec(raw) ?? [];
  if (double === undefined) return single?.replaceAll("''", "'") ?? raw;
  return double.replace(/\\([\\"nrt])/g, (_, char) => ESCAPES[char] ?? char);
}
const quote = (raw: string) => JSON.stringify(unquote(raw));

// Neither a colon nor a hash inside of quotes ends anything.
const UNTIL_COLON = /(?:"(?:\\.|[^"\\])*"|'[^']*'|:(?![ \t]|$)|[^:])*/y;
const UNTIL_COMMENT = /(?:"(?:\\.|[^"\\])*"|'[^']*'|(?<![ \t]|^)#|[^#])*/y;
function take(pattern: RegExp, text: string): string {
  pattern.lastIndex = 0;
  return pattern.exec(text)?.[0] ?? '';
}
/** The dashes, the key and the value of a line. */
function split(text: string) {
  const lead = /^ *(?:-(?: +|$))*/.exec(text)?.[0] ?? '';
  const content = take(UNTIL_COMMENT, text.slice(lead.length)).trim();
  const key = /^[[{]/.test(content) ? content : take(UNTIL_COLON, content);
  return key && key.length < content.length
    ? { key: key.trim(), lead, value: content.slice(key.length + 1).trim() }
    : { key: null, lead, value: content };
}
const indentOf = (text: string) => text.search(/[^ ]|$/);

/** Quotes what YAML would misread without a word about it. */
function prepare(lines: Line[], skip: (at: number) => void): void {
  let longText = Infinity;
  for (let at = 0; at < lines.length; at += 1) {
    const line = lines[at];
    const indent = indentOf(line.text);
    const { key, lead, value } = split(line.text);
    if (!value || indent > longText) continue;
    // YAML refuses a tab here, and people still type one.
    line.text = line.text.replace(/^( *)\t[ \t]*/, '$1');
    longText = /^[|>][-+]?$/.test(value) ? indent : Infinity;
    if (key !== null || /^["'[\]{}]/.test(value)) continue;
    // YAML would read a key in `title == "a: b"`, and would join text at the left with the line below.
    if (/:[ \t]/.test(value)) line.text = lead + quote(value);
    if (!lead) {
      skip(at);
      at -= 1;
    }
  }
}
/** Removes an entry with everything below it. A dash stays, for the keys that follow in the same item. */
function drop(lines: Line[], at: number): void {
  const { key, lead, value } = split(lines[at].text);
  const column = lead.length;
  const isBelow = ({ text }: Line) =>
    !text.trim() ||
    indentOf(text) > column ||
    (key !== null && !value && /^-(?: |$)/.test(text.slice(column)));
  let end = at + 1;
  while (end < lines.length && isBelow(lines[end])) end += 1;
  const dash = lead.trimEnd();
  const isEmpty = key === null && !value;
  const rest =
    dash && !isEmpty ? [{ repairs: 2, source: dash, text: dash }] : [];
  lines.splice(at, end - at, ...rest);
}
/** The line of an offset in the fenced text, and the column in it. */
function placeOf(text: string, offset: number) {
  const before = text.slice(0, offset).split('\n');
  return { at: before.length - 2, column: before.at(-1)?.length ?? 0 };
}
/** Where a list or map opens that no line closes before `at`. */
function findOpen(lines: readonly Line[], at: number): number {
  for (let place = at - 1; place >= 0; place -= 1) {
    const { value } = split(lines[place].text);
    if (/[\]}],?$/.test(value)) break;
    if (/^[[{]/.test(value)) return place;
  }
  return at;
}

/** Keeps the text of a number that a formula could not write the same way, such as `1e5` or `0x10`. */
function toField(source: string, node: Node): unknown {
  const { entries, kind, value } = node;
  if (kind === 'list') return entries.map((item) => toField(source, item.node));
  if (kind === 'map') {
    const record: Record<string, unknown> = Object.create(null);
    for (const { key, node: item } of entries) {
      if (key !== null) record[showHashes(key)] = toField(source, item);
    }
    return record;
  }
  const text = source.slice(node.from, node.to);
  if (typeof value === 'string') {
    return showHashes(/^[|>]/.test(text) ? value.replace(/\n$/, '') : value);
  }
  if (value === null || typeof value === 'boolean') return value;
  const isPlain = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(text);
  const scaled = isPlain ? parseDecimalToScaled(text) : null;
  return scaled === null ? text : new YamlDecimal(formatScaledDecimal(scaled));
}

/** Flat TOML has the same values as YAML in one line. */
const fromToml = (texts: readonly string[], diagnostics: string[]) =>
  texts.flatMap((text) => {
    const line = take(UNTIL_COMMENT, text).trim();
    const at = line.indexOf('=');
    if (!line) return [];
    if (at > 0 && !line.startsWith('[')) {
      return `${line.slice(0, at).trim()}: ${line.slice(at + 1).trim()}`;
    }
    const what = line.startsWith('[') ? 'table header' : 'line';
    diagnostics.push(`Unsupported TOML ${what}: ${line.slice(0, 40)}`);
    return [];
  });
/** Reads strict YAML. Where it is none, it repairs or skips single lines, because people write these files by hand. */
export function parseYamlDocument(
  source: string,
  format: FrontmatterBlockInput['format'] = 'yaml'
): Readonly<{ diagnostics: string[]; value: Record<string, unknown> }> {
  const diagnostics: string[] = [];
  if (new TextEncoder().encode(source).length > MAX_YAML_BYTES) {
    diagnostics.push(
      `${format.toUpperCase()} input exceeds ${MAX_YAML_BYTES} byte limit`
    );
    return { diagnostics, value: {} };
  }
  // A file that has this character anyway must not get a `#` for it.
  const clean = source.replaceAll(HASH, '\uFFFD');
  const raw = (format === 'toml' ? clean : hideHashes(clean)).split(/\r\n?|\n/);
  const texts =
    format === 'toml'
      ? fromToml(raw, diagnostics)
      : raw.filter((text) => !/^(?:---|\.\.\.)[ \t]*$/.test(text));
  const lines = texts.map((text): Line => ({ repairs: 0, source: text, text }));
  const skip = (at: number) => {
    const text = showHashes(lines[at].source.trim());
    diagnostics.push(`Skipped unparseable YAML line: ${text.slice(0, 40)}`);
    drop(lines, at);
  };
  prepare(lines, skip);
  for (let left = MAX_REPAIRS; ; left -= 1) {
    const text = `---\n${lines.map((line) => line.text).join('\n')}\n---\n`;
    const result = parseFrontmatter(text, { isCaseExact: true });
    if (result.ok) {
      const value = result.root ? toField(text, result.root) : {};
      return { diagnostics, value: value as Record<string, unknown> };
    }
    const { code, first, offset } = result;
    const place = placeOf(text, offset);
    const last = Math.min(place.at, lines.length - 1);
    const twin = first === undefined ? null : placeOf(text, first);
    const isInside =
      twin && split(lines[twin.at].text).lead.length !== twin.column;
    const at = isInside ? twin.at : findOpen(lines, last);
    const line = lines[at];
    if (left <= 0) {
      diagnostics.push('Skipped the rest, which has too many mistakes');
      lines.length = at;
      continue;
    }
    const { key, lead, value } = split(line.text);
    const isKey =
      key !== null &&
      at === place.at &&
      place.column < lead.length + key.length;
    // The last one counts. A key inside of brackets has no line that could go.
    if (twin && isKey) {
      drop(lines, twin.at);
      continue;
    }
    const isReserved = code === 'RESERVED_KEY' && isKey;
    if (line.repairs < 2 && value && code !== 'TOO_DEEP' && !isReserved) {
      const name = isKey ? quote(key) : key;
      line.text = `${lead}${name === null ? '' : `${name}: `}${isKey ? value : quote(value)}`;
      line.repairs += 1;
      continue;
    }
    if (isReserved || line.text.trim() === '-') {
      drop(lines, at);
    } else skip(at);
  }
}

function blockOf(markdown: string): FrontmatterBlockInput | null {
  const lines = markdown.replace(/^\uFEFF/, '').split(/\r\n?|\n/);
  const fence = lines[0].trim();
  if (fence !== '---' && fence !== '+++') return null;
  // An indented marker is a part of some text.
  const closing = fence === '---' ? /^(?:---|\.\.\.)[ \t]*$/ : /^\+\+\+[ \t]*$/;
  const end = lines.findIndex((line, at) => at > 0 && closing.test(line));
  const value = lines.slice(1, end).join('\n');
  return end === -1
    ? null
    : { format: fence === '---' ? 'yaml' : 'toml', value };
}
function textOf(value: unknown): string {
  if (Array.isArray(value)) return value.map(textOf).join(',');
  if (value instanceof YamlDecimal) return value.value;
  if (value === null || value === undefined) return '';
  return typeof value === 'string' ? value : JSON.stringify(value);
}
function toFieldValue(value: unknown): RecordFieldValue {
  if (Array.isArray(value)) return value.map(textOf);
  if (value instanceof YamlDecimal) {
    return { kind: 'decimal', value: value.value };
  }
  return typeof value === 'boolean' || typeof value === 'string' ? value : null;
}

/** Parses and validates frontmatter record from `input` for the records formula and workbook engine. */
export function parseFrontmatterRecord(
  input: FrontmatterRecordInput
): WorkspaceRecordResult {
  const { file = {}, id, markdown } = input;
  const block = input.frontmatter ?? (markdown ? blockOf(markdown) : null);
  const { diagnostics, value } = block
    ? parseYamlDocument(block.value, block.format)
    : { diagnostics: [], value: {} };
  const properties: Record<string, RecordFieldValue> = {};
  for (const [key, field] of Object.entries(value)) {
    if (!isBlockedPropertyKey(key)) properties[key] = toFieldValue(field);
  }
  const path = (file.path ?? id ?? 'untitled.md').replace(/^\/+/, '');
  const slash = path.lastIndexOf('/');
  const { tag, tags } = properties;
  const single = typeof tag === 'string' ? [tag] : [];
  return {
    diagnostics,
    record: {
      file: {
        backlinks: file.backlinks ?? [],
        ext: file.ext ?? 'md',
        folder: file.folder ?? path.slice(0, Math.max(0, slash)),
        links: file.links ?? [],
        mtime: file.mtime,
        name: file.name ?? path.slice(slash + 1).replace(/\.[^.]+$/, ''),
        path,
        tags: file.tags ?? (Array.isArray(tags) ? tags : single),
      },
      id: id ?? path,
      properties,
    },
  };
}
