import {
  DEFAULT_SENSITIVITY_LATTICE,
  DEFAULT_SENSITIVITY_PROPERTY,
} from '../../lens/sensitivity';
import { type DocId, parseDocId } from '../types';
import { isSafeObjectKey } from '../value-utils.internal';
import { type QueryStore, countRows, queryDocs, searchDocs } from './docs';
import { compileFts5Query } from './full-text';
import { ingestBatch, rebuildStore } from './ingest';
import { aggregateRecords, queryRecords, recordLabels } from './records';
import {
  initializeQuerySchema,
  storeTables,
  validateJsonPath,
} from './sql-schema';
import {
  extractDocumentBodyText,
  readVisibleLabel,
  resolveClearance,
} from './sql-security';
import { docScope, recordScope } from './sql-where';
import type {
  CreateWorkspaceQueryStoreOptions,
  WorkspaceQueryChangeEvent,
  WorkspaceQueryStore,
} from './types';

export { evaluateRecordFilter } from './records';

export * from './search-text';

export type * from './types';

export { compileFts5Query, extractDocumentBodyText };

/** Counts only what the clearance of the store shows, because the number alone tells that the rest is there. */
async function countVisible(
  store: QueryStore,
  table: string,
  labels: string
): Promise<number> {
  const clearance = resolveClearance(store);
  if (!clearance) return countRows(store.driver, table);
  const rows = await store.driver.query(`SELECT ${labels} FROM ${table} r`);
  return rows.filter((row) => readVisibleLabel(row, clearance, store.lattice))
    .length;
}

/**
 * Creates a real SQLite-backed workspace query store with typed JSON1 generated
 * columns, B-tree indexes, FTS5 full-text search, and fail-closed sensitivity clearance.
 */
export async function createWorkspaceQueryStore(
  options: CreateWorkspaceQueryStoreOptions
): Promise<WorkspaceQueryStore> {
  const tables = storeTables(options);
  const labelProperty = options.labelProperty ?? DEFAULT_SENSITIVITY_PROPERTY;
  if (!isSafeObjectKey(labelProperty)) {
    throw new TypeError(`Unsafe labelProperty "${labelProperty}"`);
  }
  for (const field of options.ftsFilterFields?.slice(0, 32) ?? []) {
    validateJsonPath(field, 'properties.');
  }
  const store: QueryStore = {
    clearance: options.clearance,
    docs: docScope(options.generatedColumns),
    driver: options.driver,
    extractBody: options.bodyTextExtractor ?? extractDocumentBodyText,
    ftsEnabled: options.fts !== false,
    labelProperty,
    lattice: options.sensitivityLattice ?? DEFAULT_SENSITIVITY_LATTICE,
    records: recordScope(options.generatedColumns),
    tables,
  };
  const initialize = () => initializeQuerySchema(options, tables, store);
  const { schemaFingerprint, ...schema } = await initialize();
  let { needsRebuild } = schema;
  let isClosed = false;
  let indexGeneration = 0;
  const listeners = new Set<(event: WorkspaceQueryChangeEvent) => void>();
  const emitChange = (changedDocIds: readonly DocId[], rebuilt = false) => {
    indexGeneration += 1;
    const event: WorkspaceQueryChangeEvent = {
      changedDocIds,
      changedRecordSets: [],
      indexGeneration,
      rebuilt,
    };
    for (const listener of [...listeners]) listener(event);
  };
  const openStore = () => {
    if (isClosed) throw new Error('WorkspaceQueryStore is closed');
    return store;
  };

  return {
    aggregateRecords: (spec) => aggregateRecords(openStore(), spec),
    attach: (source) =>
      source.subscribe((id) => {
        const docId = parseDocId(id);
        emitChange(docId ? [docId] : []);
      }),
    close: async () => {
      if (isClosed) return;
      isClosed = true;
      listeners.clear();
      await options.driver.close?.();
    },
    flush: () => Promise.resolve(),
    ingest: async (batch) => {
      const changed = await ingestBatch(openStore(), batch);
      if (changed) emitChange(changed);
    },
    queryDocs: (spec) => queryDocs(openStore(), spec),
    queryRecords: (spec) => queryRecords(openStore(), spec),
    rebuild: async (source) => {
      openStore();
      await initialize();
      await rebuildStore(store, source);
      needsRebuild = false;
      emitChange([], true);
    },
    searchDocs: (spec) => searchDocs(openStore(), spec, indexGeneration),
    status: async () => {
      const openState = needsRebuild ? 'needs-rebuild' : 'ready';
      return {
        docCount: isClosed
          ? 0
          : await countVisible(store, tables.docs, 'sensitivity_json'),
        fts: store.ftsEnabled,
        ftsEnabled: store.ftsEnabled,
        indexGeneration,
        needsRebuild: needsRebuild && !isClosed,
        recordCount: isClosed
          ? 0
          : await countVisible(store, tables.records, recordLabels(tables)),
        schemaFingerprint,
        schemaVersion: 1,
        state: isClosed ? 'closed' : openState,
      };
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    verifyIntegrity: () => Promise.resolve({ ok: !isClosed }),
  };
}
