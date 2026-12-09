import type { EditorJsonValue } from '../../interfaces/json';
import { assertValidFilterAst, assertValidShapeFilter } from '../shape-filter';
import type { ShapeFilter } from '../types';
import { WorkspaceQueryError } from './errors';
import { tryCanonicalizeFilterJson } from './extract';
import { resolveGroupingMasks } from './ivm/aggregate';
import { validateMetricList } from './ivm/plan-normalize';
import {
  encodeJson1Path,
  isTrustedNormalizedGeneratedColumn,
  type NormalizedGeneratedColumn,
  normalizeSchemaConfig,
  parseJsonFieldPath,
  validateSqlAlias,
  validateTablePrefix,
} from './schema';
import type {
  GeneratedColumnSpec,
  RecordAggregateSpec,
  RecordFilter,
  SqliteValue,
} from './types';

const RECORD_TOP_LEVEL_FIELDS = new Set(['docId', 'recordId', 'recordSet']);

/** Parameterized 2-valued SQLite predicate returned by `compileShapeFilterToSql` and `compileRecordFilterToSql`. */
export type CompiledSqlPredicate = Readonly<{
  params: readonly SqliteValue[];
  sql: string;
}>;

/** Options controlling SQLite table alias, table prefix, and generated columns during filter compilation. */
export type FilterCompileOptions = Readonly<{
  alias?: string;
  generatedColumns?: readonly GeneratedColumnSpec[];
  tablePrefix?: string;
}>;

const resolveCompileGeneratedColumns = (
  cols: readonly GeneratedColumnSpec[] | undefined,
  tablePrefix: string
): readonly NormalizedGeneratedColumn[] => {
  if (!cols || cols.length === 0) return [];
  if (cols.every(isTrustedNormalizedGeneratedColumn)) {
    return cols;
  }

  return normalizeSchemaConfig({
    generatedColumns: cols,
    tablePrefix,
  }).generatedColumns;
};

const normalizeNumberForSql = (value: number): number => {
  if (!Number.isFinite(value)) {
    throw new WorkspaceQueryError(
      'invalid-query',
      `Filter operand must be a finite number, got ${String(value)}.`
    );
  }

  return Object.is(value, -0) ? 0 : value;
};

const validateRecordFieldPath = (field: unknown): void => {
  if (typeof field !== 'string' || field.length === 0 || field.length > 256) {
    throw new WorkspaceQueryError(
      'invalid-query',
      `Invalid RecordFilter field path: "${String(field)}".`
    );
  }
  if (RECORD_TOP_LEVEL_FIELDS.has(field)) return;
  parseJsonFieldPath(field, 'data.');
};

/** Validates a `RecordFilter` AST against depth, node-count, and field-path bounds. */
const assertValidRecordFilter = (filter: RecordFilter): void => {
  assertValidFilterAst(filter, {
    createError: (message) => new WorkspaceQueryError('invalid-query', message),
    label: 'RecordFilter',
    validateField: validateRecordFieldPath,
  });
};

const findGeneratedColumn = (
  generatedColumns: readonly NormalizedGeneratedColumn[],
  table: 'docs' | 'records',
  path: string,
  expectedType: 'boolean' | 'number' | 'text'
): NormalizedGeneratedColumn | undefined =>
  generatedColumns.find(
    (col) =>
      col.table === table && col.path === path && col.type === expectedType
  );

const compileJsonEachElementEquals = (
  elementAlias: string,
  value: EditorJsonValue,
  params: SqliteValue[]
): string => {
  if (value === null) {
    return `${elementAlias}.type = 'null'`;
  }
  if (typeof value === 'boolean') {
    return `${elementAlias}.type = '${value ? 'true' : 'false'}'`;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return '(0 = 1)';
    params.push(normalizeNumberForSql(value));

    return `(${elementAlias}.type IN ('integer', 'real') AND CAST(${elementAlias}.value AS REAL) = ?)`;
  }
  if (typeof value === 'string') {
    params.push(value);

    return `(${elementAlias}.type = 'text' AND ${elementAlias}.value = ? COLLATE BINARY)`;
  }
  const kind = Array.isArray(value) ? 'array' : 'object';
  const encoded = tryCanonicalizeFilterJson(value);

  if (encoded === null) return '(0 = 1)';
  params.push(encoded);

  return `(${elementAlias}.type = '${kind}' AND ${elementAlias}.value = ? COLLATE BINARY)`;
};

const compileJsonFieldPredicate = (
  args: Readonly<{
    colExpr: string;
    field: string;
    generatedColumns: readonly NormalizedGeneratedColumn[];
    jsonPath: string;
    op:
      | 'contains'
      | 'eq'
      | 'exists'
      | 'gt'
      | 'gte'
      | 'in'
      | 'lt'
      | 'lte'
      | 'neq';
    params: SqliteValue[];
    table: 'docs' | 'records';
    tableAlias: string;
    value?: EditorJsonValue;
    values?: readonly EditorJsonValue[];
  }>
): string => {
  const {
    colExpr,
    field,
    generatedColumns,
    jsonPath,
    op,
    params,
    table,
    tableAlias,
    value,
    values,
  } = args;

  const compileJsonEq = (target: EditorJsonValue): string => {
    if (target === null) {
      params.push(jsonPath);

      return `(json_type(${colExpr}, ?) = 'null')`;
    }
    if (typeof target === 'boolean') {
      const gc = findGeneratedColumn(generatedColumns, table, field, 'boolean');

      if (gc) {
        params.push(target ? 1 : 0);

        return `(${tableAlias}."${gc.columnName}" = ?)`;
      }
      params.push(jsonPath);

      return `(json_type(${colExpr}, ?) = '${target ? 'true' : 'false'}')`;
    }
    if (typeof target === 'number') {
      if (!Number.isFinite(target)) return '(0 = 1)';
      const num = normalizeNumberForSql(target);
      const gc = findGeneratedColumn(generatedColumns, table, field, 'number');

      if (gc) {
        params.push(num);

        return `(${tableAlias}."${gc.columnName}" = ?)`;
      }
      params.push(jsonPath, jsonPath, num);

      return `(json_type(${colExpr}, ?) IN ('integer', 'real') AND CAST(json_extract(${colExpr}, ?) AS REAL) = ?)`;
    }
    if (typeof target === 'string') {
      const gc = findGeneratedColumn(generatedColumns, table, field, 'text');

      if (gc) {
        params.push(target);

        return `(${tableAlias}."${gc.columnName}" = ? COLLATE BINARY)`;
      }
      params.push(jsonPath, jsonPath, target);

      return `(json_type(${colExpr}, ?) = 'text' AND json_extract(${colExpr}, ?) = ? COLLATE BINARY)`;
    }
    const kind = Array.isArray(target) ? 'array' : 'object';
    const encoded = tryCanonicalizeFilterJson(target);

    if (encoded === null) return '(0 = 1)';
    params.push(jsonPath, jsonPath, encoded);

    return `(json_type(${colExpr}, ?) = '${kind}' AND json_extract(${colExpr}, ?) = ? COLLATE BINARY)`;
  };

  switch (op) {
    case 'exists': {
      const wantPresent = value !== false;

      params.push(jsonPath);

      return wantPresent
        ? `(json_type(${colExpr}, ?) IS NOT NULL)`
        : `(json_type(${colExpr}, ?) IS NULL)`;
    }
    case 'eq': {
      return value === undefined ? '(0 = 1)' : compileJsonEq(value);
    }
    case 'neq': {
      if (value === undefined) return '(0 = 1)';
      params.push(jsonPath);
      const eqSql = compileJsonEq(value);

      return `(json_type(${colExpr}, ?) IS NOT NULL AND CASE WHEN ${eqSql} THEN 0 ELSE 1 END = 1)`;
    }
    case 'gt':
    case 'gte':
    case 'lt':
    case 'lte': {
      const sqlOp =
        op === 'gt' ? '>' : op === 'gte' ? '>=' : op === 'lt' ? '<' : '<=';

      if (typeof value === 'number') {
        if (!Number.isFinite(value)) return '(0 = 1)';
        const num = normalizeNumberForSql(value);
        const gc = findGeneratedColumn(
          generatedColumns,
          table,
          field,
          'number'
        );

        if (gc) {
          params.push(num);

          return `(${tableAlias}."${gc.columnName}" ${sqlOp} ?)`;
        }
        params.push(jsonPath, jsonPath, num);

        return `(json_type(${colExpr}, ?) IN ('integer', 'real') AND CAST(json_extract(${colExpr}, ?) AS REAL) ${sqlOp} ?)`;
      }
      if (typeof value === 'string') {
        const gc = findGeneratedColumn(generatedColumns, table, field, 'text');

        if (gc) {
          params.push(value);

          return `(${tableAlias}."${gc.columnName}" ${sqlOp} ? COLLATE BINARY)`;
        }
        params.push(jsonPath, jsonPath, value);

        return `(json_type(${colExpr}, ?) = 'text' AND json_extract(${colExpr}, ?) ${sqlOp} ? COLLATE BINARY)`;
      }

      return '(0 = 1)';
    }
    case 'in': {
      const candidates = values ?? [];

      if (candidates.length === 0) return '(0 = 1)';

      let hasNull = false;
      let hasTrue = false;
      let hasFalse = false;
      const numSet = new Set<number>();
      const strSet = new Set<string>();
      const arrSet = new Set<string>();
      const objSet = new Set<string>();

      for (const candidate of candidates) {
        if (candidate === null) {
          hasNull = true;
        } else if (candidate === true) {
          hasTrue = true;
        } else if (candidate === false) {
          hasFalse = true;
        } else if (typeof candidate === 'number') {
          if (Number.isFinite(candidate)) {
            numSet.add(normalizeNumberForSql(candidate));
          }
        } else if (typeof candidate === 'string') {
          strSet.add(candidate);
        } else if (typeof candidate === 'object') {
          const encoded = tryCanonicalizeFilterJson(candidate);

          if (encoded !== null) {
            if (Array.isArray(candidate)) {
              arrSet.add(encoded);
            } else {
              objSet.add(encoded);
            }
          }
        }
      }

      const parts: string[] = [];

      if (hasNull) {
        params.push(jsonPath);
        parts.push(`(json_type(${colExpr}, ?) = 'null')`);
      }
      if (hasTrue || hasFalse) {
        const gc = findGeneratedColumn(
          generatedColumns,
          table,
          field,
          'boolean'
        );

        if (gc) {
          if (hasTrue && hasFalse) {
            parts.push(`(${tableAlias}."${gc.columnName}" IN (0, 1))`);
          } else {
            params.push(hasTrue ? 1 : 0);
            parts.push(`(${tableAlias}."${gc.columnName}" = ?)`);
          }
        } else {
          params.push(jsonPath);
          parts.push(
            hasTrue && hasFalse
              ? `(json_type(${colExpr}, ?) IN ('true', 'false'))`
              : `(json_type(${colExpr}, ?) = '${hasTrue ? 'true' : 'false'}')`
          );
        }
      }
      if (numSet.size > 0) {
        const nums = [...numSet];
        const placeholders = nums.map(() => '?').join(', ');
        const gc = findGeneratedColumn(
          generatedColumns,
          table,
          field,
          'number'
        );

        if (gc) {
          params.push(...nums);
          parts.push(`(${tableAlias}."${gc.columnName}" IN (${placeholders}))`);
        } else {
          params.push(jsonPath, jsonPath, ...nums);
          parts.push(
            `(json_type(${colExpr}, ?) IN ('integer', 'real') AND CAST(json_extract(${colExpr}, ?) AS REAL) IN (${placeholders}))`
          );
        }
      }
      if (strSet.size > 0) {
        const strs = [...strSet];
        const placeholders = strs.map(() => '?').join(', ');
        const gc = findGeneratedColumn(generatedColumns, table, field, 'text');

        if (gc) {
          params.push(...strs);
          parts.push(
            `(${tableAlias}."${gc.columnName}" COLLATE BINARY IN (${placeholders}))`
          );
        } else {
          params.push(jsonPath, jsonPath, ...strs);
          parts.push(
            `(json_type(${colExpr}, ?) = 'text' AND json_extract(${colExpr}, ?) COLLATE BINARY IN (${placeholders}))`
          );
        }
      }
      if (arrSet.size > 0) {
        const arrs = [...arrSet];
        const placeholders = arrs.map(() => '?').join(', ');

        params.push(jsonPath, jsonPath, ...arrs);
        parts.push(
          `(json_type(${colExpr}, ?) = 'array' AND json_extract(${colExpr}, ?) COLLATE BINARY IN (${placeholders}))`
        );
      }
      if (objSet.size > 0) {
        const objs = [...objSet];
        const placeholders = objs.map(() => '?').join(', ');

        params.push(jsonPath, jsonPath, ...objs);
        parts.push(
          `(json_type(${colExpr}, ?) = 'object' AND json_extract(${colExpr}, ?) COLLATE BINARY IN (${placeholders}))`
        );
      }

      return parts.length > 0 ? `(${parts.join(' OR ')})` : '(0 = 1)';
    }
    default: {
      if (value === undefined) return '(0 = 1)';
      const target = value;

      if (typeof target === 'string') {
        const gc = findGeneratedColumn(generatedColumns, table, field, 'text');
        let strBranch: string;

        if (gc) {
          params.push(target);
          strBranch = `(${tableAlias}."${gc.columnName}" IS NOT NULL AND instr(${tableAlias}."${gc.columnName}", ?) > 0)`;
        } else {
          params.push(jsonPath, jsonPath, target);
          strBranch = `(json_type(${colExpr}, ?) = 'text' AND instr(json_extract(${colExpr}, ?), ?) > 0)`;
        }
        params.push(jsonPath, jsonPath, target);
        const arrBranch = `(json_type(${colExpr}, ?) = 'array' AND EXISTS (SELECT 1 FROM json_each(${colExpr}, ?) e WHERE e.type = 'text' AND e.value = ? COLLATE BINARY))`;

        return `(${strBranch} OR ${arrBranch})`;
      }

      params.push(jsonPath, jsonPath);
      const elemEq = compileJsonEachElementEquals('e', target, params);

      return `(json_type(${colExpr}, ?) = 'array' AND EXISTS (SELECT 1 FROM json_each(${colExpr}, ?) e WHERE ${elemEq}))`;
    }
  }
};

const compileTextColumnPredicate = (
  args: Readonly<{
    columnSql: string;
    nullable: boolean;
    op:
      | 'contains'
      | 'eq'
      | 'exists'
      | 'gt'
      | 'gte'
      | 'in'
      | 'lt'
      | 'lte'
      | 'neq';
    params: SqliteValue[];
    value?: EditorJsonValue;
    values?: readonly EditorJsonValue[];
  }>
): string => {
  const { columnSql, nullable, op, params, value, values } = args;

  switch (op) {
    case 'exists': {
      const wantPresent = value !== false;

      if (!nullable) return wantPresent ? '(1 = 1)' : '(0 = 1)';

      return wantPresent
        ? `(${columnSql} IS NOT NULL)`
        : `(${columnSql} IS NULL)`;
    }
    case 'eq': {
      if (typeof value !== 'string') return '(0 = 1)';
      params.push(value);

      return `(${columnSql} = ? COLLATE BINARY)`;
    }
    case 'neq': {
      if (typeof value !== 'string') {
        return nullable ? `(${columnSql} IS NOT NULL)` : '(1 = 1)';
      }
      params.push(value);

      return nullable
        ? `(${columnSql} IS NOT NULL AND ${columnSql} != ? COLLATE BINARY)`
        : `(${columnSql} != ? COLLATE BINARY)`;
    }
    case 'gt':
    case 'gte':
    case 'lt':
    case 'lte': {
      if (typeof value !== 'string') return '(0 = 1)';
      const sqlOp =
        op === 'gt' ? '>' : op === 'gte' ? '>=' : op === 'lt' ? '<' : '<=';

      params.push(value);

      return `(${columnSql} ${sqlOp} ? COLLATE BINARY)`;
    }
    case 'in': {
      const stringValues = (values ?? []).filter(
        (v): v is string => typeof v === 'string'
      );

      if (stringValues.length === 0) return '(0 = 1)';
      for (const s of stringValues) params.push(s);

      return `(${columnSql} COLLATE BINARY IN (${stringValues.map(() => '?').join(', ')}))`;
    }
    default: {
      if (typeof value !== 'string') return '(0 = 1)';
      params.push(value);

      return nullable
        ? `(${columnSql} IS NOT NULL AND instr(${columnSql}, ?) > 0)`
        : `(instr(${columnSql}, ?) > 0)`;
    }
  }
};

const compileStringListColumnPredicate = (
  args: Readonly<{
    docIdSql: string;
    jsonColumnSql: string;
    op:
      | 'contains'
      | 'eq'
      | 'exists'
      | 'gt'
      | 'gte'
      | 'in'
      | 'lt'
      | 'lte'
      | 'neq';
    params: SqliteValue[];
    sideColumn: 'alias' | 'tag';
    sideTable: string;
    value?: EditorJsonValue;
    values?: readonly EditorJsonValue[];
  }>
): string => {
  const {
    docIdSql,
    jsonColumnSql,
    op,
    params,
    sideColumn,
    sideTable,
    value,
    values,
  } = args;

  switch (op) {
    case 'exists': {
      return value === false ? '(0 = 1)' : '(1 = 1)';
    }
    case 'eq': {
      if (!Array.isArray(value)) return '(0 = 1)';
      const encoded = tryCanonicalizeFilterJson(value);

      if (encoded === null) return '(0 = 1)';
      params.push(encoded);

      return `(${jsonColumnSql} = ? COLLATE BINARY)`;
    }
    case 'neq': {
      if (!Array.isArray(value)) return '(1 = 1)';
      const encoded = tryCanonicalizeFilterJson(value);

      if (encoded === null) return '(1 = 1)';
      params.push(encoded);

      return `(${jsonColumnSql} != ? COLLATE BINARY)`;
    }
    case 'gt':
    case 'gte':
    case 'lt':
    case 'lte': {
      return '(0 = 1)';
    }
    case 'in': {
      const arrCandidates: string[] = [];

      for (const v of values ?? []) {
        if (!Array.isArray(v)) continue;
        const encoded = tryCanonicalizeFilterJson(v);

        if (encoded !== null) arrCandidates.push(encoded);
      }

      if (arrCandidates.length === 0) return '(0 = 1)';
      for (const encoded of arrCandidates) params.push(encoded);

      return `(${jsonColumnSql} COLLATE BINARY IN (${arrCandidates.map(() => '?').join(', ')}))`;
    }
    default: {
      if (typeof value !== 'string') return '(0 = 1)';
      params.push(value);

      return `EXISTS (SELECT 1 FROM "${sideTable}" s WHERE s.doc_id = ${docIdSql} AND s.${sideColumn} = ? COLLATE BINARY)`;
    }
  }
};

/**
 * Compiles a neutral workspace `ShapeFilter` AST into a 2-valued parameterized
 * SQLite predicate with exact differential equivalence to `evaluateShapeFilter`.
 */
export const compileShapeFilterToSql = (
  filter: ShapeFilter,
  options: FilterCompileOptions = {}
): CompiledSqlPredicate => {
  try {
    assertValidShapeFilter(filter);
  } catch (error) {
    throw new WorkspaceQueryError(
      'invalid-query',
      error instanceof Error ? error.message : 'Invalid ShapeFilter.',
      { cause: error }
    );
  }

  const alias = validateSqlAlias(options.alias, 'd');
  const prefix = validateTablePrefix(options.tablePrefix);
  const generatedColumns = resolveCompileGeneratedColumns(
    options.generatedColumns,
    prefix
  );
  const params: SqliteValue[] = [];

  const compileNode = (node: ShapeFilter): string => {
    switch (node.op) {
      case 'and': {
        if (node.filters.length === 0) return '(1 = 1)';

        return `(${node.filters.map(compileNode).join(' AND ')})`;
      }
      case 'or': {
        if (node.filters.length === 0) return '(0 = 1)';

        return `(${node.filters.map(compileNode).join(' OR ')})`;
      }
      case 'not': {
        return `(CASE WHEN ${compileNode(node.filter)} THEN 0 ELSE 1 END = 1)`;
      }
      case 'linksTo': {
        params.push(node.targetId);
        if (node.kind !== undefined) {
          params.push(node.kind);

          return `EXISTS (SELECT 1 FROM "${prefix}doc_links" l WHERE l.source_id = ${alias}.doc_id AND l.target_id = ? COLLATE BINARY AND l.kind = ? COLLATE BINARY)`;
        }

        return `EXISTS (SELECT 1 FROM "${prefix}doc_links" l WHERE l.source_id = ${alias}.doc_id AND l.target_id = ? COLLATE BINARY)`;
      }
      default: {
        const { field, op } = node;
        const value = 'value' in node ? node.value : undefined;
        const values = 'values' in node ? node.values : undefined;

        if (field === 'id') {
          return compileTextColumnPredicate({
            columnSql: `${alias}.doc_id`,
            nullable: false,
            op,
            params,
            value,
            values,
          });
        }
        if (field === 'title') {
          return compileTextColumnPredicate({
            columnSql: `${alias}.title`,
            nullable: false,
            op,
            params,
            value,
            values,
          });
        }
        if (field === 'collection') {
          return compileTextColumnPredicate({
            columnSql: `${alias}.collection`,
            nullable: true,
            op,
            params,
            value,
            values,
          });
        }
        if (field === 'tags') {
          return compileStringListColumnPredicate({
            docIdSql: `${alias}.doc_id`,
            jsonColumnSql: `${alias}.tags_json`,
            op,
            params,
            sideColumn: 'tag',
            sideTable: `${prefix}doc_tags`,
            value,
            values,
          });
        }
        if (field === 'aliases') {
          return compileStringListColumnPredicate({
            docIdSql: `${alias}.doc_id`,
            jsonColumnSql: `${alias}.aliases_json`,
            op,
            params,
            sideColumn: 'alias',
            sideTable: `${prefix}doc_aliases`,
            value,
            values,
          });
        }

        const segments = parseJsonFieldPath(field, 'properties.');
        const jsonPath = encodeJson1Path(segments);

        return compileJsonFieldPredicate({
          colExpr: `${alias}.properties_json`,
          field,
          generatedColumns,
          jsonPath,
          op,
          params,
          table: 'docs',
          tableAlias: alias,
          value,
          values,
        });
      }
    }
  };

  const sql = compileNode(filter);

  return Object.freeze({
    params: Object.freeze(params),
    sql,
  });
};

/**
 * Compiles a `RecordFilter` AST into a 2-valued parameterized SQLite predicate over `${prefix}records`.
 */
export const compileRecordFilterToSql = (
  filter: RecordFilter,
  options: FilterCompileOptions = {}
): CompiledSqlPredicate => {
  assertValidRecordFilter(filter);

  const alias = validateSqlAlias(options.alias, 'r');
  const prefix = validateTablePrefix(options.tablePrefix);
  const generatedColumns = resolveCompileGeneratedColumns(
    options.generatedColumns,
    prefix
  );
  const params: SqliteValue[] = [];

  const compileNode = (node: RecordFilter): string => {
    switch (node.op) {
      case 'and': {
        if (node.filters.length === 0) return '(1 = 1)';

        return `(${node.filters.map(compileNode).join(' AND ')})`;
      }
      case 'or': {
        if (node.filters.length === 0) return '(0 = 1)';

        return `(${node.filters.map(compileNode).join(' OR ')})`;
      }
      case 'not': {
        return `(CASE WHEN ${compileNode(node.filter)} THEN 0 ELSE 1 END = 1)`;
      }
      default: {
        const { field, op } = node;
        const value = 'value' in node ? node.value : undefined;
        const values = 'values' in node ? node.values : undefined;

        if (field === 'docId') {
          return compileTextColumnPredicate({
            columnSql: `${alias}.doc_id`,
            nullable: false,
            op,
            params,
            value,
            values,
          });
        }
        if (field === 'recordSet') {
          return compileTextColumnPredicate({
            columnSql: `${alias}.record_set`,
            nullable: false,
            op,
            params,
            value,
            values,
          });
        }
        if (field === 'recordId') {
          return compileTextColumnPredicate({
            columnSql: `${alias}.record_id`,
            nullable: false,
            op,
            params,
            value,
            values,
          });
        }

        const segments = parseJsonFieldPath(field, 'data.');
        const jsonPath = encodeJson1Path(segments);

        return compileJsonFieldPredicate({
          colExpr: `${alias}.data_json`,
          field,
          generatedColumns,
          jsonPath,
          op,
          params,
          table: 'records',
          tableAlias: alias,
          value,
          values,
        });
      }
    }
  };

  const sql = compileNode(filter);

  return Object.freeze({
    params: Object.freeze(params),
    sql,
  });
};

export const validateAggregateSpec = (spec: RecordAggregateSpec): void => {
  validateMetricList(spec.aggregates, 'aggregateRecords', (field) => {
    validateRecordFieldPath(field);
  });

  let groupBy: readonly string[] = [];

  if (spec.groupBy !== undefined) {
    if (!Array.isArray(spec.groupBy)) {
      throw new WorkspaceQueryError(
        'invalid-query',
        'aggregateRecords groupBy must be an array of field paths.'
      );
    }
    for (const field of spec.groupBy) {
      validateRecordFieldPath(field);
    }
    ({ groupBy } = spec);
  }

  resolveGroupingMasks(groupBy, spec.grouping);
};

export {
  compileFts5Query,
  compileStoreFts5Query,
  createSnippetSentinels,
  normalizeFtsSearchFields,
  parseSnippetSegments,
} from './sql-fts';
export {
  buildKeysetCursorPredicate,
  buildOrderBySql,
  buildSearchSortPlan,
  buildSortTerms,
  computeQueryFingerprint,
  decodeQueryCursor,
  encodeQueryCursor,
} from './sql-sort-cursor';
