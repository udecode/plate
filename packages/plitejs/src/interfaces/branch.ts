import type { DocumentChange } from '../core/change/document-change';
import type { EditorRuntimeCarrier } from '../core/editor-runtime';
import type {
  Editor,
  EditorDocumentValue,
  PersistedSelection,
  ReadValue,
  Selection,
  Value,
  ValueOf,
} from './editor';
import type { EditorJsonObject } from './json';

/** Merge or rebase conflict resolution strategy. */
export type EditorBranchConflictStrategy = 'abort' | 'branch' | 'parent';

/** Per-conflict override choosing either the branch or parent side. */
export type EditorBranchConflictChoice = 'branch' | 'parent';

/** Exact target of a 3-way merge or rebase conflict. */
export type EditorBranchConflictTarget =
  | Readonly<{
      id: string;
      kind: 'element';
      property?: string;
      root?: string;
    }>
  | Readonly<{
      field?: string;
      id: string;
      kind: 'record';
      set: string;
    }>
  | Readonly<{
      kind: 'root';
      root: string;
    }>;

/** Classification of one 3-way branch conflict. */
export type EditorBranchConflictKind =
  | 'property'
  | 'record'
  | 'root'
  | 'structure'
  | 'text-overlap';

/** Deterministic localized conflict reported by `branch.rebase()` or `branch.merge()`. */
export type EditorBranchConflict = Readonly<{
  baseValue?: unknown;
  branchValue?: unknown;
  /** Deterministic content-addressed conflict ID for `resolutions`. */
  id: string;
  kind: EditorBranchConflictKind;
  parentValue?: unknown;
  reason: string;
  target: EditorBranchConflictTarget;
}>;

declare const branchCheckpointBrand: unique symbol;

/** Opaque shallow copy-on-write checkpoint captured on an `EditorBranch`. */
export interface EditorBranchCheckpoint<V extends Value = Value> {
  readonly [branchCheckpointBrand]: true;
  readonly document: EditorDocumentValue<V>;
  readonly selection: Selection;
}

/** Exact causal diff between a branch's current base and head. */
export type EditorBranchDiff<V extends Value = Value> = Readonly<{
  base: EditorDocumentValue<V>;
  change: DocumentChange;
  changedRecordSets: readonly string[];
  changedRoots: readonly string[];
  empty: boolean;
  head: EditorDocumentValue<V>;
  /** True when the parent editor has committed changes since this branch's base. */
  parentChanged: boolean;
}>;

/** Options for `createBranch(editor, options?)`. */
export type EditorBranchOptions<V extends Value = Value> = Readonly<{
  /**
   * Optional starting document snapshot or checkpoint. Defaults to the source
   * editor's current stored document (O(1) structural sharing). Passing an
   * arbitrary external document creates a detached sandbox branch.
   */
  at?:
    | EditorBranchCheckpoint<V>
    | EditorDocumentValue<ReadValue<V>>
    | EditorDocumentValue<V>;
  /** Optional logical ID for the created branch editor. */
  id?: string;
  /** Optional initial selection inside the branch. Defaults to `null`. */
  selection?: PersistedSelection;
}>;

/** Options for `branch.rebase(options?)`. */
export type EditorBranchRebaseOptions = Readonly<{
  /** Compute the rebased outcome without mutating the branch. */
  dryRun?: boolean;
  /** Per-conflict deterministic choices keyed by `EditorBranchConflict.id`. */
  resolutions?: Readonly<Record<string, EditorBranchConflictChoice>>;
  /** Conflict strategy: `'abort'` (default), `'branch'`, or `'parent'`. */
  strategy?: EditorBranchConflictStrategy;
}>;

/** Authored proposal options attached when merging a branch into an authored target. */
export type EditorBranchProposalOptions = Readonly<{
  /** Optional explicit authored change ID to mint or extend. */
  changeId?: string;
  /** Optional plain JSON metadata stored on the authored change (for example `{ reason }`). */
  data?: EditorJsonObject;
}>;

/** Options for `branch.merge(options?)`. */
export type EditorBranchMergeOptions = Readonly<{
  /** Compute and verify the merge outcome via admission checks without mutating target or branch. */
  dryRun?: boolean;
  /**
   * Optional authored proposal options (`changeId` / `data`) applied when merging
   * into an authored target editor or propose-only view.
   */
  proposal?: EditorBranchProposalOptions;
  /** Per-conflict deterministic choices keyed by `EditorBranchConflict.id`. */
  resolutions?: Readonly<Record<string, EditorBranchConflictChoice>>;
  /** Conflict strategy: `'abort'` (default), `'branch'`, or `'parent'`. */
  strategy?: EditorBranchConflictStrategy;
  /**
   * Optional target editor or view sharing the branch's parent owner
   * (for example an authored `propose` view). Defaults to the branch's source
   * editor/view.
   */
  target?: EditorRuntimeCarrier;
}>;

/** Reason a branch `rebase()` or `merge()` was blocked before applying changes. */
export type EditorBranchBlockedReason =
  | 'active-update'
  | 'destroyed'
  | 'invalid-target'
  | 'lineage-broken'
  | 'read-only'
  | 'refused'
  | 'schema-mismatch'
  | 'write-policy';

/** Outcome of `branch.rebase(options?)`. */
export type EditorBranchRebaseResult<V extends Value = Value> =
  | Readonly<{
      base: EditorDocumentValue<V>;
      change: DocumentChange;
      document: EditorDocumentValue<V>;
      status: 'rebased' | 'unchanged';
    }>
  | Readonly<{
      base: EditorDocumentValue<V>;
      branch: EditorDocumentValue<V>;
      conflicts: readonly [EditorBranchConflict, ...EditorBranchConflict[]];
      parent: EditorDocumentValue<V>;
      status: 'conflict';
    }>
  | Readonly<{
      message: string;
      reason: EditorBranchBlockedReason;
      status: 'blocked';
    }>;

/** Outcome of `branch.merge(options?)`. */
export type EditorBranchMergeResult<V extends Value = Value> =
  | Readonly<{
      change: DocumentChange;
      /** Authored change ID minted or extended when merging as a proposal. */
      changeId?: string;
      document: EditorDocumentValue<V>;
      fastForward: boolean;
      status: 'merged';
    }>
  | Readonly<{
      document: EditorDocumentValue<V>;
      status: 'unchanged';
    }>
  | Readonly<{
      base: EditorDocumentValue<V>;
      branch: EditorDocumentValue<V>;
      conflicts: readonly [EditorBranchConflict, ...EditorBranchConflict[]];
      parent: EditorDocumentValue<V>;
      status: 'conflict';
    }>
  | Readonly<{
      message: string;
      reason: EditorBranchBlockedReason;
      status: 'blocked';
    }>;

/** Branch control methods exposed directly on an `EditorBranch`. */
export type EditorBranchControls<V extends Value = Value> = Readonly<{
  /** Capture an O(1) shallow checkpoint of the branch's document, selection, and persistent causal stack. */
  checkpoint: () => EditorBranchCheckpoint<V>;
  /** Read the exact causal diff between this branch's current base and head. */
  diff: () => EditorBranchDiff<V>;
  /** Three-way merge this branch's causal changes into its parent (or `options.target`) atomically. */
  merge: (options?: EditorBranchMergeOptions) => EditorBranchMergeResult<V>;
  /** Three-way rebase this branch's causal changes onto the parent's latest head. */
  rebase: (options?: EditorBranchRebaseOptions) => EditorBranchRebaseResult<V>;
  /** Atomically restore this branch to an earlier checkpoint from this branch and rewind its causal stack. */
  restore: (checkpoint: EditorBranchCheckpoint<V>) => void;
}>;

/** Copy-on-write document branch that preserves its source editor's exact plugin surface. */
export type EditorBranch<TEditor extends EditorRuntimeCarrier = Editor> =
  ('root' extends keyof TEditor ? Omit<TEditor, 'root'> : TEditor) &
    EditorBranchControls<ValueOf<TEditor>>;
