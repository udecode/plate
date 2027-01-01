import {
  DEFAULT_SENSITIVITY_LATTICE,
  DEFAULT_SENSITIVITY_PROPERTY,
} from '../../lens/sensitivity';
import { type DocId, parseDocId } from '../types';
import { isSafeObjectKey } from '../value-utils.internal';
import {
  type QueryStoreReadContext,
  queryDocsImpl,
  resolveTotalCount,
  searchDocsImpl,
} from './docs';
import { compileFts5Query } from './full-text';
import {
  type QueryStoreIngestContext,
  ingestBatch,
  rebuildStore,
} from './ingest';
import { aggregateRecordsImpl, queryRecordsImpl } from './records';
import { initializeQuerySchema, validateJsonPath } from './sql-schema';
import {
  extractDocumentBodyText,
  isRowCleared,
  meetClearance,
  parseStoredSensitivity,
} from './sql-security';
import type {
  CreateWorkspaceQueryStoreOptions,
  FtsTokenizerSpec,
  SqliteValue,
  WorkspaceQueryChangeEvent,
  WorkspaceQueryStore,
} from './types';

export { evaluateRecordFilter } from './records';

export * from './search-text';

export type * from './types';

export { compileFts5Query, extractDocumentBodyText };

const TABLE_PREFIX_RE = /^[A-Za-z_][A-Za-z0-9_]{0,31}$/;
const ALLOWED_TOKENIZERS = new Set<FtsTokenizerSpec>([
  'porter',
  'trigram',
  'unicode61',
]);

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

  const initialize = () =>
    initializeQuerySchema({
      ftsEnabled,
      labelProperty,
      lattice,
      options,
      prefix,
      tokenizer,
    });

  const {
    genColByPath,
    needsRebuild: initialRebuild,
    recordGenColByPath,
    schemaFingerprint,
  } = await initialize();

  let needsRebuild = initialRebuild;
  let closed = false;
  let indexGeneration = 0;
  const changeListeners = new Set<(event: WorkspaceQueryChangeEvent) => void>();
  const emitChange = (changedDocIds: readonly DocId[], rebuilt: boolean) => {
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

  const baseCtx = {
    docsTable,
    driver,
    ftsEnabled,
    ftsTable,
    lattice,
    recordsTable,
    tokenizer,
  };
  const ingestCtx: QueryStoreIngestContext = {
    ...baseCtx,
    bodyTextExtractor: options.bodyTextExtractor,
    labelProperty,
    metaTable,
  };
  const readCtx: QueryStoreReadContext = {
    ...baseCtx,
    genColByPath,
    getIndexGeneration: () => indexGeneration,
    recordGenColByPath,
    storeClearance: options.clearance,
  };

  return {
    aggregateRecords: (spec) => {
      assertOpen();
      return aggregateRecordsImpl(readCtx, spec);
    },
    attach: (source) =>
      source.subscribe((id) => {
        const docId = parseDocId(id);
        emitChange(docId ? [docId] : [], false);
      }),
    close: async () => {
      if (closed) return;
      closed = true;
      changeListeners.clear();
      await driver.close?.();
    },
    flush: () => Promise.resolve(),
    ingest: async (batch) => {
      assertOpen();
      const { changedDocIds, ran } = await ingestBatch(ingestCtx, batch);
      if (ran) emitChange(changedDocIds, false);
    },
    queryDocs: (spec) => {
      assertOpen();
      return queryDocsImpl(readCtx, spec);
    },
    queryRecords: (spec) => {
      assertOpen();
      return queryRecordsImpl(readCtx, spec);
    },
    rebuild: async (source) => {
      assertOpen();
      await rebuildStore(ingestCtx, initialize, source);
      needsRebuild = false;
      emitChange([], true);
    },
    searchDocs: (spec) => {
      assertOpen();
      return searchDocsImpl(readCtx, spec);
    },
    status: async () => {
      const base = {
        fts: ftsEnabled,
        ftsEnabled,
        indexGeneration,
        schemaFingerprint,
        schemaVersion: 1,
      };
      if (closed) {
        return {
          ...base,
          docCount: 0,
          needsRebuild: false,
          recordCount: 0,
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
        docCount = await resolveTotalCount(
          driver,
          `SELECT COUNT(*) AS cnt FROM ${docsTable}`
        );
      }
      const recordCount = await resolveTotalCount(
        driver,
        `SELECT COUNT(*) AS cnt FROM ${recordsTable}`
      );
      return {
        ...base,
        docCount,
        needsRebuild,
        recordCount,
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
