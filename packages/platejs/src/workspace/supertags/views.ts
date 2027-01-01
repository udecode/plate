import { compareStrings, fnv1aHex8 } from '../../internal/engine-kit';
import type {
  SupertagBaseFilterClause,
  SupertagBaseViewSpec,
} from './base-yaml';
import type { SupertagDocumentRecord } from './document';
import {
  expandSupertagDescendants,
  propertyReader,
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

/** A value that a shape filter compares with. */
export type SupertagShapePrimitive = boolean | number | string | null;

/** A `.base` view as a filter that `platejs/labs/workspace` and its query store run. */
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

/** A generated SQL column for one property, for the query store to index. */
export interface SupertagGeneratedColumnSpec {
  readonly name: string;
  readonly path: string;
  readonly storage?: 'stored' | 'virtual';
  readonly table: 'docs';
  readonly type: 'boolean' | 'number' | 'text';
}

/** The rows of a view that share a value. */
export interface SupertagBaseViewGroup {
  readonly key: string;
  readonly rows: readonly SupertagDocumentRecord[];
}

/** What a view shows. `totalCount` also counts the rows after its limit. */
export interface SupertagBaseViewResult {
  readonly groups: readonly SupertagBaseViewGroup[];
  readonly rows: readonly SupertagDocumentRecord[];
  readonly totalCount: number;
}

const COLUMN_TYPES: Readonly<
  Partial<Record<SupertagFieldType, SupertagGeneratedColumnSpec['type']>>
> = {
  boolean: 'boolean',
  date: 'text',
  number: 'number',
  relation: 'text',
  select: 'text',
  text: 'text',
  url: 'text',
};
const MAX_COLUMN_NAME = 49;

/** One column for each indexed field. A field that two schemas give different SQL types gets none. */
export const deriveSupertagGeneratedColumns = (
  registry: SupertagSchemaRegistry
): readonly SupertagGeneratedColumnSpec[] => {
  const types = new Map<string, Set<SupertagGeneratedColumnSpec['type']>>();
  const { resolved } = resolveSupertagRegistry(registry);
  for (const { fields } of Object.values(resolved)) {
    for (const { indexed, key, type } of Object.values(fields)) {
      const column = COLUMN_TYPES[type];
      if (indexed === false || !column) continue;
      types.set(key, (types.get(key) ?? new Set()).add(column));
    }
  }
  const taken = new Set<string>();
  return [...types]
    .filter(([, found]) => found.size === 1)
    .sort(([a], [b]) => compareStrings(a, b))
    .map(([key, [type]]) => {
      let name = key.replaceAll('-', '_').slice(0, MAX_COLUMN_NAME);
      if (taken.has(name.toLowerCase())) {
        const suffix = `_${fnv1aHex8(key)}`;
        name = `${name.slice(0, MAX_COLUMN_NAME - suffix.length)}${suffix}`;
      }
      taken.add(name.toLowerCase());
      return {
        name,
        path: `properties.${key}`,
        storage: 'virtual',
        table: 'docs',
        type,
      };
    });
};

const toPrimitive = (value: SupertagScalarValue): SupertagShapePrimitive =>
  isScalarList(value) ? value.join(',') : value;

/** Turns a view into one shape filter. Refuses a view that needs more than `SUPERTAG_MAX_SHAPE_FILTER_NODES`. */
export const compileSupertagBaseToShapeFilter = (
  { filterTag, filters }: SupertagBaseViewSpec,
  registry: SupertagSchemaRegistry
): Readonly<{
  error?: string;
  filter?: SupertagShapeFilter;
  nodeCount: number;
  ok: boolean;
}> => {
  const ids = filterTag ? expandSupertagDescendants(registry, filterTag) : [];
  const tags = ids.map((value): SupertagShapeFilter => ({
    field: 'tags',
    op: 'contains',
    value,
  }));
  const clauses: SupertagShapeFilter[] =
    tags.length > 1 ? [{ filters: tags, op: 'or' }] : [...tags];
  for (const clause of filters) {
    const key = normalizePropertyKey(clause.field);
    if (!key) {
      const error = `Invalid filter field "${clause.field}".`;
      return { error, nodeCount: 0, ok: false };
    }
    const field = `properties.${key}`;
    if (clause.op === 'exists') clauses.push({ field, op: clause.op });
    else if (clause.op === 'in') {
      const values = clause.values.map(toPrimitive);
      clauses.push({ field, op: clause.op, values });
    } else {
      const value = toPrimitive(clause.value);
      clauses.push({ field, op: clause.op, value });
    }
  }
  const nodeCount =
    clauses.length +
    (tags.length > 1 ? tags.length : 0) +
    (clauses.length > 1 ? 1 : 0);
  if (nodeCount > SUPERTAG_MAX_SHAPE_FILTER_NODES) {
    return {
      error: `Compiled ShapeFilter has ${nodeCount} nodes (max ${SUPERTAG_MAX_SHAPE_FILTER_NODES}).`,
      nodeCount,
      ok: false,
    };
  }
  const filter: SupertagShapeFilter | undefined =
    clauses.length > 1 ? { filters: clauses, op: 'and' } : clauses[0];
  return { ...(filter ? { filter } : {}), nodeCount, ok: true };
};

type PropertyValue = Readonly<{ exists: boolean; value: SupertagScalarValue }>;

const isSame = (a: SupertagScalarValue, b: SupertagScalarValue): boolean =>
  a === b ||
  (isScalarList(a) &&
    isScalarList(b) &&
    a.length === b.length &&
    a.every((item, at) => item === b[at]));

/**
 * Answers as the SQL of `@plate-pro/database-block` does, with two values and without conversions. A property that is
 * not there fits no clause, `neq` included, while an explicit null does. A predicate of `platejs/database` has a third
 * value and takes null for empty, so it cannot stand in here.
 */
const fitsClause = (
  clause: SupertagBaseFilterClause,
  { exists, value }: PropertyValue
): boolean => {
  if (!exists || clause.op === 'exists') return exists;
  if (clause.op === 'in') {
    return clause.values.some((item) => isSame(value, item));
  }
  const { op, value: target } = clause;
  if (op === 'eq') return isSame(value, target);
  if (op === 'neq') return !isSame(value, target);
  if (op === 'contains') {
    const isSearchable = typeof value === 'string' || isScalarList(value);
    return isSearchable && typeof target === 'string' && value.includes(target);
  }
  const hasOrder =
    (typeof value === 'number' && typeof target === 'number') ||
    (typeof value === 'string' && typeof target === 'string');
  if (!hasOrder) return false;
  return (
    (op === 'gt' && value > target) ||
    (op === 'gte' && value >= target) ||
    (op === 'lt' && value < target) ||
    (op === 'lte' && value <= target)
  );
};

const TYPE_ORDER = ['boolean', 'number', 'string', 'object'];
/** Orders two properties by type and then by value. An empty one comes last in both directions. */
export const compareSupertagSortValues = (
  left: PropertyValue,
  right: PropertyValue,
  direction: 'asc' | 'desc'
): number => {
  const [a, b] = [left, right].map(({ exists, value }) =>
    exists ? value : null
  );
  if (a === null || b === null) return Number(a === null) - Number(b === null);
  const side =
    TYPE_ORDER.indexOf(typeof a) - TYPE_ORDER.indexOf(typeof b) ||
    (typeof a === 'string' || isScalarList(a)
      ? compareStrings(String(a), String(b))
      : Number(a) - Number(b));
  return direction === 'desc' ? 0 - side : side;
};

/** Runs a `.base` view over documents that are already loaded. */
export const evaluateSupertagBaseView = (
  { filters, filterTag, groupBy, limit, sort }: SupertagBaseViewSpec,
  docs: readonly SupertagDocumentRecord[],
  registry: SupertagSchemaRegistry
): SupertagBaseViewResult => {
  const read = propertyReader(registry);
  const tags = filterTag ? expandSupertagDescendants(registry, filterTag) : [];
  const fits = (doc: SupertagDocumentRecord): boolean =>
    (!filterTag ||
      doc.supertags.some((tag) => tags.includes(normalizeSupertagId(tag)))) &&
    filters.every((clause) => fitsClause(clause, read(doc, clause.field)));
  const sorted = docs
    .filter(fits)
    .sort(
      (a, b) =>
        (sort &&
          compareSupertagSortValues(
            read(a, sort.field),
            read(b, sort.field),
            sort.direction
          )) ||
        compareStrings(a.docId, b.docId)
    );
  const rows =
    limit !== undefined && limit >= 0 ? sorted.slice(0, limit) : sorted;
  const totalCount = sorted.length;
  if (!groupBy) return { groups: [{ key: 'All', rows }], rows, totalCount };
  const groups = new Map<string, SupertagDocumentRecord[]>();
  for (const row of rows) {
    const { value } = read(row, groupBy);
    const text = isScalarList(value) ? value.join(', ') || null : value;
    const key = text === null ? '(Uncategorized)' : String(text);
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }
  return {
    groups: [...groups]
      .sort(([a], [b]) => compareStrings(a, b))
      .map(([key, members]) => ({ key, rows: members })),
    rows,
    totalCount,
  };
};
