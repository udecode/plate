import type {
  SensitivityLabel,
  SensitivityLattice,
} from '../../lens/sensitivity';
import {
  SNIPPET_END,
  SNIPPET_START,
  compileFts5Query,
  parseSnippetSegments,
  rescoreClearedHitsLocally,
  resolveSnippetColumnIndex,
  sanitizeWeight,
  sortClearedHits,
} from './full-text';
import type { CompiledColInfo } from './sql-schema';
import {
  isRowCleared,
  resolveEffectiveSecurity,
  rowToDocSummary,
} from './sql-security';
import { buildOrderBySql, compileWhereFilter } from './sql-where';
import type {
  DocQueryPage,
  DocQuerySpec,
  DocSearchHit,
  DocSearchPage,
  DocSearchSpec,
  FtsTokenizerSpec,
  SqliteQueryDriver,
  SqliteRow,
  SqliteValue,
} from './types';

const NON_NEG_INT_STR_RE = /^(?:0|[1-9]\d*)$/;
const DOCS_SELECT_COLS =
  'd.doc_id, d.title, d.body_text, d.tags_json, d.aliases_json, d.properties_json, d.sensitivity_json, d.updated_at, d.version';

export interface QueryStoreReadContext {
  readonly docsTable: string;
  readonly driver: SqliteQueryDriver;
  readonly ftsEnabled: boolean;
  readonly ftsTable: string;
  readonly genColByPath: ReadonlyMap<string, CompiledColInfo>;
  readonly getIndexGeneration: () => number;
  readonly lattice: SensitivityLattice;
  readonly recordGenColByPath: ReadonlyMap<string, CompiledColInfo>;
  readonly recordsTable: string;
  readonly storeClearance: SensitivityLabel | undefined;
  readonly tokenizer: FtsTokenizerSpec;
}

interface PagedItems<T> {
  readonly items: readonly T[];
  readonly nextCursor: string | null;
  readonly totalCount?: number;
}

export function parseOffsetCursor(cursor: string | undefined): number {
  if (cursor === undefined) return 0;
  if (typeof cursor !== 'string' || !NON_NEG_INT_STR_RE.test(cursor)) {
    throw new TypeError(
      `Invalid pagination cursor "${String(cursor)}": expected non-negative integer string`
    );
  }
  const n = Number(cursor);
  if (!Number.isSafeInteger(n) || n < 0) {
    throw new TypeError(`Invalid pagination cursor "${cursor}"`);
  }
  return n;
}

function parseOptionalNonNegInt(
  raw: number | undefined,
  name: 'limit' | 'offset'
): number | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0) {
    throw new TypeError(
      `Invalid ${name} "${String(raw)}": expected non-negative finite number`
    );
  }
  return Math.floor(raw);
}

export const parseOptionalLimit = (limit: number | undefined) =>
  parseOptionalNonNegInt(limit, 'limit');

export function paginateItems<T>(
  allItems: readonly T[],
  offset: number,
  limit: number | undefined,
  includeTotal?: boolean
): PagedItems<T> {
  const items = allItems.slice(offset, offset + (limit ?? allItems.length));
  const nextOffset = offset + items.length;
  return {
    items,
    nextCursor: nextOffset < allItems.length ? String(nextOffset) : null,
    ...(includeTotal ? { totalCount: allItems.length } : {}),
  };
}

export async function resolveTotalCount(
  driver: SqliteQueryDriver,
  sql: string,
  params?: readonly SqliteValue[]
): Promise<number> {
  const rows = await driver.query<{ readonly cnt: SqliteValue }>(sql, params);
  return typeof rows[0]?.cnt === 'number' ? rows[0].cnt : 0;
}

async function runPagedSqlQuery<T>(opts: {
  readonly allowSqlPage: boolean;
  readonly clearance: SensitivityLabel | undefined;
  readonly countParams: readonly SqliteValue[];
  readonly countSql: string;
  readonly driver: SqliteQueryDriver;
  readonly includeTotal?: boolean;
  readonly lattice: SensitivityLattice;
  readonly limit: number | undefined;
  readonly mapRow: (row: SqliteRow) => {
    readonly cleared: boolean;
    readonly item: T;
  };
  readonly offset: number;
  readonly postProcess?: (items: T[]) => T[];
  readonly selectParams: readonly SqliteValue[];
  readonly selectSql: string;
  readonly zeroLimitScanSql?: string;
}): Promise<PagedItems<T>> {
  const {
    allowSqlPage,
    clearance,
    countParams,
    countSql,
    driver,
    includeTotal,
    lattice,
    limit,
    mapRow,
    offset,
    postProcess,
    selectParams,
    selectSql,
    zeroLimitScanSql,
  } = opts;

  if (limit === 0) {
    let totalCount: number | undefined;
    if (includeTotal) {
      if (clearance) {
        const allRows = await driver.query(
          zeroLimitScanSql ?? selectSql,
          selectParams
        );
        totalCount = allRows.filter((row) =>
          isRowCleared(rowToDocSummary(row, lattice), clearance, lattice)
        ).length;
      } else {
        totalCount = await resolveTotalCount(driver, countSql, countParams);
      }
    }
    return {
      items: [],
      nextCursor: null,
      ...(totalCount !== undefined ? { totalCount } : {}),
    };
  }

  if (allowSqlPage && limit !== undefined) {
    const rows = await driver.query(`${selectSql} LIMIT ? OFFSET ?`, [
      ...selectParams,
      limit + 1,
      offset,
    ]);
    const hasMore = rows.length > limit;
    const items = (hasMore ? rows.slice(0, limit) : rows).map(
      (row) => mapRow(row).item
    );
    const totalCount = includeTotal
      ? await resolveTotalCount(driver, countSql, countParams)
      : undefined;
    return {
      items,
      nextCursor: hasMore ? String(offset + items.length) : null,
      ...(totalCount !== undefined ? { totalCount } : {}),
    };
  }

  const rawRows = await driver.query(selectSql, selectParams);
  let visible: T[] = [];
  for (const row of rawRows) {
    const mapped = mapRow(row);
    if (mapped.cleared) visible.push(mapped.item);
  }
  if (postProcess && visible.length > 0) visible = postProcess(visible);
  return paginateItems(visible, offset, limit, includeTotal);
}

export async function queryDocsImpl(
  ctx: QueryStoreReadContext,
  spec: DocQuerySpec = {}
): Promise<DocQueryPage> {
  const { clearance, effLattice } = resolveEffectiveSecurity(
    ctx.lattice,
    ctx.storeClearance,
    spec.sensitivityLattice,
    spec.clearance
  );
  const params: SqliteValue[] = [];
  const whereSql = compileWhereFilter(
    spec.where,
    'd',
    ctx.genColByPath,
    params
  );
  const orderSql = buildOrderBySql(
    spec.orderBy,
    'd',
    ctx.genColByPath,
    'd.updated_at DESC, d.doc_id ASC',
    false
  );
  const baseSelect = `SELECT ${DOCS_SELECT_COLS} FROM ${ctx.docsTable} d WHERE ${whereSql}`;
  const page = await runPagedSqlQuery({
    allowSqlPage: !clearance,
    clearance,
    countParams: params,
    countSql: `SELECT COUNT(*) AS cnt FROM ${ctx.docsTable} d WHERE ${whereSql}`,
    driver: ctx.driver,
    includeTotal: spec.includeTotal,
    lattice: effLattice,
    limit: parseOptionalLimit(spec.limit),
    mapRow: (row) => {
      const parsed = rowToDocSummary(row, effLattice);
      return {
        cleared: isRowCleared(parsed, clearance, effLattice),
        item: parsed.summary,
      };
    },
    offset: parseOffsetCursor(spec.cursor),
    selectParams: params,
    selectSql: `${baseSelect} ORDER BY ${orderSql}`,
    zeroLimitScanSql: baseSelect,
  });
  return { ...page, rows: page.items };
}

export async function searchDocsImpl(
  ctx: QueryStoreReadContext,
  spec: DocSearchSpec
): Promise<DocSearchPage> {
  if (!ctx.ftsEnabled) {
    throw new Error('searchDocs requires fts: true on WorkspaceQueryStore');
  }
  const indexGeneration = ctx.getIndexGeneration();
  const { clearance, effLattice } = resolveEffectiveSecurity(
    ctx.lattice,
    ctx.storeClearance,
    spec.sensitivityLattice,
    spec.clearance
  );
  const matchQuery = compileFts5Query(spec.query, {
    fields: spec.fields,
    prefix: spec.prefix,
    tokenizer: ctx.tokenizer,
  });
  const toSearchPage = (page: PagedItems<DocSearchHit>): DocSearchPage => ({
    hits: page.items,
    indexGeneration,
    items: page.items,
    nextCursor: page.nextCursor,
    rows: page.items,
    ...(page.totalCount !== undefined ? { totalCount: page.totalCount } : {}),
  });

  if (!matchQuery) {
    return toSearchPage({
      items: [],
      nextCursor: null,
      ...(spec.includeTotal ? { totalCount: 0 } : {}),
    });
  }

  const snippetColIdx = resolveSnippetColumnIndex(spec.fields);
  const ellipsis = spec.snippet?.ellipsis ?? '...';
  const rawMaxTokens = spec.snippet?.maxTokens ?? 16;
  if (typeof rawMaxTokens !== 'number' || !Number.isFinite(rawMaxTokens)) {
    throw new TypeError(
      `Invalid snippet.maxTokens "${String(rawMaxTokens)}": expected finite number`
    );
  }
  const maxTokens = Math.max(1, Math.min(64, Math.floor(rawMaxTokens)));
  const highlightStart = spec.snippet?.highlightStart ?? '';
  const highlightEnd = spec.snippet?.highlightEnd ?? '';
  const offset =
    parseOptionalNonNegInt(spec.offset, 'offset') ??
    parseOffsetCursor(spec.cursor);

  const whereParams: SqliteValue[] = [];
  const whereSql = compileWhereFilter(
    spec.where,
    'd',
    ctx.genColByPath,
    whereParams
  );
  const orderSql = buildOrderBySql(
    spec.orderBy,
    'd',
    ctx.genColByPath,
    'score ASC, d.doc_id ASC',
    true
  );

  const w = spec.weights;
  const bm25Weights = [w?.title, w?.body, w?.tags, w?.aliases]
    .map((v) => sanitizeWeight(v, 1))
    .join(', ');

  // Avoid global FTS5 bm25() when clearance or where filtering is active so excluded rows cannot leak IDF.
  const useLocalRescore = clearance !== undefined || spec.where !== undefined;
  const scoreSelectSql = useLocalRescore
    ? '0 AS score'
    : `bm25(${ctx.ftsTable}, ${bm25Weights}) AS score`;
  const fromJoinWhere = `${ctx.ftsTable} JOIN ${ctx.docsTable} d ON d.rowid = ${ctx.ftsTable}.rowid WHERE ${ctx.ftsTable} MATCH ? AND ${whereSql}`;

  const page = await runPagedSqlQuery<DocSearchHit>({
    allowSqlPage: !useLocalRescore,
    clearance,
    countParams: [matchQuery, ...whereParams],
    countSql: `SELECT COUNT(*) AS cnt FROM ${fromJoinWhere}`,
    driver: ctx.driver,
    includeTotal: spec.includeTotal,
    lattice: effLattice,
    limit: parseOptionalLimit(spec.limit),
    mapRow: (row) => {
      const parsed = rowToDocSummary(row, effLattice);
      const rawSnippet =
        typeof row.raw_snippet === 'string' && row.raw_snippet.length > 0
          ? row.raw_snippet
          : parsed.summary.title;
      const { plain, segments } = parseSnippetSegments(
        rawSnippet,
        highlightStart,
        highlightEnd
      );
      return {
        cleared: isRowCleared(parsed, clearance, effLattice),
        item: {
          docId: parsed.summary.id,
          id: parsed.summary.id,
          properties: parsed.summary.properties,
          score: typeof row.score === 'number' ? row.score : 0,
          ...(parsed.sensitivity ? { sensitivity: parsed.sensitivity } : {}),
          snippet: plain,
          snippetSegments: segments,
          summary: parsed.summary,
          title: parsed.summary.title,
        },
      };
    },
    offset,
    postProcess: useLocalRescore
      ? (hits) => {
          const rescored = rescoreClearedHitsLocally(
            hits,
            spec.query,
            spec.fields,
            spec.weights
          );
          sortClearedHits(rescored, spec.orderBy);
          return rescored;
        }
      : undefined,
    selectParams: [
      snippetColIdx,
      SNIPPET_START,
      SNIPPET_END,
      ellipsis,
      maxTokens,
      matchQuery,
      ...whereParams,
    ],
    selectSql: `SELECT ${DOCS_SELECT_COLS}, ${scoreSelectSql}, snippet(${ctx.ftsTable}, ?, ?, ?, ?, ?) AS raw_snippet FROM ${fromJoinWhere} ORDER BY ${useLocalRescore ? 'd.doc_id ASC' : orderSql}`,
  });
  return toSearchPage(page);
}
