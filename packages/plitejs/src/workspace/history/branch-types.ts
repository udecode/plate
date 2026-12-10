import type { EditorRuntimeCarrier } from '../../core/editor-runtime';
import type {
  EditorBranch,
  EditorBranchBlockedReason,
  EditorBranchConflict,
  EditorBranchConflictChoice,
  EditorBranchConflictStrategy,
  EditorBranchDiff,
} from '../../interfaces/branch';
import type { Editor } from '../../interfaces/editor';
import type {
  DocId,
  DocUrl,
  WorkspaceCreateDocOptions,
  WorkspaceGraphReader,
  WorkspaceIndexReader,
} from '../types';

declare const workspaceBranchCheckpointBrand: unique symbol;

/**
 * Confined staging editor returned by `WorkspaceBranch.doc()` and `WorkspaceBranch.create()`.
 * Omits direct `merge`, `rebase`, `checkpoint`, `restore`, and `destroy` controls so callers
 * can only settle the entire multi-document cohort atomically through `WorkspaceBranch`.
 */
export type StagedDoc<TEditor extends EditorRuntimeCarrier = Editor> = Omit<
  EditorBranch<TEditor>,
  'checkpoint' | 'destroy' | 'merge' | 'rebase' | 'restore'
>;

/** Conflict reported when `WorkspaceBranch.merge()` or `rebase()` detects divergence. */
export type WorkspaceBranchConflict =
  | Readonly<{
      conflicts: readonly EditorBranchConflict[];
      docId: DocId;
      kind: 'doc-conflict';
    }>
  | Readonly<{
      docId: DocId;
      kind: 'doc-deleted-conflict';
      reason: string;
    }>
  | Readonly<{
      docId: DocId;
      kind: 'doc-exists';
      reason: string;
    }>;

/** Machine-readable reason a `WorkspaceBranch` merge or rebase was blocked. */
export type WorkspaceBranchBlockedReason =
  | EditorBranchBlockedReason
  | 'branch-closed'
  | 'doc-unavailable'
  | 'reentrant-commit'
  | 'remote-refused'
  | 'validation-failed';

/** Options controlling `WorkspaceBranch.merge()`. */
export type WorkspaceBranchMergeOptions<
  TEditor extends EditorRuntimeCarrier = Editor,
> = Readonly<{
  /** Optional author attribution stamped on this cohort commit and its member edits. */
  author?: string;
  /** Validate and compute the merge outcome without mutating live workspace state. */
  dryRun?: boolean;
  /** Optional origin label stamped on this cohort commit and its member edits. */
  origin?: string;
  /** Per-document conflict overrides keyed by `docId` then `EditorBranchConflict.id`. */
  resolutions?: Readonly<
    Record<string, Readonly<Record<string, EditorBranchConflictChoice>>>
  >;
  /** Default conflict resolution strategy (`'abort'`, `'branch'`, or `'parent'`). */
  strategy?: EditorBranchConflictStrategy;
  /** Optional caller-provided transaction ID stamped on this cohort commit. */
  txid?: string;
  /** Cross-document invariant check run against the prepared staged workspace before commit. */
  validate?: (
    staged: WorkspaceBranch<TEditor>
  ) => Readonly<{ message?: string; ok: boolean }>;
}>;

/** Options controlling two-phase `WorkspaceBranch.rebase()`. */
export type WorkspaceBranchRebaseOptions = Readonly<{
  /** Preview rebase conflicts without mutating staged docs. */
  dryRun?: boolean;
  /** Per-document conflict overrides keyed by `docId` then `EditorBranchConflict.id`. */
  resolutions?: Readonly<
    Record<string, Readonly<Record<string, EditorBranchConflictChoice>>>
  >;
  /** Default conflict resolution strategy (`'abort'`, `'branch'`, or `'parent'`). */
  strategy?: EditorBranchConflictStrategy;
}>;

/** Outcome returned by `WorkspaceBranch.merge()`. */
export type WorkspaceBranchMergeResult =
  | Readonly<{
      created: readonly DocId[];
      deleted: readonly DocId[];
      modified: readonly DocId[];
      status: 'merged';
    }>
  | Readonly<{ status: 'unchanged' }>
  | Readonly<{
      conflicts: readonly [
        WorkspaceBranchConflict,
        ...WorkspaceBranchConflict[],
      ];
      status: 'conflict';
    }>
  | Readonly<{
      docId?: DocId;
      message: string;
      reason: WorkspaceBranchBlockedReason;
      status: 'blocked';
    }>;

/** Outcome returned by two-phase `WorkspaceBranch.rebase()`. */
export type WorkspaceBranchRebaseResult =
  | Readonly<{
      rebased: readonly DocId[];
      status: 'rebased' | 'unchanged';
    }>
  | Readonly<{
      conflicts: readonly [
        WorkspaceBranchConflict,
        ...WorkspaceBranchConflict[],
      ];
      status: 'conflict';
    }>
  | Readonly<{
      docId?: DocId;
      message: string;
      reason: WorkspaceBranchBlockedReason;
      status: 'blocked';
    }>;

/** Summary of all staged changes held inside a `WorkspaceBranch`. */
export type WorkspaceBranchDiff = Readonly<{
  created: readonly DocId[];
  deleted: readonly DocId[];
  empty: boolean;
  modified: ReadonlyMap<DocId, EditorBranchDiff>;
  parentChanged: boolean;
}>;

/** Opaque multi-document checkpoint captured by `WorkspaceBranch.checkpoint()`. */
export interface WorkspaceBranchCheckpoint {
  readonly [workspaceBranchCheckpointBrand]: true;
  readonly createdCount: number;
  readonly deletedCount: number;
  readonly modifiedCount: number;
}

/** Isolated copy-on-write multi-document branch supporting atomic cohort settlement. */
export type WorkspaceBranch<TEditor extends EditorRuntimeCarrier = Editor> =
  Readonly<{
    /** Captures an atomic checkpoint across all staged creates, deletes, and modified docs. */
    checkpoint: () => WorkspaceBranchCheckpoint;
    /** Stages a new document inside this branch (invisible to live workspace until `merge()`). */
    create: (
      options?: WorkspaceCreateDocOptions
    ) => Readonly<{ doc: StagedDoc<TEditor>; id: DocId }>;
    /** Stages deletion of a document inside this branch. */
    delete: (idOrUrl: DocId | DocUrl) => void;
    /** Releases all retained parent handle pins and destroys all staged branch editors. */
    destroy: () => void;
    /** Inspects all staged creates, deletes, and per-document diffs. */
    diff: () => WorkspaceBranchDiff;
    /** Returns a confined `StagedDoc` for an already-ready or branch-created document. */
    doc: (idOrUrl: DocId | DocUrl) => StagedDoc<TEditor>;
    /** Live graph reader evaluated over the branch's staged overlay. */
    readonly graph: WorkspaceGraphReader;
    /**
     * Atomically validates and commits all staged creates, deletes, and modified docs
     * into the live workspace under one commit-group observer barrier.
     */
    merge: (
      options?: WorkspaceBranchMergeOptions<TEditor>
    ) => WorkspaceBranchMergeResult;
    /** Hydrates a cold document if needed, pins its handle, and returns its confined `StagedDoc`. */
    open: (
      idOrUrl: DocId | DocUrl,
      options?: Readonly<{ signal?: AbortSignal }>
    ) => Promise<StagedDoc<TEditor>>;
    /** Evaluates any `defineWorkspaceIndex` inside an isolated branch-local cache. */
    readIndex: WorkspaceIndexReader;
    /** Two-phase rebase across all staged docs (`dryRun`-first so conflicts never half-rebase). */
    rebase: (
      options?: WorkspaceBranchRebaseOptions
    ) => WorkspaceBranchRebaseResult;
    /** Restores this branch to an earlier checkpoint atomically. */
    restore: (checkpoint: WorkspaceBranchCheckpoint) => void;
  }>;
