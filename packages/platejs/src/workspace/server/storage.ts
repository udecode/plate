import type { DocumentJSON } from '../../core';
import { type DocId, type DocSummary, parseDocId } from '../types';
import { cloneValue } from '../value-utils.internal';

/** Stored document record held by a `WorkspaceServerStorage` backend. */
export interface WorkspaceServerStorageEntry {
  readonly docId?: DocId;
  readonly document?: DocumentJSON;
  readonly summary?: DocSummary | Partial<DocSummary>;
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
  readonly put: (
    docId: DocId,
    entry: WorkspaceServerStorageEntry
  ) => Promise<void> | void;
}

/** Creates an in-memory `WorkspaceServerStorage` instance compatible with DO storage contracts. */
export function memoryWorkspaceStorage(): WorkspaceServerStorage {
  const entries = new Map<DocId, WorkspaceServerStorageEntry>();

  const validatePut = (
    first: DocId | WorkspaceServerStorageEntry,
    second?: WorkspaceServerStorageEntry
  ): { readonly docId: DocId; readonly entry: WorkspaceServerStorageEntry } => {
    const rawId = typeof first === 'string' ? first : first?.docId;
    const entry = typeof first === 'string' ? second : first;
    const docId = parseDocId(rawId);
    if (!docId || !entry || typeof entry !== 'object') {
      throw new TypeError(
        'memoryWorkspaceStorage.put requires a valid docId and entry'
      );
    }
    return { docId, entry: cloneValue({ ...entry, docId }) };
  };

  const putImpl = (
    first: DocId | WorkspaceServerStorageEntry,
    second?: WorkspaceServerStorageEntry
  ): void => {
    const { docId, entry } = validatePut(first, second);
    entries.set(docId, entry);
  };

  const applyBatch = (ops: readonly WorkspaceServerStorageBatchOp[]): void => {
    const staged: Array<
      | {
          readonly docId: DocId;
          readonly entry: WorkspaceServerStorageEntry;
          readonly op: 'put';
        }
      | { readonly docId: DocId; readonly op: 'delete' }
    > = [];
    for (const item of ops) {
      if (!item || typeof item !== 'object') {
        throw new TypeError('Invalid workspace storage batch op');
      }
      if (item.op === 'delete') {
        const docId = parseDocId(item.docId);
        if (!docId) {
          throw new TypeError(
            `Invalid docId "${String(item.docId)}" in batch delete`
          );
        }
        staged.push({ docId, op: 'delete' });
      } else if (item.op === 'put') {
        const { docId, entry } = validatePut(item.docId, item.entry);
        staged.push({ docId, entry, op: 'put' });
      } else {
        throw new TypeError('Unsupported workspace storage batch op');
      }
    }
    for (const op of staged) {
      if (op.op === 'delete') {
        entries.delete(op.docId);
      } else {
        entries.set(op.docId, op.entry);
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
