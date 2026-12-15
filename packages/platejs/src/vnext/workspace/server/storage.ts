import { cloneValue, type DocumentValue } from '../../core';
import type { DocId, DocSummary } from '../types';

/** Stored document record held by a `WorkspaceServerStorage` backend. */
export interface WorkspaceServerStorageEntry {
  readonly docId?: DocId;
  readonly document?: DocumentValue;
  readonly summary?: DocSummary;
  readonly updatedAt?: number;
  readonly version: number;
}

/** Atomic batch write operation supported by `WorkspaceServerStorage.commitBatch`. */
export type WorkspaceServerStorageBatchOp =
  | Readonly<{
      docId: DocId;
      entry: WorkspaceServerStorageEntry;
      op: 'put';
    }>
  | Readonly<{ docId: DocId; op: 'delete' }>;

/** Persistence port backing `WorkspaceSyncServer` (memory, DO SQLite, Postgres, etc.). */
export interface WorkspaceServerStorage {
  readonly batch?: (
    ops: readonly WorkspaceServerStorageBatchOp[]
  ) => Promise<void> | void;
  readonly commitBatch?: (
    ops: readonly WorkspaceServerStorageBatchOp[]
  ) => Promise<void> | void;
  readonly delete: (docId: DocId) => Promise<void> | void;
  readonly get: (
    docId: DocId
  ) =>
    | Promise<WorkspaceServerStorageEntry | null | undefined>
    | WorkspaceServerStorageEntry
    | null
    | undefined;
  readonly list?: () =>
    | Promise<readonly WorkspaceServerStorageEntry[]>
    | readonly WorkspaceServerStorageEntry[];
  readonly listIds?: () => Promise<readonly DocId[]> | readonly DocId[];
  readonly put: {
    (docId: DocId, entry: WorkspaceServerStorageEntry): Promise<void> | void;
    (entry: WorkspaceServerStorageEntry): Promise<void> | void;
  };
}

/** Creates an in-memory `WorkspaceServerStorage` instance compatible with DO storage contracts. */
export function memoryWorkspaceStorage(): WorkspaceServerStorage {
  const entries = new Map<DocId, WorkspaceServerStorageEntry>();

  const putImpl = (
    first: DocId | WorkspaceServerStorageEntry,
    second?: WorkspaceServerStorageEntry
  ): void => {
    const docId = typeof first === 'string' ? first : first.docId;
    const entry = typeof first === 'string' ? second : first;
    if (!docId || !entry) {
      throw new TypeError(
        'memoryWorkspaceStorage.put requires a docId and entry'
      );
    }
    entries.set(docId, cloneValue({ ...entry, docId }));
  };

  const applyBatch = (ops: readonly WorkspaceServerStorageBatchOp[]): void => {
    for (const item of ops) {
      if (item.op === 'delete') {
        entries.delete(item.docId);
      } else {
        putImpl(item.docId, item.entry);
      }
    }
  };

  return {
    batch: applyBatch,
    commitBatch: applyBatch,
    delete: (docId) => {
      entries.delete(docId);
    },
    get: (docId) => {
      const hit = entries.get(docId);
      return hit ? cloneValue(hit) : null;
    },
    list: () => [...entries.values()].map((e) => cloneValue(e)),
    listIds: () => [...entries.keys()].sort(),
    put: putImpl,
  };
}
