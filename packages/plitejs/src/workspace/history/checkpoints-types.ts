import type { DocumentChange } from '../../core/change/document-change';
import type { AnyEditor, EditorDocumentValue } from '../../interfaces';
import type { EditorJsonValue } from '../../interfaces/json';
import type { Frontiers, OpId } from '../../sync/wire/coordinates';
import type { StorageAdapter } from '../../sync/wire/storage-adapter';
import type { DocId } from '../types';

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
  /** When `true`, protected ahead of unbookmarked entries during bounded FIFO eviction. */
  bookmarked?: boolean;
  /** Persisted lineage branch ID associated with this checkpoint, if any. */
  branchId?: string;
  createdAt: number;
  docs: Readonly<Record<DocId, NamedCheckpointDocPointer>>;
  id: string;
  metadata?: Readonly<Record<string, EditorJsonValue>>;
  name: string;
  origin?: string;
  /** Preceding checkpoint ID in this checkpoint's causal history, if any. */
  parentCheckpointId?: string;
  /** Monotonic store-scoped positive integer version ordinal. */
  version?: number;
}>;

/** Persisted lineage pointer for a named branch over checkpoint history. */
export type CheckpointBranch = Readonly<{
  /** Historical checkpoint ID from which this branch forked, if any. */
  baseCheckpointId?: string;
  createdAt: number;
  id: string;
  metadata?: Readonly<Record<string, EditorJsonValue>>;
  name: string;
  /** Immediate parent branch ID, or `null` for a root branch. */
  parentBranchId: string | null;
  updatedAt: number;
}>;

/** Nested tree projection of persisted branch lineage with derived root and head pointers. */
export type CheckpointBranchTreeNode = Readonly<{
  branch: CheckpointBranch;
  children: readonly CheckpointBranchTreeNode[];
  depth: number;
  /** Latest surviving checkpoint on this branch (or surviving `baseCheckpointId`), derived on read. */
  headCheckpointId?: string;
  /** Derived root ancestor branch ID (`branch.id` for root or orphaned branches). */
  rootBranchId: string;
}>;

/** Input for creating or forking a persisted checkpoint branch. */
export type CreateCheckpointBranchInput = Readonly<{
  /**
   * Optional checkpoint ID this branch forks from (must exist in the store).
   * When `parentBranchId` is omitted and this checkpoint carries an existing `branchId`,
   * `parentBranchId` defaults to that checkpoint's branch.
   */
  baseCheckpointId?: string;
  createdAt?: number;
  id?: string;
  metadata?: Readonly<Record<string, EditorJsonValue>>;
  name: string;
  /** Immediate parent branch ID, or `null` for an explicit root branch. */
  parentBranchId?: string | null;
}>;

/** Patch updating a persisted checkpoint branch's name or metadata. */
export type UpdateCheckpointBranchInput = Readonly<{
  metadata?: Readonly<Record<string, EditorJsonValue>> | null;
  name?: string;
  updatedAt?: number;
}>;

/** Persisted branch lineage controller bound to a checkpoint store. */
export type CheckpointBranchStore = Readonly<{
  create: (input: CreateCheckpointBranchInput) => Promise<CheckpointBranch>;
  delete: (id: string) => Promise<boolean>;
  export: () => readonly CheckpointBranch[];
  get: (id: string) => CheckpointBranch | undefined;
  /** Returns the latest surviving checkpoint on `branchId` (or its surviving `baseCheckpointId`). */
  head: (branchId: string) => NamedCheckpoint | undefined;
  import: (branches: readonly CheckpointBranch[]) => Promise<void>;
  /** Returns ancestor-to-self lineage (`[root, ..., parent, branch]`), or `[]` if not found. */
  lineage: (branchId: string) => readonly CheckpointBranch[];
  list: () => readonly CheckpointBranch[];
  /** Builds a deterministic, cycle-safe forest of persisted branches. */
  tree: () => readonly CheckpointBranchTreeNode[];
  update: (
    id: string,
    patch: UpdateCheckpointBranchInput
  ) => Promise<CheckpointBranch | undefined>;
}>;

/** Seed entry for pre-populating an in-memory live `DocumentCheckpoints` store (e.g. across editor remounts). */
export type DocumentCheckpointSeed = Readonly<{
  author?: string;
  bookmarked?: boolean;
  branchId?: string;
  createdAt?: number;
  document: EditorDocumentValue;
  id?: string;
  metadata?: Readonly<Record<string, EditorJsonValue>>;
  name: string;
  origin?: string;
  parentCheckpointId?: string;
  version?: number;
}>;

/** Seed entry for pre-populating an in-memory live `WorkspaceCheckpoints` store across remounts. */
export type WorkspaceCheckpointSeed = Readonly<{
  author?: string;
  bookmarked?: boolean;
  branchId?: string;
  createdAt?: number;
  documents: Readonly<Record<DocId, EditorDocumentValue>>;
  id?: string;
  metadata?: Readonly<Record<string, EditorJsonValue>>;
  name: string;
  origin?: string;
  parentCheckpointId?: string;
  version?: number;
}>;

/** Options for creating a named checkpoint. */
export type CreateCheckpointOptions = Readonly<{
  author?: string;
  bookmarked?: boolean;
  /** Registered branch ID to attach this checkpoint to (must exist via `branches.create`). */
  branchId?: string;
  createdAt?: number;
  id?: string;
  metadata?: Readonly<Record<string, EditorJsonValue>>;
  origin?: string;
  /**
   * Causal parent checkpoint ID.
   * - `undefined`: auto-links to the latest surviving checkpoint on `branchId` (or its base), or latest unbranched checkpoint.
   * - `null`: explicit root with no parent.
   * - `string`: explicit existing checkpoint ID.
   */
  parentCheckpointId?: string | null;
  /** Explicit positive integer version ordinal (auto-incremented monotonically when omitted). */
  version?: number;
}>;

/** Filter options for `DocumentCheckpoints.list()`. */
export type ListCheckpointsOptions = Readonly<{
  bookmarkedOnly?: boolean;
  branchId?: string;
}>;

/** Filter options for `WorkspaceCheckpoints.list()`. */
export type ListWorkspaceCheckpointsOptions = ListCheckpointsOptions &
  Readonly<{
    docId?: DocId;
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

/** Endpoint descriptor for one side of a checkpoint snapshot comparison. */
export type CheckpointSnapshotRef =
  | Readonly<{ checkpoint: NamedCheckpoint; kind: 'checkpoint' }>
  | Readonly<{ kind: 'live' }>;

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

/** Result of non-mutating arbitrary `vA <-> vB` or `vA <-> live` comparison on a single document. */
export type DocumentCheckpointCompareResult =
  | Readonly<{
      /** Exact causal `DocumentChange` when oplog-backed and `oplog.diff` succeeds. */
      change?: DocumentChange;
      changed: boolean;
      from: CheckpointSnapshotRef;
      fromDigest: string;
      fromDocument: EditorDocumentValue;
      fromFrontiers?: Frontiers;
      status: 'ok';
      to: CheckpointSnapshotRef;
      toDigest: string;
      toDocument: EditorDocumentValue;
      toFrontiers?: Frontiers;
    }>
  | Readonly<{
      actualDigest?: string;
      expectedDigest?: string;
      side: 'from' | 'to';
      status: 'compacted' | 'digest-mismatch' | 'not-found' | 'unavailable';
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
  /** Optional pre-seeded persisted branch lineage pointers. */
  initialBranches?: readonly CheckpointBranch[];
  /** Optional pre-seeded in-memory snapshots (preserves checkpoints across keyed editor remounts). */
  initialCheckpoints?: readonly DocumentCheckpointSeed[];
  /** Maximum retained checkpoints before bookmark-aware FIFO eviction (default `100`). */
  maxCheckpoints?: number;
  namespace?: string;
  /** Optional `#14` `LocalOplog` enabling O(tips)-byte causal frontier checkpoints and selective revert. */
  oplog?: CausalCheckpointOplog;
  /**
   * Set `true` when `editor` is bound to `localSync` so `editor.update` automatically commits
   * to `oplog` (preventing double commits on `restore()`). Defaults to `false`.
   */
  oplogAutoSynced?: boolean;
  /** Optional `#7` `StorageAdapter` persisting checkpoint records, live snapshots (when no oplog), and branch lineage. */
  storage?: StorageAdapter;
}>;

/** Named checkpoint store bound to one document (live `Editor` or detached artifact history). */
export type DocumentCheckpoints = Readonly<{
  /** Re-binds this store to a newly mounted `Editor` instance (preserving history across remounts). */
  attachEditor: (editor: AnyEditor | null) => void;
  /** Toggles or sets a checkpoint's `bookmarked` milestone flag and persists the update. */
  bookmark: (
    id: string,
    bookmarked?: boolean
  ) => Promise<NamedCheckpoint | undefined>;
  /** Persisted branch lineage pointers scoped to this checkpoint store. */
  branches: CheckpointBranchStore;
  /**
   * Compares two arbitrary checkpoint snapshots (`vA <-> vB`) or a checkpoint against live state (`null`).
   * At least one side must reference a checkpoint ID.
   */
  compare: (
    fromId: string | null,
    toId?: string | null
  ) => Promise<DocumentCheckpointCompareResult>;
  create: (
    name: string,
    options?: CreateCheckpointOptions
  ) => Promise<NamedCheckpoint>;
  delete: (id: string) => Promise<boolean>;
  export: () => readonly NamedCheckpoint[];
  get: (id: string) => NamedCheckpoint | undefined;
  import: (checkpoints: readonly NamedCheckpoint[]) => Promise<void>;
  list: (options?: ListCheckpointsOptions) => readonly NamedCheckpoint[];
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
  /** Optional pre-seeded persisted branch lineage pointers. */
  initialBranches?: readonly CheckpointBranch[];
  /** Optional pre-seeded multi-document live checkpoints across remounts. */
  initialCheckpoints?: readonly WorkspaceCheckpointSeed[];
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

/** Options scoping a multi-document workspace checkpoint comparison. */
export type WorkspaceCheckpointCompareOptions = Readonly<{
  /** Restricts comparison and returned checkpoint pointers to the specified authorized document IDs. */
  docIds?: readonly DocId[];
}>;

/** Per-document snapshot comparison descriptor within a workspace checkpoint comparison. */
export type WorkspaceCheckpointDocComparison =
  | Readonly<{
      docId: DocId;
      /** Present in `to` snapshot scope, not captured in `from` snapshot scope. */
      status: 'only-in-to';
      toDigest: string;
      toDocument: EditorDocumentValue;
      toFrontiers?: Frontiers;
    }>
  | Readonly<{
      docId: DocId;
      fromDigest: string;
      fromDocument: EditorDocumentValue;
      fromFrontiers?: Frontiers;
      /** Present in `from` snapshot scope, not captured in `to` snapshot scope. */
      status: 'only-in-from';
    }>
  | Readonly<{
      /** Exact causal `DocumentChange` when oplog-backed and `oplog.diff` succeeds. */
      change?: DocumentChange;
      docId: DocId;
      fromDigest: string;
      fromDocument: EditorDocumentValue;
      fromFrontiers?: Frontiers;
      status: 'changed' | 'unchanged';
      toDigest: string;
      toDocument: EditorDocumentValue;
      toFrontiers?: Frontiers;
    }>;

/** Result of non-mutating arbitrary `vA <-> vB` or `vA <-> live` multi-document workspace comparison. */
export type WorkspaceCheckpointCompareResult =
  | Readonly<{
      changed: boolean;
      changedDocIds: readonly DocId[];
      docIds: readonly DocId[];
      documents: Readonly<Record<DocId, WorkspaceCheckpointDocComparison>>;
      from: CheckpointSnapshotRef;
      onlyInFromDocIds: readonly DocId[];
      onlyInToDocIds: readonly DocId[];
      status: 'ok';
      to: CheckpointSnapshotRef;
      unchangedDocIds: readonly DocId[];
    }>
  | Readonly<{
      actualDigest?: string;
      docId?: DocId;
      expectedDigest?: string;
      side: 'from' | 'to';
      status: 'compacted' | 'digest-mismatch' | 'not-found' | 'unavailable';
    }>;

/** Result of reading a workspace checkpoint. */
export type WorkspaceCheckpointReadResult =
  | Readonly<{
      checkpoint: NamedCheckpoint;
      documents: Readonly<Record<DocId, EditorDocumentValue>>;
      status: 'ok';
    }>
  | Readonly<{
      actualDigest?: string;
      docId?: DocId;
      expectedDigest?: string;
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
  /** Toggles or sets a checkpoint's `bookmarked` milestone flag and persists the update. */
  bookmark: (
    id: string,
    bookmarked?: boolean
  ) => Promise<NamedCheckpoint | undefined>;
  /** Persisted branch lineage pointers scoped to this workspace checkpoint store. */
  branches: CheckpointBranchStore;
  /**
   * Compares two arbitrary workspace checkpoints (`vA <-> vB`) or a checkpoint against live state (`null`).
   * At least one side must reference a checkpoint ID.
   */
  compare: (
    fromId: string | null,
    toId?: string | null,
    options?: WorkspaceCheckpointCompareOptions
  ) => Promise<WorkspaceCheckpointCompareResult>;
  create: (
    name: string,
    options?: CreateWorkspaceCheckpointOptions
  ) => Promise<NamedCheckpoint>;
  delete: (id: string) => Promise<boolean>;
  destroy: () => void;
  export: () => readonly NamedCheckpoint[];
  get: (id: string) => NamedCheckpoint | undefined;
  import: (checkpoints: readonly NamedCheckpoint[]) => Promise<void>;
  list: (
    options?: ListWorkspaceCheckpointsOptions
  ) => readonly NamedCheckpoint[];
  load: () => Promise<readonly NamedCheckpoint[]>;
  read: (id: string) => Promise<WorkspaceCheckpointReadResult>;
  restore: (
    id: string,
    options?: RestoreCheckpointOptions
  ) => Promise<WorkspaceCheckpointRestoreResult>;
  subscribe: (listener: () => void) => () => void;
}>;
