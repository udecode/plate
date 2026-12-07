import {
  type ExtractSupertagDocumentOptions,
  type ExtractedSupertagDocumentState,
  ISO_DATE_RE,
  SAFE_URL_RE,
  SUPERTAG_PROPS_RECORD_KEY,
  SUPERTAG_PROPS_RECORD_SET,
  SUPERTAG_TAGS_RECORD_KEY,
  SUPERTAG_TAGS_RECORD_SET,
  type SupertagBaseFilterClause,
  type SupertagBaseFilterOp,
  type SupertagBaseViewSpec,
  type SupertagDocumentRecord,
  type SupertagFieldDefinition,
  type SupertagPropertySource,
  type SupertagScalarValue,
  type SupertagSchemaRegistry,
  type SupertagValidationIssue,
  type SupertagValidationResult,
  isForbiddenPropertyKey,
  isPlainObject,
  normalizePropertyKey,
  normalizeSupertagId,
} from './supertags-01';
import {
  coerceScalarValue,
  collectAcceptedTextFromElement,
  expandSupertagDescendants,
  extractInlinePropertiesFromNodes,
  isUnacceptedInsertNode,
  parseScalarLiteral,
  resolveEffectiveDocSchema,
  resolveSupertagRegistry,
} from './supertags-02';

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
    if (!isPlainObject(node)) continue;
    if (isUnacceptedInsertNode(node)) continue;
    if (node.type === 'h1' || (node.type === 'heading' && node.level === 1)) {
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
  if (!isPlainObject(records)) return { properties, supertags: [] };

  const propsSet = records[SUPERTAG_PROPS_RECORD_SET];
  if (isPlainObject(propsSet)) {
    const propsRow = propsSet[SUPERTAG_PROPS_RECORD_KEY];
    if (isPlainObject(propsRow)) {
      for (const [rawKey, rawVal] of Object.entries(propsRow)) {
        const key = normalizePropertyKey(rawKey);
        if (!key) continue;
        const coerced = coerceScalarValue(rawVal);
        if (coerced !== undefined) properties[key] = coerced;
      }
    }
  }

  const tagsSet = records[SUPERTAG_TAGS_RECORD_SET];
  if (isPlainObject(tagsSet)) {
    const tagsRow = tagsSet[SUPERTAG_TAGS_RECORD_KEY];
    if (isPlainObject(tagsRow) && Array.isArray(tagsRow.tags)) {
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
  if (!isPlainObject(document)) {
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
  if (isPlainObject(document.roots)) {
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
  if (isPlainObject(document.meta)) {
    const fm = document.meta['markdown.frontmatter'];
    if (isPlainObject(fm) && typeof fm.value === 'string') {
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

export const isValueValidForField = (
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

export const VALID_FILTER_OPS = new Set<SupertagBaseFilterOp>([
  'contains',
  'eq',
  'exists',
  'gt',
  'gte',
  'in',
  'lt',
  'lte',
  'neq',
]);

export const VALID_VIEW_TYPES = new Set<SupertagBaseViewSpec['viewType']>([
  'board',
  'cards',
  'table',
]);

export const ALLOWED_BASE_TOP_KEYS = new Set<string>([
  'columns',
  'filterTag',
  'filters',
  'groupBy',
  'limit',
  'name',
  'order',
  'sort',
  'type',
  'viewType',
  'views',
]);

export const parseFilterShorthand = (
  raw: string
): SupertagBaseFilterClause | null => {
  const trimmed = raw.trim();
  const existsMatch = /^([A-Za-z_][A-Za-z0-9_-]{0,63})\s+exists$/i.exec(
    trimmed
  );
  if (existsMatch) {
    const field = normalizePropertyKey(existsMatch[1] ?? '');
    return field ? { field, op: 'exists' } : null;
  }
  const inMatch = /^([A-Za-z_][A-Za-z0-9_-]{0,63})\s+in\s+(\[.*\])$/i.exec(
    trimmed
  );
  if (inMatch) {
    const field = normalizePropertyKey(inMatch[1] ?? '');
    if (!field) return null;
    const rawList = (inMatch[2] ?? '').slice(1, -1).trim();
    const values =
      rawList.length === 0
        ? []
        : rawList.split(',').map((item) => parseScalarLiteral(item));
    return { field, op: 'in', values };
  }
  const cmpMatch =
    /^([A-Za-z_][A-Za-z0-9_-]{0,63})\s*(==|=|!=|>=|<=|>|<|contains)\s*(.+)$/i.exec(
      trimmed
    );
  if (!cmpMatch) return null;
  const field = normalizePropertyKey(cmpMatch[1] ?? '');
  if (!field) return null;
  const opRaw = (cmpMatch[2] ?? '').toLowerCase();
  const opMap: Readonly<
    Record<string, 'contains' | 'eq' | 'gt' | 'gte' | 'lt' | 'lte' | 'neq'>
  > = {
    '!=': 'neq',
    '<': 'lt',
    '<=': 'lte',
    '=': 'eq',
    '==': 'eq',
    '>': 'gt',
    '>=': 'gte',
    contains: 'contains',
  };
  const op = opMap[opRaw];
  if (!op) return null;
  return {
    field,
    op,
    value: parseScalarLiteral(cmpMatch[3] ?? ''),
  };
};
