import type { DocumentJSON } from '../../core';
import { type DocId, type DocSummary, parseDocId } from '../types';
import { cloneValue } from '../value-utils.internal';

export type Awaitable<T> = PromiseLike<T> | T;

export const isThenable = (value: unknown): value is PromiseLike<unknown> =>
  typeof (value as PromiseLike<unknown> | null | undefined)?.then ===
  'function';

/** Goes on in the same tick when there is nothing to wait for, so that a caller sees its own write at once. */
export const whenReady = <T, R>(
  value: Awaitable<T>,
  next: (value: T) => Awaitable<R>
): Awaitable<R> => (isThenable(value) ? value.then(next) : next(value));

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

  const stagePut = (
    first: DocId | WorkspaceServerStorageEntry,
    second?: WorkspaceServerStorageEntry
  ): (() => void) => {
    const [rawId, entry] =
      typeof first === 'string' ? [first, second] : [first?.docId, first];
    const docId = parseDocId(rawId);
    if (!docId || !entry || typeof entry !== 'object') {
      throw new TypeError(
        'memoryWorkspaceStorage.put requires a valid docId and entry'
      );
    }
    const stored = cloneValue({ ...entry, docId });
    return () => {
      entries.set(docId, stored);
    };
  };

  const stageOp = (item: WorkspaceServerStorageBatchOp): (() => void) => {
    if (!item || typeof item !== 'object') {
      throw new TypeError('Invalid workspace storage batch op');
    }
    if (item.op === 'put') return stagePut(item.docId, item.entry);
    if (item.op !== 'delete') {
      throw new TypeError('Unsupported workspace storage batch op');
    }
    const docId = parseDocId(item.docId);
    if (!docId) {
      throw new TypeError(
        `Invalid docId "${String(item.docId)}" in batch delete`
      );
    }
    return () => {
      entries.delete(docId);
    };
  };

  // Every op is checked before the first one changes anything.
  const commitBatch = (ops: readonly WorkspaceServerStorageBatchOp[]): void => {
    for (const apply of ops.map(stageOp)) apply();
  };

  return {
    batch: commitBatch,
    commitBatch,
    delete: (docId) => {
      entries.delete(docId);
    },
    get: (docId) => cloneValue(entries.get(docId) ?? null),
    list: () => [...entries.values()].map((entry) => cloneValue(entry)),
    listIds: () => [...entries.keys()].sort(),
    put: (docId, entry) => {
      stagePut(docId, entry)();
    },
  };
}
