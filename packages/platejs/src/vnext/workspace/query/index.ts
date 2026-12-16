import { isSafeObjectKey } from '../../core';
import {
  DEFAULT_SENSITIVITY_LATTICE,
  DEFAULT_SENSITIVITY_PROPERTY,
  type SensitivityLabel,
  type SensitivityLattice,
} from '../../core/sensitivity';
import { type DocSummary, parseDocId } from '../types';
import {
  buildOrderBySql,
  compileFts5Query,
  compileWhereFilter,
  extractDocumentBodyText,
  initializeQuerySchema,
  isRowCleared,
  meetClearance,
  parseSnippetSegments,
  parseStoredSensitivity,
  rescoreClearedHitsLocally,
  resolveIngestSensitivity,
  resolveSnippetColumnIndex,
  rowToDocSummary,
  sanitizeWeight,
  SNIPPET_END,
  SNIPPET_START,
  sortClearedHits,
  stripSnippetSentinels,
  validateJsonPath,
} from './sql';
import type {
  BodyTextExtractor,
  CreateWorkspaceQueryStoreOptions,
  DocQueryPage,
  DocQuerySpec,
  DocSearchField,
  DocSearchHit,
  DocSearchPage,
  DocSearchSnippetOptions,
  DocSearchSnippetSegment,
  DocSearchSpec,
  DocSearchWeights,
  FtsTokenizerSpec,
  GeneratedColumnSpec,
  GroupingSpec,
  QueryRecordRow,
  QuerySortSpec,
  RecordAggregateFn,
  RecordAggregateGroup,
  RecordAggregateMetricSpec,
  RecordAggregateResult,
  RecordAggregateSpec,
  RecordFilter,
  RecordQueryPage,
  RecordQuerySpec,
  SqliteQueryDriver,
  SqliteRow,
  SqliteStatement,
  SqliteValue,
  WorkspaceQueryAttachOptions,
  WorkspaceQueryChangeEvent,
  WorkspaceQueryIngestBatch,
  WorkspaceQueryIngestDoc,
  WorkspaceQueryStore,
  WorkspaceQueryStoreStatus,
} from './types';

export * from './search-text';

export type {
  BodyTextExtractor,
  CreateWorkspaceQueryStoreOptions,
  DocQueryPage,
  DocQuerySpec,
  DocSearchField,
  DocSearchHit,
  DocSearchPage,
  DocSearchSnippetOptions,
  DocSearchSnippetSegment,
  DocSearchSpec,
  DocSearchWeights,
  FtsTokenizerSpec,
  GeneratedColumnSpec,
  GroupingSpec,
  QueryRecordRow,
  QuerySortSpec,
  RecordAggregateFn,
  RecordAggregateGroup,
  RecordAggregateMetricSpec,
  RecordAggregateResult,
  RecordAggregateSpec,
  RecordFilter,
  RecordQueryPage,
  RecordQuerySpec,
  SqliteQueryDriver,
  SqliteRow,
  SqliteStatement,
  SqliteValue,
  WorkspaceQueryAttachOptions,
  WorkspaceQueryChangeEvent,
  WorkspaceQueryIngestBatch,
  WorkspaceQueryIngestDoc,
  WorkspaceQueryStore,
  WorkspaceQueryStoreStatus,
};
export { compileFts5Query, extractDocumentBodyText };

const TABLE_PREFIX_RE = /^[A-Za-z_][A-Za-z0-9_]{0,31}$/;
const NON_NEG_INT_STR_RE = /^(?:0|[1-9]\d*)$/;
const ALLOWED_TOKENIZERS = new Set<FtsTokenizerSpec>([
  'porter',
  'trigram',
  'unicode61',
]);

function parseOffsetCursor(cursor: string | undefined): number {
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

function parseOptionalLimit(limit: number | undefined): number | undefined {
  if (limit === undefined) return undefined;
  if (typeof limit !== 'number' || !Number.isFinite(limit) || limit < 0) {
    throw new TypeError(
      `Invalid limit "${String(limit)}": expected non-negative finite number`
    );
  }
  return Math.floor(limit);
}

function parseOptionalOffset(offset: number | undefined): number | undefined {
  if (offset === undefined) return undefined;
  if (typeof offset !== 'number' || !Number.isFinite(offset) || offset < 0) {
    throw new TypeError(
      `Invalid offset "${String(offset)}": expected non-negative finite number`
    );
  }
  return Math.floor(offset);
}

function assertFiniteIntField(
  raw: number,
  field: 'updatedAt' | 'version'
): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    throw new TypeError(
      `Invalid ${field} "${String(raw)}": expected finite number`
    );
  }
  return Math.floor(raw);
}

/**
 * Creates a real SQLite-backed workspace query store with typed JSON1 generated
 * columns, B-tree indexes, FTS5 full-text search, and fail-closed sensitivity clearance.
 */
export async function createWorkspaceQueryStore(
  options: CreateWorkspaceQueryStoreOptions
): Promise<WorkspaceQueryStore> {
  const prefix = options.tablePrefix ?? 'wq_';
  if (!TABLE_PREFIX_RE.test(prefix)) {
    throw new TypeError(`Invalid tablePrefix "${prefix}"`);
  }
  const tokenizer = options.tokenizer ?? 'unicode61';
  if (!ALLOWED_TOKENIZERS.has(tokenizer)) {
    throw new TypeError(`Unsupported FTS5 tokenizer "${String(tokenizer)}"`);
  }
  const ftsEnabled = options.fts !== false;
  const lattice = options.sensitivityLattice ?? DEFAULT_SENSITIVITY_LATTICE;
  const labelProperty = options.labelProperty ?? DEFAULT_SENSITIVITY_PROPERTY;
  if (!isSafeObjectKey(labelProperty)) {
    throw new TypeError(`Unsafe labelProperty "${String(labelProperty)}"`);
  }
  if (options.ftsFilterFields) {
    for (const f of options.ftsFilterFields.slice(0, 32)) {
      validateJsonPath(f, 'properties.');
    }
  }
  const { driver } = options;

  const docsTable = `${prefix}docs`;
  const ftsTable = `${prefix}docs_fts`;
  const metaTable = `${prefix}meta`;

  const {
    genColByPath,
    needsRebuild: initialRebuild,
    schemaFingerprint,
  } = await initializeQuerySchema({
    docsTable,
    driver,
    ftsEnabled,
    ftsTable,
    generatedColumns: options.generatedColumns,
    labelProperty,
    lattice,
    metaTable,
    options,
    prefix,
    tokenizer,
  });

  let needsRebuild = initialRebuild;
  let closed = false;
  let indexGeneration = 0;
  const changeListeners = new Set<(event: WorkspaceQueryChangeEvent) => void>();
  const emitChange = (
    changedDocIds: ReadonlyArray<import('../types').DocId>,
    rebuilt: boolean
  ) => {
    indexGeneration += 1;
    const ev: WorkspaceQueryChangeEvent = {
      changedDocIds,
      changedRecordSets: [],
      indexGeneration,
      rebuilt,
    };
    for (const l of [...changeListeners]) l(ev);
  };
  const assertOpen = () => {
    if (closed) throw new Error('WorkspaceQueryStore is closed');
  };

  const resolveEffectiveSecurity = (
    specLattice: SensitivityLattice | undefined,
    specClearance: SensitivityLabel | undefined
  ): {
    readonly clearance: SensitivityLabel | undefined;
    readonly effLattice: SensitivityLattice;
  } => {
    if (specLattice && specLattice.fingerprint !== lattice.fingerprint) {
      throw new Error(
        'Cannot override WorkspaceQueryStore sensitivityLattice with a different lattice'
      );
    }
    return {
      clearance: meetClearance(lattice, options.clearance, specClearance),
      effLattice: lattice,
    };
  };

  const buildUpsertStatements = async (
    upserts: readonly WorkspaceQueryIngestDoc[],
    statements: SqliteStatement[],
    isRebuild: boolean
  ): Promise<void> => {
    // Load existing sensitivity_json for metadata-only upserts so they can NEVER declassify a doc.
    const existingSensByDocId = new Map<
      string,
      { readonly corrupted: boolean; readonly sensitivity?: SensitivityLabel }
    >();
    if (!isRebuild) {
      const metaOnlyIds: string[] = [];
      for (const item of upserts) {
        if (item.document !== undefined) continue;
        const rawId = item.id ?? item.docId ?? item.summary?.id;
        const docId = parseDocId(rawId);
        if (docId) metaOnlyIds.push(docId);
      }
      if (metaOnlyIds.length > 0) {
        const unique = [...new Set(metaOnlyIds)];
        const placeholders = unique.map(() => '?').join(', ');
        const rows = await driver.query<{
          readonly doc_id: SqliteValue;
          readonly sensitivity_json: SqliteValue;
        }>(
          `SELECT doc_id, sensitivity_json FROM ${docsTable} WHERE doc_id IN (${placeholders})`,
          unique
        );
        for (const row of rows) {
          if (typeof row.doc_id !== 'string') continue;
          existingSensByDocId.set(
            row.doc_id,
            parseStoredSensitivity(row.sensitivity_json, lattice)
          );
        }
      }
    }

    for (const item of upserts) {
      const rawId = item.id ?? item.docId ?? item.summary?.id;
      const docId = parseDocId(rawId);
      if (!docId) {
        throw new TypeError(`Invalid docId "${String(rawId)}" in ingest batch`);
      }
      const props = item.properties ?? item.summary?.properties ?? {};
      const title = stripSnippetSentinels(
        item.title ?? item.summary?.title ?? ''
      );
      const hasTags =
        item.tags !== undefined || item.summary?.tags !== undefined;
      const hasAliases =
        item.aliases !== undefined || item.summary?.aliases !== undefined;
      const tags = (item.tags ?? item.summary?.tags ?? []).map(
        stripSnippetSentinels
      );
      const aliases = (item.aliases ?? item.summary?.aliases ?? []).map(
        stripSnippetSentinels
      );
      const hasExplicitBody =
        item.bodyText !== undefined ||
        item.summary?.bodyText !== undefined ||
        item.document !== undefined;
      const bodyText = stripSnippetSentinels(
        item.bodyText ??
          item.summary?.bodyText ??
          (item.document
            ? options.bodyTextExtractor
              ? options.bodyTextExtractor(item.document, docId)
              : extractDocumentBodyText(item.document)
            : '')
      );
      const rawUpdatedAt =
        item.updatedAt ??
        item.summary?.updatedAt ??
        (typeof props.updatedAt === 'number' ? props.updatedAt : Date.now());
      const hasVersion =
        item.version !== undefined || item.summary?.version !== undefined;
      const rawVersion = item.version ?? item.summary?.version ?? 0;
      const updatedAt = assertFiniteIntField(rawUpdatedAt, 'updatedAt');
      const version = assertFiniteIntField(rawVersion, 'version');

      let sensitivity = resolveIngestSensitivity(
        item,
        props,
        lattice,
        labelProperty
      );
      let keepCorruptedExisting = false;
      if (item.document === undefined && !isRebuild) {
        const existingSens = existingSensByDocId.get(docId);
        if (existingSens?.corrupted) {
          keepCorruptedExisting = true;
        } else if (existingSens?.sensitivity) {
          sensitivity = sensitivity
            ? lattice.join(existingSens.sensitivity, sensitivity)
            : existingSens.sensitivity;
        }
      }
      // Track updated sensitivity within the same batch for duplicate docIds.
      if (!keepCorruptedExisting) {
        existingSensByDocId.set(docId, {
          corrupted: false,
          sensitivity,
        });
      }

      const updateClauses = [
        'title = excluded.title',
        ...(hasExplicitBody ? ['body_text = excluded.body_text'] : []),
        ...(hasTags
          ? ['tags_text = excluded.tags_text', 'tags_json = excluded.tags_json']
          : []),
        ...(hasAliases
          ? [
              'aliases_text = excluded.aliases_text',
              'aliases_json = excluded.aliases_json',
            ]
          : []),
        'properties_json = excluded.properties_json',
        ...(keepCorruptedExisting
          ? []
          : ['sensitivity_json = excluded.sensitivity_json']),
        'updated_at = excluded.updated_at',
        ...(hasVersion ? ['version = excluded.version'] : []),
      ];

      statements.push({
        params: [
          docId,
          title,
          bodyText,
          tags.join(' '),
          aliases.join(' '),
          JSON.stringify(tags),
          JSON.stringify(aliases),
          JSON.stringify(props),
          sensitivity ? JSON.stringify(sensitivity) : null,
          updatedAt,
          version,
        ],
        sql: `INSERT INTO ${docsTable} (doc_id, title, body_text, tags_text, aliases_text, tags_json, aliases_json, properties_json, sensitivity_json, updated_at, version)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(doc_id) DO UPDATE SET
  ${updateClauses.join(',\n  ')}`,
      });
    }
  };

  return {
    aggregateRecords: () => Promise.resolve({ groups: [] }),

    attach: (workspace) => {
      const unsub = workspace.subscribeDeltas(() => {
        emitChange([], false);
      });
      return unsub;
    },

    close: async () => {
      if (closed) return;
      closed = true;
      changeListeners.clear();
      await driver.close?.();
    },

    flush: () => Promise.resolve(),

    ingest: async (batch) => {
      assertOpen();
      const statements: SqliteStatement[] = [];
      const removeIds = [...(batch.removes ?? []), ...(batch.deletes ?? [])];
      const touched: Array<import('../types').DocId> = [];
      for (const rawId of removeIds) {
        const docId = parseDocId(rawId);
        if (!docId) continue;
        touched.push(docId);
        statements.push({
          params: [docId],
          sql: `DELETE FROM ${docsTable} WHERE doc_id = ?`,
        });
      }
      const upserts = [...(batch.docs ?? []), ...(batch.upserts ?? [])];
      await buildUpsertStatements(upserts, statements, false);
      if (statements.length > 0) {
        await driver.batch(statements);
        emitChange(touched, false);
      }
    },

    queryDocs: async (spec = {}) => {
      assertOpen();
      const { clearance, effLattice } = resolveEffectiveSecurity(
        spec.sensitivityLattice,
        spec.clearance
      );
      const params: SqliteValue[] = [];
      const whereSql = compileWhereFilter(
        spec.where,
        'd',
        genColByPath,
        params
      );
      const orderSql = buildOrderBySql(
        spec.orderBy,
        'd',
        genColByPath,
        'd.updated_at DESC, d.doc_id ASC',
        false
      );
      const offset = parseOffsetCursor(spec.cursor);
      const limit = parseOptionalLimit(spec.limit);

      if (limit === 0) {
        let totalCount: number | undefined;
        if (spec.includeTotal) {
          if (clearance) {
            const allRows = await driver.query(
              `SELECT d.doc_id, d.title, d.body_text, d.tags_json, d.aliases_json, d.properties_json, d.sensitivity_json, d.updated_at, d.version FROM ${docsTable} d WHERE ${whereSql}`,
              params
            );
            totalCount = allRows.filter((row) =>
              isRowCleared(
                rowToDocSummary(row, effLattice),
                clearance,
                effLattice
              )
            ).length;
          } else {
            const countRows = await driver.query<{ readonly cnt: SqliteValue }>(
              `SELECT COUNT(*) AS cnt FROM ${docsTable} d WHERE ${whereSql}`,
              params
            );
            totalCount =
              typeof countRows[0]?.cnt === 'number' ? countRows[0].cnt : 0;
          }
        }
        return {
          items: [],
          nextCursor: null,
          rows: [],
          ...(totalCount !== undefined ? { totalCount } : {}),
        };
      }

      if (!clearance && limit !== undefined) {
        const rows = await driver.query(
          `SELECT d.doc_id, d.title, d.body_text, d.tags_json, d.aliases_json, d.properties_json, d.sensitivity_json, d.updated_at, d.version FROM ${docsTable} d WHERE ${whereSql} ORDER BY ${orderSql} LIMIT ? OFFSET ?`,
          [...params, limit + 1, offset]
        );
        const hasMore = rows.length > limit;
        const pageRows = hasMore ? rows.slice(0, limit) : rows;
        const items = pageRows.map(
          (row) => rowToDocSummary(row, effLattice).summary
        );
        let totalCount: number | undefined;
        if (spec.includeTotal) {
          const countRows = await driver.query<{ readonly cnt: SqliteValue }>(
            `SELECT COUNT(*) AS cnt FROM ${docsTable} d WHERE ${whereSql}`,
            params
          );
          totalCount =
            typeof countRows[0]?.cnt === 'number' ? countRows[0].cnt : 0;
        }
        return {
          items,
          nextCursor: hasMore ? String(offset + items.length) : null,
          rows: items,
          ...(totalCount !== undefined ? { totalCount } : {}),
        };
      }

      const rows = await driver.query(
        `SELECT d.doc_id, d.title, d.body_text, d.tags_json, d.aliases_json, d.properties_json, d.sensitivity_json, d.updated_at, d.version FROM ${docsTable} d WHERE ${whereSql} ORDER BY ${orderSql}`,
        params
      );
      const visible: DocSummary[] = [];
      for (const row of rows) {
        const parsed = rowToDocSummary(row, effLattice);
        if (!isRowCleared(parsed, clearance, effLattice)) continue;
        visible.push(parsed.summary);
      }
      const pageLimit = limit ?? visible.length;
      const pageItems = visible.slice(offset, offset + pageLimit);
      const nextOffset = offset + pageItems.length;
      return {
        items: pageItems,
        nextCursor: nextOffset < visible.length ? String(nextOffset) : null,
        rows: pageItems,
        ...(spec.includeTotal ? { totalCount: visible.length } : {}),
      };
    },

    queryRecords: () => Promise.resolve({ items: [], nextCursor: null }),

    rebuild: async (source) => {
      assertOpen();
      const docs: readonly WorkspaceQueryIngestDoc[] = Array.isArray(source)
        ? source
        : (source as import('../client').Workspace<unknown>)
            .list()
            .map((summary) => ({ summary }));
      const statements: SqliteStatement[] = [
        { sql: `DELETE FROM ${docsTable}` },
      ];
      await buildUpsertStatements(docs, statements, true);
      statements.push({
        params: ['0'],
        sql: `INSERT OR REPLACE INTO ${metaTable} (key, value) VALUES ('needs_rebuild', ?)`,
      });
      await driver.batch(statements);
      needsRebuild = false;
      emitChange([], true);
    },

    searchDocs: async (spec) => {
      assertOpen();
      if (!ftsEnabled) {
        throw new Error('searchDocs requires fts: true on WorkspaceQueryStore');
      }
      const { clearance, effLattice } = resolveEffectiveSecurity(
        spec.sensitivityLattice,
        spec.clearance
      );
      const matchQuery = compileFts5Query(spec.query, {
        fields: spec.fields,
        prefix: spec.prefix,
        tokenizer,
      });
      if (!matchQuery) {
        return {
          hits: [],
          items: [],
          nextCursor: null,
          rows: [],
          ...(spec.includeTotal ? { totalCount: 0 } : {}),
        };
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

      const explicitOffset = parseOptionalOffset(spec.offset);
      const offset = explicitOffset ?? parseOffsetCursor(spec.cursor);
      const limit = parseOptionalLimit(spec.limit);

      const whereParams: SqliteValue[] = [];
      const whereSql = compileWhereFilter(
        spec.where,
        'd',
        genColByPath,
        whereParams
      );
      const orderSql = buildOrderBySql(
        spec.orderBy,
        'd',
        genColByPath,
        'score ASC, d.doc_id ASC',
        true
      );

      const titleW = sanitizeWeight(spec.weights?.title, 1);
      const bodyW = sanitizeWeight(spec.weights?.body, 1);
      const tagsW = sanitizeWeight(spec.weights?.tags, 1);
      const aliasesW = sanitizeWeight(spec.weights?.aliases, 1);

      // When clearance or a row-level where filter is active, never evaluate global FTS5 bm25()
      // in SQL so excluded rows (restricted or other tenants) cannot leak IDF frequencies.
      const useLocalRescore =
        clearance !== undefined || spec.where !== undefined;
      const scoreSelectSql = useLocalRescore
        ? '0 AS score'
        : `bm25(${ftsTable}, ${titleW}, ${bodyW}, ${tagsW}, ${aliasesW}) AS score`;
      const sqlOrderClause = useLocalRescore ? 'd.doc_id ASC' : orderSql;

      const selectSql = `SELECT d.doc_id, d.title, d.body_text, d.tags_json, d.aliases_json, d.properties_json, d.sensitivity_json, d.updated_at, d.version, ${scoreSelectSql}, snippet(${ftsTable}, ?, ?, ?, ?, ?) AS raw_snippet FROM ${ftsTable} JOIN ${docsTable} d ON d.rowid = ${ftsTable}.rowid WHERE ${ftsTable} MATCH ? AND ${whereSql} ORDER BY ${sqlOrderClause}`;
      const selectParams: SqliteValue[] = [
        snippetColIdx,
        SNIPPET_START,
        SNIPPET_END,
        ellipsis,
        maxTokens,
        matchQuery,
        ...whereParams,
      ];

      const rowToHit = (
        row: SqliteRow
      ): {
        readonly cleared: boolean;
        readonly hit: DocSearchHit;
      } => {
        const parsed = rowToDocSummary(row, effLattice);
        const cleared = isRowCleared(parsed, clearance, effLattice);
        const rawSnippet =
          typeof row.raw_snippet === 'string' && row.raw_snippet.length > 0
            ? row.raw_snippet
            : parsed.summary.title;
        const { plain, segments } = parseSnippetSegments(
          rawSnippet,
          highlightStart,
          highlightEnd
        );
        const score = typeof row.score === 'number' ? row.score : 0;
        return {
          cleared,
          hit: {
            docId: parsed.summary.id,
            id: parsed.summary.id,
            properties: parsed.summary.properties,
            score,
            ...(parsed.sensitivity ? { sensitivity: parsed.sensitivity } : {}),
            snippet: plain,
            snippetSegments: segments,
            summary: parsed.summary,
            title: parsed.summary.title,
          },
        };
      };

      if (limit === 0) {
        let totalCount: number | undefined;
        if (spec.includeTotal) {
          if (clearance) {
            const allRows = await driver.query(selectSql, selectParams);
            totalCount = allRows.filter((row) =>
              isRowCleared(
                rowToDocSummary(row, effLattice),
                clearance,
                effLattice
              )
            ).length;
          } else {
            const countRows = await driver.query<{ readonly cnt: SqliteValue }>(
              `SELECT COUNT(*) AS cnt FROM ${ftsTable} JOIN ${docsTable} d ON d.rowid = ${ftsTable}.rowid WHERE ${ftsTable} MATCH ? AND ${whereSql}`,
              [matchQuery, ...whereParams]
            );
            totalCount =
              typeof countRows[0]?.cnt === 'number' ? countRows[0].cnt : 0;
          }
        }
        return {
          hits: [],
          items: [],
          nextCursor: null,
          rows: [],
          ...(totalCount !== undefined ? { totalCount } : {}),
        };
      }

      if (!useLocalRescore && limit !== undefined) {
        const rawRows = await driver.query(`${selectSql} LIMIT ? OFFSET ?`, [
          ...selectParams,
          limit + 1,
          offset,
        ]);
        const hasMore = rawRows.length > limit;
        const pageRows = hasMore ? rawRows.slice(0, limit) : rawRows;
        const pageHits = pageRows.map((row) => rowToHit(row).hit);
        let totalCount: number | undefined;
        if (spec.includeTotal) {
          const countRows = await driver.query<{ readonly cnt: SqliteValue }>(
            `SELECT COUNT(*) AS cnt FROM ${ftsTable} JOIN ${docsTable} d ON d.rowid = ${ftsTable}.rowid WHERE ${ftsTable} MATCH ? AND ${whereSql}`,
            [matchQuery, ...whereParams]
          );
          totalCount =
            typeof countRows[0]?.cnt === 'number' ? countRows[0].cnt : 0;
        }
        return {
          hits: pageHits,
          items: pageHits,
          nextCursor: hasMore ? String(offset + pageHits.length) : null,
          rows: pageHits,
          ...(totalCount !== undefined ? { totalCount } : {}),
        };
      }

      const rawRows = await driver.query(selectSql, selectParams);
      let allHits: DocSearchHit[] = [];
      for (const row of rawRows) {
        const { cleared, hit } = rowToHit(row);
        if (!cleared) continue;
        allHits.push(hit);
      }

      if (useLocalRescore && allHits.length > 0) {
        allHits = rescoreClearedHitsLocally(
          allHits,
          spec.query,
          spec.fields,
          spec.weights
        );
        sortClearedHits(allHits, spec.orderBy);
      }

      const pageLimit = limit ?? allHits.length;
      const pageHits = allHits.slice(offset, offset + pageLimit);
      const nextOffset = offset + pageHits.length;
      return {
        hits: pageHits,
        items: pageHits,
        nextCursor: nextOffset < allHits.length ? String(nextOffset) : null,
        rows: pageHits,
        ...(spec.includeTotal ? { totalCount: allHits.length } : {}),
      };
    },

    status: async () => {
      if (closed) {
        return {
          docCount: 0,
          fts: ftsEnabled,
          ftsEnabled,
          indexGeneration,
          needsRebuild: false,
          recordCount: 0,
          schemaFingerprint,
          schemaVersion: 1,
          state: 'closed',
        };
      }
      let docCount: number;
      if (options.clearance) {
        const effClearance = meetClearance(
          lattice,
          options.clearance,
          undefined
        );
        const rows = await driver.query<{
          readonly sensitivity_json: SqliteValue;
        }>(`SELECT sensitivity_json FROM ${docsTable}`);
        docCount = rows.filter((row) =>
          isRowCleared(
            parseStoredSensitivity(row.sensitivity_json, lattice),
            effClearance,
            lattice
          )
        ).length;
      } else {
        const countRows = await driver.query<{ readonly cnt: SqliteValue }>(
          `SELECT COUNT(*) AS cnt FROM ${docsTable}`
        );
        docCount = typeof countRows[0]?.cnt === 'number' ? countRows[0].cnt : 0;
      }
      return {
        docCount,
        fts: ftsEnabled,
        ftsEnabled,
        indexGeneration,
        needsRebuild,
        recordCount: 0,
        schemaFingerprint,
        schemaVersion: 1,
        state: needsRebuild ? 'needs-rebuild' : 'ready',
      };
    },

    subscribe: (listener) => {
      changeListeners.add(listener);
      return () => {
        changeListeners.delete(listener);
      };
    },

    verifyIntegrity: () => Promise.resolve({ ok: !closed }),
  };
}
