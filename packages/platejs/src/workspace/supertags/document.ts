import { isRecord, readBlockPlainText, readHeadingLevel } from '../values';
import {
  SUPERTAG_PROPS_RECORD_KEY,
  SUPERTAG_PROPS_RECORD_SET,
  SUPERTAG_TAGS_RECORD_KEY,
  SUPERTAG_TAGS_RECORD_SET,
  type SupertagFieldDefinition,
  type SupertagScalarValue,
  type SupertagSchemaRegistry,
  expandSupertagDescendants,
  isForbiddenPropertyKey,
  normalizePropertyKey,
  normalizeSupertagId,
  normalizeZero,
  resolveEffectiveDocSchema,
  resolveSupertagRegistry,
} from './schema';

/** Interface defining supertag document record in the workspace supertags schema, migration, and query engine. */
export interface SupertagDocumentRecord {
  readonly cloudSafePrivate?: boolean;
  readonly collection?: string;
  readonly docId: string;
  readonly locked?: boolean;
  readonly properties: Readonly<Record<string, SupertagScalarValue>>;
  readonly supertags: readonly string[];
  readonly title: string;
}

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

/** Interface defining supertag validation issue in the workspace supertags schema, migration, and query engine. */
export interface SupertagValidationIssue {
  readonly code:
    | 'field-type-conflict'
    | 'invalid-option'
    | 'invalid-type'
    | 'missing-required-field'
    | 'missing-required-tag'
    | 'quarantined-schema'
    | 'unknown-schema';
  readonly field?: string;
  readonly message: string;
  readonly tag?: string;
}

/** Interface defining supertag validation result in the workspace supertags schema, migration, and query engine. */
export interface SupertagValidationResult {
  readonly issues: readonly SupertagValidationIssue[];
  readonly ok: boolean;
}

/** Interface defining supertag property patch in the workspace supertags schema, migration, and query engine. */
export interface SupertagPropertyPatch {
  readonly docId: string;
  readonly field: string;
  readonly nextValue: SupertagScalarValue;
  readonly previousValue: SupertagScalarValue;
  readonly storageTarget: 'record';
}

/** Interface defining plan supertag cell patch input in the workspace supertags schema, migration, and query engine. */
export interface PlanSupertagCellPatchInput {
  readonly allowLockedOverride?: boolean;
  readonly doc: SupertagDocumentRecord;
  readonly field: string;
  readonly nextValue: SupertagScalarValue;
  readonly registry: SupertagSchemaRegistry;
}

/** Interface defining plan supertag cell patch result in the workspace supertags schema, migration, and query engine. */
export interface PlanSupertagCellPatchResult {
  readonly errorCode?:
    | 'field-locked'
    | 'forbidden-key'
    | 'invalid-option'
    | 'invalid-type'
    | 'schema-error';
  readonly errorMessage?: string;
  readonly nextDoc?: SupertagDocumentRecord;
  readonly ok: boolean;
  readonly patch?: SupertagPropertyPatch;
}

const ISO_DATE_RE =
  /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;

const SAFE_URL_RE = /^https?:\/\/[^\s]+$/i;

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
      else if (typeof item === 'number' && Number.isFinite(item)) {
        items.push(String(item));
      } else if (typeof item === 'boolean') {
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
        const hasBlockChild = rawNode.children.some(
          (child) =>
            isRecord(child) &&
            Array.isArray(child.children) &&
            child.type !== 'supertag' &&
            child.type !== 'a' &&
            child.type !== 'link'
        );

        if (!hasBlockChild) {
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

export const parseStrictFrontmatterText = (
  rawYaml: string
): Readonly<{
  error?: string;
  fields: Readonly<Record<string, SupertagScalarValue>>;
  ok: boolean;
  tags: readonly string[];
  title?: string;
}> => {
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
      return {
        error: `Unexpected indentation at frontmatter line ${i + 1}.`,
        fields: {},
        ok: false,
        tags: [],
      };
    }
    const colonIdx = line.indexOf(':');
    if (colonIdx <= 0) {
      return {
        error: `Malformed frontmatter line ${i + 1}.`,
        fields: {},
        ok: false,
        tags: [],
      };
    }
    const rawKey = line.slice(0, colonIdx).trim();
    if (isForbiddenPropertyKey(rawKey)) {
      return {
        error: `Forbidden frontmatter key "${rawKey}".`,
        fields: {},
        ok: false,
        tags: [],
      };
    }
    const lowerKey = rawKey.toLowerCase();
    if (seenKeys.has(lowerKey)) {
      return {
        error: `Duplicate frontmatter key "${rawKey}".`,
        fields: {},
        ok: false,
        tags: [],
      };
    }
    seenKeys.add(lowerKey);

    const rest = line.slice(colonIdx + 1).trim();
    if (rest.startsWith('&') || rest.startsWith('*') || rest.startsWith('!')) {
      return {
        error: `YAML anchors, aliases, and custom tags are forbidden in frontmatter.`,
        fields: {},
        ok: false,
        tags: [],
      };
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
        return {
          error: `Unterminated scalar or array in frontmatter key "${rawKey}".`,
          fields: {},
          ok: false,
          tags: [],
        };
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
    if (!isRecord(node)) continue;
    if (isUnacceptedInsertNode(node)) continue;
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

  return {
    properties,
    supertags: [...tags].sort(),
  };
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

  // 1. Lowest precedence: local meta['markdown.frontmatter']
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

  // 2. Second precedence: replicated accepted inline children
  const inline = extractInlinePropertiesFromNodes(rootNodes);
  for (const tag of inline.supertags) tags.add(tag);
  for (const [k, v] of Object.entries(inline.properties)) {
    properties[k] = v;
    sources[k] = 'inline';
  }

  // 3. Highest precedence: replicated #1 records
  const rec = extractRecordBackedSupertags(document);
  for (const tag of rec.supertags) tags.add(tag);
  for (const [k, v] of Object.entries(rec.properties)) {
    properties[k] = v;
    sources[k] = 'record';
  }

  const headingTitle = extractTitleFromNodes(children);
  const resolvedTitle =
    title ?? headingTitle ?? options?.fallbackTitle ?? 'Untitled';

  return {
    ...(frontmatterError ? { frontmatterError } : {}),
    hasFrontmatter,
    properties,
    sources,
    supertags: [...tags].sort(),
    title: resolvedTitle,
  };
};

const isValueValidForField = (
  value: SupertagScalarValue,
  field: SupertagFieldDefinition
): Readonly<{ code?: 'invalid-option' | 'invalid-type'; ok: boolean }> => {
  if (value === null) return { ok: true };
  switch (field.type) {
    case 'boolean': {
      return typeof value === 'boolean'
        ? { ok: true }
        : { code: 'invalid-type', ok: false };
    }
    case 'number': {
      return typeof value === 'number' && Number.isFinite(value)
        ? { ok: true }
        : { code: 'invalid-type', ok: false };
    }
    case 'date': {
      return typeof value === 'string' && ISO_DATE_RE.test(value)
        ? { ok: true }
        : { code: 'invalid-type', ok: false };
    }
    case 'url': {
      return typeof value === 'string' && SAFE_URL_RE.test(value)
        ? { ok: true }
        : { code: 'invalid-type', ok: false };
    }
    case 'text':
    case 'relation': {
      return typeof value === 'string'
        ? { ok: true }
        : { code: 'invalid-type', ok: false };
    }
    case 'select': {
      if (typeof value !== 'string') return { code: 'invalid-type', ok: false };
      if (
        field.options &&
        field.options.length > 0 &&
        !field.options.includes(value)
      ) {
        return { code: 'invalid-option', ok: false };
      }
      return { ok: true };
    }
    case 'multi-select': {
      if (!Array.isArray(value)) return { code: 'invalid-type', ok: false };
      for (const item of value) {
        if (typeof item !== 'string') {
          return { code: 'invalid-type', ok: false };
        }
        if (
          field.options &&
          field.options.length > 0 &&
          !field.options.includes(item)
        ) {
          return { code: 'invalid-option', ok: false };
        }
      }
      return { ok: true };
    }
    default: {
      return { code: 'invalid-type', ok: false };
    }
  }
};

/** Evaluates evaluate document against schemas in the workspace supertags schema, migration, and query engine. */
export const evaluateDocumentAgainstSchemas = (
  doc: SupertagDocumentRecord,
  registry: SupertagSchemaRegistry
): SupertagValidationResult => {
  const resolution = resolveSupertagRegistry(registry);
  const issues: SupertagValidationIssue[] = [];
  const normalizedTags = new Set<string>();

  for (const raw of doc.supertags) {
    const id = normalizeSupertagId(raw);
    if (!id) continue;
    normalizedTags.add(id);
    if (resolution.quarantinedIds.includes(id)) {
      issues.push({
        code: 'quarantined-schema',
        message: `Supertag "#${id}" is quarantined due to a schema error.`,
        tag: id,
      });
    } else if (!resolution.resolved[id]) {
      issues.push({
        code: 'unknown-schema',
        message: `Unknown supertag "#${id}".`,
        tag: id,
      });
    }
  }

  // Enforce requiredOnCollection across resolved schemas
  if (doc.collection) {
    for (const [id, def] of Object.entries(registry.schemas ?? {})) {
      const normalizedId = normalizeSupertagId(def.id ?? id);
      if (!normalizedId || !resolution.resolved[normalizedId]) continue;
      if (def.requiredOnCollection === doc.collection) {
        const descendants = expandSupertagDescendants(registry, normalizedId);
        const hasRequired = descendants.some((tag) => normalizedTags.has(tag));
        if (!hasRequired) {
          issues.push({
            code: 'missing-required-tag',
            message: `Collection "${doc.collection}" requires supertag "#${normalizedId}".`,
            tag: normalizedId,
          });
        }
      }
    }
  }

  const effective = resolveEffectiveDocSchema([...normalizedTags], registry);
  for (const diag of effective.diagnostics) {
    issues.push({
      code: 'field-type-conflict',
      ...(diag.fieldKey ? { field: diag.fieldKey } : {}),
      message: diag.message,
      tag: diag.schemaId,
    });
  }

  for (const field of Object.values(effective.fields)) {
    const hasOwn = Object.hasOwn(doc.properties, field.key);
    const val = hasOwn
      ? (doc.properties[field.key] ?? null)
      : (field.defaultValue ?? null);
    if (
      field.required &&
      (val === null ||
        val === undefined ||
        val === '' ||
        (Array.isArray(val) && val.length === 0))
    ) {
      issues.push({
        code: 'missing-required-field',
        field: field.key,
        message: `Required field "${field.key}" (from #${field.definedOn}) is missing.`,
        tag: field.definedOn,
      });
      continue;
    }
    if (val !== null && val !== undefined) {
      const check = isValueValidForField(val, field);
      if (!check.ok) {
        issues.push({
          code: check.code ?? 'invalid-type',
          field: field.key,
          message: `Field "${field.key}" failed ${check.code ?? 'validation'} for type "${field.type}".`,
          tag: field.definedOn,
        });
      }
    }
  }

  return {
    issues,
    ok: issues.length === 0,
  };
};

/** Evaluates plan supertag cell patch in the workspace supertags schema, migration, and query engine. */
export const planSupertagCellPatch = (
  input: PlanSupertagCellPatchInput
): PlanSupertagCellPatchResult => {
  const key = normalizePropertyKey(input.field);
  if (!key) {
    return {
      errorCode: 'forbidden-key',
      errorMessage: `Invalid or forbidden property key "${input.field}".`,
      ok: false,
    };
  }
  const effective = resolveEffectiveDocSchema(
    input.doc.supertags,
    input.registry
  );
  if (!effective.ok) {
    return {
      errorCode: 'schema-error',
      errorMessage:
        effective.diagnostics[0]?.message ?? 'Effective schema conflict.',
      ok: false,
    };
  }
  const fieldDef = effective.fields[key];
  if (
    !input.allowLockedOverride &&
    (input.doc.locked || effective.locked || fieldDef?.locked)
  ) {
    return {
      errorCode: 'field-locked',
      errorMessage: `Property "${key}" is locked by supertag schema.`,
      ok: false,
    };
  }
  if (fieldDef && input.nextValue !== null) {
    const check = isValueValidForField(input.nextValue, fieldDef);
    if (!check.ok) {
      return {
        errorCode: check.code ?? 'invalid-type',
        errorMessage: `Value for "${key}" failed ${check.code ?? 'type'} validation.`,
        ok: false,
      };
    }
  }
  const previousValue = Object.hasOwn(input.doc.properties, key)
    ? (input.doc.properties[key] ?? null)
    : (fieldDef?.defaultValue ?? null);

  const nextProps: Record<string, SupertagScalarValue> = {
    ...input.doc.properties,
    [key]: input.nextValue,
  };
  const nextDoc: SupertagDocumentRecord = {
    ...input.doc,
    properties: nextProps,
  };

  return {
    nextDoc,
    ok: true,
    patch: {
      docId: input.doc.docId,
      field: key,
      nextValue: input.nextValue,
      previousValue,
      storageTarget: 'record',
    },
  };
};
