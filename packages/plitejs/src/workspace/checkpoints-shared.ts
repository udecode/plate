import type { DocumentChange } from '../core/change/document-change';
import type { AnyEditor, EditorDocumentValue } from '../interfaces';
import type { EditorJsonValue } from '../interfaces/json';
import type { Frontiers, OpId } from '../sync/wire/coordinates';
import type { StorageAdapter, StorageKey } from '../sync/wire/storage-adapter';
import type { DocId } from './types';

export const DEFAULT_MAX_CHECKPOINTS = 100;
export const DEFAULT_STORAGE_NAMESPACE = 'checkpoints';

/** Minimal oplog entry shape needed to compute strict causal descendants. */
export type CausalCheckpointOplogEntry = Readonly<{
  deps: Frontiers;
  id: OpId;
}>;

/**
 * Structural port satisfied directly by a local causal `LocalOplog` without
 * coupling the workspace entrypoint to the sync-local entrypoint.
 */
export type CausalCheckpointOplog = Readonly<{
  checkout: (frontiers: Frontiers) =>
    | Readonly<{
        document: EditorDocumentValue;
        frontiers: Frontiers;
        status: 'ok';
      }>
    | Readonly<{ status: 'before-shallow-root' | 'missing-frontiers' }>;
  commit?: (
    change: DocumentChange,
    options?: Readonly<{ author?: string; origin?: string; txId?: string }>
  ) => unknown;
  diff: (
    from: Frontiers,
    to: Frontiers
  ) =>
    | Readonly<{
        added: readonly CausalCheckpointOplogEntry[];
        change: DocumentChange;
        status: 'ok';
      }>
    | Readonly<{ status: 'before-shallow-root' | 'missing-frontiers' }>;
  frontiers: () => Frontiers;
  revert?: (
    target: Readonly<{ kind: 'opIds'; opIds: readonly OpId[] }>,
    options?: Readonly<{
      dryRun?: boolean;
      revertAuthor?: string;
      revertOrigin?: string;
    }>
  ) =>
    | Readonly<{
        change: DocumentChange;
        document: EditorDocumentValue;
        status: 'applied' | 'preview';
      }>
    | Readonly<{
        reason?: string;
        status:
          | 'before-shallow-root'
          | 'blocked'
          | 'empty'
          | 'missing-frontiers';
      }>;
}>;

/** Compact serializable per-document causal pointer stored inside a `NamedCheckpoint`. */
export type NamedCheckpointDocPointer = Readonly<{
  /** Canonical SHA-256 digest of the checked-out document at checkpoint time (when oplog-backed). */
  documentDigest?: string;
  /** Compact `#14` causal frontier (`OpId[]`) when oplog-backed. */
  frontiers?: Frontiers;
}>;

/** Compact serializable named checkpoint metadata record. */
export type NamedCheckpoint = Readonly<{
  author?: string;
  createdAt: number;
  docs: Readonly<Record<DocId, NamedCheckpointDocPointer>>;
  id: string;
  metadata?: Readonly<Record<string, EditorJsonValue>>;
  name: string;
  origin?: string;
}>;

/** Seed entry for pre-populating an in-memory live `DocumentCheckpoints` store (e.g. across editor remounts). */
export type DocumentCheckpointSeed = Readonly<{
  author?: string;
  createdAt?: number;
  document: EditorDocumentValue;
  id?: string;
  metadata?: Readonly<Record<string, EditorJsonValue>>;
  name: string;
  origin?: string;
}>;

/** Options for creating a named checkpoint. */
export type CreateCheckpointOptions = Readonly<{
  author?: string;
  createdAt?: number;
  id?: string;
  metadata?: Readonly<Record<string, EditorJsonValue>>;
  origin?: string;
}>;

/** Restore strategy for oplog-backed named checkpoints. */
export type CheckpointRestoreMode = 'rewind' | 'selective-revert';

/** Options controlling `restore()`. */
export type RestoreCheckpointOptions = Readonly<{
  author?: string;
  /**
   * `'rewind'` (default) restores the exact checkpoint state via `tx.changes.apply(diff.change)`.
   * `'selective-revert'` reverts only strict causal descendants of the checkpoint's frontiers,
   * preserving concurrent non-descendant peer edits.
   */
  mode?: CheckpointRestoreMode;
  origin?: string;
}>;

/** Result of non-mutating `read(checkpointId)` on a single-document checkpoint store. */
export type DocumentCheckpointReadResult =
  | Readonly<{
      checkpoint: NamedCheckpoint;
      document: EditorDocumentValue;
      status: 'ok';
    }>
  | Readonly<{
      actualDigest?: string;
      expectedDigest?: string;
      status: 'compacted' | 'digest-mismatch' | 'not-found';
    }>;

/** Result of `restore(checkpointId)` on a single-document checkpoint store. */
export type DocumentCheckpointRestoreResult =
  | Readonly<{
      checkpoint: NamedCheckpoint;
      document: EditorDocumentValue;
      mode: CheckpointRestoreMode;
      status: 'restored';
    }>
  | Readonly<{
      message: string;
      status:
        | 'blocked'
        | 'compacted'
        | 'digest-mismatch'
        | 'not-found'
        | 'unsupported';
    }>;

/** Options configuring `createDocumentCheckpoints`. */
export type DocumentCheckpointsOptions = Readonly<{
  docId?: DocId;
  /** Optional pre-seeded in-memory snapshots (preserves checkpoints across keyed editor remounts). */
  initialCheckpoints?: readonly DocumentCheckpointSeed[];
  /** Maximum retained checkpoints before FIFO eviction (default `100`). */
  maxCheckpoints?: number;
  namespace?: string;
  /** Optional `#14` `LocalOplog` enabling O(tips)-byte causal frontier checkpoints and selective revert. */
  oplog?: CausalCheckpointOplog;
  /**
   * Set `true` when `editor` is bound to `localSync` so `editor.update` automatically commits
   * to `oplog` (preventing double commits on `restore()`). Defaults to `false`.
   */
  oplogAutoSynced?: boolean;
  /** Optional `#7` `StorageAdapter` persisting compact `NamedCheckpoint` metadata records. */
  storage?: StorageAdapter;
}>;

/** Named checkpoint store bound to one document (live `Editor` or detached artifact history). */
export type DocumentCheckpoints = Readonly<{
  /** Re-binds this store to a newly mounted `Editor` instance (preserving history across remounts). */
  attachEditor: (editor: AnyEditor | null) => void;
  create: (
    name: string,
    options?: CreateCheckpointOptions
  ) => Promise<NamedCheckpoint>;
  delete: (id: string) => Promise<boolean>;
  export: () => readonly NamedCheckpoint[];
  get: (id: string) => NamedCheckpoint | undefined;
  import: (checkpoints: readonly NamedCheckpoint[]) => Promise<void>;
  list: () => readonly NamedCheckpoint[];
  load: () => Promise<readonly NamedCheckpoint[]>;
  read: (id: string) => Promise<DocumentCheckpointReadResult>;
  restore: (
    id: string,
    options?: RestoreCheckpointOptions
  ) => Promise<DocumentCheckpointRestoreResult>;
  subscribe: (listener: () => void) => () => void;
}>;

/** Options configuring `createWorkspaceCheckpoints`. */
export type WorkspaceCheckpointsOptions = Readonly<{
  /** Optional resolver returning the `#14` `LocalOplog` for a document. */
  getOplog?: (docId: DocId) => CausalCheckpointOplog | undefined;
  maxCheckpoints?: number;
  namespace?: string;
  /** Whether workspace editors auto-commit updates to their oplogs (default `false`). */
  oplogAutoSynced?: boolean;
  storage?: StorageAdapter;
}>;

/** Options for creating a workspace checkpoint. */
export type CreateWorkspaceCheckpointOptions = CreateCheckpointOptions &
  Readonly<{
    /**
     * Explicit document scope for this checkpoint. When omitted, records only
     * hydrated documents (or documents mutated since the prior checkpoint) rather
     * than hydrating every cold document in the vault.
     */
    docIds?: readonly DocId[];
  }>;

/** Result of reading a workspace checkpoint. */
export type WorkspaceCheckpointReadResult =
  | Readonly<{
      checkpoint: NamedCheckpoint;
      documents: Readonly<Record<DocId, EditorDocumentValue>>;
      status: 'ok';
    }>
  | Readonly<{
      docId?: DocId;
      status: 'compacted' | 'digest-mismatch' | 'not-found';
    }>;

/** Result of restoring a workspace checkpoint atomically across all scoped docs. */
export type WorkspaceCheckpointRestoreResult =
  | Readonly<{
      checkpoint: NamedCheckpoint;
      docIds: readonly DocId[];
      mode: CheckpointRestoreMode;
      status: 'restored';
    }>
  | Readonly<{
      docId?: DocId;
      message: string;
      status:
        | 'blocked'
        | 'compacted'
        | 'digest-mismatch'
        | 'not-found'
        | 'unsupported';
    }>;

/** Named checkpoint store over a `#6` `Workspace`. */
export type WorkspaceCheckpoints = Readonly<{
  create: (
    name: string,
    options?: CreateWorkspaceCheckpointOptions
  ) => Promise<NamedCheckpoint>;
  delete: (id: string) => Promise<boolean>;
  destroy: () => void;
  export: () => readonly NamedCheckpoint[];
  get: (id: string) => NamedCheckpoint | undefined;
  import: (checkpoints: readonly NamedCheckpoint[]) => Promise<void>;
  list: () => readonly NamedCheckpoint[];
  load: () => Promise<readonly NamedCheckpoint[]>;
  read: (id: string) => Promise<WorkspaceCheckpointReadResult>;
  restore: (
    id: string,
    options?: RestoreCheckpointOptions
  ) => Promise<WorkspaceCheckpointRestoreResult>;
  subscribe: (listener: () => void) => () => void;
}>;

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder();

const opIdKey = (id: OpId): string => `${id.peer}:${id.counter}`;

/**
 * Computes the strict causal descendants of `baseFrontiers` inside `addedEntries`
 * (`anc(head) \ anc(baseFrontiers)`), excluding concurrent non-descendant peer ops.
 */
const computeStrictCausalDescendants = (
  baseFrontiers: Frontiers,
  addedEntries: readonly CausalCheckpointOplogEntry[]
): readonly OpId[] => {
  if (baseFrontiers.length === 0) {
    return addedEntries.map((entry) => entry.id);
  }

  const reachable = new Set<string>(baseFrontiers.map(opIdKey));
  const descendants: OpId[] = [];
  const remaining = [...addedEntries];
  let progressed = true;

  while (progressed && remaining.length > 0) {
    progressed = false;
    for (let i = 0; i < remaining.length;) {
      const entry = remaining[i];

      if (!entry) break;
      if (entry.deps.some((dep) => reachable.has(opIdKey(dep)))) {
        reachable.add(opIdKey(entry.id));
        descendants.push(entry.id);
        remaining.splice(i, 1);
        progressed = true;
      } else {
        i += 1;
      }
    }
  }

  return descendants;
};

export const frontiersEqual = (a: Frontiers, b: Frontiers): boolean => {
  if (a.length !== b.length) return false;
  const setA = new Set<string>(a.map(opIdKey));

  if (setA.size !== b.length) return false;
  for (const id of b) {
    if (!setA.has(opIdKey(id))) return false;
  }

  return true;
};

const storageKeyFor = (namespace: string, id: string): StorageKey => [
  namespace,
  'cp',
  id,
];

export const persistCheckpointRecord = async (
  storage: StorageAdapter | undefined,
  namespace: string,
  record: NamedCheckpoint
): Promise<void> => {
  if (!storage) return;
  const bytes = utf8Encoder.encode(JSON.stringify(record));

  await storage.save(storageKeyFor(namespace, record.id), bytes);
};

export const removeCheckpointRecord = async (
  storage: StorageAdapter | undefined,
  namespace: string,
  id: string
): Promise<void> => {
  if (!storage) return;
  await storage.remove(storageKeyFor(namespace, id));
};

export const loadCheckpointRecords = async (
  storage: StorageAdapter | undefined,
  namespace: string
): Promise<readonly NamedCheckpoint[]> => {
  if (!storage) return [];
  const chunks = await storage.loadRange([namespace, 'cp']);
  const loaded: NamedCheckpoint[] = [];

  for (const chunk of chunks) {
    if (!chunk.data) continue;
    try {
      const parsed = JSON.parse(
        utf8Decoder.decode(chunk.data)
      ) as NamedCheckpoint;

      if (
        parsed &&
        typeof parsed.id === 'string' &&
        typeof parsed.name === 'string' &&
        typeof parsed.createdAt === 'number' &&
        parsed.docs &&
        typeof parsed.docs === 'object'
      ) {
        loaded.push(parsed);
      }
    } catch {
      // Ignore corrupt storage entries fail-closed.
    }
  }

  loaded.sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));

  return loaded;
};

export type CheckpointOplogRestorePlan =
  | Readonly<{ change: DocumentChange; status: 'apply' }>
  | Readonly<{ status: 'empty' }>
  | Readonly<{
      message: string;
      status: 'blocked' | 'compacted' | 'unsupported';
    }>;

export const planCheckpointOplogRestore = (
  oplog: CausalCheckpointOplog,
  pointerFrontiers: Frontiers,
  headFrontiers: Frontiers,
  mode: CheckpointRestoreMode,
  options: Readonly<{ author?: string; docLabel?: string; origin: string }>
): CheckpointOplogRestorePlan => {
  const suffix = options.docLabel ? ` for "${options.docLabel}"` : '';

  if (mode === 'selective-revert') {
    if (!oplog.revert) {
      return {
        message: `Oplog${suffix} does not support selective-revert.`,
        status: 'unsupported',
      };
    }

    const forward = oplog.diff(pointerFrontiers, headFrontiers);

    if (forward.status !== 'ok') {
      return {
        message: `Oplog diff failed${suffix} (${forward.status}).`,
        status: 'compacted',
      };
    }

    const descendants = computeStrictCausalDescendants(
      pointerFrontiers,
      forward.added
    );

    if (descendants.length === 0) {
      return { status: 'empty' };
    }

    const preview = oplog.revert(
      { kind: 'opIds', opIds: descendants },
      {
        dryRun: true,
        ...(options.author !== undefined
          ? { revertAuthor: options.author }
          : {}),
        revertOrigin: options.origin,
      }
    );

    if (preview.status === 'empty') {
      return { status: 'empty' };
    }
    if (preview.status === 'preview' || preview.status === 'applied') {
      return { change: preview.change, status: 'apply' };
    }

    return {
      message:
        'reason' in preview && preview.reason
          ? preview.reason
          : `Selective revert blocked${suffix} (${preview.status}).`,
      status:
        preview.status === 'before-shallow-root' ||
        preview.status === 'missing-frontiers'
          ? 'compacted'
          : 'blocked',
    };
  }

  const rewind = oplog.diff(headFrontiers, pointerFrontiers);

  if (rewind.status !== 'ok') {
    return {
      message: `Oplog diff failed${suffix} (${rewind.status}).`,
      status: 'compacted',
    };
  }

  return { change: rewind.change, status: 'apply' };
};
