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
import {
  type AuthorizedLexicalRow,
  computeAuthorizedBm25Scores,
  fuseReciprocalRank,
  MAX_HYBRID_CANDIDATES,
  validateHybridSearchSpec,
} from './hybrid';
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
  HybridDocSearchHit,
  HybridDocSearchPage,
  HybridDocSearchSpec,
  SqliteRow,
  SqliteValue,
  VectorIndexAdapter,
  VectorSearchHit,
  WorkspaceQueryStore,
} from './types';

export type StoreSearchMethodDeps = Readonly<{
  assertOpen: () => void;
  awaitWriteBarrier: (signal?: AbortSignal) => Promise<void>;
  buildSensitivitySqlPredicate: (
    table: 'docs' | 'records',
    alias: string,
    clearances: readonly SensitivityLabel[],
    lattice: SensitivityLattice
  ) => Promise<Readonly<{
    params: readonly SqliteValue[];
    sql: string;
  }> | null>;
  checkAborted: (signal: AbortSignal | undefined) => void;
  clampLimit: (limit: number | undefined) => number;
  config: NormalizedSchemaConfig;
  ftsFilterFieldSet: ReadonlySet<string>;
  getClearEpoch: () => number;
  hasScopeTokens: boolean;
  invalidatedContentDocs: ReadonlySet<DocId>;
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
  vectorIndex: VectorIndexAdapter | undefined;
  withReadGuard: <T>(
    signal: AbortSignal | undefined,
    fn: (snapshotGen: number) => Promise<T>,
    options?: Readonly<{ allowWhileRebuilding?: boolean }>
  ) => Promise<T>;
}>;

export const createStoreSearchMethods = (
  deps: StoreSearchMethodDeps
): Pick<WorkspaceQueryStore, 'hybridSearchDocs' | 'searchDocs'> => {
  const {
    assertOpen,
    awaitWriteBarrier,
    buildSensitivitySqlPredicate,
    checkAborted,
    clampLimit,
    config,
    ftsFilterFieldSet,
    getClearEpoch,
    hasScopeTokens,
    invalidatedContentDocs,
    p,
    resolveEffectiveClearances,
    runDriverQuery,
    vectorIndex,
    withReadGuard,
  } = deps;

  const methods: Pick<WorkspaceQueryStore, 'hybridSearchDocs' | 'searchDocs'> =
    {
      hybridSearchDocs: async (
        spec: HybridDocSearchSpec
      ): Promise<HybridDocSearchPage> => {
        assertOpen();
        const validated = validateHybridSearchSpec(spec, {
          fts: config.fts,
          vectorIndex,
        });

        const { clearances: hybridClearances, lattice: hybridLattice } =
          resolveEffectiveClearances(spec.clearance, spec.sensitivityLattice);
        const emptySegments = Object.freeze([]);
        const compiledWhere =
          spec.where !== undefined
            ? compileShapeFilterToSql(spec.where, {
                alias: 'd',
                generatedColumns: config.generatedColumns,
                tablePrefix: p,
              })
            : null;

        type ValidatedVectorRow = Readonly<{
          docId: DocId;
          score: number;
          summary: DocSummary;
        }>;

        const validateVectorHitsInGuard = async (
          rawHits: readonly VectorSearchHit[]
        ): Promise<readonly ValidatedVectorRow[]> => {
          if (rawHits.length === 0) return [];

          const deduped: VectorSearchHit[] = [];
          const seen = new Set<DocId>();

          for (const hit of rawHits) {
            if (
              !hit ||
              typeof hit.docId !== 'string' ||
              typeof hit.score !== 'number' ||
              !Number.isFinite(hit.score) ||
              seen.has(hit.docId) ||
              invalidatedContentDocs.has(hit.docId)
            ) {
              continue;
            }
            seen.add(hit.docId);
            deduped.push(hit);
          }

          if (deduped.length === 0) return [];

          const docIdsJson = JSON.stringify(deduped.map((h) => h.docId));
          const whereParts = ['d.doc_id IN (SELECT value FROM json_each(?))'];
          const whereParams: SqliteValue[] = [docIdsJson];

          if (compiledWhere) {
            whereParts.push(compiledWhere.sql);
            whereParams.push(...compiledWhere.params);
          }
          const sensPred = await buildSensitivitySqlPredicate(
            'docs',
            'd',
            hybridClearances,
            hybridLattice
          );

          if (sensPred) {
            whereParts.push(sensPred.sql);
            whereParams.push(...sensPred.params);
          }

          const rows = await runDriverQuery<{
            content_hash: SqliteValue;
            doc_id: SqliteValue;
            summary_json: SqliteValue;
          }>(
            `SELECT d.doc_id, d.content_hash, d.summary_json FROM "${p}docs" d WHERE ${whereParts.join(' AND ')}`,
            whereParams
          );

          const rowById = new Map<
            DocId,
            Readonly<{ contentHash: string; summary: DocSummary }>
          >();

          for (const row of rows) {
            if (typeof row.doc_id !== 'string') continue;
            rowById.set(row.doc_id as DocId, {
              contentHash: String(row.content_hash ?? ''),
              summary: JSON.parse(String(row.summary_json)) as DocSummary,
            });
          }

          const authorized: ValidatedVectorRow[] = [];

          for (const hit of deduped) {
            const row = rowById.get(hit.docId);

            if (!row) continue;
            if (
              hit.contentHash !== undefined &&
              hit.contentHash !== row.contentHash
            ) {
              continue;
            }
            authorized.push({
              docId: hit.docId,
              score: hit.score,
              summary: row.summary,
            });
            if (authorized.length >= validated.candidateLimit) break;
          }

          return authorized;
        };

        // Step 1: Collect raw vector candidates OUTSIDE withReadGuard so external I/O never starves writes/revocations.
        let rawVectorHits: readonly VectorSearchHit[] = [];

        if (validated.hasVector && vectorIndex && validated.vector) {
          const maxOverfetch = Math.min(
            MAX_HYBRID_CANDIDATES,
            Math.max(validated.candidateLimit, validated.candidateLimit * 8)
          );
          let fetchLimit = validated.candidateLimit;

          for (let attempt = 0; attempt < 4; attempt += 1) {
            await awaitWriteBarrier(spec.signal);
            assertOpen();
            const epochBefore = getClearEpoch();
            const adapterHits = await vectorIndex.search({
              limit: fetchLimit,
              ...(spec.signal ? { signal: spec.signal } : {}),
              vector: validated.vector,
              ...(spec.where !== undefined ? { where: spec.where } : {}),
            });

            checkAborted(spec.signal);
            if (getClearEpoch() !== epochBefore) {
              rawVectorHits = [];
              continue;
            }

            rawVectorHits = adapterHits;

            if (
              !compiledWhere ||
              adapterHits.length < fetchLimit ||
              fetchLimit >= maxOverfetch
            ) {
              break;
            }

            const checkedCount = await withReadGuard(spec.signal, async () => {
              const valid = await validateVectorHitsInGuard(adapterHits);

              return valid.length;
            });

            if (checkedCount >= validated.candidateLimit) break;
            fetchLimit = Math.min(maxOverfetch, fetchLimit * 2);
          }
        }

        // Step 2: Run lexical candidates (if requested) + validate vector candidates inside one fenced read snapshot.
        const lexicalHits = validated.hasLexical
          ? await methods.searchDocs({
              ...(spec.clearance !== undefined
                ? { clearance: spec.clearance }
                : {}),
              ...(spec.fields !== undefined ? { fields: spec.fields } : {}),
              limit: validated.candidateLimit,
              ...(spec.prefix !== undefined ? { prefix: spec.prefix } : {}),
              query: validated.query,
              ...(spec.sensitivityLattice !== undefined
                ? { sensitivityLattice: spec.sensitivityLattice }
                : {}),
              ...(spec.signal ? { signal: spec.signal } : {}),
              ...(spec.snippet !== undefined ? { snippet: spec.snippet } : {}),
              ...(spec.weights !== undefined ? { weights: spec.weights } : {}),
              ...(spec.where !== undefined ? { where: spec.where } : {}),
            })
          : null;

        return withReadGuard(spec.signal, async (snapshotGen) => {
          const authorizedVectorRows =
            validated.hasVector && rawVectorHits.length > 0
              ? await validateVectorHitsInGuard(rawVectorHits)
              : [];

          let orderedLexicalItems: readonly DocSearchHit[] =
            lexicalHits?.items ?? [];
          const lexicalScoreOverride = new Map<DocId, number>();

          if (
            validated.hasLexical &&
            spec.where !== undefined &&
            orderedLexicalItems.length > 0
          ) {
            const lexIdsJson = JSON.stringify(
              orderedLexicalItems.map((item) => item.docId)
            );
            const lexRows = await runDriverQuery<{
              aliases_text: SqliteValue;
              body_text: SqliteValue;
              doc_id: SqliteValue;
              tags_text: SqliteValue;
              title_fts: SqliteValue;
            }>(
              `SELECT d.doc_id, d.title_fts, d.body_text, d.tags_text, d.aliases_text FROM "${p}docs" d WHERE d.doc_id IN (SELECT value FROM json_each(?))${compiledWhere ? ` AND ${compiledWhere.sql}` : ''}`,
              compiledWhere
                ? [lexIdsJson, ...compiledWhere.params]
                : [lexIdsJson]
            );

            const bm25Rows: AuthorizedLexicalRow[] = [];
            const allowedLexIds = new Set<DocId>();

            for (const row of lexRows) {
              if (typeof row.doc_id !== 'string') continue;
              const docId = row.doc_id as DocId;

              allowedLexIds.add(docId);
              bm25Rows.push({
                aliasesText: String(row.aliases_text ?? ''),
                bodyText: String(row.body_text ?? ''),
                docId,
                tagsText: String(row.tags_text ?? ''),
                titleText: String(row.title_fts ?? ''),
              });
            }

            const authorizedScores = computeAuthorizedBm25Scores(
              validated.query,
              bm25Rows,
              spec.fields,
              spec.weights
            );

            for (const [id, score] of authorizedScores.entries()) {
              lexicalScoreOverride.set(id as DocId, score);
            }

            orderedLexicalItems = orderedLexicalItems
              .filter((item) => allowedLexIds.has(item.docId))
              .slice()
              .sort((a, b) => {
                const sa = lexicalScoreOverride.get(a.docId) ?? a.score;
                const sb = lexicalScoreOverride.get(b.docId) ?? b.score;

                if (sa !== sb) return sa - sb;

                return a.docId < b.docId ? -1 : a.docId > b.docId ? 1 : 0;
              });
          }

          const lexicalByDoc = new Map<DocId, DocSearchHit>();

          for (const item of orderedLexicalItems) {
            if (!lexicalByDoc.has(item.docId)) {
              lexicalByDoc.set(item.docId, item);
            }
          }

          const vectorByDoc = new Map<DocId, ValidatedVectorRow>();

          for (const row of authorizedVectorRows) {
            if (!vectorByDoc.has(row.docId)) {
              vectorByDoc.set(row.docId, row);
            }
          }

          const rrfLists: Array<
            Readonly<{ items: readonly DocId[]; weight: number }>
          > = [];
          const lexicalListIdx = validated.hasLexical ? 0 : -1;

          if (validated.hasLexical) {
            rrfLists.push({
              items: orderedLexicalItems.map((item) => item.docId),
              weight: validated.lexicalWeight,
            });
          }
          const vectorListIdx = validated.hasVector ? rrfLists.length : -1;

          if (validated.hasVector) {
            rrfLists.push({
              items: authorizedVectorRows.map((row) => row.docId),
              weight: validated.vectorWeight,
            });
          }

          const fused = fuseReciprocalRank(rrfLists, { k: validated.rrfK });
          const totalCandidates = fused.length;
          const pageSlice = fused.slice(
            validated.offset,
            validated.offset + validated.limit
          );

          const items: HybridDocSearchHit[] = [];

          for (const entry of pageSlice) {
            const lex = lexicalByDoc.get(entry.key);
            const vec = vectorByDoc.get(entry.key);
            const summary = lex?.summary ?? vec?.summary;

            if (!summary) continue;

            items.push(
              Object.freeze({
                docId: entry.key,
                lexicalRank:
                  lexicalListIdx >= 0
                    ? (entry.ranks[lexicalListIdx] ?? null)
                    : null,
                lexicalScore: lex
                  ? (lexicalScoreOverride.get(entry.key) ?? lex.score)
                  : null,
                rrfScore: entry.score,
                snippet: lex?.snippet ?? '',
                snippetSegments: lex?.snippetSegments ?? emptySegments,
                summary,
                vectorRank:
                  vectorListIdx >= 0
                    ? (entry.ranks[vectorListIdx] ?? null)
                    : null,
                vectorScore: vec?.score ?? null,
              })
            );
          }

          return Object.freeze({
            indexGeneration: snapshotGen,
            items: Object.freeze(items),
            totalCandidates,
          });
        });
      },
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
            const cursorVals = decodeQueryCursor(
              spec.cursor,
              queryFp,
              queryGen
            );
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
