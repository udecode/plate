import type {
  SensitivityLabel,
  SensitivityLattice,
} from '../../core/sensitivity';
import type { DocId, DocSummary } from '../types';
import { WorkspaceQueryError } from './errors';
import {
  compileShapeFilterToFtsScope,
  stripSyntheticCjkBreaks,
} from './fts-text';
import type { NormalizedSchemaConfig } from './schema';
import {
  buildKeysetCursorPredicate,
  buildOrderBySql,
  buildSearchSortPlan,
  compileShapeFilterToSql,
  compileStoreFts5Query,
  computeQueryFingerprint,
  createSnippetSentinels,
  decodeQueryCursor,
  encodeQueryCursor,
  normalizeFtsSearchFields,
  parseSnippetSegments,
} from './sql-compiler';
import type {
  DocSearchField,
  DocSearchHit,
  DocSearchPage,
  DocSearchSpec,
  SqliteRow,
  SqliteValue,
  WorkspaceQueryStore,
} from './types';

export type StoreSearchMethodDeps = Readonly<{
  assertOpen: () => void;
  buildSensitivitySqlPredicate: (
    table: 'docs' | 'records',
    alias: string,
    clearances: readonly SensitivityLabel[],
    lattice: SensitivityLattice
  ) => Promise<Readonly<{
    params: readonly SqliteValue[];
    sql: string;
  }> | null>;
  clampLimit: (limit: number | undefined) => number;
  config: NormalizedSchemaConfig;
  ftsFilterFieldSet: ReadonlySet<string>;
  hasScopeTokens: boolean;
  p: string;
  resolveEffectiveClearances: (
    callClearance: SensitivityLabel | undefined,
    callLattice: SensitivityLattice | undefined
  ) => Readonly<{
    clearances: readonly SensitivityLabel[];
    lattice: SensitivityLattice;
  }>;
  runDriverQuery: <T extends SqliteRow = SqliteRow>(
    sql: string,
    params?: readonly SqliteValue[]
  ) => Promise<readonly T[]>;
  withReadGuard: <T>(
    signal: AbortSignal | undefined,
    fn: (snapshotGen: number) => Promise<T>,
    options?: Readonly<{ allowWhileRebuilding?: boolean }>
  ) => Promise<T>;
}>;

export const createStoreSearchMethods = (
  deps: StoreSearchMethodDeps
): Pick<WorkspaceQueryStore, 'searchDocs'> => {
  const {
    assertOpen,
    buildSensitivitySqlPredicate,
    clampLimit,
    config,
    ftsFilterFieldSet,
    hasScopeTokens,
    p,
    resolveEffectiveClearances,
    runDriverQuery,
    withReadGuard,
  } = deps;

  const methods: Pick<WorkspaceQueryStore, 'searchDocs'> = {
    searchDocs: async (spec: DocSearchSpec): Promise<DocSearchPage> => {
      assertOpen();
      if (!config.fts) {
        throw new WorkspaceQueryError(
          'invalid-query',
          'Full-text search is disabled on this WorkspaceQueryStore (fts: false).'
        );
      }
      const limit = clampLimit(spec.limit);

      if (spec.cursor !== undefined && spec.offset !== undefined) {
        throw new WorkspaceQueryError(
          'invalid-query',
          'searchDocs cannot specify both cursor and offset.'
        );
      }
      const { offset } = spec;

      if (offset !== undefined && (!Number.isInteger(offset) || offset < 0)) {
        throw new WorkspaceQueryError(
          'invalid-query',
          `searchDocs offset must be a non-negative integer, got ${String(offset)}.`
        );
      }

      const MAX_BM25_WEIGHT = 1_000_000;
      const weights = {
        aliases: spec.weights?.aliases ?? 4,
        body: spec.weights?.body ?? 1,
        tags: spec.weights?.tags ?? 4,
        title: spec.weights?.title ?? 10,
      };

      for (const [label, weight] of Object.entries(weights)) {
        if (
          typeof weight !== 'number' ||
          !Number.isFinite(weight) ||
          weight < 0 ||
          weight > MAX_BM25_WEIGHT
        ) {
          throw new WorkspaceQueryError(
            'invalid-query',
            `BM25 weight "${label}" must be a finite number between 0 and ${MAX_BM25_WEIGHT}.`
          );
        }
      }

      const maxTokens = spec.snippet?.maxTokens ?? 16;

      if (!Number.isInteger(maxTokens) || maxTokens < 1 || maxTokens > 64) {
        throw new WorkspaceQueryError(
          'invalid-query',
          'snippet.maxTokens must be an integer between 1 and 64.'
        );
      }
      const highlightStart = spec.snippet?.highlightStart ?? '[';
      const highlightEnd = spec.snippet?.highlightEnd ?? ']';
      const ellipsis = spec.snippet?.ellipsis ?? '...';

      const normalizedFields = normalizeFtsSearchFields(spec.fields);
      const sortPlan = buildSearchSortPlan({
        alias: 'd',
        generatedColumns: config.generatedColumns,
        orderBy: spec.orderBy,
        where: spec.where,
      });

      const scopeExpr =
        hasScopeTokens && spec.where !== undefined
          ? compileShapeFilterToFtsScope(spec.where, ftsFilterFieldSet)
          : null;
      const ftsMatch = compileStoreFts5Query(spec.query, {
        fields: spec.fields,
        hasScopeTokens,
        prefix: spec.prefix ?? true,
        scopeExpr,
        tokenizer: config.tokenizer,
      });

      const SNIPPET_COL_INDEX: Readonly<Record<DocSearchField, number>> = {
        aliases: 3,
        body: 1,
        tags: 2,
        title: 0,
      };
      const SNIPPET_TIE_ORDER: readonly DocSearchField[] = [
        'body',
        'title',
        'tags',
        'aliases',
      ];
      const snippetColIdx =
        normalizedFields !== null && normalizedFields.length === 1
          ? SNIPPET_COL_INDEX[normalizedFields[0]]
          : -1;
      const useMultiColCfgSnippet =
        snippetColIdx === -1 && (hasScopeTokens || normalizedFields !== null);
      const multiSnippetFields: readonly DocSearchField[] =
        useMultiColCfgSnippet
          ? SNIPPET_TIE_ORDER.filter(
              (field) =>
                normalizedFields === null || normalizedFields.includes(field)
            )
          : [];

      const { clearances: searchClearances, lattice: searchLattice } =
        resolveEffectiveClearances(spec.clearance, spec.sensitivityLattice);

      return withReadGuard(spec.signal, async (queryGen) => {
        if (ftsMatch === null) {
          return Object.freeze({
            indexGeneration: queryGen,
            items: Object.freeze([]),
            nextCursor: null,
            ...(spec.includeTotal ? { totalCount: 0 } : {}),
          });
        }

        const whereParts: string[] = [`"${p}docs_fts" MATCH ?`];
        const whereParams: SqliteValue[] = [ftsMatch];

        if (spec.where !== undefined) {
          const compiled = compileShapeFilterToSql(spec.where, {
            alias: 'd',
            generatedColumns: config.generatedColumns,
            tablePrefix: p,
          });

          whereParts.push(compiled.sql);
          whereParams.push(...compiled.params);
        }
        const sensPred = await buildSensitivitySqlPredicate(
          'docs',
          'd',
          searchClearances,
          searchLattice
        );

        if (sensPred) {
          whereParts.push(sensPred.sql);
          whereParams.push(...sensPred.params);
        }

        const queryFp = computeQueryFingerprint({
          clearances: searchClearances.length > 0 ? searchClearances : null,
          fields: normalizedFields ?? 'all',
          kind: 'search',
          lattice:
            searchClearances.length > 0 ? searchLattice.fingerprint : null,
          orderBy: sortPlan.normalizedOrderBy,
          prefix: spec.prefix ?? true,
          query: ftsMatch,
          weights,
          where: spec.where ?? null,
        });

        let cursorWhereSql = '';
        const cursorParams: SqliteValue[] = [];

        if (spec.cursor !== undefined) {
          const cursorVals = decodeQueryCursor(spec.cursor, queryFp, queryGen);
          const pred = buildKeysetCursorPredicate(
            sortPlan.outerTerms,
            cursorVals,
            cursorParams
          );

          cursorWhereSql = ` WHERE ${pred}`;
        }

        const orderParams: SqliteValue[] = [];
        const orderBySql = buildOrderBySql(sortPlan.outerTerms, orderParams);

        const sentinels = createSnippetSentinels(ellipsis);
        const bm25Sql = hasScopeTokens
          ? `bm25("${p}docs_fts", ?, ?, ?, ?, 0)`
          : `bm25("${p}docs_fts", ?, ?, ?, ?)`;
        const cteParams: SqliteValue[] = useMultiColCfgSnippet
          ? [
              sentinels.open,
              sentinels.close,
              ellipsis,
              maxTokens,
              weights.title,
              weights.body,
              weights.tags,
              weights.aliases,
              ...whereParams,
            ]
          : [
              weights.title,
              weights.body,
              weights.tags,
              weights.aliases,
              sentinels.open,
              sentinels.close,
              ellipsis,
              maxTokens,
              ...whereParams,
            ];
        const cteExtraCols =
          sortPlan.cteSelectCols.length > 0
            ? `, ${sortPlan.cteSelectCols.join(', ')}`
            : '';
        const outerKeyCols = sortPlan.outerTerms
          .filter((t) => t.alias !== 'score' && t.alias !== 'doc_id')
          .map((t) => `, "${t.alias}"`)
          .join('');
        const offsetSql = offset !== undefined ? ' OFFSET ?' : '';
        const queryParams: SqliteValue[] = [
          ...cteParams,
          ...cursorParams,
          ...orderParams,
          limit + 1,
          ...(offset !== undefined ? [offset] : []),
        ];

        if (queryParams.length > 90) {
          throw new WorkspaceQueryError(
            'invalid-query',
            `searchDocs compiled query exceeds SQLite/D1 90-parameter budget (${queryParams.length} params); simplify where or orderBy.`
          );
        }

        let sql: string;

        if (useMultiColCfgSnippet) {
          const snSelectCols = multiSnippetFields
            .map(
              (field) =>
                `snippet("${p}docs_fts", ${SNIPPET_COL_INDEX[field]}, cfg.o, cfg.c, cfg.e, cfg.m) AS sn_${field}`
            )
            .join(', ');
          const snOuterCols = multiSnippetFields
            .map((field) => `sn_${field}`)
            .join(', ');

          sql = `WITH cfg(o, c, e, m) AS (VALUES (?, ?, ?, ?)), hits AS (SELECT d.doc_id, d.summary_json, ${bm25Sql} AS score, ${snSelectCols}${cteExtraCols} FROM cfg, "${p}docs_fts" JOIN "${p}docs" d ON d.rowid = "${p}docs_fts".rowid WHERE ${whereParts.join(' AND ')}) SELECT doc_id, summary_json, score, ${snOuterCols}${outerKeyCols} FROM hits${cursorWhereSql} ORDER BY ${orderBySql} LIMIT ?${offsetSql}`;
        } else {
          sql = `WITH hits AS (SELECT d.doc_id, d.summary_json, ${bm25Sql} AS score, snippet("${p}docs_fts", ${snippetColIdx}, ?, ?, ?, ?) AS raw_snippet${cteExtraCols} FROM "${p}docs_fts" JOIN "${p}docs" d ON d.rowid = "${p}docs_fts".rowid WHERE ${whereParts.join(' AND ')}) SELECT doc_id, summary_json, score, raw_snippet${outerKeyCols} FROM hits${cursorWhereSql} ORDER BY ${orderBySql} LIMIT ?${offsetSql}`;
        }
        const rows = await runDriverQuery(sql, queryParams);

        const pickBestMultiSnippet = (row: SqliteRow): string => {
          let bestText = '';
          let bestCount = -1;
          let firstNonEmpty = '';

          for (const field of multiSnippetFields) {
            const candidate = String(row[`sn_${field}`] ?? '');

            if (firstNonEmpty.length === 0 && candidate.length > 0) {
              firstNonEmpty = candidate;
            }
            let count = 0;
            let pos = 0;

            for (;;) {
              const idx = candidate.indexOf(sentinels.open, pos);

              if (idx === -1) break;
              count += 1;
              pos = idx + sentinels.open.length;
            }
            if (count > bestCount) {
              bestCount = count;
              bestText = candidate;
            }
          }

          return bestCount > 0 ? bestText : firstNonEmpty;
        };

        const hasMore = rows.length > limit;
        const pageRows = hasMore ? rows.slice(0, limit) : rows;
        const items: readonly DocSearchHit[] = Object.freeze(
          pageRows.map((row) => {
            const rawSnippet = useMultiColCfgSnippet
              ? pickBestMultiSnippet(row)
              : String(row.raw_snippet ?? '');
            const cleanSnippet =
              config.tokenizer === 'trigram'
                ? rawSnippet
                : stripSyntheticCjkBreaks(rawSnippet);
            const parsedSnippet = parseSnippetSegments(
              cleanSnippet,
              highlightStart,
              highlightEnd,
              sentinels.open,
              sentinels.close
            );
            const rawScore = Number(row.score ?? 0);
            const score = Number.isFinite(rawScore)
              ? rawScore === 0
                ? 0
                : rawScore
              : 0;

            return Object.freeze({
              docId: String(row.doc_id) as DocId,
              score,
              snippet: parsedSnippet.text,
              snippetSegments: parsedSnippet.segments,
              summary: JSON.parse(String(row.summary_json)) as DocSummary,
            });
          })
        );

        let nextCursor: string | null = null;

        if (offset === undefined && hasMore && pageRows.length > 0) {
          const last = pageRows.at(-1);

          if (last !== undefined) {
            nextCursor = encodeQueryCursor({
              fp: queryFp,
              gen: queryGen,
              v: sortPlan.outerTerms.map((term) => {
                const val = last[term.alias] ?? null;

                if (typeof val === 'number') {
                  return Number.isFinite(val) ? (val === 0 ? 0 : val) : 0;
                }
                if (typeof val === 'string') return val;

                return null;
              }),
            });
          }
        }

        let totalCount: number | undefined;

        if (spec.includeTotal) {
          const countRows = await runDriverQuery<{ c: SqliteValue }>(
            `SELECT COUNT(*) AS c FROM "${p}docs_fts" JOIN "${p}docs" d ON d.rowid = "${p}docs_fts".rowid WHERE ${whereParts.join(' AND ')}`,
            whereParams
          );

          totalCount = Number(countRows[0]?.c ?? 0);
        }

        return Object.freeze({
          indexGeneration: queryGen,
          items,
          nextCursor,
          ...(totalCount !== undefined ? { totalCount } : {}),
        });
      });
    },
  };

  return methods;
};
