import { sha256HexSync } from '../../core/sha256';
import {
  fromBase64Url as decodeBase64UrlBytes,
  toBase64Url as encodeBase64UrlBytes,
} from '../../sync/wire/did-key';
import type { ShapeFilter } from '../types';
import { WorkspaceQueryError } from './errors';
import {
  encodeJson1Path,
  type NormalizedGeneratedColumn,
  parseJsonFieldPath,
  quoteSqlStringLiteral,
} from './schema';
import type { QuerySortSpec, RecordFilter, SqliteValue } from './types';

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

type RawSortTerm = Omit<SortKeyTerm, 'alias' | 'params'>;

const validateSortSpecItem = (item: QuerySortSpec): Required<QuerySortSpec> => {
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

  return { direction, field: item.field, nulls };
};

const compileFieldSortTerms = (
  args: Readonly<{
    alias: string;
    generatedColumns: readonly NormalizedGeneratedColumn[];
    spec: Required<QuerySortSpec>;
    table: 'docs' | 'records';
    where?: RecordFilter | ShapeFilter;
  }>
): readonly RawSortTerm[] => {
  const { alias, generatedColumns, spec, table, where } = args;
  const { direction, field, nulls } = spec;

  if (table === 'docs') {
    if (field === 'id') {
      return [
        {
          collation: 'BINARY',
          direction,
          exprSql: `${alias}.doc_id`,
          nullable: false,
          nulls,
        },
      ];
    }
    if (field === 'title') {
      return [
        {
          collation: 'BINARY',
          direction,
          exprSql: `${alias}.title`,
          nullable: false,
          nulls,
        },
      ];
    }
    if (field === 'summaryRevision') {
      return [
        {
          collation: 'NONE',
          direction,
          exprSql: `${alias}.summary_revision`,
          nullable: false,
          nulls,
        },
      ];
    }
    if (field === 'collection') {
      return [
        {
          collation: 'BINARY',
          direction,
          exprSql: `${alias}.collection`,
          nullable: true,
          nulls,
        },
      ];
    }
  } else {
    if (field === 'docId') {
      return [
        {
          collation: 'BINARY',
          direction,
          exprSql: `${alias}.doc_id`,
          nullable: false,
          nulls,
        },
      ];
    }
    if (field === 'recordSet') {
      return [
        {
          collation: 'BINARY',
          direction,
          exprSql: `${alias}.record_set`,
          nullable: false,
          nulls,
        },
      ];
    }
    if (field === 'recordId') {
      return [
        {
          collation: 'BINARY',
          direction,
          exprSql: `${alias}.record_id`,
          nullable: false,
          nulls,
        },
      ];
    }
  }

  const jsonPrefix = table === 'docs' ? 'properties.' : 'data.';
  const jsonCol =
    table === 'docs' ? `${alias}.properties_json` : `${alias}.data_json`;
  const segments = parseJsonFieldPath(field, jsonPrefix);
  const matchingGcs = generatedColumns.filter(
    (col) => col.table === table && col.path === field
  );
  const [gc] = matchingGcs;

  if (
    matchingGcs.length === 1 &&
    gc !== undefined &&
    filterGuaranteesFieldType(where, field, gc.type)
  ) {
    return [
      {
        collation: gc.type === 'text' ? 'BINARY' : 'NONE',
        direction,
        exprSql: `${alias}."${gc.columnName}"`,
        nullable: false,
        nulls,
      },
    ];
  }

  const pathLit = quoteSqlStringLiteral(encodeJson1Path(segments));

  return [
    {
      collation: 'NONE',
      direction,
      exprSql: `CASE json_type(${jsonCol}, ${pathLit}) WHEN 'false' THEN 1 WHEN 'true' THEN 2 WHEN 'integer' THEN 3 WHEN 'real' THEN 3 WHEN 'text' THEN 4 WHEN 'array' THEN 5 WHEN 'object' THEN 6 ELSE NULL END`,
      nullable: true,
      nulls,
    },
    {
      collation: 'NONE',
      direction,
      exprSql: `CASE WHEN json_type(${jsonCol}, ${pathLit}) IN ('integer', 'real') THEN CAST(json_extract(${jsonCol}, ${pathLit}) AS REAL) ELSE NULL END`,
      nullable: true,
      nulls,
    },
    {
      collation: 'BINARY',
      direction,
      exprSql: `CASE WHEN json_type(${jsonCol}, ${pathLit}) IN ('text', 'array', 'object') THEN json_extract(${jsonCol}, ${pathLit}) ELSE NULL END`,
      nullable: true,
      nulls,
    },
  ];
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
  let termIdx = 0;

  const pushTerm = (term: RawSortTerm) => {
    terms.push(Object.freeze({ ...term, alias: `__sk${termIdx}`, params: [] }));
    termIdx += 1;
  };

  for (const spec of specs) {
    for (const term of compileFieldSortTerms({
      alias,
      generatedColumns,
      spec,
      table,
      where,
    })) {
      pushTerm(term);
    }
  }

  const tieDir: 'asc' | 'desc' = specs[0]?.direction ?? 'asc';
  const tieFields =
    table === 'docs'
      ? [`${alias}.doc_id`]
      : [`${alias}.doc_id`, `${alias}.record_set`, `${alias}.record_id`];

  for (const exprSql of tieFields) {
    pushTerm({
      collation: 'BINARY',
      direction: tieDir,
      exprSql,
      nullable: false,
      nulls: 'last',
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

  for (const item of rawOrderBy) {
    const spec = validateSortSpecItem(item);

    normalizedOrderBy.push(spec);

    if (spec.field === 'score') {
      outerTerms.push(
        Object.freeze({
          alias: 'score',
          collation: 'NONE',
          direction: spec.direction,
          exprSql: 'score',
          nullable: false,
          nulls: spec.nulls,
          params: [],
        })
      );
      continue;
    }

    if (spec.field === 'id') {
      outerTerms.push(
        Object.freeze({
          alias: 'doc_id',
          collation: 'BINARY',
          direction: spec.direction,
          exprSql: 'doc_id',
          nullable: false,
          nulls: spec.nulls,
          params: [],
        })
      );
      continue;
    }

    for (const term of compileFieldSortTerms({
      alias: args.alias,
      generatedColumns: args.generatedColumns,
      spec,
      table: 'docs',
      where: args.where,
    })) {
      const colAlias = `__sk${termIdx}`;

      termIdx += 1;
      cteSelectCols.push(`${term.exprSql} AS "${colAlias}"`);
      outerTerms.push(
        Object.freeze({
          ...term,
          alias: colAlias,
          exprSql: `"${colAlias}"`,
          params: [],
        })
      );
    }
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

const UTF8_ENCODER = new TextEncoder();
const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true });

const toBase64Url = (utf8: string): string =>
  encodeBase64UrlBytes(UTF8_ENCODER.encode(utf8));

const fromBase64Url = (encoded: string): string => {
  const bytes = encoded.length > 0 ? decodeBase64UrlBytes(encoded) : null;

  if (!bytes) {
    throw new WorkspaceQueryError(
      'invalid-cursor',
      'Malformed cursor encoding.'
    );
  }
  try {
    return UTF8_DECODER.decode(bytes);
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
