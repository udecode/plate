import { isRecord, isReserved, utf8ByteLength } from '../internal/engine-kit';
import { MAX_YAML_BYTES, parseFrontmatter } from '../internal/frontmatter-cst';

/** Scalar or inline list accepted in strict YAML and TOML metadata. */
export type StrictFrontmatterScalar =
  | boolean
  | null
  | number
  | string
  | readonly StrictFrontmatterScalar[];
export type FrontmatterFormat = 'toml' | 'yaml';

/** A setting, a table, or a line that is neither. Each has the lines from `line` to `endLine`. */
export interface TomlEntry {
  readonly kind: 'field' | 'table' | 'unknown';
  readonly key: string;
  readonly rawKey: string;
  readonly rawValue: string;
  readonly comment?: string;
  readonly line: number;
  readonly endLine: number;
  /** Only for a value on one line that this reader knows: text, a number, a boolean, a date or a flat list of them. */
  readonly value?: StrictFrontmatterScalar;
}
const TOML_KEY = /[ \t]*("(?:\\.|[^"\\\n])+"|'[^'\n]+'|[\w.-]+)[ \t]*=[ \t]*/y;
/** A table ends where the next one starts. */
const TOML_TABLE = /[ \t]*(\[[^\n]*)((?:\n(?![ \t]*\[)[^\n]*)*)/y;
const TOML_PART =
  /"""[^]*?"""|'''[^]*?'''|"(?:\\.|[^"\\\n])*"|'[^'\n]*'|#[^\n]*|[^"'#\n]/y;
const TOML_ITEM = /"(?:\\.|[^"\\])*"|'[^']*'|[^\s,"'[\]{}][^,"'[\]{}]*/g;
const TOML_DATE =
  /^\d{4}-\d\d-\d\d(?:[Tt ]\d\d:\d\d:\d\d(?:\.\d+)?(?:[Zz]|[+-]\d\d:\d\d)?)?$/;
const NUMBER = /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/;

function tomlScalar(raw: string): StrictFrontmatterScalar | undefined {
  if (/^'[^'\n]*'$/.test(raw)) return raw.slice(1, -1);
  if (raw === 'true' || raw === 'false') return raw === 'true';
  if (NUMBER.test(raw)) return Number(raw);
  if (TOML_DATE.test(raw)) return raw;
  if (!/^"(?:\\.|[^"\\\n])*"$/.test(raw)) return undefined;
  try {
    return JSON.parse(raw) as string;
  } catch {
    return undefined;
  }
}
function tomlValue(raw: string): StrictFrontmatterScalar | undefined {
  const inner = /^\[([^\n]*)\]$/.exec(raw)?.[1];
  if (inner === undefined) return tomlScalar(raw);
  if (!/^\s*(?:_,\s*)*(?:_\s*)?$/.test(inner.replaceAll(TOML_ITEM, '_'))) {
    return undefined;
  }
  const items: StrictFrontmatterScalar[] = [];
  for (const [text] of inner.matchAll(TOML_ITEM)) {
    const item = tomlScalar(text.trim());
    if (item === undefined) return undefined;
    items.push(item);
  }
  return items;
}
/**
 * Lists what a TOML header has, or null when it is too large. It changes nothing, so a caller can edit the lines of one
 * entry.
 */
export function readToml(body: string): readonly TomlEntry[] | null {
  if (utf8ByteLength(body) > MAX_YAML_BYTES) return null;
  const entries: TomlEntry[] = [];
  const match = (pattern: RegExp, at: number) => {
    pattern.lastIndex = at;
    return pattern.exec(body);
  };
  let line = 0;
  for (let at = 0; at < body.length; at += 1, line += 1) {
    const from = at;
    const first = line;
    const add = (entry: Omit<TomlEntry, 'endLine' | 'line'>) => {
      line += body.slice(from, at).split('\n').length - 1;
      entries.push({ ...entry, line: first, endLine: line });
    };
    const table = match(TOML_TABLE, from);
    const key = match(TOML_KEY, from);
    if (table) {
      at += table[0].length;
      const rawKey = table[1].trim();
      const rawValue = table[2].slice(1);
      add({ kind: 'table', key: rawKey, rawKey, rawValue });
    } else if (key) {
      at += key[0].length;
      const start = at;
      let end = at;
      let depth = 0;
      let comment: string | undefined;
      while (at < body.length && (depth > 0 || body[at] !== '\n')) {
        // A quote without an end stays in the value, which is then none that this reader knows.
        const part = match(TOML_PART, at)?.[0] ?? body[at];
        if (/^[[{]/.test(part)) depth += 1;
        if (/^[\]}]/.test(part)) depth -= 1;
        at += part.length;
        if (!part.startsWith('#')) end = at;
        else if (depth === 0) comment = part;
      }
      const rawKey = key[1];
      const rawValue = body.slice(start, end).trimEnd();
      const name = /^["']/.test(rawKey) ? tomlScalar(rawKey) : rawKey;
      const value = tomlValue(rawValue);
      add({
        kind: 'field',
        key: String(name ?? rawKey),
        rawKey,
        rawValue,
        ...(comment ? { comment } : {}),
        value,
      });
    } else {
      at = body.indexOf('\n', from);
      if (at < 0) at = body.length;
      const rawKey = body.slice(from, at).trim();
      if (!rawKey || rawKey.startsWith('#')) continue;
      add({ kind: 'unknown', key: '', rawKey, rawValue: '' });
    }
  }
  return entries;
}

type Fields = Readonly<Record<string, StrictFrontmatterScalar>>;
type FrontmatterFields =
  | Readonly<{ status: 'absent' }>
  | Readonly<{
      status: 'valid';
      fields: Fields;
      format: FrontmatterFormat;
      /** The text between the fences. */
      raw: string;
    }>
  | Readonly<{ status: 'malformed'; code: string; detail: string }>;
const malformed = (code: string, detail: string): FrontmatterFields =>
  Object.freeze({ status: 'malformed', code: `frontmatter-${code}`, detail });

type Node = NonNullable<
  Extract<ReturnType<typeof parseFrontmatter>, { ok: true }>['root']
>;
/** A scalar on one line, or a list of them. Numbers such as `007` stay text, so that nothing is lost. */
function yamlValue(
  { entries, from, kind, to, value }: Node,
  source: string
): StrictFrontmatterScalar | undefined {
  if (kind === 'list') {
    const items: StrictFrontmatterScalar[] = [];
    for (const { node } of entries) {
      const item = yamlValue(node, source);
      if (item === undefined) return undefined;
      items.push(item);
    }
    return Object.freeze(items);
  }
  const text = source.slice(from, to);
  if (kind === 'map' || /^[|>]|\n/.test(text)) return undefined;
  if (typeof value === 'string') return value;
  if (NUMBER.test(text)) return Number(text);
  if (text === 'true' || text === 'false') return text === 'true';
  return /^(?:~|null)?$/.test(text) ? null : text;
}
/** YAML takes `private:: true` for a key named `private:`, which no rule knows. Its author meant `private`. */
const ODD_KEY = /[:{}[\]&*!|>%@`?]/;
const BLOCK = /^\uFEFF?(---|\+\+\+)[ \t]*\n((?:[^]*?\n)?)\1[ \t]*(?:\n|$)/;
/**
 * Reads the settings of a Markdown file for a check that must fail closed. Maps, text of more than one line and
 * whatever two readers could read in two ways make the header malformed.
 */
export function readFrontmatterFields(
  input: string | Uint8Array
): FrontmatterFields {
  let source: string;
  try {
    const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
    source = typeof input === 'string' ? input : decoder.decode(input);
  } catch {
    return malformed('invalid-utf8', 'The file is not valid UTF-8.');
  }
  source = source.replaceAll(/\r\n?/g, '\n');
  const parsed = parseFrontmatter(source);
  if (parsed.status === 'absent') return Object.freeze({ status: 'absent' });
  if (!parsed.ok && parsed.status === 'malformed') {
    const code = parsed.code.toLowerCase().replaceAll('_', '-');
    return malformed(code, `${parsed.message}.`);
  }
  const raw = BLOCK.exec(source)?.[2].slice(0, -1) ?? '';
  const values: Array<[string, StrictFrontmatterScalar | undefined]> = [];
  if (parsed.ok) {
    if (parsed.root?.isFlow) return malformed('flow', 'A flow map is refused.');
    for (const { from, key, node } of parsed.root?.entries ?? []) {
      const name = key ?? '';
      const isOdd = !/["']/.test(source[from]) && ODD_KEY.test(name);
      values.push([name, isOdd ? undefined : yamlValue(node, source)]);
    }
  } else {
    const entries = readToml(raw);
    if (!entries) return malformed('too-large', 'The header is too large.');
    for (const { key, value } of entries) values.push([key, value]);
  }
  const seen = new Set<string>();
  const fields: Record<string, StrictFrontmatterScalar> = {};
  for (const [key, value] of values) {
    const name = key.toLowerCase();
    if (value === undefined) {
      return malformed('unsupported-value', `"${key}" is not a plain setting.`);
    }
    if (isReserved(name) || seen.has(name)) {
      return malformed('refused-key', `"${key}" is reserved or repeated.`);
    }
    seen.add(name);
    fields[key] = value;
  }
  const format = parsed.ok ? 'yaml' : 'toml';
  return Object.freeze({
    status: 'valid',
    fields: Object.freeze(fields),
    format,
    raw,
  });
}
/** Reads the settings that a document keeps without their fences under `markdown.frontmatter`. */
export function readStoredFrontmatter(
  meta: Readonly<Record<string, unknown>> | undefined
): FrontmatterFields {
  const stored = meta?.['markdown.frontmatter'];
  if (stored === undefined) return Object.freeze({ status: 'absent' });
  const { format = null, value = null } = isRecord(stored) ? stored : {};
  const isKnown = format === 'toml' || format === 'yaml';
  if (!isKnown || typeof value !== 'string') {
    return malformed('invalid-meta', 'The stored front matter is broken.');
  }
  const fence = format === 'toml' ? '+++' : '---';
  const read = readFrontmatterFields(`${fence}\n${value}\n${fence}\n`);
  // A fence inside would hide the settings behind it.
  const isCut =
    read.status === 'valid' && read.raw !== value.replaceAll(/\r\n?/g, '\n');
  return isCut ? malformed('embedded-fence', 'It has a fence inside.') : read;
}

/** Which settings keep a file away from the cloud. */
export type CloudRules = Readonly<{
  denyWhenFalseKeys: readonly string[];
  denyWhenTrueKeys: readonly string[];
  denyWhenValueIn: Readonly<Record<string, readonly string[]>>;
  optInKeys: readonly string[];
  requireExplicitOptIn: boolean;
}>;
/** The rules in small letters and in one order, which a digest needs. What `policy` leaves out comes from `usual`. */
export function resolveCloudRules(
  policy: Partial<CloudRules>,
  usual: CloudRules
) {
  const sorted = (list: readonly string[]) =>
    list.map((text) => text.trim().toLowerCase()).sort();
  const denyWhenValueIn = policy.denyWhenValueIn ?? usual.denyWhenValueIn;
  const values = Object.keys(denyWhenValueIn)
    .sort()
    .map(
      (key) => [key.trim().toLowerCase(), sorted(denyWhenValueIn[key])] as const
    );
  return {
    denyWhenFalse: sorted(policy.denyWhenFalseKeys ?? usual.denyWhenFalseKeys),
    denyWhenTrue: sorted(policy.denyWhenTrueKeys ?? usual.denyWhenTrueKeys),
    denyWhenValueIn: new Map(values),
    optIn: sorted(policy.optInKeys ?? usual.optInKeys),
    requireExplicitOptIn:
      policy.requireExplicitOptIn ?? usual.requireExplicitOptIn,
  };
}
type ResolvedRules = ReturnType<typeof resolveCloudRules>;
/** Why one setting keeps the file away from the cloud, or null. A value that is hard to read counts as a refusal. */
export function denyField(rules: ResolvedRules, key: string, value: unknown) {
  const name = key.trim().toLowerCase();
  if (
    rules.denyWhenTrue.includes(name) &&
    !(value === false || value === null)
  ) {
    return 'deny-true-key';
  }
  if (rules.denyWhenFalse.includes(name) && value !== true) {
    return 'deny-false-key';
  }
  const denied = rules.denyWhenValueIn.get(name);
  if (!denied) return null;
  if (typeof value !== 'string') return 'deny-non-string-value';
  return denied.includes(value.trim().toLowerCase()) ? 'deny-value-in' : null;
}
/** Whether one setting says that the cloud may have the file. */
export function isOptIn(rules: ResolvedRules, key: string, value: unknown) {
  const name = key.trim().toLowerCase();
  return (
    (rules.optIn.includes(name) && value === true) ||
    (name === 'visibility' &&
      typeof value === 'string' &&
      value.trim().toLowerCase() === 'public')
  );
}
