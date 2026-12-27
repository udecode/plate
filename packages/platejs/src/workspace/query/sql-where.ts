import type { ShapeFilter } from '../types';
import { type CompiledColInfo, validateJsonPath } from './sql-schema';
import type { QuerySortSpec, RecordFilter, SqliteValue } from './types';

const MAX_FILTER_DEPTH = 32;
const COMPARE_SQL_OPS = { gt: '>', gte: '>=', lt: '<', lte: '<=' } as const;

const DOCS_BUILTIN_COLS: Readonly<
  Record<string, readonly [string, 'number' | 'text']>
> = {
  aliases: ['aliases_text', 'text'],
  docId: ['doc_id', 'text'],
  id: ['doc_id', 'text'],
  tags: ['tags_text', 'text'],
  title: ['title', 'text'],
  updatedAt: ['updated_at', 'number'],
  version: ['version', 'number'],
};

const RECORDS_BUILTIN_COLS: Readonly<
  Record<string, readonly [string, 'number' | 'text']>
> = {
  docId: ['doc_id', 'text'],
  id: ['record_id', 'text'],
  recordId: ['record_id', 'text'],
  recordSet: ['record_set', 'text'],
};

interface ResolvedField {
  readonly expr: string;
  readonly jsonCol?: string;
  readonly jsonPath?: string;
  readonly kind: 'builtin' | 'gencol' | 'json';
  readonly type?: 'boolean' | 'number' | 'text';
}

function escapeSqlLike(raw: string): string {
  return raw
    .replaceAll('\\', '\\\\')
    .replaceAll('%', '\\%')
    .replaceAll('_', '\\_');
}

function resolveFieldSqlExpr(
  field: string,
  tableAlias: string,
  genColByPath: ReadonlyMap<string, CompiledColInfo>,
  mode: 'docs' | 'records' = 'docs'
): ResolvedField {
  const builtins =
    mode === 'records' ? RECORDS_BUILTIN_COLS : DOCS_BUILTIN_COLS;
  if (Object.hasOwn(builtins, field)) {
    const [column, type] = builtins[field];
    return { expr: `${tableAlias}.${column}`, kind: 'builtin', type };
  }
  const gc = genColByPath.get(field);
  if (gc) {
    return {
      expr: `${tableAlias}.${gc.colName}`,
      kind: 'gencol',
      type: gc.type,
    };
  }
  const prefix = mode === 'records' ? 'data.' : 'properties.';
  if (!field.startsWith(prefix)) {
    throw new TypeError(
      `Unsupported ${mode === 'records' ? 'record query' : 'query'} field "${field}"`
    );
  }
  const jsonPath = validateJsonPath(field, prefix);
  const jsonCol = mode === 'records' ? 'data_json' : 'properties_json';
  return {
    expr: `json_extract(${tableAlias}.${jsonCol}, '${jsonPath}')`,
    jsonCol,
    jsonPath,
    kind: 'json',
  };
}

function compileScalarComparison(
  resolved: ResolvedField,
  sqlOp: '<' | '<=' | '=' | '>' | '>=',
  value: unknown,
  tableAlias: string,
  params: SqliteValue[]
): string {
  const isNum = typeof value === 'number';
  const isStr = typeof value === 'string';
  if ((!isNum && !isStr) || (isNum && !Number.isFinite(value))) return '0 = 1';
  if (resolved.kind === 'json') {
    const jsonCol = resolved.jsonCol ?? 'properties_json';
    const typePred = isNum ? "IN ('integer', 'real')" : "= 'text'";
    params.push(value);
    return `(json_type(${tableAlias}.${jsonCol}, '${resolved.jsonPath}') ${typePred} AND ${resolved.expr} ${sqlOp} ?)`;
  }
  if (resolved.type !== (isNum ? 'number' : 'text')) return '0 = 1';
  params.push(value);
  return `(${resolved.expr} ${sqlOp} ?)`;
}

function compileScalarEq(
  resolved: ResolvedField,
  value: unknown,
  tableAlias: string,
  params: SqliteValue[]
): string {
  if (value === null || value === undefined) {
    return `(${resolved.expr} IS NULL)`;
  }
  if (typeof value === 'boolean') {
    const jsonCol = resolved.jsonCol ?? 'properties_json';
    if (resolved.kind === 'json') {
      return `(json_type(${tableAlias}.${jsonCol}, '${resolved.jsonPath}') = '${value ? 'true' : 'false'}')`;
    }
    if (resolved.type !== 'boolean') return '0 = 1';
    params.push(value ? 1 : 0);
    return `(${resolved.expr} = ?)`;
  }
  return compileScalarComparison(resolved, '=', value, tableAlias, params);
}

function compileJsonEachElementMatch(
  value: unknown,
  params: SqliteValue[]
): string | null {
  if (typeof value === 'string') {
    params.push(value);
    return `type = 'text' AND value = ?`;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null;
    params.push(value);
    return `type IN ('integer', 'real') AND value = ?`;
  }
  if (typeof value === 'boolean') return `type = '${value ? 'true' : 'false'}'`;
  return null;
}

export function compileWhereFilter(
  filter: RecordFilter | ShapeFilter | undefined,
  tableAlias: string,
  genColByPath: ReadonlyMap<string, CompiledColInfo>,
  params: SqliteValue[],
  depth = 0,
  mode: 'docs' | 'records' = 'docs'
): string {
  if (!filter) return '1 = 1';
  if (depth > MAX_FILTER_DEPTH) {
    throw new RangeError(
      `Query filter exceeds max depth (${MAX_FILTER_DEPTH})`
    );
  }
  const resolve = (field: string) =>
    resolveFieldSqlExpr(field, tableAlias, genColByPath, mode);
  const recurse = (child: RecordFilter | ShapeFilter) =>
    compileWhereFilter(
      child,
      tableAlias,
      genColByPath,
      params,
      depth + 1,
      mode
    );
  const isDocListField = (field: string) =>
    mode === 'docs' && (field === 'tags' || field === 'aliases');

  switch (filter.op) {
    case 'and':
    case 'or': {
      const all = filter.op === 'and';
      if (!Array.isArray(filter.filters) || filter.filters.length === 0) {
        return all ? '1 = 1' : '0 = 1';
      }
      return `(${filter.filters.map(recurse).join(all ? ' AND ' : ' OR ')})`;
    }
    case 'not': {
      return `(NOT COALESCE((${recurse(filter.filter)}), 0))`;
    }
    case 'exists': {
      if (isDocListField(filter.field)) {
        const col = `${tableAlias}.${filter.field}_json`;
        return `(json_array_length(${col}) ${filter.value === false ? '= 0' : '> 0'})`;
      }
      const { expr } = resolve(filter.field);
      return `(${expr} IS ${filter.value === false ? 'NULL' : 'NOT NULL'})`;
    }
    case 'eq':
    case 'neq': {
      const eqSql = compileScalarEq(
        resolve(filter.field),
        filter.value,
        tableAlias,
        params
      );
      return filter.op === 'eq' ? eqSql : `(NOT COALESCE((${eqSql}), 0))`;
    }
    case 'gt':
    case 'gte':
    case 'lt':
    case 'lte': {
      return compileScalarComparison(
        resolve(filter.field),
        COMPARE_SQL_OPS[filter.op],
        filter.value,
        tableAlias,
        params
      );
    }
    case 'in': {
      if (!Array.isArray(filter.values) || filter.values.length === 0) {
        return '0 = 1';
      }
      const resolved = resolve(filter.field);
      const clauses = filter.values.map((v) =>
        compileScalarEq(resolved, v, tableAlias, params)
      );
      return `(${clauses.join(' OR ')})`;
    }
    case 'contains': {
      if (filter.value === null || filter.value === undefined) return '0 = 1';
      if (isDocListField(filter.field)) {
        const elemClause = compileJsonEachElementMatch(filter.value, params);
        return elemClause
          ? `(EXISTS (SELECT 1 FROM json_each(${tableAlias}.${filter.field}_json) WHERE ${elemClause}))`
          : '0 = 1';
      }
      const jsonPrefix = mode === 'records' ? 'data.' : 'properties.';
      const jsonColName = mode === 'records' ? 'data_json' : 'properties_json';
      if (filter.field.startsWith(jsonPrefix)) {
        const jsonPath = validateJsonPath(filter.field, jsonPrefix);
        const colExpr = `${tableAlias}.${jsonColName}, '${jsonPath}'`;
        const branches: string[] = [];
        const elemClause = compileJsonEachElementMatch(filter.value, params);
        if (elemClause) {
          branches.push(
            `(json_type(${colExpr}) = 'array' AND EXISTS (SELECT 1 FROM json_each(${colExpr}) WHERE ${elemClause}))`
          );
        }
        if (typeof filter.value === 'string') {
          params.push(`%${escapeSqlLike(filter.value)}%`);
          branches.push(
            `(json_type(${colExpr}) = 'text' AND json_extract(${colExpr}) LIKE ? ESCAPE '\\')`
          );
        }
        return branches.length > 0 ? `(${branches.join(' OR ')})` : '0 = 1';
      }
      if (typeof filter.value !== 'string') return '0 = 1';
      const resolved = resolve(filter.field);
      if (resolved.type !== 'text') return '0 = 1';
      params.push(`%${escapeSqlLike(filter.value)}%`);
      return `(${resolved.expr} LIKE ? ESCAPE '\\')`;
    }
    default: {
      return '0 = 1';
    }
  }
}

export function buildOrderBySql(
  orderBy: readonly QuerySortSpec[] | undefined,
  tableAlias: string,
  genColByPath: ReadonlyMap<string, CompiledColInfo>,
  defaultSql: string,
  allowScore: boolean,
  mode: 'docs' | 'records' = 'docs'
): string {
  if (!orderBy || orderBy.length === 0) return defaultSql;
  const parts: string[] = [];
  let hasDocId = false;
  for (const sort of orderBy.slice(0, 4)) {
    const dir = sort.direction === 'desc' ? 'DESC' : 'ASC';
    if (sort.field === 'score') {
      if (!allowScore) {
        throw new TypeError(
          'orderBy field "score" is only supported in searchDocs'
        );
      }
      parts.push(`score ${dir}`);
      continue;
    }
    if (sort.field === 'id' || sort.field === 'docId') hasDocId = true;
    const { expr } = resolveFieldSqlExpr(
      sort.field,
      tableAlias,
      genColByPath,
      mode
    );
    const nulls =
      sort.nulls === 'first'
        ? ' NULLS FIRST'
        : sort.nulls === 'last'
          ? ' NULLS LAST'
          : '';
    parts.push(`${expr} ${dir}${nulls}`);
  }
  if (parts.length === 0) return defaultSql;
  if (mode === 'records') {
    parts.push(
      `${tableAlias}.doc_id ASC, ${tableAlias}.record_set ASC, ${tableAlias}.record_id ASC`
    );
  } else if (!hasDocId) {
    parts.push(`${tableAlias}.doc_id ASC`);
  }
  return parts.join(', ');
}
