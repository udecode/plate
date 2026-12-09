import type { EditorJsonValue } from '../../../interfaces/json';
import {
  assertValidFilterAst,
  compareCodePoints,
  compareOrdered,
  jsonDeepEqual,
  readSummaryField,
} from '../../shape-filter';
import type { DocSummary } from '../../types';
import { WorkspaceQueryError } from '../errors';
import type { QueryRecordRow, QuerySortSpec, RecordFilter } from '../types';

export { jsonDeepEqual };

const FORBIDDEN_SEGMENTS = new Set(['__proto__', 'constructor', 'prototype']);
const DOC_TOP_FIELDS = new Set([
  'aliases',
  'collection',
  'id',
  'tags',
  'title',
]);
const RECORD_TOP_FIELDS = new Set(['docId', 'recordId', 'recordSet']);

export type FieldLookupResult =
  | Readonly<{ present: false }>
  | Readonly<{ present: true; value: EditorJsonValue }>;

export type FieldReader<TRow> = (row: TRow, field: string) => FieldLookupResult;

const normalizeFiniteNumber = (value: number): number =>
  value === 0 ? 0 : value;

/** Deterministic canonical JSON serialization with sorted object keys and `-0 -> 0`. */
export const canonicalJsonSerialize = (value: unknown): string => {
  if (value === null) return 'null';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') {
    return Number.isFinite(value)
      ? String(normalizeFiniteNumber(value))
      : 'null';
  }
  if (typeof value === 'string') return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJsonSerialize(item)).join(',')}]`;
  }
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).sort(compareCodePoints);
    const parts: string[] = [];

    for (const key of keys) {
      const entry = record[key];

      if (entry !== undefined) {
        parts.push(`${JSON.stringify(key)}:${canonicalJsonSerialize(entry)}`);
      }
    }

    return `{${parts.join(',')}}`;
  }

  return 'null';
};

/** Injective type-tagged encoding for `groupBy` and `countDistinct` (distinguishes `false` vs `0` vs `'0'` vs `null` vs `undefined`). */
export const encodeTypedValueKey = (
  value: EditorJsonValue | undefined
): string => {
  if (value === undefined) return 'u';
  if (value === null) return 'n';
  if (typeof value === 'boolean') return value ? 'b:1' : 'b:0';
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return 'n';

    return `d:${normalizeFiniteNumber(value)}`;
  }
  if (typeof value === 'string') return `s:${value}`;
  if (Array.isArray(value)) return `a:${canonicalJsonSerialize(value)}`;

  return `o:${canonicalJsonSerialize(value)}`;
};

/**
 * Type-tagged scalar equijoin key encoding.
 * Returns `null` for `undefined`, `null`, non-finite numbers, arrays, and objects (SQL NULL != NULL).
 */
export const encodeJoinScalarKey = (
  value: EditorJsonValue | undefined
): string | null => {
  if (typeof value === 'boolean') return value ? 'b:1' : 'b:0';
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null;

    return `d:${normalizeFiniteNumber(value)}`;
  }
  if (typeof value === 'string') return `s:${value}`;

  return null;
};

/** Injective compound tuple key encoding immune to delimiter collisions. */
export const encodeCompoundKey = (
  parts: ReadonlyArray<string | null>
): string => JSON.stringify(parts);

/** Injective primary key for a `QueryRecordRow`. */
export const encodeRecordPrimaryKey = (
  docId: string,
  recordSet: string,
  recordId: string
): string => JSON.stringify([docId, recordSet, recordId]);

const readNestedObjectPath = (
  root: unknown,
  pathSuffix: string
): FieldLookupResult => {
  const segments = pathSuffix.split('.');
  let current: unknown = root;

  for (const segment of segments) {
    if (
      segment.length === 0 ||
      FORBIDDEN_SEGMENTS.has(segment) ||
      typeof current !== 'object' ||
      current === null ||
      Array.isArray(current) ||
      !Object.hasOwn(current, segment)
    ) {
      return { present: false };
    }
    current = (current as Record<string, unknown>)[segment];
  }

  if (current === undefined) return { present: false };

  return { present: true, value: current as EditorJsonValue };
};

/** Reads a doc summary field (`id`, `title`, `collection`, `tags`, `aliases`, `properties.*`). */
export const readDocSummaryField = (
  summary: DocSummary,
  field: string
): FieldLookupResult => readSummaryField(summary, field);

/** Reads a record row field (`docId`, `recordSet`, `recordId`, `data.*`). */
export const readRecordRowField = (
  row: QueryRecordRow,
  field: string
): FieldLookupResult => {
  switch (field) {
    case 'docId': {
      return { present: true, value: row.docId };
    }
    case 'recordSet': {
      return { present: true, value: row.recordSet };
    }
    case 'recordId': {
      return { present: true, value: row.recordId };
    }
    default: {
      if (!field.startsWith('data.')) return { present: false };

      return readNestedObjectPath(row.data, field.slice('data.'.length));
    }
  }
};

const compareOrderedScalars = compareOrdered;

/** Validates a `RecordFilter` AST against depth, node count, and custom field validator. */
export const assertValidPathFilter = (
  filter: RecordFilter,
  validateField: (field: string) => void
): void => {
  assertValidFilterAst(filter, {
    createError: (message) => new WorkspaceQueryError('invalid-query', message),
    label: 'Filter',
    validateField,
  });
};

/** Evaluates a `RecordFilter` AST against any row using `readField`, matching 2-valued SQLite semantics. */
export const evaluatePathFilter = <TRow>(
  row: TRow,
  filter: RecordFilter,
  readField: FieldReader<TRow>
): boolean => {
  switch (filter.op) {
    case 'eq': {
      const found = readField(row, filter.field);

      return found.present && jsonDeepEqual(found.value, filter.value);
    }
    case 'neq': {
      const found = readField(row, filter.field);

      return found.present && !jsonDeepEqual(found.value, filter.value);
    }
    case 'gt':
    case 'gte':
    case 'lt':
    case 'lte': {
      const found = readField(row, filter.field);

      if (!found.present) return false;
      const cmp = compareOrderedScalars(found.value, filter.value);

      if (cmp === null) return false;
      if (filter.op === 'gt') return cmp > 0;
      if (filter.op === 'gte') return cmp >= 0;
      if (filter.op === 'lt') return cmp < 0;

      return cmp <= 0;
    }
    case 'in': {
      const found = readField(row, filter.field);

      if (!found.present) return false;

      return filter.values.some((candidate) =>
        jsonDeepEqual(found.value, candidate)
      );
    }
    case 'contains': {
      const found = readField(row, filter.field);

      if (!found.present) return false;
      if (typeof found.value === 'string' && typeof filter.value === 'string') {
        return found.value.includes(filter.value);
      }
      if (Array.isArray(found.value)) {
        return found.value.some((item) => jsonDeepEqual(item, filter.value));
      }

      return false;
    }
    case 'exists': {
      const found = readField(row, filter.field);
      const wantPresent = filter.value ?? true;

      return found.present === wantPresent;
    }
    case 'and': {
      return filter.filters.every((child) =>
        evaluatePathFilter(row, child, readField)
      );
    }
    case 'or': {
      return filter.filters.some((child) =>
        evaluatePathFilter(row, child, readField)
      );
    }
    case 'not': {
      return !evaluatePathFilter(row, filter.filter, readField);
    }
    default: {
      return false;
    }
  }
};

/** Evaluates a `RecordFilter` over a `QueryRecordRow` with exact 2-valued SQLite parity. */
export const evaluateRecordFilter = (
  row: QueryRecordRow,
  filter: RecordFilter
): boolean => evaluatePathFilter(row, filter, readRecordRowField);

// --- Three explicit SQLite value comparators ---

const orderByTypeRank = (value: EditorJsonValue): number => {
  if (value === null) return 0;
  if (typeof value === 'boolean') return value ? 2 : 1;
  if (typeof value === 'number') return Number.isFinite(value) ? 3 : 0;
  if (typeof value === 'string') return 4;
  if (Array.isArray(value)) return 5;

  return 6;
};

/**
 * 1. `ORDER BY` comparator matching `sql-compiler.ts:1311`:
 * Collapses `undefined` and `null` to SQL NULL (controlled by `nulls: 'first' | 'last'`),
 * then `false(1) < true(2) < number(3) < text(4, code-point) < array(5) < object(6)`.
 */
export const compareOrderByValues = (
  left: FieldLookupResult,
  right: FieldLookupResult,
  direction: 'asc' | 'desc',
  nulls: 'first' | 'last'
): number => {
  const leftNull =
    !left.present ||
    left.value === null ||
    (typeof left.value === 'number' && !Number.isFinite(left.value));
  const rightNull =
    !right.present ||
    right.value === null ||
    (typeof right.value === 'number' && !Number.isFinite(right.value));

  if (leftNull && rightNull) return 0;
  if (leftNull) return nulls === 'first' ? -1 : 1;
  if (rightNull) return nulls === 'first' ? 1 : -1;

  const lv = left.value;
  const rv = right.value;
  const lRank = orderByTypeRank(lv);
  const rRank = orderByTypeRank(rv);

  let cmp = 0;

  if (lRank !== rRank) {
    cmp = lRank < rRank ? -1 : 1;
  } else if (lRank === 3) {
    const ln = lv as number;
    const rn = rv as number;

    cmp = ln < rn ? -1 : ln > rn ? 1 : 0;
  } else if (lRank === 4) {
    cmp = compareCodePoints(lv as string, rv as string);
  } else if (lRank === 5 || lRank === 6) {
    cmp = compareCodePoints(
      canonicalJsonSerialize(lv),
      canonicalJsonSerialize(rv)
    );
  }

  return direction === 'asc' ? cmp : -cmp;
};

const groupKeyTypeRank = (value: EditorJsonValue | undefined): number => {
  if (value === undefined) return 0;
  if (value === null) return 1;
  if (typeof value === 'boolean') return value ? 3 : 2;
  if (typeof value === 'number') return Number.isFinite(value) ? 4 : 1;
  if (typeof value === 'string') return 5;
  if (Array.isArray(value)) return 6;

  return 7;
};

/**
 * 2. `GROUP BY` comparator matching `store-aggregate.ts:125`:
 * `undefined(0) < null(1) < false(2) < true(3) < number(4) < text(5, code-point) < array(6) < object(7)`.
 */
export const compareGroupKeyValues = (
  left: EditorJsonValue | undefined,
  right: EditorJsonValue | undefined
): number => {
  const lRank = groupKeyTypeRank(left);
  const rRank = groupKeyTypeRank(right);

  if (lRank !== rRank) return lRank < rRank ? -1 : 1;
  if (lRank === 4) {
    const ln = left as number;
    const rn = right as number;

    return ln < rn ? -1 : ln > rn ? 1 : 0;
  }
  if (lRank === 5) {
    return compareCodePoints(left as string, right as string);
  }
  if (lRank === 6 || lRank === 7) {
    return compareCodePoints(
      canonicalJsonSerialize(left),
      canonicalJsonSerialize(right)
    );
  }

  return 0;
};

/**
 * 3. `min`/`max` comparator matching `store-aggregate.ts:206-212`:
 * Finite `number(0) < string(1, code-point)`. Booleans, null, arrays, and objects are excluded.
 */
export const isMinMaxComparable = (
  value: EditorJsonValue | undefined
): value is number | string =>
  (typeof value === 'number' && Number.isFinite(value)) ||
  typeof value === 'string';

export const compareMinMaxValues = (
  left: number | string,
  right: number | string
): number => {
  const lIsNum = typeof left === 'number';
  const rIsNum = typeof right === 'number';

  if (lIsNum !== rIsNum) return lIsNum ? -1 : 1;
  if (lIsNum) {
    const ln = left;
    const rn = right as number;

    return ln < rn ? -1 : ln > rn ? 1 : 0;
  }

  return compareCodePoints(left, right as string);
};

/** Validates a doc field path (`id`, `title`, `collection`, `tags`, `aliases`, `properties.*`). */
export const isValidDocFieldPath = (field: string): boolean => {
  if (field.length === 0 || field.length > 256) return false;
  if (DOC_TOP_FIELDS.has(field)) return true;
  if (!field.startsWith('properties.')) return false;
  const segments = field.slice('properties.'.length).split('.');

  return (
    segments.length > 0 &&
    segments.every((seg) => seg.length > 0 && !FORBIDDEN_SEGMENTS.has(seg))
  );
};

/** Validates a record field path (`docId`, `recordSet`, `recordId`, `data.*`). */
export const isValidRecordFieldPath = (field: string): boolean => {
  if (field.length === 0 || field.length > 256) return false;
  if (RECORD_TOP_FIELDS.has(field)) return true;
  if (!field.startsWith('data.')) return false;
  const segments = field.slice('data.'.length).split('.');

  return (
    segments.length > 0 &&
    segments.every((seg) => seg.length > 0 && !FORBIDDEN_SEGMENTS.has(seg))
  );
};

/** Builds a multi-column row comparator matching SQLite `ORDER BY` specs. */
export const createSortComparator = <TRow>(
  orderBy: ReadonlyArray<Required<QuerySortSpec>>,
  readField: FieldReader<TRow>
): ((left: TRow, right: TRow) => number) => {
  if (orderBy.length === 0) return () => 0;

  return (left: TRow, right: TRow): number => {
    for (const term of orderBy) {
      const cmp = compareOrderByValues(
        readField(left, term.field),
        readField(right, term.field),
        term.direction,
        term.nulls
      );

      if (cmp !== 0) return cmp;
    }

    return 0;
  };
};
