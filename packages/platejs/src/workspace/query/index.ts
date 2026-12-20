import { isSafeObjectKey } from '../../core';
import {
  DEFAULT_SENSITIVITY_LATTICE,
  DEFAULT_SENSITIVITY_PROPERTY,
  type SensitivityLabel,
  type SensitivityLattice,
} from '../../lens/sensitivity';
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
  segmentCjkForFts,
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

function lookupRecordRowField(
  row: QueryRecordRow,
  field: string
): { readonly present: boolean; readonly value: unknown } {
  if (field === 'docId') return { present: true, value: row.docId };
  if (field === 'recordSet') return { present: true, value: row.recordSet };
  if (field === 'recordId' || field === 'id') {
    return { present: true, value: row.recordId };
  }
  const path = field.startsWith('data.') ? field.slice('data.'.length) : field;
  const segs = path.split('.');
  let cur: unknown = row.data;
  for (const seg of segs) {
    if (
      !cur ||
      typeof cur !== 'object' ||
      Array.isArray(cur) ||
      !Object.hasOwn(cur, seg)
    ) {
      return { present: false, value: undefined };
    }
    cur = (cur as Record<string, unknown>)[seg];
  }
  return { present: cur !== undefined, value: cur };
}

/** Evaluates a `RecordFilter` over a `QueryRecordRow` in memory with 2-valued SQLite parity. */
export function evaluateRecordFilter(
  row: QueryRecordRow,
  filter: RecordFilter
): boolean {
  switch (filter.op) {
    case 'and': {
      return filter.filters.every((child) => evaluateRecordFilter(row, child));
    }
    case 'or': {
      return filter.filters.some((child) => evaluateRecordFilter(row, child));
    }
    case 'not': {
      return !evaluateRecordFilter(row, filter.filter);
    }
    case 'exists': {
      const { present, value } = lookupRecordRowField(row, filter.field);
      const exists = present && value !== null && value !== undefined;
      return filter.value === false ? !exists : exists;
    }
    case 'eq': {
      const { present, value } = lookupRecordRowField(row, filter.field);
      if (filter.value === null) return !present || value === null;
      return present && value === filter.value;
    }
    case 'neq': {
      const { present, value } = lookupRecordRowField(row, filter.field);
      if (filter.value === null) return present && value !== null;
      return present && value !== null && value !== filter.value;
    }
    case 'gt':
    case 'gte':
    case 'lt':
    case 'lte': {
      const { present, value } = lookupRecordRowField(row, filter.field);
      if (!present || value === null || filter.value === null) return false;
      if (typeof value !== typeof filter.value) return false;
      if (typeof value !== 'number' && typeof value !== 'string') return false;
      const rhs = filter.value as number | string;
      if (filter.op === 'gt') return value > rhs;
      if (filter.op === 'gte') return value >= rhs;
      if (filter.op === 'lt') return value < rhs;
      return value <= rhs;
    }
    case 'in': {
      const { present, value } = lookupRecordRowField(row, filter.field);
      if (!present) return false;
      return filter.values.some((candidate) => candidate === value);
    }
    case 'contains': {
      const { present, value } = lookupRecordRowField(row, filter.field);
      if (!present) return false;
      if (Array.isArray(value)) {
        return value.some((item) => item === filter.value);
      }
      if (typeof value === 'string' && typeof filter.value === 'string') {
        return value.includes(filter.value);
      }
      return false;
    }
    default: {
      return false;
    }
  }
}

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
  const recordsTable = `${prefix}records`;

  const {
    genColByPath,
    needsRebuild: initialRebuild,
    recordGenColByPath,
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
        (typeof props.updatedAt === 'number' ? props.updatedAt : 0);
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
        'fts_title = excluded.fts_title',
        ...(hasExplicitBody
          ? ['body_text = excluded.body_text', 'fts_body = excluded.fts_body']
          : []),
        ...(hasTags
          ? [
              'tags_text = excluded.tags_text',
              'fts_tags = excluded.fts_tags',
              'tags_json = excluded.tags_json',
            ]
          : []),
        ...(hasAliases
          ? [
              'aliases_text = excluded.aliases_text',
              'fts_aliases = excluded.fts_aliases',
              'aliases_json = excluded.aliases_json',
            ]
          : []),
        'properties_json = excluded.properties_json',
        'summary_json = excluded.summary_json',
        ...(keepCorruptedExisting
          ? []
          : ['sensitivity_json = excluded.sensitivity_json']),
        'updated_at = excluded.updated_at',
        ...(hasVersion ? ['version = excluded.version'] : []),
      ];

      const summaryJson = JSON.stringify({
        aliases,
        ...(bodyText ? { bodyText } : {}),
        docId,
        id: docId,
        properties: props,
        tags,
        title,
        updatedAt,
        version,
      });

      const tagsText = tags.join(' ');
      const aliasesText = aliases.join(' ');
      const segFts = (v: string) =>
        tokenizer === 'trigram' ? v : segmentCjkForFts(v);

      statements.push({
        params: [
          docId,
          title,
          bodyText,
          tagsText,
          aliasesText,
          segFts(title),
          segFts(bodyText),
          segFts(tagsText),
          segFts(aliasesText),
          JSON.stringify(tags),
          JSON.stringify(aliases),
          JSON.stringify(props),
          summaryJson,
          sensitivity ? JSON.stringify(sensitivity) : null,
          updatedAt,
          version,
        ],
        sql: `INSERT INTO ${docsTable} (doc_id, title, body_text, tags_text, aliases_text, fts_title, fts_body, fts_tags, fts_aliases, tags_json, aliases_json, properties_json, summary_json, sensitivity_json, updated_at, version)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(doc_id) DO UPDATE SET
  ${updateClauses.join(',\n  ')}`,
      });

      const syncRecordsMap = (
        records: Readonly<Record<string, Readonly<Record<string, unknown>>>>
      ) => {
        if (!isRebuild) {
          statements.push({
            params: [docId],
            sql: `DELETE FROM ${recordsTable} WHERE doc_id = ?`,
          });
        }
        const sensJson = sensitivity ? JSON.stringify(sensitivity) : null;
        for (const [recordSet, entries] of Object.entries(records)) {
          if (
            !entries ||
            typeof entries !== 'object' ||
            Array.isArray(entries)
          ) {
            continue;
          }
          for (const [recordId, data] of Object.entries(entries)) {
            if (!data || typeof data !== 'object' || Array.isArray(data)) {
              continue;
            }
            statements.push({
              params: [
                docId,
                recordSet,
                recordId,
                JSON.stringify(data),
                sensJson,
              ],
              sql: `INSERT OR REPLACE INTO ${recordsTable} (doc_id, record_set, record_id, data_json, sensitivity_json)
VALUES (?, ?, ?, ?, ?)`,
            });
          }
        }
      };

      if (item.recordSync && typeof item.recordSync === 'object') {
        if (item.recordSync.kind === 'clear') {
          statements.push({
            params: [docId],
            sql: `DELETE FROM ${recordsTable} WHERE doc_id = ?`,
          });
        } else if (item.recordSync.kind === 'replace') {
          syncRecordsMap(item.recordSync.records ?? {});
        }
      } else if (item.recordSync === true && item.document?.records) {
        syncRecordsMap(item.document.records);
      }
    }
  };

  const readRecordFieldValue = (
    row: QueryRecordRow,
    field: string
  ): unknown => {
    if (field === 'docId') return row.docId;
    if (field === 'recordSet') return row.recordSet;
    if (field === 'recordId' || field === 'id') return row.recordId;
    if (field.startsWith('data.')) {
      const segs = field.slice('data.'.length).split('.');
      let cur: unknown = row.data;
      for (const seg of segs) {
        if (!cur || typeof cur !== 'object' || Array.isArray(cur)) {
          return undefined;
        }
        cur = (cur as Record<string, unknown>)[seg];
      }
      return cur;
    }
    return undefined;
  };

  const queryFilteredRecordRows = async (spec: {
    readonly clearance?: SensitivityLabel;
    readonly docId?: import('../types').DocId;
    readonly orderBy?: readonly QuerySortSpec[];
    readonly recordSet?: string;
    readonly sensitivityLattice?: SensitivityLattice;
    readonly where?: RecordFilter;
  }): Promise<QueryRecordRow[]> => {
    const { clearance, effLattice } = resolveEffectiveSecurity(
      spec.sensitivityLattice,
      spec.clearance
    );
    const params: SqliteValue[] = [];
    const clauses: string[] = [];
    if (spec.recordSet !== undefined) {
      clauses.push('r.record_set = ?');
      params.push(spec.recordSet);
    }
    if (spec.docId !== undefined) {
      clauses.push('r.doc_id = ?');
      params.push(spec.docId);
    }
    const whereClause = compileWhereFilter(
      spec.where,
      'r',
      recordGenColByPath,
      params,
      0,
      'records'
    );
    clauses.push(whereClause);
    const orderSql = buildOrderBySql(
      spec.orderBy,
      'r',
      recordGenColByPath,
      'r.doc_id ASC, r.record_set ASC, r.record_id ASC',
      false,
      'records'
    );
    const rawRows = await driver.query<{
      readonly data_json: SqliteValue;
      readonly doc_id: SqliteValue;
      readonly record_id: SqliteValue;
      readonly record_set: SqliteValue;
      readonly sensitivity_json: SqliteValue;
    }>(
      `SELECT r.doc_id, r.record_set, r.record_id, r.data_json, r.sensitivity_json FROM ${recordsTable} r WHERE ${clauses.join(' AND ')} ORDER BY ${orderSql}`,
      params
    );
    const out: QueryRecordRow[] = [];
    for (const raw of rawRows) {
      if (
        typeof raw.doc_id !== 'string' ||
        typeof raw.record_set !== 'string' ||
        typeof raw.record_id !== 'string'
      ) {
        continue;
      }
      const parsedSens = parseStoredSensitivity(
        raw.sensitivity_json,
        effLattice
      );
      if (!isRowCleared(parsedSens, clearance, effLattice)) continue;
      let data: Record<string, unknown> = {};
      if (typeof raw.data_json === 'string') {
        try {
          const parsed: unknown = JSON.parse(raw.data_json);
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            data = parsed as Record<string, unknown>;
          }
        } catch {
          data = {};
        }
      }
      out.push({
        data,
        docId: (parseDocId(raw.doc_id) ??
          raw.doc_id) as import('../types').DocId,
        recordId: raw.record_id,
        recordSet: raw.record_set,
        ...(parsedSens.sensitivity
          ? { sensitivity: parsedSens.sensitivity }
          : {}),
      });
    }
    return out;
  };

  return {
    aggregateRecords: async (spec) => {
      assertOpen();
      const rows = await queryFilteredRecordRows(spec);
      const groupBy = spec.groupBy ?? [];
      if (rows.length === 0) {
        return { groups: [] };
      }

      const buckets = new Map<
        string,
        {
          readonly groupKeys: unknown[];
          readonly missingMask: number;
          readonly rows: QueryRecordRow[];
        }
      >();
      for (const row of rows) {
        const groupKeys: unknown[] = [];
        let missingMask = 0;
        for (let i = 0; i < groupBy.length; i += 1) {
          const val = readRecordFieldValue(row, groupBy[i]);
          if (val === undefined) {
            missingMask |= 1 << i;
            groupKeys.push(null);
          } else {
            groupKeys.push(val);
          }
        }
        const key = JSON.stringify(groupKeys);
        const existing = buckets.get(key);
        if (existing) {
          existing.rows.push(row);
        } else {
          buckets.set(key, { groupKeys, missingMask, rows: [row] });
        }
      }

      const groups: RecordAggregateGroup[] = [];
      for (const [key, bucket] of buckets) {
        const metrics: Record<string, unknown> = {};
        for (const metric of spec.aggregates) {
          const metricField = metric.field;
          const values = metricField
            ? bucket.rows
                .map((r) => readRecordFieldValue(r, metricField))
                .filter((v) => v !== undefined && v !== null)
            : bucket.rows;
          switch (metric.fn) {
            case 'count': {
              metrics[metric.as] = values.length;
              break;
            }
            case 'countDistinct': {
              const seen = new Set(values.map((v) => JSON.stringify(v)));
              metrics[metric.as] = seen.size;
              break;
            }
            case 'sum': {
              const nums = values.filter(
                (v): v is number => typeof v === 'number' && Number.isFinite(v)
              );
              metrics[metric.as] =
                nums.length > 0 ? nums.reduce((a, b) => a + b, 0) : 0;
              break;
            }
            case 'avg': {
              const nums = values.filter(
                (v): v is number => typeof v === 'number' && Number.isFinite(v)
              );
              metrics[metric.as] =
                nums.length > 0
                  ? nums.reduce((a, b) => a + b, 0) / nums.length
                  : null;
              break;
            }
            case 'min': {
              if (values.length === 0) {
                metrics[metric.as] = null;
              } else {
                metrics[metric.as] = values.reduce((best, cur) =>
                  (cur as number | string) < (best as number | string)
                    ? cur
                    : best
                );
              }
              break;
            }
            case 'max': {
              if (values.length === 0) {
                metrics[metric.as] = null;
              } else {
                metrics[metric.as] = values.reduce((best, cur) =>
                  (cur as number | string) > (best as number | string)
                    ? cur
                    : best
                );
              }
              break;
            }
          }
        }
        groups.push({
          count: bucket.rows.length,
          groupKeys: bucket.groupKeys,
          groupingMask: 0,
          key,
          metrics,
          missingMask: bucket.missingMask,
        });
      }

      const limit = parseOptionalLimit(spec.limit);
      return {
        groups: limit !== undefined ? groups.slice(0, limit) : groups,
      };
    },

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

    queryRecords: async (spec = {}) => {
      assertOpen();
      const visible = await queryFilteredRecordRows(spec);
      const offset = parseOffsetCursor(spec.cursor);
      const limit = parseOptionalLimit(spec.limit);
      const pageLimit = limit ?? visible.length;
      const items = visible.slice(offset, offset + pageLimit);
      const nextOffset = offset + items.length;
      return {
        items,
        nextCursor: nextOffset < visible.length ? String(nextOffset) : null,
        ...(spec.includeTotal ? { totalCount: visible.length } : {}),
      };
    },

    rebuild: async (source) => {
      assertOpen();
      await initializeQuerySchema({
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
      const docs: WorkspaceQueryIngestDoc[] = [];
      if (Array.isArray(source)) {
        for (const item of source) docs.push(item);
      } else {
        const workspace = source as import('../client').Workspace<unknown>;
        for (const summary of workspace.list()) {
          const document = await workspace.readDocument(summary.id);
          docs.push({
            summary,
            ...(document ? { document, recordSync: true } : {}),
          });
        }
      }
      const statements: SqliteStatement[] = [
        { sql: `DELETE FROM ${docsTable}` },
        { sql: `DELETE FROM ${recordsTable}` },
        ...(ftsEnabled ? [{ sql: `DELETE FROM ${ftsTable}` }] : []),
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
          indexGeneration,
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
          indexGeneration,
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
          indexGeneration,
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
        indexGeneration,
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
      const recCountRows = await driver.query<{ readonly cnt: SqliteValue }>(
        `SELECT COUNT(*) AS cnt FROM ${recordsTable}`
      );
      const recordCount =
        typeof recCountRows[0]?.cnt === 'number' ? recCountRows[0].cnt : 0;
      return {
        docCount,
        fts: ftsEnabled,
        ftsEnabled,
        indexGeneration,
        needsRebuild,
        recordCount,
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

export * from '../search';
