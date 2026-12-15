import { isSafeObjectKey } from '../../core';
import {
  DEFAULT_SENSITIVITY_LATTICE,
  DEFAULT_SENSITIVITY_PROPERTY,
  type SensitivityLabel,
  type SensitivityLattice,
} from '../../core/sensitivity';
import { type DocSummary, parseDocId } from '../types';
import {
  compileFts5Query,
  computeScopeTokens,
  extractScopeFilterTokens,
  parseSnippetSegments,
  rescoreClearedHitsLocally,
  resolveSnippetColumnIndices,
  sanitizeWeight,
} from './fts';
import {
  extractDocumentBodyText,
  initializeQuerySchema,
  meetClearance,
  resolveIngestSensitivity,
  rowToDocSummary,
} from './schema';
import {
  buildOrderBySql,
  compileWhereFilter,
  validateJsonPath,
} from './sql-filter';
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
  QuerySortSpec,
  SqliteQueryDriver,
  SqliteRow,
  SqliteStatement,
  SqliteValue,
  WorkspaceQueryIngestBatch,
  WorkspaceQueryIngestDoc,
  WorkspaceQueryStore,
  WorkspaceQueryStoreStatus,
} from './types';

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
  QuerySortSpec,
  SqliteQueryDriver,
  SqliteRow,
  SqliteStatement,
  SqliteValue,
  WorkspaceQueryIngestBatch,
  WorkspaceQueryIngestDoc,
  WorkspaceQueryStore,
  WorkspaceQueryStoreStatus,
};
export { compileFts5Query, extractDocumentBodyText };

const TABLE_PREFIX_RE = /^[A-Za-z_][A-Za-z0-9_]{0,31}$/;
const ALLOWED_TOKENIZERS = new Set<FtsTokenizerSpec>([
  'porter',
  'trigram',
  'unicode61',
]);

function parseOffsetCursor(cursor: string | undefined): number {
  if (!cursor) return 0;
  const n = Number.parseInt(cursor, 10);
  return Number.isSafeInteger(n) && n >= 0 ? n : 0;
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
 * columns (`docs` & `records`), B-tree indexes, FTS5 full-text search with scoped
 * filter tokens, and fail-closed sensitivity clearance.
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
  const { driver } = options;

  const ftsFilterFields =
    ftsEnabled && tokenizer !== 'trigram' && options.ftsFilterFields
      ? options.ftsFilterFields.slice(0, 32).filter((f) => {
          validateJsonPath(f, 'properties.');
          return true;
        })
      : [];
  const ftsFilterFieldSet = new Set(ftsFilterFields);

  const docsTable = `${prefix}docs`;
  const recordsTable = `${prefix}records`;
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
    ftsFilterFields,
    ftsTable,
    generatedColumns: options.generatedColumns,
    labelProperty,
    lattice,
    metaTable,
    options,
    prefix,
    recordsTable,
    tokenizer,
  });

  let needsRebuild = initialRebuild;
  let closed = false;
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

  let snippetMarkerSeq = 0;

  const buildUpsertStatements = (
    upserts: readonly WorkspaceQueryIngestDoc[],
    statements: SqliteStatement[],
    existingSensByDocId?: ReadonlyMap<string, SensitivityLabel>
  ): void => {
    for (const item of upserts) {
      const rawId = item.id ?? item.docId ?? item.summary?.id;
      const docId = parseDocId(rawId);
      if (!docId) {
        throw new TypeError(`Invalid docId "${String(rawId)}" in ingest batch`);
      }
      const props = item.properties ?? item.summary?.properties ?? {};
      const title = item.title ?? item.summary?.title ?? '';
      const tags = item.tags ?? item.summary?.tags ?? [];
      const aliases = item.aliases ?? item.summary?.aliases ?? [];
      const hasExplicitBody =
        item.bodyText !== undefined ||
        item.summary?.bodyText !== undefined ||
        item.document !== undefined;
      const bodyText =
        item.bodyText ??
        item.summary?.bodyText ??
        (item.document
          ? options.bodyTextExtractor
            ? options.bodyTextExtractor(item.document, docId)
            : extractDocumentBodyText(item.document)
          : '');
      const rawUpdatedAt =
        item.updatedAt ??
        item.summary?.updatedAt ??
        (typeof props.updatedAt === 'number' ? props.updatedAt : Date.now());
      const rawVersion = item.version ?? item.summary?.version ?? 0;
      const updatedAt = assertFiniteIntField(rawUpdatedAt, 'updatedAt');
      const version = assertFiniteIntField(rawVersion, 'version');
      let sensitivity = resolveIngestSensitivity(
        item,
        props,
        lattice,
        labelProperty
      );
      // Never downgrade sensitivity on a metadata-only update that omits `document`.
      if (item.document === undefined && existingSensByDocId) {
        const prior = existingSensByDocId.get(docId);
        if (prior) {
          sensitivity = sensitivity ? lattice.join(prior, sensitivity) : prior;
        }
      }
      const scopeTokens = computeScopeTokens(props, ftsFilterFields);

      const updateBodyClause = hasExplicitBody
        ? 'body_text = excluded.body_text,'
        : '';
      const updateSensitivityClause =
        item.document !== undefined
          ? 'sensitivity_json = excluded.sensitivity_json,'
          : `sensitivity_json = COALESCE(excluded.sensitivity_json, ${docsTable}.sensitivity_json),`;
      statements.push({
        params: [
          docId,
          title,
          bodyText,
          tags.join(' '),
          aliases.join(' '),
          scopeTokens,
          JSON.stringify(tags),
          JSON.stringify(aliases),
          JSON.stringify(props),
          sensitivity ? JSON.stringify(sensitivity) : null,
          updatedAt,
          version,
        ],
        sql: `INSERT INTO ${docsTable} (doc_id, title, body_text, tags_text, aliases_text, scope_tokens, tags_json, aliases_json, properties_json, sensitivity_json, updated_at, version)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(doc_id) DO UPDATE SET
  title = excluded.title,
  ${updateBodyClause}
  tags_text = excluded.tags_text,
  aliases_text = excluded.aliases_text,
  scope_tokens = excluded.scope_tokens,
  tags_json = excluded.tags_json,
  aliases_json = excluded.aliases_json,
  properties_json = excluded.properties_json,
  ${updateSensitivityClause}
  updated_at = excluded.updated_at,
  version = excluded.version`,
      });

      if (item.document !== undefined) {
        statements.push({
          params: [docId],
          sql: `DELETE FROM ${recordsTable} WHERE doc_id = ?`,
        });
        const docRecords = item.document.records;
        if (docRecords) {
          for (const col of Object.keys(docRecords)) {
            if (!isSafeObjectKey(col) || !Object.hasOwn(docRecords, col)) {
              continue;
            }
            const colMap = docRecords[col];
            for (const recId of Object.keys(colMap)) {
              if (!isSafeObjectKey(recId) || !Object.hasOwn(colMap, recId)) {
                continue;
              }
              statements.push({
                params: [docId, col, recId, JSON.stringify(colMap[recId])],
                sql: `INSERT INTO ${recordsTable} (doc_id, collection, record_id, data_json) VALUES (?, ?, ?, ?)`,
              });
            }
          }
        }
      }
    }
  };

  return {
    close: async () => {
      if (closed) return;
      closed = true;
      await driver.close?.();
    },

    ingest: async (batch) => {
      assertOpen();
      const statements: SqliteStatement[] = [];
      const removeIds = [...(batch.removes ?? []), ...(batch.deletes ?? [])];
      for (const rawId of removeIds) {
        const docId = parseDocId(rawId);
        if (!docId) continue;
        statements.push(
          {
            params: [docId],
            sql: `DELETE FROM ${docsTable} WHERE doc_id = ?`,
          },
          {
            params: [docId],
            sql: `DELETE FROM ${recordsTable} WHERE doc_id = ?`,
          }
        );
      }
      const upserts = [...(batch.docs ?? []), ...(batch.upserts ?? [])];
      const existingSensByDocId = new Map<string, SensitivityLabel>();
      const metadataOnlyIds = new Set<string>();
      for (const item of upserts) {
        if (item.document === undefined) {
          const id = parseDocId(item.id ?? item.docId ?? item.summary?.id);
          if (id) metadataOnlyIds.add(id);
        }
      }
      if (metadataOnlyIds.size > 0) {
        const idList = [...metadataOnlyIds];
        const placeholders = idList.map(() => '?').join(', ');
        const existingRows = await driver.query<{
          readonly doc_id: SqliteValue;
          readonly sensitivity_json: SqliteValue;
        }>(
          `SELECT doc_id, sensitivity_json FROM ${docsTable} WHERE doc_id IN (${placeholders})`,
          idList
        );
        for (const row of existingRows) {
          if (
            typeof row.doc_id === 'string' &&
            typeof row.sensitivity_json === 'string' &&
            row.sensitivity_json.length > 0
          ) {
            try {
              existingSensByDocId.set(
                row.doc_id,
                lattice.normalize(JSON.parse(row.sensitivity_json))
              );
            } catch {
              existingSensByDocId.set(row.doc_id, lattice.top);
            }
          }
        }
      }
      buildUpsertStatements(upserts, statements, existingSensByDocId);
      if (statements.length > 0) {
        statements.push({
          params: ['0'],
          sql: `INSERT OR REPLACE INTO ${metaTable} (key, value) VALUES ('needs_rebuild', ?)`,
        });
        await driver.batch(statements);
        needsRebuild = false;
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
      const limit =
        spec.limit !== undefined && Number.isFinite(spec.limit)
          ? Math.max(0, Math.floor(spec.limit))
          : undefined;

      if (limit === 0) {
        let totalCount: number | undefined;
        if (spec.includeTotal) {
          if (clearance) {
            const allRows = await driver.query(
              `SELECT d.doc_id, d.title, d.body_text, d.tags_json, d.aliases_json, d.properties_json, d.sensitivity_json, d.updated_at, d.version FROM ${docsTable} d WHERE ${whereSql}`,
              params
            );
            totalCount = allRows.filter((row) => {
              const { sensitivity } = rowToDocSummary(row, effLattice);
              return (
                !sensitivity || effLattice.dominates(clearance, sensitivity)
              );
            }).length;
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
        const { sensitivity, summary } = rowToDocSummary(row, effLattice);
        if (
          clearance &&
          sensitivity &&
          !effLattice.dominates(clearance, sensitivity)
        ) {
          continue;
        }
        visible.push(summary);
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

    rebuild: async (docs) => {
      assertOpen();
      const statements: SqliteStatement[] = [
        { sql: `DELETE FROM ${docsTable}` },
        { sql: `DELETE FROM ${recordsTable}` },
      ];
      buildUpsertStatements(docs, statements);
      statements.push({
        params: ['0'],
        sql: `INSERT OR REPLACE INTO ${metaTable} (key, value) VALUES ('needs_rebuild', ?)`,
      });
      await driver.batch(statements);
      needsRebuild = false;
    },

    searchDocs: async (spec) => {
      assertOpen();
      if (!ftsEnabled) {
        throw new Error('searchDocs requires fts: true on WorkspaceQueryStore');
      }
      if (
        spec.offset !== undefined &&
        (typeof spec.offset !== 'number' ||
          !Number.isFinite(spec.offset) ||
          spec.offset < 0)
      ) {
        throw new RangeError(
          `Invalid search offset "${String(spec.offset)}": expected non-negative finite number`
        );
      }
      if (
        spec.limit !== undefined &&
        (typeof spec.limit !== 'number' ||
          Number.isNaN(spec.limit) ||
          spec.limit < 0)
      ) {
        throw new RangeError(
          `Invalid search limit "${String(spec.limit)}": expected non-negative number`
        );
      }
      const { clearance, effLattice } = resolveEffectiveSecurity(
        spec.sensitivityLattice,
        spec.clearance
      );
      const effectiveFields: readonly DocSearchField[] =
        spec.fields && spec.fields.length > 0
          ? spec.fields
          : ['title', 'body', 'tags', 'aliases'];
      const baseMatch = compileFts5Query(spec.query, {
        fields: effectiveFields,
        prefix: spec.prefix,
        tokenizer,
      });
      if (!baseMatch) {
        return {
          hits: [],
          items: [],
          nextCursor: null,
          rows: [],
          ...(spec.includeTotal ? { totalCount: 0 } : {}),
        };
      }

      const scopeTokens = extractScopeFilterTokens(
        spec.where,
        ftsFilterFieldSet
      );
      const matchQuery =
        scopeTokens.length > 0
          ? `(${baseMatch}) AND scope_tokens : (${scopeTokens.map((t) => `"${t}"`).join(' ')})`
          : baseMatch;

      snippetMarkerSeq += 1;
      const startMarker = `\uE001_${snippetMarkerSeq}_`;
      const endMarker = `\uE002_${snippetMarkerSeq}_`;
      const snippetCols = resolveSnippetColumnIndices(spec.fields);
      const ellipsis = spec.snippet?.ellipsis ?? '...';
      const maxTokens = Math.max(
        1,
        Math.min(64, Math.floor(spec.snippet?.maxTokens ?? 16))
      );
      const highlightStart = spec.snippet?.highlightStart ?? '';
      const highlightEnd = spec.snippet?.highlightEnd ?? '';

      const snippetParams: SqliteValue[] = [];
      const snippetExprs = snippetCols.map((colIdx, idx) => {
        snippetParams.push(startMarker, endMarker, ellipsis, maxTokens);
        return `snippet(${ftsTable}, ${colIdx}, ?, ?, ?, ?) AS raw_snip_${idx}`;
      });

      const whereParams: SqliteValue[] = [matchQuery];
      const whereSql = compileWhereFilter(
        spec.where,
        'd',
        genColByPath,
        whereParams
      );
      const params: SqliteValue[] = [...snippetParams, ...whereParams];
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
      const bm25Expr = `bm25(${ftsTable}, ${titleW}, ${bodyW}, ${tagsW}, ${aliasesW}, 0)`;

      const offset =
        spec.offset !== undefined
          ? Math.floor(spec.offset)
          : parseOffsetCursor(spec.cursor);
      const limit =
        spec.limit !== undefined && Number.isFinite(spec.limit)
          ? Math.max(0, Math.floor(spec.limit))
          : undefined;

      const selectPrefix = `SELECT d.doc_id, d.title, d.body_text, d.tags_json, d.aliases_json, d.properties_json, d.sensitivity_json, d.updated_at, d.version, ${bm25Expr} AS score, ${snippetExprs.join(', ')} FROM ${ftsTable} JOIN ${docsTable} d ON d.rowid = ${ftsTable}.rowid WHERE ${ftsTable} MATCH ? AND ${whereSql} ORDER BY ${orderSql}`;

      const rowToHit = (
        row: SqliteRow
      ): {
        readonly hit: DocSearchHit;
        readonly sensitivity: SensitivityLabel | undefined;
      } => {
        const { sensitivity, summary } = rowToDocSummary(row, effLattice);
        let pickedSnippet = '';
        let firstNonEmpty = '';
        for (let idx = 0; idx < snippetCols.length; idx += 1) {
          const candidate = row[`raw_snip_${idx}`];
          if (typeof candidate !== 'string' || candidate.length === 0) continue;
          if (!firstNonEmpty) firstNonEmpty = candidate;
          if (candidate.includes(startMarker)) {
            pickedSnippet = candidate;
            break;
          }
        }
        const rawSnippet = pickedSnippet || firstNonEmpty || summary.title;
        const { plain, segments } = parseSnippetSegments(
          rawSnippet,
          highlightStart,
          highlightEnd,
          startMarker,
          endMarker
        );
        const score = typeof row.score === 'number' ? row.score : 0;
        return {
          hit: {
            docId: summary.id,
            id: summary.id,
            properties: summary.properties,
            score,
            ...(sensitivity ? { sensitivity } : {}),
            snippet: plain,
            snippetSegments: segments,
            summary,
            title: summary.title,
          },
          sensitivity,
        };
      };

      if (limit === 0) {
        let totalCount: number | undefined;
        if (spec.includeTotal) {
          const allRows = await driver.query(selectPrefix, params);
          totalCount = clearance
            ? allRows.filter((row) => {
                const { sensitivity } = rowToDocSummary(row, effLattice);
                return (
                  !sensitivity || effLattice.dominates(clearance, sensitivity)
                );
              }).length
            : allRows.length;
        }
        return {
          hits: [],
          items: [],
          nextCursor: null,
          rows: [],
          ...(totalCount !== undefined ? { totalCount } : {}),
        };
      }

      // Rescore locally whenever clearance OR a where filter is active so hidden/other-tenant
      // documents cannot leak term frequencies via global SQLite FTS5 BM25 IDF.
      const needsLocalRescore = Boolean(clearance || spec.where);

      if (!needsLocalRescore && limit !== undefined) {
        const rawRows = await driver.query(`${selectPrefix} LIMIT ? OFFSET ?`, [
          ...params,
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
            whereParams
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

      const rawRows = await driver.query(selectPrefix, params);
      let allHits: DocSearchHit[] = [];
      for (const row of rawRows) {
        const { hit, sensitivity } = rowToHit(row);
        if (
          clearance &&
          sensitivity &&
          !effLattice.dominates(clearance, sensitivity)
        ) {
          continue;
        }
        allHits.push(hit);
      }

      if (needsLocalRescore && allHits.length > 0) {
        allHits = rescoreClearedHitsLocally(allHits, spec.query, spec.weights);
        const sortsByScore =
          !spec.orderBy ||
          spec.orderBy.length === 0 ||
          spec.orderBy[0]?.field === 'score';
        if (sortsByScore) {
          const desc = spec.orderBy?.[0]?.direction === 'desc';
          allHits.sort((a, b) =>
            desc
              ? b.score - a.score || a.id.localeCompare(b.id)
              : a.score - b.score || a.id.localeCompare(b.id)
          );
        }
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
          needsRebuild: false,
          schemaFingerprint,
          state: 'closed',
        };
      }
      const countRows = await driver.query<{ readonly cnt: SqliteValue }>(
        `SELECT COUNT(*) AS cnt FROM ${docsTable}`
      );
      const docCount =
        typeof countRows[0]?.cnt === 'number' ? countRows[0].cnt : 0;
      return {
        docCount,
        fts: ftsEnabled,
        needsRebuild,
        schemaFingerprint,
        state: needsRebuild ? 'needs-rebuild' : 'ready',
      };
    },
  };
}
