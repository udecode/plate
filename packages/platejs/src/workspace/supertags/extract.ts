import {
  compareStrings,
  isRecord,
  readBlockPlainText,
  readHeadingLevel,
} from '../../internal/engine-kit';
import { isWire } from '../../internal/exact-number';
import {
  type Frontmatter,
  HASH,
  hideHashes,
  parseFrontmatter,
  showHashes,
} from '../../internal/frontmatter-cst';
import {
  SUPERTAG_PROPS_RECORD_KEY,
  SUPERTAG_PROPS_RECORD_SET,
  SUPERTAG_TAGS_RECORD_KEY,
  SUPERTAG_TAGS_RECORD_SET,
  type SupertagScalarValue,
  isForbiddenPropertyKey,
  isScalarList,
  normalizePropertyKey,
  normalizeSupertagId,
  normalizeSupertagIds,
} from './schema-types';

/** Where a property comes from. A record wins over the text, and the text wins over the front matter. */
export type SupertagPropertySource = 'frontmatter' | 'inline' | 'record';

/** The supertags and the properties of a document, from all three sources. */
export interface ExtractedSupertagDocumentState {
  /** Why the front matter cannot be read. Nothing of it is in the other fields then. */
  readonly frontmatterError?: string;
  readonly hasFrontmatter: boolean;
  readonly properties: Readonly<Record<string, SupertagScalarValue>>;
  readonly sources: Readonly<Record<string, SupertagPropertySource>>;
  readonly supertags: readonly string[];
  readonly title: string;
}

/** Options of `extractSupertagDocumentState`. */
export interface ExtractSupertagDocumentOptions {
  readonly fallbackTitle?: string;
}

type SupertagProperties = Readonly<Record<string, SupertagScalarValue>>;
/** What one source says about a document. */
interface TaggedProperties {
  readonly properties: SupertagProperties;
  readonly supertags: readonly string[];
}

type Node = Record<string, unknown>;
const SKIPPED_TYPES = new Set<unknown>([
  'actionButton',
  'action_button',
  'code_block',
  'code_line',
  'inlineFormula',
  'inline_formula',
  'records_query',
  'supertag_base',
]);
const INLINE_TYPES = new Set<unknown>(['a', 'link', 'supertag']);

/** Whether the document does not have this content yet, or shows it without meaning it. */
export const isSkipped = (node: Node): boolean => {
  const marks = Array.isArray(node.authored) ? node.authored : [node.authored];
  return (
    node.authoredInsert === true ||
    marks.some((mark) => isRecord(mark) && mark.kind === 'insert') ||
    SKIPPED_TYPES.has(node.type)
  );
};
/** Whether a block holds text and no other block. */
export const isTextBlock = (children: readonly unknown[]): boolean =>
  !children.some(
    (child) =>
      isRecord(child) &&
      Array.isArray(child.children) &&
      !INLINE_TYPES.has(child.type)
  );
/** The text that can hold properties. Code and supertags cannot. */
export const propertyTextOf = (block: Node): string =>
  readBlockPlainText(
    block,
    (node, isNested) =>
      isSkipped(node) ||
      (isNested && node.type === 'supertag') ||
      (typeof node.text === 'string' && node.code === true)
  );

const LINE_PROPERTY = /^\s*([A-Za-z_][\w-]{0,63})\s*::\s*(.*)$/;
export const BRACKET_PROPERTY = /\[([A-Za-z_][\w-]{0,63})\s*::\s*([^\]]+)\]/g;
const INLINE_TAG = /(?:^|[\s(])#([A-Za-z0-9][\w-]{0,63})(?=$|[\s),.;:!?])/g;

/** `key:: value` over the whole line. */
export const linePropertyOf = (text: string) => {
  const match = LINE_PROPERTY.exec(text);
  return match && { key: normalizePropertyKey(match[1]), value: match[2] };
};
/** Every `[key:: value]` of the line. */
export const bracketPropertiesOf = (text: string) =>
  Array.from(text.matchAll(BRACKET_PROPERTY), ([, key, value]) => ({
    key: normalizePropertyKey(key),
    value,
  }));

/** The value of a property that is written in text, such as `12`, `"a b"` or `[a, b]`. */
export const parseScalarLiteral = (input: string): SupertagScalarValue => {
  const raw = input.trim();
  if (raw === '' || raw === 'null' || raw === '~') return null;
  if (raw === 'true' || raw === 'false') return raw === 'true';
  if (/^"[^]*"$/.test(raw)) {
    return raw
      .slice(1, -1)
      .replaceAll(/\\([n"\\])/g, (_, name) => (name === 'n' ? '\n' : name));
  }
  if (/^'[^]*'$/.test(raw)) return raw.slice(1, -1).replaceAll("''", "'");
  if (/^\[[^]*\]$/.test(raw)) {
    return raw
      .slice(1, -1)
      .split(',')
      .map((item) => String(parseScalarLiteral(item) ?? ''))
      .filter(Boolean);
  }
  const isNumber = /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(raw);
  return isNumber && Number.isFinite(Number(raw)) ? Number(raw) + 0 : raw;
};

/** Makes a plain number of each one that JSON holds as text. */
const numbersOf = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(numbersOf);
  return isWire(value) ? Number(value.value) : value;
};
/** Undefined when no property can hold the value. */
export const propertyValueOf = (
  value: unknown
): SupertagScalarValue | undefined => {
  if (value === null || typeof value === 'boolean') return value;
  if (typeof value === 'string') return value;
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value + 0 : undefined;
  }
  if (!Array.isArray(value)) return undefined;
  return value
    .map(propertyValueOf)
    .filter(
      (item) => item !== null && item !== undefined && !isScalarList(item)
    )
    .map(String);
};

/** Finds the supertags and the `key:: value` properties in the text of some blocks. */
export const extractInlinePropertiesFromNodes = (
  nodes: readonly unknown[]
): TaggedProperties => {
  const properties: Record<string, SupertagScalarValue> = {};
  const tags: string[] = [];
  const visit = (list: readonly unknown[]): void => {
    for (const node of list) {
      if (!isRecord(node) || isSkipped(node)) continue;
      if (node.type === 'supertag') {
        const tag = typeof node.tag === 'string' ? node.tag : node.value;
        tags.push(normalizeSupertagId(tag as string));
      } else if (typeof node.text === 'string') {
        if (node.code === true) continue;
        for (const [, tag] of node.text.matchAll(INLINE_TAG)) tags.push(tag);
      } else if (Array.isArray(node.children)) {
        if (isTextBlock(node.children)) {
          const text = propertyTextOf(node);
          const line = linePropertyOf(text);
          for (const { key, value } of line
            ? [line]
            : bracketPropertiesOf(text)) {
            if (key) properties[key] = parseScalarLiteral(value);
          }
        }
        visit(node.children);
      }
    }
  };
  visit(nodes);
  return { properties, supertags: normalizeSupertagIds(tags) };
};

type YamlNode = NonNullable<Frontmatter['root']>;
/** What a node holds. Each number is a plain one, so a map never passes for the text of a number. */
const valueOf = ({ entries, kind, value }: YamlNode): unknown => {
  if (kind === 'list') return entries.map(({ node }) => valueOf(node));
  if (kind === 'map') {
    return Object.fromEntries(
      entries.map(({ key, node }) => [showHashes(String(key)), valueOf(node)])
    );
  }
  return typeof value === 'string' ? showHashes(value) : numbersOf(value);
};

/** Whether a value goes on over the next line without a `|` or a `>`. A property with a typo in its colon would be a part of it. */
const runsOver = (source: string, { entries }: YamlNode): boolean =>
  entries.some(({ mark, node }) => {
    if (node.kind !== 'scalar') return runsOver(source, node);
    const text = source.slice(mark, node.to);
    return text.includes('\n') && !/^[ \t]*[|>]/.test(text);
  });

/**
 * Reads a YAML map that has no fences around it. Gives the reason when it cannot.
 * `#deal` stays text, because a tag that gets lost takes the redaction of its fields with it.
 */
export const readYaml = (
  yaml: string
): Readonly<Record<string, unknown>> | string => {
  if (yaml.includes(HASH)) return 'It has a character that is no text';
  const source = `---\n${hideHashes(yaml)}\n---\n`;
  const parsed = parseFrontmatter(source);
  if (!parsed.ok) return parsed.message;
  if (parsed.body !== source.length) return 'It has a fence inside';
  if (!parsed.root) return {};
  if (runsOver(source, parsed.root)) {
    return 'Text over more than one line needs a | or a >';
  }
  return valueOf(parsed.root) as Record<string, unknown>;
};
interface SupertagFrontmatter extends TaggedProperties {
  readonly title?: string;
}
/** Reads front matter without its fences. It gives the reason when one part cannot be a property, because a redaction has to know them all. */
export const readSupertagFrontmatter = (
  yaml: string
): SupertagFrontmatter | string => {
  const data = readYaml(yaml);
  if (typeof data === 'string') return `Malformed frontmatter: ${data}.`;
  const properties: Record<string, SupertagScalarValue> = {};
  const tags: string[] = [];
  let title: string | undefined;
  for (const [key, raw] of Object.entries(data)) {
    if (isForbiddenPropertyKey(key)) {
      return `Forbidden frontmatter key "${key}".`;
    }
    const value = propertyValueOf(raw);
    const isNested = Array.isArray(raw) && raw.some(isRecord);
    if (value === undefined || isNested) {
      return `Frontmatter key "${key}" holds more than text, numbers and lists.`;
    }
    const name = key.toLowerCase();
    if (name === 'title' && typeof value === 'string' && value.trim()) {
      title = value.trim();
    } else if (name === 'tags' || name === 'supertags') {
      const text = typeof value === 'string' ? [value] : [];
      const named = isScalarList(value) ? value : text;
      if (named.some((tag) => /,|#\w/.test(tag.replace(/^\s*#+/, '')))) {
        return `Several tags in "${key}" need a list.`;
      }
      tags.push(...named);
    } else if (normalizePropertyKey(key)) {
      properties[normalizePropertyKey(key)] = value;
    }
  }
  return { properties, supertags: normalizeSupertagIds(tags), title };
};

/** The front matter text that a document carries, if any. */
export const frontmatterOf = (document: Node) => {
  const meta = isRecord(document.meta) ? document.meta : {};
  const frontmatter = meta['markdown.frontmatter'];
  return isRecord(frontmatter) && typeof frontmatter.value === 'string'
    ? { format: undefined, ...frontmatter, value: frontmatter.value }
    : null;
};
/** The blocks of the document, and then those of its other roots in the order of their names. */
export const contentsOf = (
  document: Node
): ReadonlyArray<readonly unknown[]> => {
  const roots = Object.entries(isRecord(document.roots) ? document.roots : {})
    .sort(([a], [b]) => compareStrings(a, b))
    .map(([, blocks]) => blocks);
  return [document.children, ...roots].filter((list) => Array.isArray(list));
};
const recordOf = (document: Node, set: string, key: string): Node => {
  const records = isRecord(document.records) ? document.records[set] : null;
  const row = isRecord(records) ? records[key] : null;
  return isRecord(row) ? row : {};
};
const readRecords = (document: Node): TaggedProperties => {
  const properties: Record<string, SupertagScalarValue> = {};
  const row = recordOf(
    document,
    SUPERTAG_PROPS_RECORD_SET,
    SUPERTAG_PROPS_RECORD_KEY
  );
  for (const [raw, value] of Object.entries(row)) {
    const key = normalizePropertyKey(raw);
    const scalar = propertyValueOf(numbersOf(value));
    if (key && scalar !== undefined) properties[key] = scalar;
  }
  const { tags } = recordOf(
    document,
    SUPERTAG_TAGS_RECORD_SET,
    SUPERTAG_TAGS_RECORD_KEY
  );
  return {
    properties,
    supertags: normalizeSupertagIds(Array.isArray(tags) ? tags : []),
  };
};

/** Reads the supertags, the properties and the title of an editor document. */
export const extractSupertagDocumentState = (
  document: unknown,
  { fallbackTitle = 'Untitled' }: ExtractSupertagDocumentOptions = {}
): ExtractedSupertagDocumentState => {
  const doc = isRecord(document) ? document : {};
  const frontmatter = frontmatterOf(doc);
  const isYaml =
    frontmatter?.format === undefined || frontmatter.format === 'yaml';
  const header =
    frontmatter && isYaml ? readSupertagFrontmatter(frontmatter.value) : null;
  const sources: Array<[SupertagPropertySource, TaggedProperties]> = [
    ['inline', extractInlinePropertiesFromNodes(contentsOf(doc).flat())],
    ['record', readRecords(doc)],
  ];
  if (header && typeof header !== 'string') {
    sources.unshift(['frontmatter', header]);
  }
  const headings = (Array.isArray(doc.children) ? doc.children : []).map(
    (node) =>
      isRecord(node) && readHeadingLevel(node) === 1
        ? propertyTextOf(node).trim()
        : ''
  );
  const title = typeof header === 'string' ? undefined : header?.title;
  return {
    ...(typeof header === 'string' ? { frontmatterError: header } : {}),
    hasFrontmatter: frontmatter !== null,
    properties: Object.assign(
      {},
      ...sources.map(([, from]) => from.properties)
    ),
    sources: Object.fromEntries(
      sources.flatMap(([source, { properties }]) =>
        Object.keys(properties).map((key) => [key, source])
      )
    ),
    supertags: normalizeSupertagIds(
      sources.flatMap(([, { supertags }]) => supertags)
    ),
    title: title ?? headings.find(Boolean) ?? fallbackTitle,
  };
};
