import { fnv1aHex8 } from '../values';
import type {
  SupertagBaseFilterClause,
  SupertagBaseViewSpec,
} from './base-yaml';
import type { SupertagDocumentRecord } from './document';
import {
  expandSupertagDescendants,
  resolveEffectiveDocSchema,
  resolveSupertagRegistry,
} from './schema';
import {
  SUPERTAG_MAX_SHAPE_FILTER_NODES,
  type SupertagFieldType,
  type SupertagScalarValue,
  type SupertagSchemaRegistry,
  isScalarList,
  normalizePropertyKey,
  normalizeSupertagId,
} from './schema-types';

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
): SupertagShapePrimitive => (isScalarList(val) ? val.join(',') : val);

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

const compareOrderedScalars = (
  op: 'gt' | 'gte' | 'lt' | 'lte',
  value: SupertagScalarValue,
  target: SupertagScalarValue
): boolean => {
  if (
    !(
      (typeof value === 'number' && typeof target === 'number') ||
      (typeof value === 'string' && typeof target === 'string')
    )
  ) {
    return false;
  }
  if (op === 'gt') return value > target;
  if (op === 'gte') return value >= target;
  if (op === 'lt') return value < target;
  return value <= target;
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
    case 'gt':
    case 'gte':
    case 'lt':
    case 'lte': {
      return compareOrderedScalars(clause.op, value, target);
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
