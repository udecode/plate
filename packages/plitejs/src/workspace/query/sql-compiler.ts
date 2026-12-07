import { sha256HexSync } from '../../core/sha256';
import type { EditorJsonValue } from '../../interfaces/json';
import { assertValidShapeFilter } from '../shape-filter';
import type { ShapeFilter } from '../types';
import { WorkspaceQueryError } from './errors';
import { tryCanonicalizeFilterJson } from './extract';
import { parseFtsQuery } from './fts-text';
import {
  encodeJson1Path,
  isTrustedNormalizedGeneratedColumn,
  type NormalizedGeneratedColumn,
  normalizeSchemaConfig,
  parseJsonFieldPath,
  quoteSqlStringLiteral,
  validateSqlAlias,
  validateTablePrefix,
} from './schema';
import type {
  DocSearchField,
  DocSearchSnippetSegment,
  FtsTokenizerSpec,
  GeneratedColumnSpec,
  QuerySortSpec,
  RecordAggregateSpec,
  RecordFilter,
  SqliteValue,
} from './types';

const MAX_FILTER_DEPTH = 8;
const MAX_FILTER_NODES = 64;
const AGGREGATE_ALIAS_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,48}$/;
const RECORD_TOP_LEVEL_FIELDS = new Set(['docId', 'recordId', 'recordSet']);
const DOC_SORT_TOP_LEVEL_FIELDS = new Set([
  'collection',
  'id',
  'summaryRevision',
  'title',
]);
const RECORD_SORT_TOP_LEVEL_FIELDS = new Set([
  'docId',
  'recordId',
  'recordSet',
]);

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
export const assertValidRecordFilter = (filter: RecordFilter): void => {
  let visited = 0;

  const visit = (node: RecordFilter, depth: number): void => {
    visited += 1;
    if (depth > MAX_FILTER_DEPTH) {
      throw new WorkspaceQueryError(
        'invalid-query',
        `RecordFilter exceeds maximum nesting depth of ${MAX_FILTER_DEPTH}.`
      );
    }
    if (visited > MAX_FILTER_NODES) {
      throw new WorkspaceQueryError(
        'invalid-query',
        `RecordFilter exceeds maximum node count of ${MAX_FILTER_NODES}.`
      );
    }
    if (typeof node !== 'object' || node === null || Array.isArray(node)) {
      throw new WorkspaceQueryError(
        'invalid-query',
        'RecordFilter node must be an object.'
      );
    }

    const assertAllowedKeys = (
      allowed: ReadonlySet<string>,
      opName: string
    ) => {
      for (const key of Object.keys(node)) {
        if (!allowed.has(key)) {
          throw new WorkspaceQueryError(
            'invalid-query',
            `Unknown option "${key}" on RecordFilter "${opName}".`
          );
        }
      }
    };

    switch (node.op) {
      case 'eq':
      case 'neq':
      case 'gt':
      case 'gte':
      case 'lt':
      case 'lte':
      case 'contains': {
        const opName = node.op;

        assertAllowedKeys(new Set(['field', 'op', 'value']), opName);
        validateRecordFieldPath(node.field);
        if (!('value' in node) || node.value === undefined) {
          throw new WorkspaceQueryError(
            'invalid-query',
            `RecordFilter "${opName}" requires a defined value.`
          );
        }

        return;
      }
      case 'exists': {
        assertAllowedKeys(new Set(['field', 'op', 'value']), 'exists');
        validateRecordFieldPath(node.field);
        if (node.value !== undefined && typeof node.value !== 'boolean') {
          throw new WorkspaceQueryError(
            'invalid-query',
            'RecordFilter "exists" value must be a boolean when provided.'
          );
        }

        return;
      }
      case 'in': {
        assertAllowedKeys(new Set(['field', 'op', 'values']), 'in');
        validateRecordFieldPath(node.field);
        if (!Array.isArray(node.values)) {
          throw new WorkspaceQueryError(
            'invalid-query',
            'RecordFilter "in" requires a values array.'
          );
        }

        return;
      }
      case 'and':
      case 'or': {
        assertAllowedKeys(new Set(['filters', 'op']), node.op);
        if (!Array.isArray(node.filters)) {
          throw new WorkspaceQueryError(
            'invalid-query',
            `RecordFilter "${node.op}" requires a filters array.`
          );
        }
        for (const child of node.filters) {
          visit(child, depth + 1);
        }

        return;
      }
      case 'not': {
        assertAllowedKeys(new Set(['filter', 'op']), 'not');
        visit(node.filter, depth + 1);

        return;
      }
      default: {
        throw new WorkspaceQueryError(
          'invalid-query',
          `Unknown RecordFilter operator "${String((node as { op?: unknown }).op)}".`
        );
      }
    }
  };

  visit(filter, 1);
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

const FTS_FIELD_TO_COLUMN: Readonly<Record<DocSearchField, string>> = {
  aliases: 'aliases_text',
  body: 'body_text',
  tags: 'tags_text',
  title: 'title',
};
const FTS_STORE_FIELD_TO_COLUMN: Readonly<Record<DocSearchField, string>> = {
  aliases: 'aliases_text',
  body: 'body_text',
  tags: 'tags_text',
  title: 'title_fts',
};
const ALL_STORE_CONTENT_COLUMNS = 'title_fts body_text tags_text aliases_text';
const CANONICAL_FTS_FIELDS: readonly DocSearchField[] = [
  'title',
  'body',
  'tags',
  'aliases',
];

const escapeFtsToken = (tok: string): string => tok.replaceAll('"', '""');

const renderParsedFtsUserExpr = (
  rawQuery: string,
  options: Readonly<{
    prefix?: boolean;
    tokenizer?: FtsTokenizerSpec;
  }>
): string | null => {
  const tokenizer = options.tokenizer ?? 'unicode61';
  const prefix = options.prefix ?? true;
  const parsed = parseFtsQuery(rawQuery, tokenizer);
  const positives: string[] = [];

  for (const phrase of parsed.positivePhrases) {
    positives.push(`"${phrase.map(escapeFtsToken).join(' ')}"`);
  }
  for (const tok of parsed.positiveTerms) {
    const escaped = escapeFtsToken(tok);

    positives.push(
      tokenizer === 'trigram' || !prefix ? `"${escaped}"` : `"${escaped}"*`
    );
  }

  if (positives.length === 0) return null;

  const negatives: string[] = [];

  for (const phrase of parsed.negativePhrases) {
    negatives.push(`"${phrase.map(escapeFtsToken).join(' ')}"`);
  }
  for (const tok of parsed.negativeTerms) {
    negatives.push(`"${escapeFtsToken(tok)}"`);
  }

  const posExpr = positives.join(' ');

  if (negatives.length === 0) return posExpr;

  return `(${posExpr}) NOT (${negatives.join(' OR ')})`;
};

/** Validates and canonicalizes `DocSearchSpec.fields` (returns `null` when all four columns are searched). */
export const normalizeFtsSearchFields = (
  fields: readonly DocSearchField[] | undefined
): readonly DocSearchField[] | null => {
  if (fields === undefined) return null;
  if (!Array.isArray(fields) || fields.length === 0) {
    throw new WorkspaceQueryError(
      'invalid-query',
      'searchDocs fields must be a non-empty array of "title", "body", "tags", or "aliases".'
    );
  }

  const seen = new Set<DocSearchField>();

  for (const field of fields) {
    if (!Object.hasOwn(FTS_FIELD_TO_COLUMN, field)) {
      throw new WorkspaceQueryError(
        'invalid-query',
        `Unknown FTS5 search field "${String(field)}".`
      );
    }
    seen.add(field);
  }

  if (seen.size === CANONICAL_FTS_FIELDS.length) return null;

  return Object.freeze(CANONICAL_FTS_FIELDS.filter((f) => seen.has(f)));
};

/**
 * Safely compiles arbitrary user search input into an FTS5 `MATCH` expression that
 * never throws SQLite FTS5 syntax errors (even on quotes, operators, punctuation, or NUL bytes).
 * Supports `"quoted phrases"`, whitespace-preceded `-term`/`-"phrase"` exclusions, automatic
 * CJK/Thai `Intl.Segmenter` word segmentation (for `unicode61`/`porter`), and optional column
 * scoping via `fields` (e.g. `['title']` -> `{title} : ("tok"*)`).
 * Returns `null` when no positive searchable tokens remain (or for `< 3`-codepoint trigram queries).
 */
export const compileFts5Query = (
  rawQuery: string,
  options: Readonly<{
    fields?: readonly DocSearchField[];
    prefix?: boolean;
    tokenizer?: FtsTokenizerSpec;
  }> = {}
): string | null => {
  const normalizedFields = normalizeFtsSearchFields(options.fields);
  const userExpr = renderParsedFtsUserExpr(rawQuery, options);

  if (userExpr === null) return null;
  if (normalizedFields === null) return userExpr;

  const cols = normalizedFields.map((f) => FTS_FIELD_TO_COLUMN[f]).join(' ');

  return `{${cols}} : (${userExpr})`;
};

/**
 * Internal store compiler targeting the physical FTS5 layout (`title_fts`, optional `scope_tokens`).
 * Scopes user expressions strictly to content columns whenever `scope_tokens` is present and
 * composes any sound `scopeExpr` via `(${userExpr}) AND (${scopeExpr})`.
 */
export const compileStoreFts5Query = (
  rawQuery: string,
  options: Readonly<{
    fields?: readonly DocSearchField[];
    hasScopeTokens?: boolean;
    prefix?: boolean;
    scopeExpr?: string | null;
    tokenizer?: FtsTokenizerSpec;
  }> = {}
): string | null => {
  const normalizedFields = normalizeFtsSearchFields(options.fields);
  const userExpr = renderParsedFtsUserExpr(rawQuery, options);

  if (userExpr === null) return null;

  let scopedUserExpr: string;

  if (normalizedFields !== null) {
    const cols = normalizedFields
      .map((f) => FTS_STORE_FIELD_TO_COLUMN[f])
      .join(' ');

    scopedUserExpr = `{${cols}} : (${userExpr})`;
  } else if (options.hasScopeTokens) {
    scopedUserExpr = `{${ALL_STORE_CONTENT_COLUMNS}} : (${userExpr})`;
  } else {
    scopedUserExpr = userExpr;
  }

  if (options.scopeExpr) {
    return `(${scopedUserExpr}) AND (${options.scopeExpr})`;
  }

  return scopedUserExpr;
};

let sentinelCounter = 0;

/** Creates a per-query collision-free snippet highlight sentinel pair that cannot collide with `ellipsis`. */
export const createSnippetSentinels = (
  ellipsis: string
): Readonly<{ close: string; open: string }> => {
  for (;;) {
    sentinelCounter = (sentinelCounter + 1) >>> 0;
    const rand = Math.floor(Math.random() * 0xff_ff_ff_ff)
      .toString(36)
      .padStart(6, '0');
    const tag = `${sentinelCounter.toString(36)}_${rand}`;
    const open = `\uE001<${tag}>\uE002`;
    const close = `\uE003</${tag}>\uE004`;

    if (!ellipsis.includes(open) && !ellipsis.includes(close)) {
      return Object.freeze({ close, open });
    }
  }
};

/** Parses sentinel-delimited FTS5 snippet output into XSS-safe structured segments and plain text. */
export const parseSnippetSegments = (
  raw: string,
  highlightStart: string,
  highlightEnd: string,
  openSentinel: string,
  closeSentinel: string
): Readonly<{
  segments: readonly DocSearchSnippetSegment[];
  text: string;
}> => {
  const segments: DocSearchSnippetSegment[] = [];
  let plain = '';
  let idx = 0;

  while (idx < raw.length) {
    const open = raw.indexOf(openSentinel, idx);

    if (open === -1) {
      const tail = raw.slice(idx);

      if (tail.length > 0) {
        segments.push(Object.freeze({ highlight: false, text: tail }));
        plain += tail;
      }
      break;
    }
    if (open > idx) {
      const before = raw.slice(idx, open);

      segments.push(Object.freeze({ highlight: false, text: before }));
      plain += before;
    }
    const contentStart = open + openSentinel.length;
    const close = raw.indexOf(closeSentinel, contentStart);

    if (close === -1) {
      const rest = raw.slice(contentStart);

      if (rest.length > 0) {
        segments.push(Object.freeze({ highlight: true, text: rest }));
        plain += `${highlightStart}${rest}${highlightEnd}`;
      }
      break;
    }
    const highlighted = raw.slice(contentStart, close);

    if (highlighted.length > 0) {
      segments.push(Object.freeze({ highlight: true, text: highlighted }));
      plain += `${highlightStart}${highlighted}${highlightEnd}`;
    }
    idx = close + closeSentinel.length;
  }

  return Object.freeze({
    segments: Object.freeze(segments),
    text: plain,
  });
};

export type SortKeyTerm = Readonly<{
  alias: string;
  collation: 'BINARY' | 'NONE';
  direction: 'asc' | 'desc';
  exprSql: string;
  nulls: 'first' | 'last';
  nullable: boolean;
  params: readonly SqliteValue[];
}>;

const normalizeSortSpecs = (
  table: 'docs' | 'records',
  orderBy: readonly QuerySortSpec[] | undefined
): ReadonlyArray<Required<QuerySortSpec>> => {
  const out: Array<Required<QuerySortSpec>> = [];
  const allowedTop =
    table === 'docs' ? DOC_SORT_TOP_LEVEL_FIELDS : RECORD_SORT_TOP_LEVEL_FIELDS;
  const jsonPrefix = table === 'docs' ? 'properties.' : 'data.';

  for (const item of orderBy ?? []) {
    const direction = item.direction ?? 'asc';
    const nulls = item.nulls ?? 'last';

    if (direction !== 'asc' && direction !== 'desc') {
      throw new WorkspaceQueryError(
        'invalid-query',
        `Invalid orderBy direction "${String(direction)}".`
      );
    }
    if (nulls !== 'first' && nulls !== 'last') {
      throw new WorkspaceQueryError(
        'invalid-query',
        `Invalid orderBy nulls "${String(nulls)}".`
      );
    }
    if (!allowedTop.has(item.field)) {
      parseJsonFieldPath(item.field, jsonPrefix);
    }
    out.push({ direction, field: item.field, nulls });
  }

  return out;
};

const matchesExpectedValueType = (
  value: unknown,
  expectedType: 'boolean' | 'number' | 'text'
): boolean => {
  if (expectedType === 'boolean') return typeof value === 'boolean';
  if (expectedType === 'number') {
    return typeof value === 'number' && Number.isFinite(value);
  }

  return typeof value === 'string';
};

/**
 * Returns true when `filter` proves every matching row has `field` of `expectedType`,
 * allowing `ORDER BY` to use a typed generated column without altering mixed-type sort order.
 */
const filterGuaranteesFieldType = (
  filter: RecordFilter | ShapeFilter | undefined,
  field: string,
  expectedType: 'boolean' | 'number' | 'text'
): boolean => {
  if (!filter) return false;
  switch (filter.op) {
    case 'and': {
      return filter.filters.some((child) =>
        filterGuaranteesFieldType(child, field, expectedType)
      );
    }
    case 'or': {
      return (
        filter.filters.length > 0 &&
        filter.filters.every((child) =>
          filterGuaranteesFieldType(child, field, expectedType)
        )
      );
    }
    case 'eq':
    case 'gt':
    case 'gte':
    case 'lt':
    case 'lte': {
      return (
        filter.field === field &&
        matchesExpectedValueType(filter.value, expectedType)
      );
    }
    case 'in': {
      return (
        filter.field === field &&
        filter.values.length > 0 &&
        filter.values.every((v) => matchesExpectedValueType(v, expectedType))
      );
    }
    default: {
      return false;
    }
  }
};

export const buildSortTerms = (
  args: Readonly<{
    alias: string;
    generatedColumns: readonly NormalizedGeneratedColumn[];
    orderBy?: readonly QuerySortSpec[];
    table: 'docs' | 'records';
    where?: RecordFilter | ShapeFilter;
  }>
): readonly SortKeyTerm[] => {
  const { alias, generatedColumns, orderBy, table, where } = args;
  const specs = normalizeSortSpecs(table, orderBy);
  const terms: SortKeyTerm[] = [];
  const jsonCol =
    table === 'docs' ? `${alias}.properties_json` : `${alias}.data_json`;
  const jsonPrefix = table === 'docs' ? 'properties.' : 'data.';
  let termIdx = 0;

  const pushTerm = (term: Omit<SortKeyTerm, 'alias'>) => {
    terms.push(Object.freeze({ ...term, alias: `__sk${termIdx}` }));
    termIdx += 1;
  };

  for (const spec of specs) {
    if (table === 'docs') {
      if (spec.field === 'id') {
        pushTerm({
          collation: 'BINARY',
          direction: spec.direction,
          exprSql: `${alias}.doc_id`,
          nullable: false,
          nulls: spec.nulls,
          params: [],
        });
        continue;
      }
      if (spec.field === 'title') {
        pushTerm({
          collation: 'BINARY',
          direction: spec.direction,
          exprSql: `${alias}.title`,
          nullable: false,
          nulls: spec.nulls,
          params: [],
        });
        continue;
      }
      if (spec.field === 'summaryRevision') {
        pushTerm({
          collation: 'NONE',
          direction: spec.direction,
          exprSql: `${alias}.summary_revision`,
          nullable: false,
          nulls: spec.nulls,
          params: [],
        });
        continue;
      }
      if (spec.field === 'collection') {
        pushTerm({
          collation: 'BINARY',
          direction: spec.direction,
          exprSql: `${alias}.collection`,
          nullable: true,
          nulls: spec.nulls,
          params: [],
        });
        continue;
      }
    } else {
      if (spec.field === 'docId') {
        pushTerm({
          collation: 'BINARY',
          direction: spec.direction,
          exprSql: `${alias}.doc_id`,
          nullable: false,
          nulls: spec.nulls,
          params: [],
        });
        continue;
      }
      if (spec.field === 'recordSet') {
        pushTerm({
          collation: 'BINARY',
          direction: spec.direction,
          exprSql: `${alias}.record_set`,
          nullable: false,
          nulls: spec.nulls,
          params: [],
        });
        continue;
      }
      if (spec.field === 'recordId') {
        pushTerm({
          collation: 'BINARY',
          direction: spec.direction,
          exprSql: `${alias}.record_id`,
          nullable: false,
          nulls: spec.nulls,
          params: [],
        });
        continue;
      }
    }

    const matchingGcs = generatedColumns.filter(
      (col) => col.table === table && col.path === spec.field
    );

    const [gc] = matchingGcs;

    if (
      matchingGcs.length === 1 &&
      gc !== undefined &&
      filterGuaranteesFieldType(where, spec.field, gc.type)
    ) {
      pushTerm({
        collation: gc.type === 'text' ? 'BINARY' : 'NONE',
        direction: spec.direction,
        exprSql: `${alias}."${gc.columnName}"`,
        nullable: false,
        nulls: spec.nulls,
        params: [],
      });
      continue;
    }

    const segments = parseJsonFieldPath(spec.field, jsonPrefix);
    const pathLit = quoteSqlStringLiteral(encodeJson1Path(segments));

    pushTerm({
      collation: 'NONE',
      direction: spec.direction,
      exprSql: `CASE json_type(${jsonCol}, ${pathLit}) WHEN 'false' THEN 1 WHEN 'true' THEN 2 WHEN 'integer' THEN 3 WHEN 'real' THEN 3 WHEN 'text' THEN 4 WHEN 'array' THEN 5 WHEN 'object' THEN 6 ELSE NULL END`,
      nullable: true,
      nulls: spec.nulls,
      params: [],
    });
    pushTerm({
      collation: 'NONE',
      direction: spec.direction,
      exprSql: `CASE WHEN json_type(${jsonCol}, ${pathLit}) IN ('integer', 'real') THEN CAST(json_extract(${jsonCol}, ${pathLit}) AS REAL) ELSE NULL END`,
      nullable: true,
      nulls: spec.nulls,
      params: [],
    });
    pushTerm({
      collation: 'BINARY',
      direction: spec.direction,
      exprSql: `CASE WHEN json_type(${jsonCol}, ${pathLit}) IN ('text', 'array', 'object') THEN json_extract(${jsonCol}, ${pathLit}) ELSE NULL END`,
      nullable: true,
      nulls: spec.nulls,
      params: [],
    });
  }

  const tieDir: 'asc' | 'desc' = specs[0]?.direction ?? 'asc';

  if (table === 'docs') {
    pushTerm({
      collation: 'BINARY',
      direction: tieDir,
      exprSql: `${alias}.doc_id`,
      nullable: false,
      nulls: 'last',
      params: [],
    });
  } else {
    pushTerm({
      collation: 'BINARY',
      direction: tieDir,
      exprSql: `${alias}.doc_id`,
      nullable: false,
      nulls: 'last',
      params: [],
    });
    pushTerm({
      collation: 'BINARY',
      direction: tieDir,
      exprSql: `${alias}.record_set`,
      nullable: false,
      nulls: 'last',
      params: [],
    });
    pushTerm({
      collation: 'BINARY',
      direction: tieDir,
      exprSql: `${alias}.record_id`,
      nullable: false,
      nulls: 'last',
      params: [],
    });
  }

  return Object.freeze(terms);
};

const MAX_SEARCH_ORDER_BY_TERMS = 4;

export type SearchSortPlan = Readonly<{
  cteSelectCols: readonly string[];
  normalizedOrderBy: ReadonlyArray<Required<QuerySortSpec>>;
  outerTerms: readonly SortKeyTerm[];
}>;

/**
 * Builds projected CTE sort columns and outer `SortKeyTerm[]` for `searchDocs`.
 * Supports `'score'` (BM25 rank, `asc` = best relevance) plus all doc sort fields,
 * capping at 4 user sort clauses to stay well within Cloudflare D1 parameter limits.
 */
export const buildSearchSortPlan = (
  args: Readonly<{
    alias: string;
    generatedColumns: readonly NormalizedGeneratedColumn[];
    orderBy?: readonly QuerySortSpec[];
    where?: ShapeFilter;
  }>
): SearchSortPlan => {
  const rawOrderBy =
    args.orderBy !== undefined && args.orderBy.length > 0
      ? args.orderBy
      : [{ direction: 'asc' as const, field: 'score', nulls: 'last' as const }];

  if (rawOrderBy.length > MAX_SEARCH_ORDER_BY_TERMS) {
    throw new WorkspaceQueryError(
      'invalid-query',
      `searchDocs supports at most ${MAX_SEARCH_ORDER_BY_TERMS} orderBy terms.`
    );
  }

  const normalizedOrderBy: Array<Required<QuerySortSpec>> = [];
  const cteSelectCols: string[] = [];
  const outerTerms: SortKeyTerm[] = [];
  let termIdx = 0;

  const pushProjectedTerm = (
    cteExpr: string,
    meta: Omit<SortKeyTerm, 'alias' | 'exprSql' | 'params'>
  ) => {
    const colAlias = `__sk${termIdx}`;

    termIdx += 1;
    cteSelectCols.push(`${cteExpr} AS "${colAlias}"`);
    outerTerms.push(
      Object.freeze({
        ...meta,
        alias: colAlias,
        exprSql: `"${colAlias}"`,
        params: [],
      })
    );
  };

  for (const item of rawOrderBy) {
    const direction = item.direction ?? 'asc';
    const nulls = item.nulls ?? 'last';

    if (direction !== 'asc' && direction !== 'desc') {
      throw new WorkspaceQueryError(
        'invalid-query',
        `Invalid orderBy direction "${String(direction)}".`
      );
    }
    if (nulls !== 'first' && nulls !== 'last') {
      throw new WorkspaceQueryError(
        'invalid-query',
        `Invalid orderBy nulls "${String(nulls)}".`
      );
    }

    normalizedOrderBy.push({ direction, field: item.field, nulls });

    if (item.field === 'score') {
      outerTerms.push(
        Object.freeze({
          alias: 'score',
          collation: 'NONE',
          direction,
          exprSql: 'score',
          nullable: false,
          nulls,
          params: [],
        })
      );
      continue;
    }

    if (item.field === 'id') {
      outerTerms.push(
        Object.freeze({
          alias: 'doc_id',
          collation: 'BINARY',
          direction,
          exprSql: 'doc_id',
          nullable: false,
          nulls,
          params: [],
        })
      );
      continue;
    }

    if (item.field === 'title') {
      pushProjectedTerm(`${args.alias}.title`, {
        collation: 'BINARY',
        direction,
        nullable: false,
        nulls,
      });
      continue;
    }

    if (item.field === 'summaryRevision') {
      pushProjectedTerm(`${args.alias}.summary_revision`, {
        collation: 'NONE',
        direction,
        nullable: false,
        nulls,
      });
      continue;
    }

    if (item.field === 'collection') {
      pushProjectedTerm(`${args.alias}.collection`, {
        collation: 'BINARY',
        direction,
        nullable: true,
        nulls,
      });
      continue;
    }

    const segments = parseJsonFieldPath(item.field, 'properties.');
    const matchingGcs = args.generatedColumns.filter(
      (col) => col.table === 'docs' && col.path === item.field
    );
    const [gc] = matchingGcs;

    if (
      matchingGcs.length === 1 &&
      gc !== undefined &&
      filterGuaranteesFieldType(args.where, item.field, gc.type)
    ) {
      pushProjectedTerm(`${args.alias}."${gc.columnName}"`, {
        collation: gc.type === 'text' ? 'BINARY' : 'NONE',
        direction,
        nullable: false,
        nulls,
      });
      continue;
    }

    const pathLit = quoteSqlStringLiteral(encodeJson1Path(segments));
    const jsonCol = `${args.alias}.properties_json`;

    pushProjectedTerm(
      `CASE json_type(${jsonCol}, ${pathLit}) WHEN 'false' THEN 1 WHEN 'true' THEN 2 WHEN 'integer' THEN 3 WHEN 'real' THEN 3 WHEN 'text' THEN 4 WHEN 'array' THEN 5 WHEN 'object' THEN 6 ELSE NULL END`,
      { collation: 'NONE', direction, nullable: true, nulls }
    );
    pushProjectedTerm(
      `CASE WHEN json_type(${jsonCol}, ${pathLit}) IN ('integer', 'real') THEN CAST(json_extract(${jsonCol}, ${pathLit}) AS REAL) ELSE NULL END`,
      { collation: 'NONE', direction, nullable: true, nulls }
    );
    pushProjectedTerm(
      `CASE WHEN json_type(${jsonCol}, ${pathLit}) IN ('text', 'array', 'object') THEN json_extract(${jsonCol}, ${pathLit}) ELSE NULL END`,
      { collation: 'BINARY', direction, nullable: true, nulls }
    );
  }

  const tieDir: 'asc' | 'desc' = normalizedOrderBy[0]?.direction ?? 'asc';

  outerTerms.push(
    Object.freeze({
      alias: 'doc_id',
      collation: 'BINARY',
      direction: tieDir,
      exprSql: 'doc_id',
      nullable: false,
      nulls: 'last',
      params: [],
    })
  );

  return Object.freeze({
    cteSelectCols: Object.freeze(cteSelectCols),
    normalizedOrderBy: Object.freeze(normalizedOrderBy),
    outerTerms: Object.freeze(outerTerms),
  });
};

export const buildOrderBySql = (
  terms: readonly SortKeyTerm[],
  params: SqliteValue[]
): string => {
  const clauses: string[] = [];

  for (const term of terms) {
    const dir = term.direction.toUpperCase();
    const collate = term.collation === 'BINARY' ? ' COLLATE BINARY' : '';
    const nativeNullsFirst = term.direction === 'asc';
    const wantNullsFirst = term.nulls === 'first';

    if (term.nullable && nativeNullsFirst !== wantNullsFirst) {
      params.push(...term.params);
      clauses.push(
        `(${term.exprSql} IS NULL) ${wantNullsFirst ? 'DESC' : 'ASC'}`
      );
    }
    params.push(...term.params);
    clauses.push(`${term.exprSql}${collate} ${dir}`);
  }

  return clauses.join(', ');
};

/** Expands a keyset cursor comparison across mixed ASC/DESC and nullable sort keys. */
export const buildKeysetCursorPredicate = (
  terms: readonly SortKeyTerm[],
  cursorValues: readonly SqliteValue[],
  params: SqliteValue[]
): string => {
  if (cursorValues.length !== terms.length) {
    throw new WorkspaceQueryError(
      'invalid-cursor',
      'Cursor key length does not match query sort specification.'
    );
  }

  const disjuncts: string[] = [];

  for (let i = 0; i < terms.length; i += 1) {
    const eqParts: string[] = [];
    const disjunctParams: SqliteValue[] = [];

    for (let j = 0; j < i; j += 1) {
      const prevTerm = terms[j];
      const prevVal = cursorValues[j];

      if (prevTerm === undefined || prevVal === undefined) continue;
      const collate = prevTerm.collation === 'BINARY' ? ' COLLATE BINARY' : '';

      disjunctParams.push(...prevTerm.params);
      if (prevVal === null) {
        eqParts.push(`(${prevTerm.exprSql} IS NULL)`);
      } else {
        disjunctParams.push(prevVal);
        eqParts.push(`(${prevTerm.exprSql} = ?${collate})`);
      }
    }

    const curTerm = terms[i];
    const curVal = cursorValues[i];

    if (curTerm === undefined || curVal === undefined) continue;
    const collate = curTerm.collation === 'BINARY' ? ' COLLATE BINARY' : '';
    const cmpOp = curTerm.direction === 'asc' ? '>' : '<';
    let stepPredicate: string | null = null;

    if (curVal === null) {
      if (curTerm.nulls === 'first') {
        disjunctParams.push(...curTerm.params);
        stepPredicate = `(${curTerm.exprSql} IS NOT NULL)`;
      } else {
        stepPredicate = null;
      }
    } else if (curTerm.nullable && curTerm.nulls === 'last') {
      disjunctParams.push(...curTerm.params, curVal, ...curTerm.params);
      stepPredicate = `((${curTerm.exprSql} ${cmpOp} ?${collate}) OR (${curTerm.exprSql} IS NULL))`;
    } else {
      disjunctParams.push(...curTerm.params, curVal);
      stepPredicate = `(${curTerm.exprSql} ${cmpOp} ?${collate})`;
    }

    if (stepPredicate !== null) {
      params.push(...disjunctParams);
      disjuncts.push(
        eqParts.length > 0
          ? `(${eqParts.join(' AND ')} AND ${stepPredicate})`
          : stepPredicate
      );
    }
  }

  return disjuncts.length > 0 ? `(${disjuncts.join(' OR ')})` : '(0 = 1)';
};

const toBase64Url = (utf8: string): string => {
  const bytes = new TextEncoder().encode(utf8);
  let binary = '';

  for (const b of bytes) binary += String.fromCharCode(b);

  return btoa(binary)
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/u, '');
};

const fromBase64Url = (encoded: string): string => {
  if (!/^[A-Za-z0-9_-]+$/u.test(encoded)) {
    throw new WorkspaceQueryError(
      'invalid-cursor',
      'Malformed cursor encoding.'
    );
  }
  const padded = encoded
    .replaceAll('-', '+')
    .replaceAll('_', '/')
    .padEnd(encoded.length + ((4 - (encoded.length % 4)) % 4), '=');

  try {
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);

    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }

    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch (error) {
    throw new WorkspaceQueryError(
      'invalid-cursor',
      'Malformed cursor payload.',
      { cause: error }
    );
  }
};

export type CursorPayload = Readonly<{
  fp: string;
  gen?: number;
  v: ReadonlyArray<number | string | null>;
}>;

export const computeQueryFingerprint = (payload: unknown): string =>
  sha256HexSync(JSON.stringify(payload)).slice(0, 16);

export const encodeQueryCursor = (payload: CursorPayload): string =>
  toBase64Url(JSON.stringify(payload));

export const decodeQueryCursor = (
  cursor: string,
  expectedFp: string,
  expectedGen?: number
): readonly SqliteValue[] => {
  let parsed: unknown;

  try {
    parsed = JSON.parse(fromBase64Url(cursor));
  } catch (error) {
    if (error instanceof WorkspaceQueryError) throw error;
    throw new WorkspaceQueryError('invalid-cursor', 'Invalid cursor JSON.', {
      cause: error,
    });
  }

  if (
    typeof parsed !== 'object' ||
    parsed === null ||
    Array.isArray(parsed) ||
    (parsed as { fp?: unknown }).fp !== expectedFp ||
    !Array.isArray((parsed as { v?: unknown }).v)
  ) {
    throw new WorkspaceQueryError(
      'invalid-cursor',
      'Cursor does not match the current query specification.'
    );
  }

  if (
    expectedGen !== undefined &&
    (parsed as { gen?: unknown }).gen !== expectedGen
  ) {
    throw new WorkspaceQueryError(
      'invalid-cursor',
      'Search cursor is stale after index update; re-run from the first page.'
    );
  }

  const values = (parsed as { v: unknown[] }).v;

  for (const item of values) {
    if (
      item !== null &&
      typeof item !== 'string' &&
      !(typeof item === 'number' && Number.isFinite(item))
    ) {
      throw new WorkspaceQueryError(
        'invalid-cursor',
        'Cursor contains unsupported sort key value.'
      );
    }
  }

  return values as readonly SqliteValue[];
};

export const validateAggregateSpec = (spec: RecordAggregateSpec): void => {
  if (!Array.isArray(spec.aggregates) || spec.aggregates.length === 0) {
    throw new WorkspaceQueryError(
      'invalid-query',
      'aggregateRecords requires at least one aggregate metric.'
    );
  }
  const seenAliases = new Set<string>();

  for (const metric of spec.aggregates) {
    if (
      typeof metric.as !== 'string' ||
      !AGGREGATE_ALIAS_PATTERN.test(metric.as)
    ) {
      throw new WorkspaceQueryError(
        'invalid-query',
        `Invalid aggregate alias "${String(metric.as)}".`
      );
    }
    const lower = metric.as.toLowerCase();

    if (seenAliases.has(lower) || lower === 'count' || lower === 'groupkey') {
      throw new WorkspaceQueryError(
        'invalid-query',
        `Duplicate or reserved aggregate alias "${metric.as}".`
      );
    }
    seenAliases.add(lower);

    if (
      metric.fn !== 'count' &&
      metric.fn !== 'countDistinct' &&
      metric.fn !== 'sum' &&
      metric.fn !== 'avg' &&
      metric.fn !== 'min' &&
      metric.fn !== 'max'
    ) {
      throw new WorkspaceQueryError(
        'invalid-query',
        `Unsupported aggregate function "${String(metric.fn)}".`
      );
    }
    if (metric.fn !== 'count' && typeof metric.field !== 'string') {
      throw new WorkspaceQueryError(
        'invalid-query',
        `Aggregate "${metric.fn}" ("${metric.as}") requires a field path.`
      );
    }
    if (metric.field !== undefined) {
      validateRecordFieldPath(metric.field);
    }
  }

  if (spec.groupBy !== undefined) {
    validateRecordFieldPath(spec.groupBy);
  }
};

/** Reconstructs an exact JS `EditorJsonValue | undefined` from SQLite `(json_type, json_extract)`. */
export const reconstructJsonValueFromSqlite = (
  jsonType: SqliteValue,
  rawValue: SqliteValue
): EditorJsonValue | undefined => {
  if (jsonType === null) return undefined;
  switch (jsonType) {
    case 'null': {
      return null;
    }
    case 'true': {
      return true;
    }
    case 'false': {
      return false;
    }
    case 'integer':
    case 'real': {
      return typeof rawValue === 'number' ? rawValue : Number(rawValue);
    }
    case 'text': {
      return typeof rawValue === 'string' ? rawValue : String(rawValue ?? '');
    }
    case 'array':
    case 'object': {
      return typeof rawValue === 'string'
        ? (JSON.parse(rawValue) as EditorJsonValue)
        : null;
    }
    default: {
      return undefined;
    }
  }
};
