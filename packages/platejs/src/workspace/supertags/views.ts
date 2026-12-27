import { fnv1aHex8, utf8ByteLength } from '../values';
import { type SupertagDocumentRecord, parseScalarLiteral } from './document';
import {
  SUPERTAG_MAX_SHAPE_FILTER_NODES,
  type SupertagFieldType,
  type SupertagScalarValue,
  type SupertagSchemaRegistry,
  expandSupertagDescendants,
  isForbiddenPropertyKey,
  normalizePropertyKey,
  normalizeSupertagId,
  resolveEffectiveDocSchema,
  resolveSupertagRegistry,
} from './schema';

/** Allowed supertag base filter op values ('contains' | 'eq' | 'exists' | 'gt' | 'gte' (9 variants)) in the workspace supertags schema, migration, and query engine. */
export type SupertagBaseFilterOp =
  | 'contains'
  | 'eq'
  | 'exists'
  | 'gt'
  | 'gte'
  | 'in'
  | 'lt'
  | 'lte'
  | 'neq';

/** Union of 3 supertag base filter clause shapes in the workspace supertags schema, migration, and query engine. */
export type SupertagBaseFilterClause =
  | Readonly<{ field: string; op: 'exists' }>
  | Readonly<{
      field: string;
      op: 'in';
      values: readonly SupertagScalarValue[];
    }>
  | Readonly<{
      field: string;
      op: 'contains' | 'eq' | 'gt' | 'gte' | 'lt' | 'lte' | 'neq';
      value: SupertagScalarValue;
    }>;

/** Union of 4 supertag shape primitive shapes in the workspace supertags schema, migration, and query engine. */
export type SupertagShapePrimitive = boolean | number | string | null;

/** Union of 6 supertag shape filter shapes in the workspace supertags schema, migration, and query engine. */
export type SupertagShapeFilter =
  | Readonly<{ field: string; op: 'exists' }>
  | Readonly<{
      field: string;
      op: 'in';
      values: readonly SupertagShapePrimitive[];
    }>
  | Readonly<{
      field: string;
      op: 'contains';
      value: SupertagShapePrimitive;
    }>
  | Readonly<{
      field: string;
      op: 'eq' | 'gt' | 'gte' | 'lt' | 'lte' | 'neq';
      value: SupertagShapePrimitive;
    }>
  | Readonly<{ filters: readonly SupertagShapeFilter[]; op: 'and' | 'or' }>
  | Readonly<{ filter: SupertagShapeFilter; op: 'not' }>;

/** Interface defining supertag generated column spec in the workspace supertags schema, migration, and query engine. */
export interface SupertagGeneratedColumnSpec {
  readonly name: string;
  readonly path: string;
  readonly storage?: 'stored' | 'virtual';
  readonly table: 'docs';
  readonly type: 'boolean' | 'number' | 'text';
}

/** Interface defining supertag base view spec in the workspace supertags schema, migration, and query engine. */
export interface SupertagBaseViewSpec {
  readonly columns: readonly string[];
  readonly filterTag?: string;
  readonly filters: readonly SupertagBaseFilterClause[];
  readonly groupBy?: string;
  readonly limit?: number;
  readonly name: string;
  readonly sort?: Readonly<{ direction: 'asc' | 'desc'; field: string }>;
  readonly viewType: 'board' | 'cards' | 'table';
}

/** Interface defining supertag base view group in the workspace supertags schema, migration, and query engine. */
export interface SupertagBaseViewGroup {
  readonly key: string;
  readonly rows: readonly SupertagDocumentRecord[];
}

/** Interface defining supertag base view result in the workspace supertags schema, migration, and query engine. */
export interface SupertagBaseViewResult {
  readonly groups: readonly SupertagBaseViewGroup[];
  readonly rows: readonly SupertagDocumentRecord[];
  readonly totalCount: number;
}

const VALID_GC_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,48}$/;

const VALID_FILTER_OPS = new Set<SupertagBaseFilterOp>([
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

const VALID_VIEW_TYPES = new Set<SupertagBaseViewSpec['viewType']>([
  'board',
  'cards',
  'table',
]);

const ALLOWED_BASE_TOP_KEYS = new Set<string>([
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

const parseFilterShorthand = (raw: string): SupertagBaseFilterClause | null => {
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

/** Evaluates parse supertag base yaml in the workspace supertags schema, migration, and query engine. */
export const parseSupertagBaseYaml = (
  yaml: string
): Readonly<{
  error?: string;
  ok: boolean;
  spec?: SupertagBaseViewSpec;
  views?: readonly SupertagBaseViewSpec[];
}> => {
  if (typeof yaml !== 'string' || yaml.trim().length === 0) {
    return { error: 'Empty .base YAML input.', ok: false };
  }
  if (utf8ByteLength(yaml) > 32_768) {
    return { error: '.base YAML exceeds 32 KB limit.', ok: false };
  }

  const lines = yaml.replaceAll('\r\n', '\n').split('\n');
  let name = 'Untitled View';
  let viewType: SupertagBaseViewSpec['viewType'] = 'table';
  let filterTag: string | undefined;
  let columns: string[] = [];
  const filters: SupertagBaseFilterClause[] = [];
  let sort: Readonly<{ direction: 'asc' | 'desc'; field: string }> | undefined;
  let groupBy: string | undefined;
  let limit: number | undefined;
  const multiViews: SupertagBaseViewSpec[] = [];

  let i = 0;
  while (i < lines.length) {
    const rawLine = lines[i];
    const trimmed = rawLine.trim();
    if (trimmed.length === 0 || trimmed.startsWith('#')) {
      i += 1;
      continue;
    }
    if (/^\s/.test(rawLine)) {
      return { error: `Unexpected indentation at line ${i + 1}.`, ok: false };
    }
    const colon = rawLine.indexOf(':');
    if (colon <= 0) {
      return { error: `Invalid YAML line ${i + 1}.`, ok: false };
    }
    const key = rawLine.slice(0, colon).trim();
    if (isForbiddenPropertyKey(key) || !ALLOWED_BASE_TOP_KEYS.has(key)) {
      return {
        error: `Unsupported or forbidden .base key "${key}".`,
        ok: false,
      };
    }
    const rest = rawLine.slice(colon + 1).trim();
    if (rest.startsWith('&') || rest.startsWith('*') || rest.startsWith('!')) {
      return {
        error: 'YAML anchors/aliases/tags are forbidden in .base.',
        ok: false,
      };
    }

    if (key === 'name') {
      const parsed = parseScalarLiteral(rest);
      name = parsed === null ? 'Untitled View' : String(parsed);
    } else if (key === 'viewType' || key === 'type') {
      const rawType = String(parseScalarLiteral(rest) ?? '').toLowerCase();
      if (!VALID_VIEW_TYPES.has(rawType as SupertagBaseViewSpec['viewType'])) {
        return { error: `Unsupported viewType "${rawType}".`, ok: false };
      }
      viewType = rawType as SupertagBaseViewSpec['viewType'];
    } else if (key === 'filterTag') {
      const normalized = normalizeSupertagId(
        String(parseScalarLiteral(rest) ?? '')
      );
      if (!normalized) {
        return { error: `Invalid filterTag "${rest}".`, ok: false };
      }
      filterTag = normalized;
    } else if (key === 'groupBy') {
      const normalized = normalizePropertyKey(
        String(parseScalarLiteral(rest) ?? '')
      );
      if (!normalized) {
        return { error: `Invalid groupBy field "${rest}".`, ok: false };
      }
      groupBy = normalized;
    } else if (key === 'limit') {
      const n = Number(parseScalarLiteral(rest));
      if (!Number.isInteger(n) || n < 1 || n > 500) {
        return {
          error: `Invalid limit "${rest}" (expected integer 1..500).`,
          ok: false,
        };
      }
      limit = n;
    } else if (key === 'columns' || key === 'order') {
      const nextCols: string[] = [];
      if (rest.startsWith('[') && rest.endsWith(']')) {
        const list = parseScalarLiteral(rest);
        if (Array.isArray(list)) {
          for (const item of list) {
            const col = normalizePropertyKey(item);
            if (!col) {
              return { error: `Invalid column key "${item}".`, ok: false };
            }
            nextCols.push(col);
          }
        }
      } else if (rest.length === 0) {
        let j = i + 1;
        while (j < lines.length && /^\s+-\s+/.test(lines[j])) {
          const item = String(
            parseScalarLiteral(lines[j].replace(/^\s+-\s+/, '')) ?? ''
          );
          const col = normalizePropertyKey(item);
          if (!col) {
            return { error: `Invalid column key "${item}".`, ok: false };
          }
          nextCols.push(col);
          j += 1;
        }
        i = j - 1;
      }
      columns = nextCols;
    } else if (key === 'sort') {
      if (rest.length > 0) {
        const parts = String(parseScalarLiteral(rest) ?? '')
          .trim()
          .split(/\s+/);
        const field = normalizePropertyKey(parts[0] ?? '');
        const dir = (parts[1] ?? 'asc').toLowerCase();
        if (!field || (dir !== 'asc' && dir !== 'desc')) {
          return { error: `Invalid sort "${rest}".`, ok: false };
        }
        sort = { direction: dir, field };
      } else {
        let sortField = '';
        let sortDir: 'asc' | 'desc' = 'asc';
        let j = i + 1;
        while (j < lines.length && /^\s+/.test(lines[j])) {
          const sub = lines[j].trim();
          const sc = sub.indexOf(':');
          if (sc > 0) {
            const sk = sub.slice(0, sc).trim();
            const sv = String(parseScalarLiteral(sub.slice(sc + 1)) ?? '');
            if (sk === 'field' || sk === 'property') {
              sortField = normalizePropertyKey(sv);
            } else if (sk === 'direction') {
              if (sv !== 'asc' && sv !== 'desc') {
                return { error: `Invalid sort direction "${sv}".`, ok: false };
              }
              sortDir = sv;
            }
          }
          j += 1;
        }
        if (!sortField) return { error: 'Missing sort field.', ok: false };
        sort = { direction: sortDir, field: sortField };
        i = j - 1;
      }
    } else if (key === 'filters') {
      let j = i + 1;
      while (j < lines.length && /^\s+/.test(lines[j])) {
        const sub = lines[j].trim();
        if (sub.length === 0 || sub.startsWith('#')) {
          j += 1;
          continue;
        }
        if (sub.startsWith('- ')) {
          const expr = sub.slice(2).trim();
          if (expr.includes(':')) {
            // Structured object filter item
            let fField = '';
            let fOp: SupertagBaseFilterOp | '' = '';
            let fValue: SupertagScalarValue = null;
            let fValues: SupertagScalarValue[] | undefined;
            const consumePair = (pairLine: string): boolean => {
              const pc = pairLine.indexOf(':');
              if (pc <= 0) return false;
              const pk = pairLine.slice(0, pc).trim();
              const pv = pairLine.slice(pc + 1).trim();
              if (pk === 'field') {
                fField = normalizePropertyKey(
                  String(parseScalarLiteral(pv) ?? '')
                );
              } else if (pk === 'op') {
                const opCand = String(parseScalarLiteral(pv) ?? '');
                if (VALID_FILTER_OPS.has(opCand as SupertagBaseFilterOp)) {
                  fOp = opCand as SupertagBaseFilterOp;
                }
              } else if (pk === 'value') {
                fValue = parseScalarLiteral(pv);
              } else if (
                pk === 'values' &&
                pv.startsWith('[') &&
                pv.endsWith(']')
              ) {
                const inner = pv.slice(1, -1).trim();
                fValues =
                  inner.length === 0
                    ? []
                    : inner.split(',').map((item) => parseScalarLiteral(item));
              }
              return true;
            };
            consumePair(expr);
            let k = j + 1;
            while (
              k < lines.length &&
              /^\s{4,}/.test(lines[k]) &&
              !lines[k].trim().startsWith('- ')
            ) {
              consumePair(lines[k].trim());
              k += 1;
            }
            if (!fField || !fOp) {
              return {
                error: `Malformed structured filter at line ${j + 1}.`,
                ok: false,
              };
            }
            if (fOp === 'exists') filters.push({ field: fField, op: 'exists' });
            else if (fOp === 'in') {
              filters.push({
                field: fField,
                op: 'in',
                values: fValues ?? (Array.isArray(fValue) ? fValue : [fValue]),
              });
            } else {
              filters.push({ field: fField, op: fOp, value: fValue });
            }
            j = k;
            continue;
          }
          const parsedClause = parseFilterShorthand(
            String(parseScalarLiteral(expr) ?? expr)
          );
          if (!parsedClause) {
            return { error: `Invalid filter expression "${expr}".`, ok: false };
          }
          filters.push(parsedClause);
        }
        j += 1;
      }
      i = j - 1;
    } else if (key === 'views') {
      // Obsidian multi-view subset (`views:` list of view specs)
      let j = i + 1;
      let currentBlock: string[] = [];
      const flushBlock = (): string | null => {
        if (currentBlock.length === 0) return null;
        const subParsed = parseSupertagBaseYaml(currentBlock.join('\n'));
        if (!subParsed.ok || !subParsed.spec) {
          return subParsed.error ?? 'Invalid nested view in views[].';
        }
        multiViews.push(subParsed.spec);
        currentBlock = [];
        return null;
      };
      while (j < lines.length && /^\s+/.test(lines[j])) {
        const sub = lines[j];
        if (/^\s{2}-\s+/.test(sub)) {
          const err = flushBlock();
          if (err) return { error: err, ok: false };
          currentBlock.push(sub.replace(/^\s{2}-\s+/, ''));
        } else {
          currentBlock.push(sub.replace(/^\s{4}/, ''));
        }
        j += 1;
      }
      const err = flushBlock();
      if (err) return { error: err, ok: false };
      i = j - 1;
    }

    i += 1;
  }

  if (multiViews.length > 0) {
    const mergedViews = multiViews.map((v) => ({
      ...v,
      ...(filterTag && !v.filterTag ? { filterTag } : {}),
      filters: [...filters, ...v.filters],
    }));
    return {
      ok: true,
      spec: mergedViews[0],
      views: mergedViews,
    };
  }

  const spec: SupertagBaseViewSpec = {
    columns,
    ...(filterTag ? { filterTag } : {}),
    filters,
    ...(groupBy ? { groupBy } : {}),
    ...(limit !== undefined ? { limit } : {}),
    name,
    ...(sort ? { sort } : {}),
    viewType,
  };
  return { ok: true, spec, views: [spec] };
};

const fieldTypeToGeneratedColumnType = (
  fieldType: SupertagFieldType
): 'boolean' | 'number' | 'text' | null => {
  switch (fieldType) {
    case 'boolean': {
      return 'boolean';
    }
    case 'number': {
      return 'number';
    }
    case 'date':
    case 'relation':
    case 'select':
    case 'text':
    case 'url': {
      return 'text';
    }
    case 'multi-select': {
      return null;
    }
    default: {
      return null;
    }
  }
};

const sanitizeGeneratedColumnName = (
  key: string,
  usedLowerNames: Set<string>
): string => {
  let base = key.replaceAll(/[^A-Za-z0-9_]/g, '_');
  if (!/^[A-Za-z_]/.test(base)) base = `p_${base}`;
  base = base.slice(0, 49);
  if (VALID_GC_NAME_RE.test(base) && !usedLowerNames.has(base.toLowerCase())) {
    usedLowerNames.add(base.toLowerCase());
    return base;
  }
  const suffix = `_${fnv1aHex8(key)}`;
  const candidate = `${base.slice(0, 49 - suffix.length)}${suffix}`;
  usedLowerNames.add(candidate.toLowerCase());
  return candidate;
};

/** Evaluates derive supertag generated columns in the workspace supertags schema, migration, and query engine. */
export const deriveSupertagGeneratedColumns = (
  registry: SupertagSchemaRegistry
): readonly SupertagGeneratedColumnSpec[] => {
  const resolution = resolveSupertagRegistry(registry);
  const typeByKey = new Map<
    string,
    'boolean' | 'conflict' | 'number' | 'text'
  >();

  for (const schema of Object.values(resolution.resolved)) {
    for (const field of Object.values(schema.fields)) {
      if (field.indexed === false) continue;
      const gcType = fieldTypeToGeneratedColumnType(field.type);
      if (!gcType) continue;
      const existing = typeByKey.get(field.key);
      if (!existing) {
        typeByKey.set(field.key, gcType);
      } else if (existing !== gcType) {
        typeByKey.set(field.key, 'conflict');
      }
    }
  }

  const usedLowerNames = new Set<string>();
  const specs: SupertagGeneratedColumnSpec[] = [];
  for (const key of [...typeByKey.keys()].sort()) {
    const gcType = typeByKey.get(key);
    if (!gcType || gcType === 'conflict') continue;
    const name = sanitizeGeneratedColumnName(key, usedLowerNames);
    specs.push({
      name,
      path: `properties.${key}`,
      storage: 'virtual',
      table: 'docs',
      type: gcType,
    });
  }

  return specs;
};

const countShapeFilterNodes = (filter: SupertagShapeFilter): number => {
  if (filter.op === 'and' || filter.op === 'or') {
    let total = 1;
    for (const child of filter.filters) total += countShapeFilterNodes(child);
    return total;
  }
  if (filter.op === 'not') return 1 + countShapeFilterNodes(filter.filter);
  return 1;
};

const scalarToShapePrimitive = (
  val: SupertagScalarValue
): SupertagShapePrimitive => {
  if (Array.isArray(val)) return val.join(',');
  return val as SupertagShapePrimitive;
};

/** Evaluates compile supertag base to shape filter in the workspace supertags schema, migration, and query engine. */
export const compileSupertagBaseToShapeFilter = (
  spec: SupertagBaseViewSpec,
  registry: SupertagSchemaRegistry
): Readonly<{
  error?: string;
  filter?: SupertagShapeFilter;
  nodeCount: number;
  ok: boolean;
}> => {
  const clauses: SupertagShapeFilter[] = [];

  if (spec.filterTag) {
    const descendants = expandSupertagDescendants(registry, spec.filterTag);
    if (descendants.length === 1) {
      clauses.push({
        field: 'tags',
        op: 'contains',
        value: descendants[0],
      });
    } else if (descendants.length > 1) {
      clauses.push({
        filters: descendants.map((tag) => ({
          field: 'tags',
          op: 'contains',
          value: tag,
        })),
        op: 'or',
      });
    }
  }

  for (const clause of spec.filters) {
    const key = normalizePropertyKey(clause.field);
    if (!key) {
      return {
        error: `Invalid filter field "${clause.field}".`,
        nodeCount: 0,
        ok: false,
      };
    }
    const fieldPath = `properties.${key}`;
    if (clause.op === 'exists') {
      clauses.push({ field: fieldPath, op: 'exists' });
    } else if (clause.op === 'in') {
      clauses.push({
        field: fieldPath,
        op: 'in',
        values: clause.values.map(scalarToShapePrimitive),
      });
    } else {
      clauses.push({
        field: fieldPath,
        op: clause.op,
        value: scalarToShapePrimitive(clause.value),
      });
    }
  }

  const filter: SupertagShapeFilter | undefined =
    clauses.length === 0
      ? undefined
      : clauses.length === 1
        ? clauses[0]
        : { filters: clauses, op: 'and' };

  const nodeCount = filter ? countShapeFilterNodes(filter) : 0;
  if (nodeCount > SUPERTAG_MAX_SHAPE_FILTER_NODES) {
    return {
      error: `Compiled ShapeFilter has ${nodeCount} nodes (max ${SUPERTAG_MAX_SHAPE_FILTER_NODES}).`,
      nodeCount,
      ok: false,
    };
  }

  return {
    ...(filter ? { filter } : {}),
    nodeCount,
    ok: true,
  };
};

export const getEffectiveDocProperty = (
  doc: SupertagDocumentRecord,
  field: string,
  registry: SupertagSchemaRegistry
): Readonly<{ exists: boolean; value: SupertagScalarValue }> => {
  if (Object.hasOwn(doc.properties, field)) {
    return { exists: true, value: doc.properties[field] ?? null };
  }
  const effective = resolveEffectiveDocSchema(doc.supertags, registry);
  const def = effective.fields[field];
  if (def && def.defaultValue !== undefined) {
    return { exists: true, value: def.defaultValue };
  }
  return { exists: false, value: null };
};

const matchesScalarEquality = (
  left: SupertagScalarValue,
  right: SupertagScalarValue
): boolean => {
  if (left === right) return true;
  if (Array.isArray(left) && Array.isArray(right)) {
    return (
      left.length === right.length &&
      left.every((item, idx) => item === right[idx])
    );
  }
  return false;
};

/**
 * Matches `#9` `platejs/workspace/query` 2-valued SQLite predicate semantics:
 * - missing property evaluates `false` for `neq` (while explicit `null`, `true`, or another value matches `neq(1)`)
 * - strict JSON type matching (boolean `true` never equals number `1`)
 */
const matchesBaseFilterClause = (
  doc: SupertagDocumentRecord,
  clause: SupertagBaseFilterClause,
  registry: SupertagSchemaRegistry
): boolean => {
  const { exists, value } = getEffectiveDocProperty(
    doc,
    clause.field,
    registry
  );

  if (clause.op === 'exists') return exists;
  if (!exists) return false;

  if (clause.op === 'in') {
    return clause.values.some((candidate) =>
      matchesScalarEquality(value, candidate)
    );
  }

  const target = clause.value;
  switch (clause.op) {
    case 'eq': {
      return matchesScalarEquality(value, target);
    }
    case 'neq': {
      return !matchesScalarEquality(value, target);
    }
    case 'gt': {
      if (typeof value === 'number' && typeof target === 'number') {
        return value > target;
      }
      if (typeof value === 'string' && typeof target === 'string') {
        return value > target;
      }
      return false;
    }
    case 'gte': {
      if (typeof value === 'number' && typeof target === 'number') {
        return value >= target;
      }
      if (typeof value === 'string' && typeof target === 'string') {
        return value >= target;
      }
      return false;
    }
    case 'lt': {
      if (typeof value === 'number' && typeof target === 'number') {
        return value < target;
      }
      if (typeof value === 'string' && typeof target === 'string') {
        return value < target;
      }
      return false;
    }
    case 'lte': {
      if (typeof value === 'number' && typeof target === 'number') {
        return value <= target;
      }
      if (typeof value === 'string' && typeof target === 'string') {
        return value <= target;
      }
      return false;
    }
    case 'contains': {
      if (Array.isArray(value)) {
        return typeof target === 'string' && value.includes(target);
      }
      if (typeof value === 'string' && typeof target === 'string') {
        return value.includes(target);
      }
      return false;
    }
    default: {
      return false;
    }
  }
};

const sortTypeRank = (value: SupertagScalarValue, exists: boolean): number => {
  if (!exists || value === null) return 99;
  if (typeof value === 'boolean') return 1;
  if (typeof value === 'number') return 2;
  if (typeof value === 'string') return 3;
  return 4;
};

/** Evaluates compare supertag sort values in the workspace supertags schema, migration, and query engine. */
export const compareSupertagSortValues = (
  left: Readonly<{ exists: boolean; value: SupertagScalarValue }>,
  right: Readonly<{ exists: boolean; value: SupertagScalarValue }>,
  direction: 'asc' | 'desc'
): number => {
  const leftMissing = !left.exists || left.value === null;
  const rightMissing = !right.exists || right.value === null;
  if (leftMissing && rightMissing) return 0;
  if (leftMissing) return 1;
  if (rightMissing) return -1;

  const mult = direction === 'desc' ? -1 : 1;
  const lr = sortTypeRank(left.value, left.exists);
  const rr = sortTypeRank(right.value, right.exists);
  if (lr !== rr) return (lr - rr) * mult;

  if (typeof left.value === 'boolean' && typeof right.value === 'boolean') {
    return (Number(left.value) - Number(right.value)) * mult;
  }
  if (typeof left.value === 'number' && typeof right.value === 'number') {
    return (left.value - right.value) * mult;
  }
  const ls = Array.isArray(left.value)
    ? left.value.join(',')
    : String(left.value);
  const rs = Array.isArray(right.value)
    ? right.value.join(',')
    : String(right.value);
  if (ls < rs) return -1 * mult;
  if (ls > rs) return 1 * mult;
  return 0;
};

/** Evaluates evaluate supertag base view in the workspace supertags schema, migration, and query engine. */
export const evaluateSupertagBaseView = (
  spec: SupertagBaseViewSpec,
  docs: readonly SupertagDocumentRecord[],
  registry: SupertagSchemaRegistry
): SupertagBaseViewResult => {
  const allowedTags = spec.filterTag
    ? new Set(expandSupertagDescendants(registry, spec.filterTag))
    : null;

  const matched = docs.filter((doc) => {
    if (allowedTags) {
      const hasTag = doc.supertags.some((t) =>
        allowedTags.has(normalizeSupertagId(t))
      );
      if (!hasTag) return false;
    }
    for (const clause of spec.filters) {
      if (!matchesBaseFilterClause(doc, clause, registry)) return false;
    }
    return true;
  });

  const sorted = [...matched].sort((a, b) => {
    if (spec.sort) {
      const cmp = compareSupertagSortValues(
        getEffectiveDocProperty(a, spec.sort.field, registry),
        getEffectiveDocProperty(b, spec.sort.field, registry),
        spec.sort.direction
      );
      if (cmp !== 0) return cmp;
    }
    return a.docId < b.docId ? -1 : a.docId > b.docId ? 1 : 0;
  });

  const totalCount = sorted.length;
  const rows =
    spec.limit !== undefined && spec.limit >= 0
      ? sorted.slice(0, spec.limit)
      : sorted;

  const groups: SupertagBaseViewGroup[] = [];
  if (spec.groupBy) {
    const map = new Map<string, SupertagDocumentRecord[]>();
    for (const row of rows) {
      const prop = getEffectiveDocProperty(row, spec.groupBy, registry);
      const groupKey =
        !prop.exists || prop.value === null
          ? '(Uncategorized)'
          : Array.isArray(prop.value)
            ? prop.value.join(', ') || '(Uncategorized)'
            : String(prop.value);
      let bucket = map.get(groupKey);
      if (!bucket) {
        bucket = [];
        map.set(groupKey, bucket);
      }
      bucket.push(row);
    }
    for (const [key, bucket] of [...map.entries()].sort((a, b) =>
      a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0
    )) {
      groups.push({ key, rows: bucket });
    }
  } else {
    groups.push({ key: 'All', rows });
  }

  return { groups, rows, totalCount };
};
