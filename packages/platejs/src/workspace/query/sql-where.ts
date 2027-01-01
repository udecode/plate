import { type ShapeFilter, isCompleteFilter } from '../types';
import { JSON_TYPES, validateJsonPath } from './sql-schema';
import type { GeneratedColumnSpec, QuerySortSpec, SqliteValue } from './types';

const ALWAYS = '1 = 1';
const NEVER = '0 = 1';
const NUMBERS = new Set(['updatedAt', 'version']);
const SQL_OPS = { eq: '=', gt: '>', gte: '>=', lt: '<', lte: '<=' } as const;
type SqlOp = (typeof SQL_OPS)[keyof typeof SQL_OPS];

/** A column has a type. A JSON path has the arguments that `json_type` takes. */
type SqlField = Readonly<{
  expr: string;
  json?: string;
  type?: GeneratedColumnSpec['type'];
}>;

/** What filters and sorts can name in one of the two tables. */
export interface SqlScope {
  readonly columns: ReadonlyMap<string, SqlField>;
  readonly json: string;
  /** Fields with a list, which a JSON column of their own keeps. */
  readonly lists: ReadonlyMap<string, string>;
  readonly name: string;
  readonly root: 'data.' | 'properties.';
  /** The end of every sort, so that pages never overlap. */
  readonly tieBreak: string;
}

type GeneratedColumns = readonly GeneratedColumnSpec[] | undefined;

const columnsOf = (
  generated: GeneratedColumns,
  table: GeneratedColumnSpec['table'],
  columns: Readonly<Record<string, string>>
): SqlScope['columns'] =>
  new Map([
    ...(generated ?? [])
      .filter((spec) => spec.table === table)
      .map(({ name, path, type }): [string, SqlField] => [
        path,
        { expr: `${table[0]}.gc_${name}`, type },
      ]),
    ...Object.entries(columns).map(([field, expr]): [string, SqlField] => [
      field,
      { expr, type: NUMBERS.has(field) ? 'number' : 'text' },
    ]),
  ]);

export const docScope = (generated: GeneratedColumns): SqlScope => ({
  columns: columnsOf(generated, 'docs', {
    aliases: 'd.aliases_text',
    docId: 'd.doc_id',
    id: 'd.doc_id',
    tags: 'd.tags_text',
    title: 'd.title',
    updatedAt: 'd.updated_at',
    version: 'd.version',
  }),
  json: 'd.properties_json',
  lists: new Map([
    ['aliases', 'd.aliases_json'],
    ['tags', 'd.tags_json'],
  ]),
  name: 'query',
  root: 'properties.',
  tieBreak: 'd.doc_id ASC',
});

export const recordScope = (generated: GeneratedColumns): SqlScope => ({
  columns: columnsOf(generated, 'records', {
    docId: 'r.doc_id',
    id: 'r.record_id',
    recordId: 'r.record_id',
    recordSet: 'r.record_set',
  }),
  json: 'r.data_json',
  lists: new Map(),
  name: 'record query',
  root: 'data.',
  tieBreak: 'r.doc_id ASC, r.record_set ASC, r.record_id ASC',
});

const jsonArguments = (scope: SqlScope, field: string) =>
  `${scope.json}, '${validateJsonPath(field, scope.root)}'`;

function resolveField(scope: SqlScope, field: string): SqlField {
  const known = scope.columns.get(field);
  if (known) return known;
  if (!field.startsWith(scope.root)) {
    throw new TypeError(`Unsupported ${scope.name} field "${field}"`);
  }
  const json = jsonArguments(scope, field);
  return { expr: `json_extract(${json})`, json };
}

/** The type of column that a value fits in. SQL can only tell whether booleans are the same, not which one is more. */
function columnTypeOf(
  value: unknown,
  op: SqlOp
): GeneratedColumnSpec['type'] | null {
  if (typeof value === 'string') return 'text';
  if (typeof value === 'boolean' && op === '=') return 'boolean';
  return Number.isFinite(value) ? 'number' : null;
}

/** Compares a JSON value with one of the same type. Null for a value that has no such type in SQL. */
function compareJson(
  jsonType: string,
  expr: string,
  op: SqlOp,
  value: unknown,
  params: SqliteValue[]
): string | null {
  const type = columnTypeOf(value, op);
  if (type === null) return null;
  if (type === 'boolean') return `${jsonType} = '${String(value)}'`;
  params.push(value as number | string);
  return `${jsonType} ${JSON_TYPES[type]} AND ${expr} ${op} ?`;
}

function compareField(
  { expr, json, type }: SqlField,
  op: SqlOp,
  value: unknown,
  params: SqliteValue[]
): string {
  if (value === null) {
    return op === '=' ? `(${expr} IS NULL)` : NEVER;
  }
  if (json !== undefined) {
    const sql = compareJson(`json_type(${json})`, expr, op, value, params);
    return sql === null ? NEVER : `(${sql})`;
  }
  if (type !== columnTypeOf(value, op)) return NEVER;
  params.push(type === 'boolean' ? Number(value) : (value as number | string));
  return `(${expr} ${op} ?)`;
}

function likeText(expr: string, text: string, params: SqliteValue[]): string {
  params.push(`%${text.replaceAll(/[\\%_]/g, String.raw`\$&`)}%`);
  return `${expr} LIKE ? ESCAPE '\\'`;
}

function compileContains(
  scope: SqlScope,
  field: string,
  value: unknown,
  params: SqliteValue[]
): string {
  if (value === null) return NEVER;
  const list = scope.lists.get(field);
  const isJson = field.startsWith(scope.root);
  if (!list && !isJson) {
    if (typeof value !== 'string') return NEVER;
    const { expr, type } = resolveField(scope, field);
    return type === 'text' ? `(${likeText(expr, value, params)})` : NEVER;
  }
  const json = list ?? jsonArguments(scope, field);
  const item = compareJson('type', 'value', '=', value, params);
  if (item === null) return NEVER;
  const hasItem = `EXISTS (SELECT 1 FROM json_each(${json}) WHERE ${item})`;
  if (list) return hasItem;
  const inList = `json_type(${json}) = 'array' AND ${hasItem}`;
  if (typeof value !== 'string') return `(${inList})`;
  const inText = likeText(`json_extract(${json})`, value, params);
  return `((${inList}) OR (json_type(${json}) = 'text' AND ${inText}))`;
}

function compileFilter(
  scope: SqlScope,
  filter: ShapeFilter,
  params: SqliteValue[]
): string {
  const compile = (child: ShapeFilter) => compileFilter(scope, child, params);
  const compare = (field: string, op: SqlOp, value: unknown) =>
    compareField(resolveField(scope, field), op, value, params);
  // SQL has a third answer for a field without a value. Here it counts as false before it is turned around.
  const not = (sql: string) => `(NOT COALESCE((${sql}), 0))`;
  switch (filter.op) {
    case 'and':
    case 'or': {
      const glue = filter.op === 'and' ? ' AND ' : ' OR ';
      return `(${filter.filters.map(compile).join(glue)})`;
    }
    case 'not': {
      return not(compile(filter.filter));
    }
    case 'exists': {
      const isWanted = filter.value !== false;
      const list = scope.lists.get(filter.field);
      if (list) return `(json_array_length(${list}) ${isWanted ? '>' : '='} 0)`;
      const { expr } = resolveField(scope, filter.field);
      return `(${expr} IS ${isWanted ? 'NOT NULL' : 'NULL'})`;
    }
    case 'neq': {
      return not(compare(filter.field, '=', filter.value));
    }
    case 'in': {
      const { field, values } = filter;
      if (values.length === 0) return NEVER;
      const any = values.map((value) => compare(field, '=', value));
      return `(${any.join(' OR ')})`;
    }
    case 'contains': {
      return compileContains(scope, filter.field, filter.value, params);
    }
    default: {
      return compare(filter.field, SQL_OPS[filter.op], filter.value);
    }
  }
}

/** Compiles a filter to SQL. Values only get in through `params`, and names only through the columns or a checked path. */
export function compileWhere(
  scope: SqlScope,
  filter: ShapeFilter | undefined,
  params: SqliteValue[]
): string {
  if (filter === undefined) return ALWAYS;
  return isCompleteFilter(filter)
    ? compileFilter(scope, filter, params)
    : NEVER;
}

export function compileOrderBy(
  scope: SqlScope,
  orderBy: readonly QuerySortSpec[] | undefined,
  fallback: string,
  allowScore = false
): string {
  if (!orderBy?.length) return fallback;
  const parts = orderBy.slice(0, 4).map(({ direction, field, nulls }) => {
    if (field === 'score' && !allowScore) {
      throw new TypeError(
        'orderBy field "score" is only supported in searchDocs'
      );
    }
    const expr = field === 'score' ? field : resolveField(scope, field).expr;
    const order = direction === 'desc' ? 'DESC' : 'ASC';
    if (nulls === 'first') return `${expr} ${order} NULLS FIRST`;
    return `${expr} ${order}${nulls === 'last' ? ' NULLS LAST' : ''}`;
  });
  return [...parts, scope.tieBreak].join(', ');
}
