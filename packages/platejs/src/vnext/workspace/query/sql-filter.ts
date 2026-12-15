import { isSafeObjectKey } from '../../core';
import type { ShapeFilter } from '../types';
import type { GeneratedColumnSpec, QuerySortSpec, SqliteValue } from './types';

const GENERATED_COL_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,48}$/;
const JSON_PATH_SEG_RE = /^[A-Za-z0-9_-]+$/;

export interface CompiledColInfo {
  readonly colName: string;
  readonly type: 'boolean' | 'number' | 'text';
}

export function validateJsonPath(
  path: string,
  rootPrefix: 'data.' | 'properties.'
): string {
  if (!path.startsWith(rootPrefix)) {
    throw new TypeError(
      `Generated column path "${path}" must start with "${rootPrefix}"`
    );
  }
  const rest = path.slice(rootPrefix.length);
  const segs = rest.split('.');
  if (segs.length === 0 || segs.length > 12) {
    throw new TypeError(`Invalid JSON path "${path}"`);
  }
  for (const seg of segs) {
    if (!JSON_PATH_SEG_RE.test(seg) || !isSafeObjectKey(seg)) {
      throw new TypeError(`Unsafe JSON path segment "${seg}" in "${path}"`);
    }
  }
  return `$.${segs.join('.')}`;
}

export function buildGeneratedColumnSql(spec: GeneratedColumnSpec): {
  readonly colName: string;
  readonly ddl: string;
  readonly jsonPath: string;
} {
  if (!GENERATED_COL_NAME_RE.test(spec.name)) {
    throw new TypeError(`Invalid generated column name "${spec.name}"`);
  }
  const rootPrefix = spec.table === 'docs' ? 'properties.' : 'data.';
  const jsonCol = spec.table === 'docs' ? 'properties_json' : 'data_json';
  const jsonPath = validateJsonPath(spec.path, rootPrefix);
  const colName = `gc_${spec.name}`;
  const mode = spec.storage === 'stored' ? 'STORED' : 'VIRTUAL';

  let expr: string;
  let colType: string;
  switch (spec.type) {
    case 'text': {
      colType = 'TEXT';
      expr = `CASE WHEN json_type(${jsonCol}, '${jsonPath}') = 'text' THEN json_extract(${jsonCol}, '${jsonPath}') ELSE NULL END`;
      break;
    }
    case 'number': {
      colType = 'REAL';
      expr = `CASE WHEN json_type(${jsonCol}, '${jsonPath}') IN ('integer', 'real') THEN json_extract(${jsonCol}, '${jsonPath}') ELSE NULL END`;
      break;
    }
    case 'boolean': {
      colType = 'INTEGER';
      expr = `CASE WHEN json_type(${jsonCol}, '${jsonPath}') IN ('true', 'false') THEN CASE WHEN json_extract(${jsonCol}, '${jsonPath}') THEN 1 ELSE 0 END ELSE NULL END`;
      break;
    }
    default: {
      throw new TypeError(
        `Unsupported generated column type "${String(spec.type)}"`
      );
    }
  }
  return {
    colName,
    ddl: `${colName} ${colType} GENERATED ALWAYS AS (${expr}) ${mode}`,
    jsonPath,
  };
}

function normalizeSqlBindValue(
  value: unknown,
  colType?: 'boolean' | 'number' | 'text'
): SqliteValue {
  if (value === null || value === undefined) return null;
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string') {
    if (colType === 'boolean') {
      return value === 'true' ? 1 : value === 'false' ? 0 : value;
    }
    return value;
  }
  return JSON.stringify(value);
}

function resolveFieldSqlExpr(
  field: string,
  tableAlias: string,
  genColByPath: ReadonlyMap<string, CompiledColInfo>
): { readonly expr: string; readonly type?: 'boolean' | 'number' | 'text' } {
  if (field === 'id' || field === 'docId') {
    return { expr: `${tableAlias}.doc_id`, type: 'text' };
  }
  if (field === 'title') {
    return { expr: `${tableAlias}.title`, type: 'text' };
  }
  if (field === 'tags') {
    return { expr: `${tableAlias}.tags_text`, type: 'text' };
  }
  if (field === 'aliases') {
    return { expr: `${tableAlias}.aliases_text`, type: 'text' };
  }
  if (field === 'updatedAt') {
    return { expr: `${tableAlias}.updated_at`, type: 'number' };
  }
  if (field === 'version') {
    return { expr: `${tableAlias}.version`, type: 'number' };
  }
  const gc = genColByPath.get(field);
  if (gc) {
    return { expr: `${tableAlias}.${gc.colName}`, type: gc.type };
  }
  if (field.startsWith('properties.')) {
    const jsonPath = validateJsonPath(field, 'properties.');
    return {
      expr: `json_extract(${tableAlias}.properties_json, '${jsonPath}')`,
    };
  }
  throw new TypeError(`Unsupported query field "${field}"`);
}

const MAX_FILTER_DEPTH = 64;

export function compileWhereFilter(
  filter: ShapeFilter | undefined,
  tableAlias: string,
  genColByPath: ReadonlyMap<string, CompiledColInfo>,
  params: SqliteValue[],
  depth = 0
): string {
  if (!filter) return '1 = 1';
  if (depth > MAX_FILTER_DEPTH) {
    throw new RangeError(
      `ShapeFilter exceeds maximum nesting depth (${MAX_FILTER_DEPTH})`
    );
  }
  switch (filter.op) {
    case 'and': {
      if (filter.filters.length === 0) return '1 = 1';
      return `(${filter.filters
        .map((f) =>
          compileWhereFilter(f, tableAlias, genColByPath, params, depth + 1)
        )
        .join(' AND ')})`;
    }
    case 'or': {
      if (filter.filters.length === 0) return '0 = 1';
      return `(${filter.filters
        .map((f) =>
          compileWhereFilter(f, tableAlias, genColByPath, params, depth + 1)
        )
        .join(' OR ')})`;
    }
    case 'not': {
      // Collapse SQL 3-valued UNKNOWN (NULL) to 0 before negating so missing fields satisfy NOT (eq ...).
      return `(NOT COALESCE((${compileWhereFilter(filter.filter, tableAlias, genColByPath, params, depth + 1)}), 0))`;
    }
    case 'exists': {
      if (filter.field === 'tags' || filter.field === 'aliases') {
        const jsonCol =
          filter.field === 'tags'
            ? `${tableAlias}.tags_json`
            : `${tableAlias}.aliases_json`;
        return filter.value === false
          ? `(json_array_length(${jsonCol}) = 0)`
          : `(json_array_length(${jsonCol}) > 0)`;
      }
      const { expr } = resolveFieldSqlExpr(
        filter.field,
        tableAlias,
        genColByPath
      );
      return filter.value === false
        ? `(${expr} IS NULL)`
        : `(${expr} IS NOT NULL)`;
    }
    case 'eq': {
      const { expr, type } = resolveFieldSqlExpr(
        filter.field,
        tableAlias,
        genColByPath
      );
      if (filter.value === null || filter.value === undefined) {
        return `(${expr} IS NULL)`;
      }
      params.push(normalizeSqlBindValue(filter.value, type));
      return `(${expr} = ?)`;
    }
    case 'neq': {
      const { expr, type } = resolveFieldSqlExpr(
        filter.field,
        tableAlias,
        genColByPath
      );
      if (filter.value === null || filter.value === undefined) {
        return `(${expr} IS NOT NULL)`;
      }
      params.push(normalizeSqlBindValue(filter.value, type));
      return `(${expr} IS NOT ?)`;
    }
    case 'gt':
    case 'gte':
    case 'lt':
    case 'lte': {
      const sqlOp =
        filter.op === 'gt'
          ? '>'
          : filter.op === 'gte'
            ? '>='
            : filter.op === 'lt'
              ? '<'
              : '<=';
      const { expr, type } = resolveFieldSqlExpr(
        filter.field,
        tableAlias,
        genColByPath
      );
      if (typeof filter.value === 'number') {
        if (!Number.isFinite(filter.value)) return '0 = 1';
        params.push(filter.value);
        return `(typeof(${expr}) IN ('integer', 'real') AND ${expr} ${sqlOp} ?)`;
      }
      if (typeof filter.value === 'string') {
        params.push(filter.value);
        return `(typeof(${expr}) = 'text' AND ${expr} ${sqlOp} ?)`;
      }
      params.push(normalizeSqlBindValue(filter.value, type));
      return `(${expr} ${sqlOp} ?)`;
    }
    case 'in': {
      if (filter.values.length === 0) return '0 = 1';
      const { expr, type } = resolveFieldSqlExpr(
        filter.field,
        tableAlias,
        genColByPath
      );
      const placeholders = filter.values.map((v) => {
        params.push(normalizeSqlBindValue(v, type));
        return '?';
      });
      return `(${expr} IN (${placeholders.join(', ')}))`;
    }
    case 'contains': {
      if (filter.field === 'tags' || filter.field === 'aliases') {
        const jsonCol =
          filter.field === 'tags'
            ? `${tableAlias}.tags_json`
            : `${tableAlias}.aliases_json`;
        params.push(normalizeSqlBindValue(filter.value));
        return `(EXISTS (SELECT 1 FROM json_each(${jsonCol}) WHERE value = ?))`;
      }
      if (filter.field.startsWith('properties.')) {
        const jsonPath = validateJsonPath(filter.field, 'properties.');
        const val = normalizeSqlBindValue(filter.value);
        if (typeof filter.value === 'string') {
          params.push(val);
          params.push(filter.value);
          return `((json_type(${tableAlias}.properties_json, '${jsonPath}') = 'array' AND EXISTS (SELECT 1 FROM json_each(${tableAlias}.properties_json, '${jsonPath}') WHERE value = ?)) OR (json_type(${tableAlias}.properties_json, '${jsonPath}') = 'text' AND instr(json_extract(${tableAlias}.properties_json, '${jsonPath}'), ?) > 0))`;
        }
        params.push(val);
        return `(json_type(${tableAlias}.properties_json, '${jsonPath}') = 'array' AND EXISTS (SELECT 1 FROM json_each(${tableAlias}.properties_json, '${jsonPath}') WHERE value = ?))`;
      }
      if (typeof filter.value !== 'string') {
        return '0 = 1';
      }
      const { expr } = resolveFieldSqlExpr(
        filter.field,
        tableAlias,
        genColByPath
      );
      params.push(filter.value);
      return `(instr(${expr}, ?) > 0)`;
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
  allowScore: boolean
): string {
  if (!orderBy || orderBy.length === 0) return defaultSql;
  const parts: string[] = [];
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
    const { expr } = resolveFieldSqlExpr(sort.field, tableAlias, genColByPath);
    const nulls =
      sort.nulls === 'first'
        ? ' NULLS FIRST'
        : sort.nulls === 'last'
          ? ' NULLS LAST'
          : '';
    parts.push(`${expr} ${dir}${nulls}`);
  }
  return parts.length > 0 ? parts.join(', ') : defaultSql;
}
