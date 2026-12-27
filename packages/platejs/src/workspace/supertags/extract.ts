import { isRecord, readBlockPlainText, readHeadingLevel } from '../values';
import {
  SUPERTAG_PROPS_RECORD_KEY,
  SUPERTAG_PROPS_RECORD_SET,
  SUPERTAG_TAGS_RECORD_KEY,
  SUPERTAG_TAGS_RECORD_SET,
  type SupertagScalarValue,
  isForbiddenPropertyKey,
  normalizePropertyKey,
  normalizeSupertagId,
  normalizeZero,
} from './schema-types';

/** Allowed supertag property source values ('frontmatter' | 'inline' | 'record') in the workspace supertags schema, migration, and query engine. */
export type SupertagPropertySource = 'frontmatter' | 'inline' | 'record';

/** Interface defining extracted supertag document state in the workspace supertags schema, migration, and query engine. */
export interface ExtractedSupertagDocumentState {
  readonly frontmatterError?: string;
  readonly hasFrontmatter: boolean;
  readonly properties: Readonly<Record<string, SupertagScalarValue>>;
  readonly sources: Readonly<Record<string, SupertagPropertySource>>;
  readonly supertags: readonly string[];
  readonly title: string;
}

/** Interface defining extract supertag document options in the workspace supertags schema, migration, and query engine. */
export interface ExtractSupertagDocumentOptions {
  readonly fallbackTitle?: string;
}

export const INLINE_PROP_LINE_RE =
  /^\s*([A-Za-z_][A-Za-z0-9_-]{0,63})\s*::\s*(.*)$/;

export const INLINE_BRACKET_PROP_RE =
  /\[([A-Za-z_][A-Za-z0-9_-]{0,63})\s*::\s*([^\]]+)\]/g;

const INLINE_TAG_RE =
  /(?:^|[\s(])#([A-Za-z0-9][A-Za-z0-9_-]{0,63})(?=$|[\s),.;:!?])/g;

export const SKIPPED_BLOCK_TYPES = new Set<string>([
  'actionButton',
  'action_button',
  'code_block',
  'code_line',
  'inlineFormula',
  'inline_formula',
  'records_query',
  'supertag_base',
]);

export const isUnacceptedInsertNode = (
  node: Record<string, unknown>
): boolean => {
  if (node.authoredInsert === true) {
    return true;
  }
  if (Array.isArray(node.authored)) {
    return node.authored.some(
      (entry) => isRecord(entry) && entry.kind === 'insert'
    );
  }
  return isRecord(node.authored) && node.authored.kind === 'insert';
};

export const hasNestedBlockChild = (children: readonly unknown[]): boolean =>
  children.some(
    (child) =>
      isRecord(child) &&
      Array.isArray(child.children) &&
      child.type !== 'supertag' &&
      child.type !== 'a' &&
      child.type !== 'link'
  );

export const parseScalarLiteral = (rawInput: string): SupertagScalarValue => {
  const raw = rawInput.trim();
  if (raw.length === 0 || raw === 'null' || raw === '~') return null;
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  if (
    (raw.startsWith('"') && raw.endsWith('"') && raw.length >= 2) ||
    (raw.startsWith("'") && raw.endsWith("'") && raw.length >= 2)
  ) {
    const inner = raw.slice(1, -1);
    return raw.startsWith('"')
      ? inner
          .replaceAll('\\n', '\n')
          .replaceAll('\\"', '"')
          .replaceAll('\\\\', '\\')
      : inner.replaceAll("''", "'");
  }
  if (raw.startsWith('[') && raw.endsWith(']')) {
    const body = raw.slice(1, -1).trim();
    if (body.length === 0) return [];
    return body
      .split(',')
      .map((item) => {
        const parsed = parseScalarLiteral(item);
        return parsed === null ? '' : String(parsed);
      })
      .filter((item) => item.length > 0);
  }
  if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(raw)) {
    const n = Number(raw);
    if (Number.isFinite(n)) return normalizeZero(n);
  }
  return raw;
};

const coerceScalarValue = (value: unknown): SupertagScalarValue | undefined => {
  if (value === null) return null;
  if (typeof value === 'boolean' || typeof value === 'string') return value;
  if (typeof value === 'number') {
    return Number.isFinite(value) ? normalizeZero(value) : undefined;
  }
  if (Array.isArray(value)) {
    const items: string[] = [];
    for (const item of value) {
      if (typeof item === 'string') items.push(item);
      else if (
        (typeof item === 'number' && Number.isFinite(item)) ||
        typeof item === 'boolean'
      ) {
        items.push(String(item));
      }
    }
    return items;
  }
  return undefined;
};

const skipPropertyText = (
  node: Record<string, unknown>,
  nested: boolean
): boolean =>
  isUnacceptedInsertNode(node) ||
  (nested && node.type === 'supertag') ||
  (typeof node.type === 'string' && SKIPPED_BLOCK_TYPES.has(node.type)) ||
  (typeof node.text === 'string' && node.code === true);

export const collectAcceptedTextFromElement = (
  node: Record<string, unknown>
): string => readBlockPlainText(node, skipPropertyText);

/** Evaluates extract inline properties from nodes in the workspace supertags schema, migration, and query engine. */
export const extractInlinePropertiesFromNodes = (
  nodes: readonly unknown[]
): Readonly<{
  properties: Readonly<Record<string, SupertagScalarValue>>;
  supertags: readonly string[];
}> => {
  const properties: Record<string, SupertagScalarValue> = {};
  const tags = new Set<string>();

  const walk = (list: readonly unknown[]): void => {
    for (const rawNode of list) {
      if (!isRecord(rawNode)) continue;
      if (isUnacceptedInsertNode(rawNode)) continue;
      const nodeType = typeof rawNode.type === 'string' ? rawNode.type : '';
      if (nodeType && SKIPPED_BLOCK_TYPES.has(nodeType)) continue;

      if (nodeType === 'supertag') {
        const rawTag =
          typeof rawNode.tag === 'string'
            ? rawNode.tag
            : typeof rawNode.value === 'string'
              ? rawNode.value
              : '';
        const normalized = normalizeSupertagId(rawTag);
        if (normalized) tags.add(normalized);
        continue;
      }

      if (typeof rawNode.text === 'string') {
        if (rawNode.code === true) continue;
        INLINE_TAG_RE.lastIndex = 0;
        let match = INLINE_TAG_RE.exec(rawNode.text);
        while (match !== null) {
          const normalized = normalizeSupertagId(match[1] ?? '');
          if (normalized) tags.add(normalized);
          match = INLINE_TAG_RE.exec(rawNode.text);
        }
        continue;
      }

      if (Array.isArray(rawNode.children)) {
        if (!hasNestedBlockChild(rawNode.children)) {
          const lineText = collectAcceptedTextFromElement(rawNode);
          const lineMatch = INLINE_PROP_LINE_RE.exec(lineText);
          if (lineMatch) {
            const key = normalizePropertyKey(lineMatch[1] ?? '');
            if (key) {
              properties[key] = parseScalarLiteral(lineMatch[2] ?? '');
            }
          } else {
            INLINE_BRACKET_PROP_RE.lastIndex = 0;
            let bMatch = INLINE_BRACKET_PROP_RE.exec(lineText);
            while (bMatch !== null) {
              const key = normalizePropertyKey(bMatch[1] ?? '');
              if (key) {
                properties[key] = parseScalarLiteral(bMatch[2] ?? '');
              }
              bMatch = INLINE_BRACKET_PROP_RE.exec(lineText);
            }
          }
        }

        walk(rawNode.children);
      }
    }
  };

  walk(nodes);

  return {
    properties,
    supertags: [...tags].sort(),
  };
};

type StrictFrontmatterParseResult = Readonly<{
  error?: string;
  fields: Readonly<Record<string, SupertagScalarValue>>;
  ok: boolean;
  tags: readonly string[];
  title?: string;
}>;

const fmFail = (error: string): StrictFrontmatterParseResult => ({
  error,
  fields: {},
  ok: false,
  tags: [],
});

export const parseStrictFrontmatterText = (
  rawYaml: string
): StrictFrontmatterParseResult => {
  const fields: Record<string, SupertagScalarValue> = {};
  const tags = new Set<string>();
  const seenKeys = new Set<string>();
  let title: string | undefined;

  const lines = rawYaml.replaceAll('\r\n', '\n').split('\n');
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();
    if (trimmed.length === 0 || trimmed.startsWith('#')) {
      i += 1;
      continue;
    }
    if (/^\s/.test(line)) {
      return fmFail(`Unexpected indentation at frontmatter line ${i + 1}.`);
    }
    const colonIdx = line.indexOf(':');
    if (colonIdx <= 0) {
      return fmFail(`Malformed frontmatter line ${i + 1}.`);
    }
    const rawKey = line.slice(0, colonIdx).trim();
    if (isForbiddenPropertyKey(rawKey)) {
      return fmFail(`Forbidden frontmatter key "${rawKey}".`);
    }
    const lowerKey = rawKey.toLowerCase();
    if (seenKeys.has(lowerKey)) {
      return fmFail(`Duplicate frontmatter key "${rawKey}".`);
    }
    seenKeys.add(lowerKey);

    const rest = line.slice(colonIdx + 1).trim();
    if (rest.startsWith('&') || rest.startsWith('*') || rest.startsWith('!')) {
      return fmFail(
        'YAML anchors, aliases, and custom tags are forbidden in frontmatter.'
      );
    }

    let value: SupertagScalarValue;
    if (rest.length === 0) {
      const listItems: string[] = [];
      let j = i + 1;
      while (j < lines.length) {
        const sub = lines[j];
        if (sub.trim().length === 0 || sub.trim().startsWith('#')) {
          j += 1;
          continue;
        }
        const itemMatch = /^\s+-\s+(.*)$/.exec(sub);
        if (!itemMatch) break;
        const parsedItem = parseScalarLiteral(itemMatch[1] ?? '');
        if (parsedItem !== null) listItems.push(String(parsedItem));
        j += 1;
      }
      if (j === i + 1) {
        value = null;
      } else {
        value = listItems;
        i = j - 1;
      }
    } else {
      if (
        (rest.startsWith('"') && !rest.endsWith('"')) ||
        (rest.startsWith("'") && !rest.endsWith("'")) ||
        (rest.startsWith('[') && !rest.endsWith(']'))
      ) {
        return fmFail(
          `Unterminated scalar or array in frontmatter key "${rawKey}".`
        );
      }
      value = parseScalarLiteral(rest);
    }

    if (lowerKey === 'title' && typeof value === 'string' && value.trim()) {
      title = value.trim();
    } else if (lowerKey === 'tags' || lowerKey === 'supertags') {
      const list = Array.isArray(value)
        ? value
        : typeof value === 'string'
          ? [value]
          : [];
      for (const item of list) {
        const normalized = normalizeSupertagId(item);
        if (normalized) tags.add(normalized);
      }
    } else {
      const normalizedKey = normalizePropertyKey(rawKey);
      if (normalizedKey) {
        fields[normalizedKey] = value;
      }
    }
    i += 1;
  }

  return {
    fields,
    ok: true,
    tags: [...tags].sort(),
    ...(title !== undefined ? { title } : {}),
  };
};

export const serializeFrontmatterScalar = (
  value: SupertagScalarValue
): string => {
  if (value === null) return 'null';
  if (typeof value === 'boolean' || typeof value === 'number') {
    return String(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => JSON.stringify(item)).join(', ')}]`;
  }
  return JSON.stringify(value);
};

const extractTitleFromNodes = (
  nodes: readonly unknown[]
): string | undefined => {
  for (const node of nodes) {
    if (!isRecord(node) || isUnacceptedInsertNode(node)) continue;
    if (readHeadingLevel(node) === 1) {
      const text = collectAcceptedTextFromElement(node).trim();
      if (text.length > 0) return text;
    }
  }
  return undefined;
};

const extractRecordBackedSupertags = (
  document: Record<string, unknown>
): Readonly<{
  properties: Readonly<Record<string, SupertagScalarValue>>;
  supertags: readonly string[];
}> => {
  const properties: Record<string, SupertagScalarValue> = {};
  const tags = new Set<string>();
  const { records } = document;
  if (!isRecord(records)) return { properties, supertags: [] };

  const propsSet = records[SUPERTAG_PROPS_RECORD_SET];
  if (isRecord(propsSet)) {
    const propsRow = propsSet[SUPERTAG_PROPS_RECORD_KEY];
    if (isRecord(propsRow)) {
      for (const [rawKey, rawVal] of Object.entries(propsRow)) {
        const key = normalizePropertyKey(rawKey);
        if (!key) continue;
        const coerced = coerceScalarValue(rawVal);
        if (coerced !== undefined) properties[key] = coerced;
      }
    }
  }

  const tagsSet = records[SUPERTAG_TAGS_RECORD_SET];
  if (isRecord(tagsSet)) {
    const tagsRow = tagsSet[SUPERTAG_TAGS_RECORD_KEY];
    if (isRecord(tagsRow) && Array.isArray(tagsRow.tags)) {
      for (const rawTag of tagsRow.tags) {
        if (typeof rawTag !== 'string') continue;
        const normalized = normalizeSupertagId(rawTag);
        if (normalized) tags.add(normalized);
      }
    }
  }

  return { properties, supertags: [...tags].sort() };
};

/** Evaluates extract supertag document state in the workspace supertags schema, migration, and query engine. */
export const extractSupertagDocumentState = (
  document: unknown,
  options?: ExtractSupertagDocumentOptions
): ExtractedSupertagDocumentState => {
  if (!isRecord(document)) {
    return {
      hasFrontmatter: false,
      properties: {},
      sources: {},
      supertags: [],
      title: options?.fallbackTitle ?? 'Untitled',
    };
  }

  const children = Array.isArray(document.children) ? document.children : [];
  const rootNodes: unknown[] = [...children];
  if (isRecord(document.roots)) {
    for (const rootKey of Object.keys(document.roots).sort()) {
      const rootVal = Object.hasOwn(document.roots, rootKey)
        ? document.roots[rootKey]
        : undefined;
      if (Array.isArray(rootVal)) rootNodes.push(...rootVal);
    }
  }

  const properties: Record<string, SupertagScalarValue> = {};
  const sources: Record<string, SupertagPropertySource> = {};
  const tags = new Set<string>();
  let title: string | undefined;
  let hasFrontmatter = false;
  let frontmatterError: string | undefined;

  // Precedence order: 1. local frontmatter < 2. inline children < 3. replicated #1 records.
  if (isRecord(document.meta)) {
    const fm = document.meta['markdown.frontmatter'];
    if (isRecord(fm) && typeof fm.value === 'string') {
      hasFrontmatter = true;
      if (fm.format === 'yaml' || fm.format === undefined) {
        const parsed = parseStrictFrontmatterText(fm.value);
        if (!parsed.ok) {
          frontmatterError = parsed.error ?? 'Malformed frontmatter.';
        } else {
          if (parsed.title) ({ title } = parsed);
          for (const tag of parsed.tags) tags.add(tag);
          for (const [k, v] of Object.entries(parsed.fields)) {
            properties[k] = v;
            sources[k] = 'frontmatter';
          }
        }
      }
    }
  }

  const inline = extractInlinePropertiesFromNodes(rootNodes);
  for (const tag of inline.supertags) tags.add(tag);
  for (const [k, v] of Object.entries(inline.properties)) {
    properties[k] = v;
    sources[k] = 'inline';
  }

  const rec = extractRecordBackedSupertags(document);
  for (const tag of rec.supertags) tags.add(tag);
  for (const [k, v] of Object.entries(rec.properties)) {
    properties[k] = v;
    sources[k] = 'record';
  }

  const headingTitle = extractTitleFromNodes(children);
  return {
    ...(frontmatterError ? { frontmatterError } : {}),
    hasFrontmatter,
    properties,
    sources,
    supertags: [...tags].sort(),
    title: title ?? headingTitle ?? options?.fallbackTitle ?? 'Untitled',
  };
};
