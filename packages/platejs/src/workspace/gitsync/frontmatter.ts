import { isRecord, isReserved } from '../../internal/engine-kit';
import {
  parseFrontmatter,
  patchFrontmatter,
} from '../../internal/frontmatter-cst';
import { type TomlEntry, readToml } from '../frontmatter-fields.internal';
import { splitLinesPreservingOffsets } from './markdown';
import { parseGitSourceDocument } from './parse';
import type {
  FrontmatterVisibilityInspection,
  GitFrontmatterBlock,
  GitFrontmatterField,
  GitFrontmatterPatch,
  GitFrontmatterPatchResult,
  ParseGitSourceOptions,
} from './types';

export type FieldValue = boolean | number | string;

const TABLE = 'toml-table-section';
/** A field whose lines count from the first one behind the fence. */
type Draft = Omit<
  GitFrontmatterField,
  'editable' | 'quoteStyle' | 'unsupported'
>;
const toFields = (
  drafts: readonly Draft[],
  firstLine: number
): readonly GitFrontmatterField[] => {
  const counts = new Map<string, number>();
  for (const { key, unsupportedReason } of drafts) {
    // A `[[list]]` may come more than once.
    if (unsupportedReason !== TABLE) {
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }
  return drafts.map((draft) => {
    const { key, rawValue } = draft;
    const isRepeated = (counts.get(key) ?? 0) > 1;
    const unsupportedReason =
      (isRepeated && 'duplicate-key') ||
      (isReserved(key) && 'prototype-key') ||
      draft.unsupportedReason;
    const quotes = { '"': 'double', "'": 'single' } as const;
    return {
      ...draft,
      editable: !unsupportedReason,
      endLine: firstLine + draft.endLine,
      quoteStyle: quotes[rawValue[0] as '"' | "'"] ?? 'none',
      startLine: firstLine + draft.startLine,
      ...(unsupportedReason ? { unsupported: true, unsupportedReason } : {}),
    };
  });
};

/** Whether a key or a table comes twice, which no TOML reader takes. Only a `[[list]]` may. */
function hasRepeats(entries: readonly TomlEntry[]): boolean {
  const seen = new Set<string>();
  return entries.some(({ key, kind, rawValue }) => {
    const isTable = kind === 'table';
    const name = isTable ? /^\[[^[\],]+\](?!,)/.exec(key)?.[0] : key;
    if (name && seen.has(name)) return true;
    seen.add(name ?? '');
    return isTable && hasRepeats(readToml(rawValue) ?? []);
  });
}
function readTomlFields(body: string): readonly Draft[] {
  const entries = readToml(body) ?? [];
  const broken = hasRepeats(entries) && 'toml-unreadable';
  return entries.flatMap(({ kind, line, value, ...entry }) => {
    if (kind === 'unknown') return [];
    const { comment, endLine, key, rawKey, rawValue } = entry;
    const isPlain = value !== undefined && typeof value !== 'object';
    const unsupportedReason =
      (kind === 'table' && TABLE) ||
      broken ||
      (!isPlain && 'toml-complex-value');
    return {
      ...(comment ? { comment } : {}),
      endLine,
      key,
      rawKey,
      rawValue,
      startLine: line,
      ...(unsupportedReason ? { unsupportedReason } : {}),
      value:
        kind === 'table' ? '' : typeof value === 'string' ? value : rawValue,
    };
  });
}

const YAML_LINE =
  /^("(?:\\.|[^"\n])+"|'(?:''|[^'\n])+'|[^\s:#[\]{},][^:\n]*?)[ \t]*:[ \t]*(.*)$/;
/** Lists the keys of a header that the parser refuses, so that a caller can see them. None of them can change. */
function readBrokenYamlFields(body: string): readonly Draft[] {
  return body.split('\n').flatMap((text, line) => {
    const [, rawKey, rawValue] = YAML_LINE.exec(text) ?? [];
    if (!rawKey) return [];
    const alone = parseFrontmatter(`---\n${rawKey}: 0\n---\n`);
    return {
      endLine: line,
      key: (alone.ok && Object.keys(alone.data)[0]) || rawKey,
      rawKey,
      rawValue,
      startLine: line,
      unsupportedReason: 'yaml-unreadable',
      value: rawValue.replace(/^(["'])(.*)\1$/, '$2'),
    };
  });
}

function readYamlFields(body: string): readonly Draft[] {
  const source = `---\n${body}\n---\n`;
  const parsed = parseFrontmatter(source, { isCaseExact: true });
  if (!parsed.ok || parsed.root?.isFlow) return readBrokenYamlFields(body);
  const lineOf = (offset: number) =>
    source.slice(0, offset).split('\n').length - 2;
  return (parsed.root?.entries ?? []).map(({ from, key, mark, node }) => {
    const isLong = source.slice(mark, node.to).includes('\n');
    const rawValue = source.slice(isLong ? mark : node.from, node.to).trim();
    const comment = /^[ \t]+(#.*)/.exec(source.slice(node.to))?.[1];
    const unsupportedReason =
      (isLong && 'yaml-nested-or-multiline') ||
      (node.kind !== 'scalar' && 'yaml-flow-collection');
    const text = typeof node.value === 'string' ? node.value : rawValue;
    return {
      ...(comment && !isLong ? { comment } : {}),
      endLine: lineOf(node.to),
      key: key ?? '',
      rawKey: source.slice(from, mark).replace(/[ \t]*:$/, ''),
      rawValue,
      startLine: lineOf(from),
      ...(unsupportedReason ? { unsupportedReason } : {}),
      value: isLong ? '' : text,
    };
  });
}

/**
 * Lists the top-level fields of YAML or TOML frontmatter with the lines that each one takes. Only a plain value on one
 * line is editable, and nothing is when the YAML is broken.
 */
export function parseFrontmatterFields({
  format,
  startLine,
  value,
}: GitFrontmatterBlock): readonly GitFrontmatterField[] {
  const read = format === 'toml' ? readTomlFields : readYamlFields;
  return toFields(read(value), startLine + 1);
}

const PLAIN_NUMBER = /^[-+]?(?:0|[1-9]\d*)(?:\.\d+)?(?:e[-+]?\d+)?$/i;
/** What text without quotes stands for. A number that would lose digits stays text. */
function readPlainValue(text: string): FieldValue {
  const word = text.trim();
  if (/^(?:true|false)$/i.test(word)) return word.toLowerCase() === 'true';
  const number = Number(word);
  return PLAIN_NUMBER.test(word) && Math.abs(number) <= Number.MAX_SAFE_INTEGER
    ? number
    : text;
}
export const readFieldValue = (field: GitFrontmatterField): FieldValue =>
  field.quoteStyle === 'none' ? readPlainValue(field.rawValue) : field.value;
/** Forms send `'true'` and `'3'` as text. A field that holds a boolean or a number keeps its type. */
function keepType(
  value: FieldValue,
  field: GitFrontmatterField | undefined
): FieldValue {
  if (typeof value !== 'string' || !field) return value;
  const typed = readPlainValue(value);
  return typeof typed === typeof readFieldValue(field) ? typed : value;
}

type Changes = ReadonlyMap<string, FieldValue | undefined>;
type Fields = ReadonlyMap<string, GitFrontmatterField>;

function formatToml(value: FieldValue, isSingle: boolean): string {
  if (typeof value !== 'string') return String(value);
  // oxlint-disable-next-line no-control-regex -- TOML refuses these in single quotes.
  const canBeSingle = !/['\u0000-\u0008\u000A-\u001F\u007F]/.test(value);
  return isSingle && canBeSingle
    ? `'${value}'`
    : JSON.stringify(value).replaceAll('\u007F', '\\u007F');
}
function patchToml(
  block: GitFrontmatterBlock,
  changes: Changes,
  fields: Fields
): string {
  const { raw, startLine } = block;
  const lines = splitLinesPreservingOffsets(raw);
  const texts = lines.map(({ eol, text }) => text + eol);
  let added = '';
  for (const [key, value] of changes) {
    const field = fields.get(key);
    const at = (field?.startLine ?? 0) - startLine;
    if (value === undefined) {
      if (field) texts[at] = '';
    } else if (field) {
      const { rawKey, rawValue } = field;
      const text = texts[at];
      const from = text.indexOf(rawValue, text.indexOf(rawKey) + rawKey.length);
      const next = formatToml(value, field.quoteStyle === 'single');
      texts[at] =
        text.slice(0, from) + next + text.slice(from + rawValue.length);
    } else added += `${key} = ${formatToml(value, false)}${lines[0].eol}`;
  }
  // A key behind the first table would belong to that table.
  const table = parseFrontmatterFields(block).find(
    (field) => field.unsupportedReason === TABLE
  );
  const end = table ? table.startLine - startLine : texts.length - 1;
  return [...texts.slice(0, end), added, ...texts.slice(end)].join('');
}

/**
 * Surgically patches YAML or TOML frontmatter while preserving untouched lines, comments,
 * key order, quote styles, and YAML 1.1 safe quoting. Refuses unsupported/multiline/duplicate keys.
 */
export function patchFrontmatterRaw(
  frontmatter: GitFrontmatterBlock,
  patch: GitFrontmatterPatch
): GitFrontmatterPatchResult {
  const refuse = (error: string, key = '') =>
    ({ error, key, ok: false }) as const;
  if (!isRecord(patch)) return refuse('Invalid frontmatter patch object');
  const { remove = [], set = {} } = patch;
  if (!Array.isArray(remove)) {
    return refuse('frontmatterPatch.remove must be an array of keys');
  }
  if (!isRecord(set)) {
    return refuse('frontmatterPatch.set must be a plain key-value object');
  }
  const fields = new Map(
    parseFrontmatterFields(frontmatter).map((field) => [field.key, field])
  );
  const changes = new Map<string, FieldValue | undefined>();
  for (const key of remove) {
    if (typeof key !== 'string') {
      return refuse('frontmatterPatch.remove keys must be strings');
    }
    if (isReserved(key)) {
      return refuse(`Prototype key "${key}" is forbidden`, key);
    }
    changes.set(key, undefined);
  }
  for (const [key, value] of Object.entries(set)) {
    const isPlain =
      typeof value === 'string' ||
      typeof value === 'boolean' ||
      Number.isFinite(value);
    if (!isPlain) {
      return refuse(`Invalid frontmatter value type for key "${key}"`, key);
    }
    if (isReserved(key) || !/^[\w.-]+$/.test(key)) {
      return refuse(`Invalid frontmatter key "${key}"`, key);
    }
    const field = fields.get(key);
    // Some numbers have too many digits for `keepType`, but the same digits are no change.
    const isSame =
      value === field?.rawValue && PLAIN_NUMBER.test(field.rawValue);
    if (!changes.has(key) && !isSame) changes.set(key, keepType(value, field));
  }
  for (const [key, value] of changes) {
    const field = fields.get(key);
    if (!field || field.editable) continue;
    const verb = value === undefined ? 'remove' : 'patch';
    return refuse(
      `Cannot ${verb} unsupported frontmatter key "${key}" (${field.unsupportedReason})`,
      key
    );
  }

  const { raw, value: body } = frontmatter;
  let text = raw;
  if (frontmatter.format === 'toml') {
    for (const [key, value] of changes) {
      const field = fields.get(key);
      const old = field && readFieldValue(field);
      if (value === old) changes.delete(key);
    }
    const entries = readToml(body);
    if (changes.size > 0 && (!entries || hasRepeats(entries))) {
      return refuse('The frontmatter is too large or repeats a key');
    }
    text = patchToml(frontmatter, changes, fields);
  } else if (changes.size > 0) {
    const end = raw.lastIndexOf('\n') + 1;
    // The closing line can be three dots, which the parser refuses.
    const patched = patchFrontmatter(
      `${raw.slice(0, end)}---`,
      Object.fromEntries(changes)
    );
    if (!patched.ok) {
      const [key] = changes.keys();
      return refuse(`Cannot patch this frontmatter: ${patched.message}`, key);
    }
    text = patched.text.slice(0, -3) + raw.slice(end);
    for (const key of changes.keys()) {
      if (!patched.changed.has(key)) changes.delete(key);
    }
  }
  const changedKeys = [...changes.keys()];
  const changedLines = changedKeys.filter((key) => fields.has(key)).length;
  return {
    changedKeys,
    ok: true,
    raw: text,
    unchangedLines: body.split('\n').length - changedLines,
  };
}

/** Quotes that start a value or a key, and comments. The `'` in `don't` starts nothing. */
const NOT_VISIBILITY =
  /(?<![^\s[{,:?=-])(?:(["'])visibility\1|"(?:\\.|[^"\\\n])*"|'(?:''|[^'\n])*')|(?<=^|\s)#[^\n]*/gim;
const VISIBILITY_KEY =
  /^[ \t]*(["']?)visibility\1[ \t]*[:=]|^[ \t]*\?\s*(["']?)visibility\2(?=[\s:]|$)|[{,]\s*(["']?)visibility\3\s*:/gim;
/** Counts the keys named `visibility` at any depth, so that none of them goes unseen. */
function countVisibilityKeys(header: string): number {
  const keys = header.replaceAll(NOT_VISIBILITY, (all, quote?: string) =>
    quote ? all : ''
  );
  return [...keys.matchAll(VISIBILITY_KEY)].length;
}
/** A header behind blank lines or YAML directives, which some tools still read. */
const HIDDEN_HEADER =
  /^\uFEFF?(?:[^\S\n]*(?:%(?:YAML|TAG)\b[^\n]*)?\n)+(---|\+\+\+)\s*?\n([^]*?\n)?(?:\1|\.\.\.)\s*?(?:\n|$)/i;

/**
 * Inspects frontmatter `visibility` with strict allow-list semantics:
 * any case/quoted/duplicate/multiline/tagged visibility key is detected, and `resolvedPublic`
 * is `true` ONLY when a single unambiguous plain scalar equals `public`.
 */
export function inspectFrontmatterVisibility(
  source: string,
  options?: ParseGitSourceOptions
): FrontmatterVisibilityInspection {
  const { frontmatter } = parseGitSourceDocument(source, options);
  const header = frontmatter?.value ?? HIDDEN_HEADER.exec(source)?.[2] ?? '';
  const fields = frontmatter
    ? parseFrontmatterFields(frontmatter).filter(
        ({ key }) => key.toLowerCase() === 'visibility'
      )
    : [];
  const count = countVisibilityKeys(header);
  const [field] = fields;
  const isSingle = fields.length === 1 && count <= 1;
  const resolvedValue = (isSingle && field.value.trim().toLowerCase()) || null;
  const isAmbiguous = isSingle ? !field.editable : fields.length + count > 0;
  return {
    hasVisibilityKey: fields.length + count > 0,
    isAmbiguous,
    rawValues: fields.map(({ value }) => value),
    resolvedPublic: !isAmbiguous && resolvedValue === 'public',
    resolvedValue,
  };
}
