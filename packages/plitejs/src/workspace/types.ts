import type { DocumentChangeJson } from '../core/change/document-change';
import type { EditorRuntimeCarrier } from '../core/editor-runtime';
import type {
  EditorBranch,
  EditorBranchBlockedReason,
  EditorBranchConflict,
  EditorBranchConflictChoice,
  EditorBranchConflictStrategy,
  EditorBranchDiff,
} from '../interfaces/branch';
import type {
  Editor,
  EditorDocumentValue,
  EditorView,
  HistoryMissingParentPolicy,
  HistoryReplayOptions,
  HistoryRevertOptions,
  HistoryScopeFilter,
  PersistedDocument,
  PluginsOf,
  ValueOf,
} from '../interfaces/editor';
import type { IndexReadContext } from '../interfaces/index-engine';
import type { EditorJsonValue } from '../interfaces/json';
import type { EditorLens } from '../interfaces/lens';
import type { MultiTabCoordinator } from '../sync/wire/multi-tab-types';
import type { StorageAdapter } from '../sync/wire/storage-adapter';

declare const docIdBrand: unique symbol;
declare const workspaceIndexBrand: unique symbol;
declare const workspaceKeyedIndexBrand: unique symbol;
declare const workspaceBucketIndexBrand: unique symbol;
declare const workspaceBranchCheckpointBrand: unique symbol;

/** Validated canonical identifier for a document inside a `Workspace`. */
export type DocId = string & { readonly [docIdBrand]: true };

/** Canonical `doc://<id>[?root=<root>][#<blockId>]` document URL. */
export type DocUrl = `doc://${string}`;

/** Parsed components of a canonical `DocUrl`. */
export type ParsedDocUrl = Readonly<{
  /** Optional target block or heading anchor ID. */
  blockId?: string;
  /** Canonical document ID. */
  id: DocId;
  /** Optional target named root key. */
  root?: string;
}>;

/** Machine-readable error code carried by `WorkspaceError`. */
export type WorkspaceErrorCode =
  | 'branch-closed'
  | 'committing'
  | 'corrupt-storage'
  | 'destroyed'
  | 'doc-exists'
  | 'doc-not-found'
  | 'doc-not-ready'
  | 'doc-unavailable'
  | 'index-cycle'
  | 'invalid-doc-id'
  | 'invalid-shape'
  | 'invalid-url'
  | 'schema-mismatch'
  | 'transaction-aborted'
  | 'transport-error'
  | 'write-denied';

/** Edge classification in a workspace document graph. */
export type WorkspaceLinkKind = 'embed' | 'link' | 'relation';

/**
 * Discriminated outgoing reference extracted from a document.
 * Either points to a canonical `DocId` (`resolved: true`) or carries a raw
 * alias/path target (`resolved: false`).
 */
export type WorkspaceLinkRef =
  | Readonly<{
      blockId?: string;
      kind: WorkspaceLinkKind;
      label?: string;
      resolved: true;
      root?: string;
      sourceBlockId?: string;
      targetId: DocId;
    }>
  | Readonly<{
      blockId?: string;
      kind: WorkspaceLinkKind;
      label?: string;
      resolved: false;
      root?: string;
      sourceBlockId?: string;
      unresolvedTarget: string;
    }>;

/** Author-supplied or projected summary metadata before canonical normalization. */
export type DocSummaryInput = Readonly<{
  aliases?: readonly string[];
  collection?: string;
  links?: readonly WorkspaceLinkRef[];
  properties?: Readonly<Record<string, EditorJsonValue>>;
  tags?: readonly string[];
  title?: string;
}>;

/** Normalized lightweight projection cached on handles and streamed over Shapes. */
export type DocSummary = Readonly<{
  aliases: readonly string[];
  collection?: string;
  id: DocId;
  links: readonly WorkspaceLinkRef[];
  properties: Readonly<Record<string, EditorJsonValue>>;
  /** Monotonic summary-content revision; advances only when summary content changes. */
  summaryRevision: number;
  tags: readonly string[];
  title: string;
}>;

/** Pure `#2 defineIndex`-compatible projection mapping a hydrated doc into `DocSummaryInput`. */
export type DocProjectionSpec = Readonly<{
  /** Computes summary metadata from tracked `#2` index reads. */
  compute: (ctx: IndexReadContext, docId: DocId) => DocSummaryInput;
  /** Optional structural equality gate for Salsa early cutoff (defaults to JSON equality). */
  equals?: (a: DocSummaryInput, b: DocSummaryInput) => boolean;
}>;

/** Lifecycle state of a `DocHandle`. */
export type DocHandleStatus = 'idle' | 'opening' | 'ready' | 'unavailable';

/** Discriminated snapshot returned by `DocHandle.snapshot()`, eliminating illegal states. */
export type DocHandleSnapshot<TEditor extends EditorRuntimeCarrier = Editor> =
  | Readonly<{ editor: null; status: 'idle'; summary: DocSummary | null }>
  | Readonly<{ editor: null; status: 'opening'; summary: DocSummary | null }>
  | Readonly<{ editor: TEditor; status: 'ready'; summary: DocSummary }>
  | Readonly<{ editor: null; status: 'unavailable'; summary: null }>;

/** Lazy handle wrapping one document in a `Workspace`. */
export type DocHandle<TEditor extends EditorRuntimeCarrier = Editor> =
  Readonly<{
    /** Returns the hydrated `Editor` when `status === 'ready'`, otherwise `null`. */
    editor: () => TEditor | null;
    /** Canonical document ID. */
    readonly id: DocId;
    /** True when the hydrated editor has unacknowledged local mutations. */
    isDirty: () => boolean;
    /** True while at least one caller or active branch holds a `retain()` pin. */
    isRetained: () => boolean;
    /** Pins this handle against LRU eviction until the returned release callback runs. */
    retain: () => () => void;
    /** Reads the current discriminated handle snapshot (stable reference for `useSyncExternalStore`). */
    snapshot: () => DocHandleSnapshot<TEditor>;
    /** Reads the current lifecycle status. */
    status: () => DocHandleStatus;
    /** Subscribes to handle status, summary, or editor transitions. */
    subscribe: (listener: () => void) => () => void;
    /** Reads the latest lightweight summary projection (available even while `'idle'`). */
    summary: () => DocSummary | null;
    /** Canonical `doc://<id>` URL for this handle. */
    readonly url: DocUrl;
    /** Returns a `#4` writable lens view over this handle's hydrated editor, or `null` when not ready. */
    view: (
      lens?: EditorLens
    ) => EditorView<ValueOf<TEditor>, PluginsOf<TEditor>> | null;
    /** Resolves once the handle reaches `'ready'` or `'unavailable'`. */
    whenReady: (
      options?: Readonly<{ signal?: AbortSignal }>
    ) => Promise<DocHandle<TEditor>>;
  }>;

/** Resolved directed edge in the workspace link graph. */
export type WorkspaceGraphEdge = Readonly<{
  blockId?: string;
  from: DocId;
  kind: WorkspaceLinkKind;
  label?: string;
  root?: string;
  sourceBlockId?: string;
  to: DocId;
}>;

/** Unresolved outgoing link awaiting a matching document title or alias. */
export type WorkspaceUnresolvedLink = Readonly<{
  blockId?: string;
  from: DocId;
  kind: WorkspaceLinkKind;
  label?: string;
  root?: string;
  sourceBlockId?: string;
  target: string;
}>;

/** Deterministic result of resolving a normalized title or alias string. */
export type WorkspaceAliasResolution =
  | Readonly<{ id: DocId; status: 'resolved' }>
  | Readonly<{ ids: readonly [DocId, DocId, ...DocId[]]; status: 'ambiguous' }>
  | Readonly<{ status: 'unresolved' }>;

/** Reachable node entry returned by bounded graph traversals. */
export type WorkspaceReachableNode = Readonly<{
  cycle: boolean;
  depth: number;
  id: DocId;
  via: WorkspaceLinkKind;
}>;

/** Incremental graph query surface over all known workspace summaries. */
export type WorkspaceGraphReader = Readonly<{
  /** Incoming resolved edges pointing to `id`. */
  backlinks: (
    id: DocId,
    options?: Readonly<{ kind?: WorkspaceLinkKind }>
  ) => readonly WorkspaceGraphEdge[];
  /** True when a directed cycle is reachable from `fromId` within `maxDepth`. */
  hasCycle: (
    fromId: DocId,
    options?: Readonly<{ kind?: WorkspaceLinkKind; maxDepth?: number }>
  ) => boolean;
  /** Outgoing resolved edges from `id`. */
  outgoing: (
    id: DocId,
    options?: Readonly<{ kind?: WorkspaceLinkKind }>
  ) => readonly WorkspaceGraphEdge[];
  /** Bounded BFS traversal over outgoing or incoming edges with cycle tagging. */
  reachable: (
    fromId: DocId,
    options?: Readonly<{
      direction?: 'incoming' | 'outgoing';
      kind?: WorkspaceLinkKind;
      maxDepth?: number;
    }>
  ) => readonly WorkspaceReachableNode[];
  /** Deterministically resolves a document ID, title, or alias. */
  resolveAlias: (target: string) => WorkspaceAliasResolution;
  /** Lists unresolved outgoing links for one document or the entire workspace. */
  unresolved: (fromId?: DocId) => readonly WorkspaceUnresolvedLink[];
  /** True when adding a directed edge `fromId -> toId` would introduce a cycle. */
  wouldCreateCycle: (
    fromId: DocId,
    toId: DocId,
    options?: Readonly<{ kind?: WorkspaceLinkKind; maxDepth?: number }>
  ) => boolean;
}>;

/** Valid key domain for keyed and bucketed workspace indexes. */
export type WorkspaceIndexKey = string | number;

/** Nominal handle for a singleton workspace index created by `defineWorkspaceIndex`. */
export interface WorkspaceIndex<out TValue> {
  readonly [workspaceIndexBrand]: 'singleton';
  readonly name: string;
  readonly '~value'?: TValue;
}

/** Nominal handle for a keyed Salsa DAG workspace index created by `defineWorkspaceIndex`. */
export interface WorkspaceKeyedIndex<
  TKey extends WorkspaceIndexKey,
  out TValue,
> {
  readonly [workspaceKeyedIndexBrand]: 'keyed';
  readonly name: string;
  readonly '~key'?: (key: TKey) => void;
  readonly '~value'?: TValue;
}

/** Nominal handle for an O(delta) inverted bucket index created by `defineWorkspaceIndex`. */
export interface WorkspaceBucketIndex<TKey extends WorkspaceIndexKey> {
  readonly [workspaceBucketIndexBrand]: 'bucket';
  readonly name: string;
  readonly '~key'?: (key: TKey) => void;
}

/** Overloaded reader evaluating singleton, keyed, and bucketed workspace indexes. */
export type WorkspaceIndexReader = {
  <TValue>(index: WorkspaceIndex<TValue>): TValue;
  <TKey extends WorkspaceIndexKey, TValue>(
    index: WorkspaceKeyedIndex<TKey, TValue>,
    key: NoInfer<TKey>
  ): TValue;
  <TKey extends WorkspaceIndexKey>(
    index: WorkspaceBucketIndex<TKey>,
    key: NoInfer<TKey>
  ): readonly DocId[];
};

/** Dependency-tracked read context passed to `defineWorkspaceIndex` compute functions. */
export type WorkspaceIndexContext = Readonly<{
  backlinks: WorkspaceGraphReader['backlinks'];
  doc: (id: DocId) => DocSummary | null;
  docs: () => readonly DocSummary[];
  index: WorkspaceIndexReader;
  outgoing: WorkspaceGraphReader['outgoing'];
  resolveAlias: WorkspaceGraphReader['resolveAlias'];
  unresolved: WorkspaceGraphReader['unresolved'];
}>;

/**
 * Neutral structured predicate AST for Electric-style Shape partial sync.
 * Evaluated strictly AFTER grant/lens projection on the server and identically on the client.
 */
export type ShapeFilter =
  | Readonly<{
      field: string;
      op: 'eq' | 'gt' | 'gte' | 'lt' | 'lte' | 'neq';
      value: EditorJsonValue;
    }>
  | Readonly<{ field: string; op: 'in'; values: readonly EditorJsonValue[] }>
  | Readonly<{ field: string; op: 'contains'; value: EditorJsonValue }>
  | Readonly<{ field: string; op: 'exists'; value?: boolean }>
  | Readonly<{ kind?: WorkspaceLinkKind; op: 'linksTo'; targetId: DocId }>
  | Readonly<{ filters: readonly ShapeFilter[]; op: 'and' | 'or' }>
  | Readonly<{ filter: ShapeFilter; op: 'not' }>;

/** Pure query specification for a Shape summary subscription. */
export type ShapeSpec = Readonly<{
  /** Optional structured predicate evaluated on authorized `DocSummary` entries. */
  where?: ShapeFilter;
}>;

/** Resumable Electric-style cursor bound to a server shape handle and log offset. */
export type ShapeCursor = Readonly<{
  handle: string;
  offset: number;
}>;

/** Lifecycle state of a `WorkspaceShapeSubscription`. */
export type ShapeSubscriptionStatus =
  | 'catching-up'
  | 'closed'
  | 'connecting'
  | 'live'
  | 'refetching';

/** Immutable snapshot exposed by `WorkspaceShapeSubscription.snapshot()`. */
export type WorkspaceShapeSnapshot = Readonly<{
  cursor: ShapeCursor | null;
  docs: readonly DocSummary[];
  status: ShapeSubscriptionStatus;
}>;

/** Live subscription syncing a Shape-filtered subset of workspace summaries. */
export type WorkspaceShapeSubscription = Readonly<{
  /** Unsubscribes from this Shape and releases its summary coverage claims. */
  close: () => void;
  /** Current resumable `(handle, offset)` cursor, or `null` before initial catch-up. */
  cursor: () => ShapeCursor | null;
  /** Sorted array of authorized summaries currently matching this Shape. */
  docs: () => readonly DocSummary[];
  /** Client-local subscription ID. */
  readonly id: string;
  /** Forces a clean reset and re-bootstrap of this Shape subscription. */
  refetch: () => void;
  /** Snapshot for `useSyncExternalStore`. */
  snapshot: () => WorkspaceShapeSnapshot;
  /** Normalized `ShapeSpec` governing this subscription. */
  readonly spec: ShapeSpec;
  /** Current subscription lifecycle status. */
  status: () => ShapeSubscriptionStatus;
  /** Subscribes to status, cursor, or matched-summary changes. */
  subscribe: (listener: () => void) => () => void;
  /** Resolves once the Shape catches up to `'live'` (or rejects on close/abort). */
  whenLive: (options?: Readonly<{ signal?: AbortSignal }>) => Promise<void>;
}>;

/** Single membership or update entry inside a `shape-data` frame. */
export type WorkspaceShapeOp =
  | Readonly<{ op: 'upsert'; summary: DocSummary }>
  | Readonly<{ docId: DocId; op: 'remove' }>;

/** Per-document change entry inside an atomic `workspace-submit` wire frame. */
export type WorkspaceSubmitDocEntry = Readonly<{
  baseVersion: number;
  change: DocumentChangeJson;
  docId: DocId;
}>;

/** Document creation entry inside an atomic `workspace-submit` wire frame. */
export type WorkspaceSubmitCreateEntry = Readonly<{
  docId?: DocId;
  initialValue?: EditorDocumentValue;
  summary?: DocSummaryInput;
}>;

/** Independent server settlement receipt for a `workspace-submit` frame. */
export type WorkspaceSubmitReceipt =
  | Readonly<{
      created: Readonly<Record<string, DocId>>;
      docVersions: Readonly<Record<string, number>>;
      grantGeneration: number;
      status: 'accepted' | 'duplicate' | 'satisfied';
      txid: string;
    }>
  | Readonly<{
      docId?: DocId;
      grantGeneration: number;
      message: string;
      reason:
        | 'conflict'
        | 'doc-exists'
        | 'stale-base'
        | 'unauthorized'
        | 'validation-failed'
        | 'write-denied';
      status: 'refused';
      txid: string;
    }>;

/** Multiplexed client-to-server wire message carried over `WorkspaceTransport`. */
export type WorkspaceWireClientMessage =
  | Readonly<{
      cursor?: ShapeCursor;
      spec: ShapeSpec;
      subscriptionId: string;
      type: 'shape-subscribe';
    }>
  | Readonly<{ subscriptionId: string; type: 'shape-unsubscribe' }>
  | Readonly<{ docId: DocId; type: 'doc-open' }>
  | Readonly<{ docId: DocId; type: 'doc-close' }>
  | Readonly<{
      creates?: readonly WorkspaceSubmitCreateEntry[];
      deletes?: readonly DocId[];
      docs: readonly WorkspaceSubmitDocEntry[];
      grantGeneration?: number;
      txid: string;
      type: 'workspace-submit';
    }>;

/** Single document operation inside an atomic `doc-cohort` wire message. */
export type WorkspaceDocCohortOp =
  | Readonly<{
      change: DocumentChangeJson;
      docId: DocId;
      op: 'update';
      summary: DocSummary;
      version: number;
    }>
  | Readonly<{
      access: 'edit' | 'read' | 'suggest';
      docId: DocId;
      document: EditorDocumentValue;
      op: 'snapshot';
      projected: boolean;
      replace?: boolean;
      summary: DocSummary;
      version: number;
    }>
  | Readonly<{
      docId: DocId;
      op: 'revoked';
    }>;

/** Multiplexed server-to-client wire message carried over `WorkspaceTransport`. */
export type WorkspaceWireServerMessage =
  | Readonly<{
      grantGeneration: number;
      handle: string;
      offset: number;
      ops: readonly WorkspaceShapeOp[];
      subscriptionId: string;
      txid?: string;
      type: 'shape-data';
    }>
  | Readonly<{
      grantGeneration: number;
      handle: string;
      kind: 'up-to-date';
      offset: number;
      subscriptionId: string;
      type: 'shape-control';
    }>
  | Readonly<{
      grantGeneration: number;
      handle: string;
      kind: 'must-refetch';
      reason: 'acl-changed' | 'compacted' | 'shape-changed';
      subscriptionId: string;
      type: 'shape-control';
    }>
  | Readonly<{
      access: 'edit' | 'read' | 'suggest';
      docId: DocId;
      document: EditorDocumentValue;
      grantGeneration: number;
      projected: boolean;
      replace?: boolean;
      summary: DocSummary;
      type: 'doc-snapshot';
      version: number;
    }>
  | Readonly<{
      grantGeneration: number;
      ops: readonly WorkspaceDocCohortOp[];
      txid?: string;
      type: 'doc-cohort';
    }>
  | Readonly<{
      docId: DocId;
      grantGeneration: number;
      type: 'doc-unavailable';
    }>
  | Readonly<{
      docId: DocId;
      grantGeneration: number;
      type: 'doc-revoked';
    }>
  | Readonly<{
      receipt: WorkspaceSubmitReceipt;
      type: 'workspace-receipt';
    }>;

/** Single multiplexed transport connecting a `Workspace` to a workspace sync server. */
export type WorkspaceTransport = Readonly<{
  connect: (
    handlers: Readonly<{
      onClose: (reason?: string) => void;
      onMessage: (message: WorkspaceWireServerMessage) => void;
    }>
  ) => Readonly<{
    close: () => void;
    send: (message: WorkspaceWireClientMessage) => void;
  }>;
}>;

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

/** Options for creating a new document in a workspace or workspace branch. */
export type WorkspaceCreateDocOptions = Readonly<{
  id?: DocId;
  initialValue?: EditorDocumentValue;
  summary?: DocSummaryInput;
}>;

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

/** Atomic delta emitted to `workspace.subscribe` listeners after each consistency barrier. */
export type WorkspaceCommit = Readonly<{
  added: readonly DocId[];
  author?: string;
  changed: readonly DocId[];
  origin?: string;
  removed: readonly DocId[];
  revoked: readonly DocId[];
  revision: number;
  txid?: string;
  updated: readonly DocId[];
}>;

/**
 * Incremental public document-scoped `#1` record delta (`recordSet -> recordId -> canonical JSON | null`).
 * Excludes internal CRDT record sets (`shared-state`, `record-meta`, `authored-*`) and ephemeral session scope.
 */
export type WorkspaceRecordDelta =
  | Readonly<{ kind: 'unchanged' }>
  | Readonly<{
      kind: 'ops';
      ops: Readonly<Record<string, Readonly<Record<string, string | null>>>>;
    }>
  | Readonly<{ kind: 'replace' }>;

/** Reason a document was removed from the workspace's active delta stream. */
export type WorkspaceRemoveReason = 'deleted' | 'revoked' | 'uncovered';

/** Single document mutation entry inside an atomic `WorkspaceDelta` batch. */
export type WorkspaceDocDelta =
  | Readonly<{
      /** True when document tree/text/root structure changed (false for pure `#1` record or summary-only edits). */
      bodyChanged: boolean;
      docId: DocId;
      kind: 'upsert';
      /** Explicit `#1` public document-record sync mode (`'unchanged'`, O(delta) `'ops'`, or full `'replace'`). */
      recordDelta: WorkspaceRecordDelta;
      summary: DocSummary;
      /** True when `summary` content changed relative to the previous workspace state. */
      summaryChanged: boolean;
    }>
  | Readonly<{
      docId: DocId;
      kind: 'remove';
      reason: WorkspaceRemoveReason;
    }>
  | Readonly<{
      /** Signals that a cold/evicted doc's grant changed; derived stores must drop cached body & records while keeping the projected summary. */
      docId: DocId;
      kind: 'invalidate-content';
      summary: DocSummary;
    }>
  | Readonly<{
      /** Signals workspace-wide revocation (e.g. session grant revoked); derived stores must purge all cached rows across sessions. */
      kind: 'clear';
      reason: 'revoked';
    }>;

/**
 * Atomic O(delta) mutation batch emitted to `workspace.subscribeDeltas()` listeners.
 * Fires on every authoritative workspace mutation (including body-only and `#1` record-only edits)
 * without waking `workspace.subscribe()` or breaking `#2` Salsa early cutoff.
 */
export type WorkspaceDelta = Readonly<{
  author?: string;
  deltaSeq: number;
  entries: readonly WorkspaceDocDelta[];
  grantGeneration: number;
  origin?: string;
  txid?: string;
}>;

/** Options for hydrating a document (and optionally its linked neighbors) via `workspace.open()`. */
export type WorkspaceOpenOptions = Readonly<{
  /** Optional `#4` lens composed on reads via `handle.view(lens)`. */
  lens?: EditorLens;
  /** Optional Jazz-style bounded-depth eager hydration for linked/embedded targets. */
  resolve?: Readonly<{
    embeds?: boolean | number;
    links?: boolean | number;
    maxDocs?: number;
  }>;
  /** Optional abort signal cancelling hydration wait. */
  signal?: AbortSignal;
}>;

/** Factory context supplied to `CreateWorkspaceOptions.createEditor`. */
export type WorkspaceCreateEditorContext = Readonly<{
  docId: DocId;
  initialValue?: EditorDocumentValue | PersistedDocument;
  summary?: DocSummary;
}>;

/** Options passed to `createWorkspace`. */
export type CreateWorkspaceOptions<
  TEditor extends EditorRuntimeCarrier = Editor,
> = Readonly<{
  /** Optional multi-tab coordinator enabling leader-ordered offline cross-tab cohort convergence. */
  coordinator?: MultiTabCoordinator;
  /** Factory creating an `Editor` instance when hydrating a document. */
  createEditor: (context: WorkspaceCreateEditorContext) => TEditor;
  /** Optional custom `DocId` generator for `create()`. */
  createId?: () => DocId;
  /** Maximum number of simultaneously hydrated unretained editors before LRU eviction (default `64`). */
  maxOpenDocs?: number;
  /** Optional `#2` early-cutoff summary projection spec (defaults to `defaultDocProjection`). */
  projection?: DocProjectionSpec;
  /** Optional multiplexed transport connecting this workspace to a `WorkspaceSyncServer`. */
  transport?: WorkspaceTransport;
}>;

/** Options passed to `openWorkspace` for durable lock-free local persistence. */
export type OpenWorkspaceOptions<
  TEditor extends EditorRuntimeCarrier = Editor,
> = CreateWorkspaceOptions<TEditor> &
  Readonly<{
    /** Optional storage key namespace prefix (default `'workspace'`). */
    namespace?: string;
    /** Lock-free `StorageAdapter` persisting committed cohorts and document snapshots. */
    storage: StorageAdapter;
  }>;

/** Multi-document workspace graph, partial-sync, and atomic transaction runtime. */
export type Workspace<TEditor extends EditorRuntimeCarrier = Editor> =
  Readonly<{
    /** Creates a copy-on-write multi-document branch sharing untouched documents at O(1) cost. */
    branch: () => WorkspaceBranch<TEditor>;
    /** Creates and hydrates a new local document immediately. */
    create: (options?: WorkspaceCreateDocOptions) => DocHandle<TEditor>;
    /** Deletes a document from the workspace, clearing its summary, graph edges, and editor. */
    delete: (idOrUrl: DocId | DocUrl) => boolean;
    /** Monotonic delta sequence incremented on every authoritative mutation (including body/record-only edits). */
    deltaSeq: () => number;
    /** Destroys all hydrated editors, closes shapes/transport, and releases resources. */
    destroy: () => void;
    /** Returns or registers the lazy `DocHandle` for `idOrUrl` synchronously. */
    doc: (idOrUrl: DocId | DocUrl) => DocHandle<TEditor>;
    /**
     * Evicts a hydrated editor back to `'idle'` (preserving its `DocSummary`) if unretained and clean.
     * Returns `false` if the handle is not hydrated, retained, dirty, or currently committing.
     */
    evict: (idOrUrl: DocId | DocUrl) => boolean;
    /** Awaits durability of all pending local persistence cohort writes (no-op without storage). */
    flush: () => Promise<void>;
    /** Incremental backlink, unresolved-link, alias, and cycle-check reader. */
    readonly graph: WorkspaceGraphReader;
    /**
     * Imports or updates a document snapshot and its summary without hydrating
     * an `'idle'` editor (updates in-place if already `'ready'`).
     */
    importCold: (
      idOrUrl: DocId | DocUrl,
      document: EditorDocumentValue,
      options?: Readonly<{
        summary?: DocSummaryInput;
        syncTransport?: boolean;
      }>
    ) => Promise<DocSummary>;
    /** Lists all known authorized `DocSummary` entries sorted by `DocId`. */
    list: () => readonly DocSummary[];
    /** Hydrates `idOrUrl` (and optional `resolve` neighbors) to `'ready'` or `'unavailable'`. */
    open: (
      idOrUrl: DocId | DocUrl,
      options?: WorkspaceOpenOptions
    ) => Promise<DocHandle<TEditor>>;
    /** Reads the latest document snapshot whether hydrated (`'ready'`) or cold (`'idle'`). */
    readDocument: (
      idOrUrl: DocId | DocUrl
    ) => Promise<EditorDocumentValue | null>;
    /** Evaluates a singleton, keyed, or O(delta) bucket index created by `defineWorkspaceIndex`. */
    readIndex: WorkspaceIndexReader;
    /** Monotonic workspace commit revision incremented after each atomic consistency barrier. */
    revision: () => number;
    /** Subscribes to atomic `WorkspaceCommit` deltas emitted after each consistency barrier. */
    subscribe: (listener: (commit: WorkspaceCommit) => void) => () => void;
    /**
     * Subscribes to atomic `WorkspaceDelta` batches for derived query/search stores.
     * Fires on every document, summary, body, `#1` record, deletion, and ACL revocation barrier
     * without triggering `workspace.subscribe()` on body-only or record-only commits.
     */
    subscribeDeltas: (listener: (delta: WorkspaceDelta) => void) => () => void;
    /** Subscribes to invalidations of a specific workspace index (and key for keyed/bucket indexes). */
    subscribeIndex: {
      <TValue>(index: WorkspaceIndex<TValue>, listener: () => void): () => void;
      <TKey extends WorkspaceIndexKey, TValue>(
        index: WorkspaceKeyedIndex<TKey, TValue>,
        key: NoInfer<TKey>,
        listener: () => void
      ): () => void;
      <TKey extends WorkspaceIndexKey>(
        index: WorkspaceBucketIndex<TKey>,
        key: NoInfer<TKey>,
        listener: () => void
      ): () => void;
    };
    /** Subscribes to an Electric-style partial Shape stream of authorized summaries. */
    subscribeShape: (spec: ShapeSpec) => WorkspaceShapeSubscription;
    /**
     * Runs a synchronous atomic multi-document transaction backed by `workspace.branch()`.
     * Throws `WorkspaceError('transaction-aborted')` with zero live mutations on conflict or block.
     */
    transaction: <TResult>(
      fn: (branch: WorkspaceBranch<TEditor>) => TResult,
      options?: WorkspaceBranchMergeOptions<TEditor>
    ) => TResult;
  }>;

/** Options configuring a cross-document `WorkspaceUndoManager`. */
export type WorkspaceUndoManagerOptions = Readonly<{
  ignoredOrigins?: readonly string[];
  maxDepth?: number;
  mergeWindowMs?: number;
  onMissingParent?: HistoryMissingParentPolicy;
  trackedAuthors?: readonly string[];
  trackedDocs?: readonly DocId[];
  trackedOrigins?: readonly string[];
}>;

/** Metadata summary for one cross-document cohort entry in `WorkspaceUndoManager`. */
export type WorkspaceUndoEntrySummary = Readonly<{
  author?: string;
  createdDocs: readonly DocId[];
  deletedDocs: readonly DocId[];
  docIds: readonly DocId[];
  id: string;
  origin?: string;
  timestamp: number;
  txid?: string;
}>;

/** Target selector for `WorkspaceUndoManager.revert()`. */
export type WorkspaceUndoRevertTarget =
  | Readonly<{ author: string; kind: 'author' }>
  | Readonly<{ entryIds: readonly string[]; kind: 'entryIds' }>
  | Readonly<{ kind: 'origin'; origin: string }>
  | Readonly<{ kind: 'txid'; txid: string }>;

/** Outcome returned by `WorkspaceUndoManager` `undo`, `redo`, and `revert`. */
export type WorkspaceUndoResult =
  | Readonly<{
      docIds: readonly DocId[];
      entryId: string;
      status: 'applied';
      txid: string;
    }>
  | Readonly<{
      blockedDocs: ReadonlyArray<
        Readonly<{
          docId: DocId;
          missingParents?: readonly string[];
          reason: string;
        }>
      >;
      status: 'blocked';
    }>
  | Readonly<{ status: 'busy' | 'empty' }>
  | Readonly<{ status: 'failed' }>;

/** Atomic cross-document undo, redo, and selective revert manager over a `Workspace`. */
export type WorkspaceUndoManager = Readonly<{
  canRedo: (filter?: HistoryScopeFilter) => boolean;
  canUndo: (filter?: HistoryScopeFilter) => boolean;
  clear: () => void;
  destroy: () => void;
  entries: (
    branch?: 'redo' | 'undo',
    filter?: HistoryScopeFilter
  ) => readonly WorkspaceUndoEntrySummary[];
  redo: (options?: HistoryReplayOptions) => Promise<WorkspaceUndoResult>;
  revert: (
    target: WorkspaceUndoRevertTarget,
    options?: HistoryRevertOptions
  ) => Promise<WorkspaceUndoResult>;
  subscribe: (listener: () => void) => () => void;
  undo: (options?: HistoryReplayOptions) => Promise<WorkspaceUndoResult>;
}>;
