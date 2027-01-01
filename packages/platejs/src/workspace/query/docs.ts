import type {
  SensitivityLabel,
  SensitivityLattice,
} from '../../lens/sensitivity';
import {
  SNIPPET_END,
  SNIPPET_START,
  compileFts5Query,
  parseSnippet,
  resolveWeights,
  scoreHits,
  snippetColumn,
  sortHits,
} from './full-text';
import type { StoreTables } from './sql-schema';
import { readVisibleSummary, resolveClearance } from './sql-security';
import { type SqlScope, compileOrderBy, compileWhere } from './sql-where';
import type {
  BodyTextExtractor,
  DocQueryPage,
  DocQuerySpec,
  DocSearchHit,
  DocSearchPage,
  DocSearchSpec,
  RecordQueryPage,
  SqliteQueryDriver,
  SqliteRow,
  SqliteValue,
} from './types';

const DOC_COLUMNS =
  'd.doc_id, d.title, d.body_text, d.tags_json, d.aliases_json, d.properties_json, d.sensitivity_json, d.updated_at, d.version';

/** What every operation of one store shares. */
export interface QueryStore {
  readonly clearance: SensitivityLabel | undefined;
  readonly docs: SqlScope;
  readonly driver: SqliteQueryDriver;
  readonly extractBody: BodyTextExtractor;
  readonly ftsEnabled: boolean;
  readonly labelProperty: string;
  readonly lattice: SensitivityLattice;
  readonly records: SqlScope;
  readonly tables: StoreTables;
}

interface Page<T> extends Omit<RecordQueryPage, 'items'> {
  readonly items: readonly T[];
}

export function parseCursor(cursor: string | undefined): number {
  if (cursor === undefined) return 0;
  const offset = Number(cursor);
  const isCanonical = String(offset) === cursor && offset >= 0;
  if (!isCanonical || !Number.isSafeInteger(offset)) {
    throw new TypeError(
      `Invalid pagination cursor "${String(cursor)}": expected non-negative integer string`
    );
  }
  return offset;
}

/** Rounds a number down, because SQLite wants an integer. A count can't be negative either. */
export function readInteger(raw: number, name: string, isCount = false) {
  if (!Number.isFinite(raw) || (isCount && raw < 0)) {
    const expected = isCount ? 'non-negative finite number' : 'finite number';
    throw new TypeError(
      `Invalid ${name} "${String(raw)}": expected ${expected}`
    );
  }
  return Math.floor(raw);
}

export const parseCount = (
  raw: number | undefined,
  name: 'limit' | 'offset'
) => (raw === undefined ? undefined : readInteger(raw, name, true));

function paginate<T>(
  all: readonly T[],
  offset: number,
  limit: number | undefined,
  includeTotal?: boolean
): Page<T> {
  const items = all.slice(offset, offset + (limit ?? all.length));
  const end = offset + items.length;
  return {
    items,
    nextCursor: limit !== 0 && end < all.length ? String(end) : null,
    ...(includeTotal ? { totalCount: all.length } : {}),
  };
}

export async function countRows(
  driver: SqliteQueryDriver,
  from: string,
  params?: readonly SqliteValue[]
): Promise<number> {
  const rows = await driver.query<{ readonly cnt: SqliteValue }>(
    `SELECT COUNT(*) AS cnt FROM ${from}`,
    params
  );
  return Number(rows[0]?.cnt ?? 0);
}

interface RowQuery<T> {
  readonly columns: string;
  readonly columnParams?: readonly SqliteValue[];
  readonly from: string;
  readonly fromParams: readonly SqliteValue[];
  /** Whether `read` can hide a row that SQL finds, so that SQL can't count them. */
  readonly hidesRows: boolean;
  readonly orderBy: string;
  /** Puts the visible items in order when SQL can't. */
  readonly rank?: (items: readonly T[]) => readonly T[];
  /** Null for a row that the caller may not see. */
  readonly read: (row: SqliteRow) => T | null;
}

export async function readPage<T>(
  driver: SqliteQueryDriver,
  query: RowQuery<T>,
  spec: Readonly<{ includeTotal?: boolean; limit?: number }>,
  offset: number
): Promise<Page<T>> {
  const limit = parseCount(spec.limit, 'limit');
  const { from, fromParams, hidesRows, rank } = query;
  const select = `SELECT ${query.columns} FROM ${from} ORDER BY ${query.orderBy}`;
  const params = [...(query.columnParams ?? []), ...fromParams];
  const readAll = (rows: readonly SqliteRow[]) =>
    rows.map(query.read).filter((item) => item !== null);
  if (hidesRows || rank || limit === undefined) {
    const items = readAll(await driver.query(select, params));
    return paginate(rank?.(items) ?? items, offset, limit, spec.includeTotal);
  }
  const rows = await driver.query(`${select} LIMIT ? OFFSET ?`, [
    ...params,
    limit + 1,
    offset,
  ]);
  return {
    items: readAll(rows.slice(0, limit)),
    nextCursor: limit && rows.length > limit ? String(offset + limit) : null,
    ...(spec.includeTotal
      ? { totalCount: await countRows(driver, from, fromParams) }
      : {}),
  };
}

export async function queryDocs(
  store: QueryStore,
  spec: DocQuerySpec = {}
): Promise<DocQueryPage> {
  const clearance = resolveClearance(store, spec);
  const params: SqliteValue[] = [];
  const where = compileWhere(store.docs, spec.where, params);
  const order = 'd.updated_at DESC, d.doc_id ASC';
  const page = await readPage(
    store.driver,
    {
      columns: DOC_COLUMNS,
      from: `${store.tables.docs} d WHERE ${where}`,
      fromParams: params,
      hidesRows: clearance !== undefined,
      orderBy: compileOrderBy(store.docs, spec.orderBy, order),
      read: (row) => readVisibleSummary(row, clearance, store.lattice),
    },
    spec,
    parseCursor(spec.cursor)
  );
  return { ...page, rows: page.items };
}

export async function searchDocs(
  store: QueryStore,
  spec: DocSearchSpec,
  indexGeneration: number
): Promise<DocSearchPage> {
  if (!store.ftsEnabled) {
    throw new Error('searchDocs requires fts: true on WorkspaceQueryStore');
  }
  const { docs, fts, tokenizer } = store.tables;
  const clearance = resolveClearance(store, spec);
  const { fields, prefix, weights } = spec;
  const match = compileFts5Query(spec.query, { fields, prefix, tokenizer });
  const toPage = (page: Page<DocSearchHit>): DocSearchPage => ({
    hits: page.items,
    indexGeneration,
    rows: page.items,
    ...page,
  });
  if (!match) return toPage(paginate([], 0, undefined, spec.includeTotal));

  const maxTokens = readInteger(
    spec.snippet?.maxTokens ?? 16,
    'snippet.maxTokens'
  );
  const params: SqliteValue[] = [match];
  const where = compileWhere(store.docs, spec.where, params);
  const byScore = 'score ASC, d.doc_id ASC';
  const orderBy = compileOrderBy(store.docs, spec.orderBy, byScore, true);
  // The index of SQLite counts every row, so its scores would tell a caller about rows that are not for them.
  const isGlobal = !clearance && spec.where === undefined;
  const score = isGlobal
    ? `bm25(${fts}, ${resolveWeights(weights).join(', ')})`
    : '0';
  const page = await readPage<DocSearchHit>(
    store.driver,
    {
      columnParams: [
        snippetColumn(fields),
        SNIPPET_START,
        SNIPPET_END,
        spec.snippet?.ellipsis ?? '...',
        Math.max(1, Math.min(64, maxTokens)),
      ],
      columns: `${DOC_COLUMNS}, ${score} AS score, snippet(${fts}, ?, ?, ?, ?, ?) AS raw_snippet`,
      from: `${fts} JOIN ${docs} d ON d.rowid = ${fts}.rowid WHERE ${fts} MATCH ? AND ${where}`,
      fromParams: params,
      hidesRows: clearance !== undefined,
      orderBy: isGlobal ? orderBy : 'd.doc_id ASC',
      rank: isGlobal
        ? undefined
        : (hits) =>
            sortHits(
              scoreHits(hits, spec.query, fields, weights),
              spec.orderBy
            ),
      read: (row) => {
        const summary = readVisibleSummary(row, clearance, store.lattice);
        if (!summary) return null;
        const { id, properties, sensitivity, title } = summary;
        const { plain, segments } = parseSnippet(
          typeof row.raw_snippet === 'string' && row.raw_snippet
            ? row.raw_snippet
            : title,
          spec.snippet?.highlightStart,
          spec.snippet?.highlightEnd
        );
        return {
          docId: id,
          id,
          properties,
          score: Number(row.score ?? 0),
          ...(sensitivity ? { sensitivity } : {}),
          snippet: plain,
          snippetSegments: segments,
          summary,
          title,
        };
      },
    },
    spec,
    parseCount(spec.offset, 'offset') ?? parseCursor(spec.cursor)
  );
  return toPage(page);
}
