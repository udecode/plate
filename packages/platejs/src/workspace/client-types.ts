import type {
  Descendant,
  DocumentValue,
  Editor,
  EditorLensPort,
} from '../core';
import type { DocUrl } from './documents';
import type { DocProjectionSpec } from './projection';
import type { WorkspaceStore } from './store';
import type {
  DocId,
  DocSummary,
  ShapeCursor,
  ShapeFilter,
  ShapeSpec,
  WorkspaceLinkKind,
  WorkspaceLinkRef,
  WorkspaceShapeOp,
  WorkspaceWireClientMessage,
  WorkspaceWireServerMessage,
} from './types';

/** Partial summary overrides supplied when creating or importing a workspace document. */
export interface DocSummaryInput {
  readonly aliases?: readonly string[];
  readonly bodyText?: string;
  readonly collection?: string;
  readonly docId?: DocId;
  readonly id?: DocId;
  readonly links?: readonly WorkspaceLinkRef[];
  readonly properties?: Readonly<Record<string, unknown>>;
  readonly tags?: readonly string[];
  readonly title?: string;
}

/** Lifecycle loading status of a workspace `DocHandle`. */
export type DocHandleStatus = 'idle' | 'opening' | 'ready' | 'unavailable';

/** Discriminated snapshot of a `DocHandle` pairing status, editor, and summary. */
export type DocHandleSnapshot<TEditor = Editor> =
  | Readonly<{ editor: null; status: 'idle'; summary: DocSummary | null }>
  | Readonly<{ editor: null; status: 'opening'; summary: DocSummary | null }>
  | Readonly<{ editor: TEditor; status: 'ready'; summary: DocSummary }>
  | Readonly<{ editor: null; status: 'unavailable'; summary: null }>;

/** Reactive handle managing lifecycle, retention, editor access, and summary of a document. */
export interface DocHandle<TEditor = Editor> {
  readonly editor: () => TEditor | null;
  readonly id: DocId;
  readonly isDirty: () => boolean;
  readonly isRetained: () => boolean;
  readonly retain: () => () => void;
  readonly snapshot: () => DocHandleSnapshot<TEditor>;
  readonly status: () => DocHandleStatus;
  readonly subscribe: (listener: () => void) => () => void;
  readonly summary: () => DocSummary | null;
  readonly url: DocUrl;
  readonly view: (lens?: EditorLensPort) => TEditor | null;
  readonly whenReady: (
    options?: Readonly<{ signal?: AbortSignal }>
  ) => Promise<DocHandle<TEditor>>;
}

/** Directed link edge between two documents in the workspace link graph. */
export interface WorkspaceGraphEdge {
  readonly blockId?: string;
  readonly from: DocId;
  readonly kind: WorkspaceLinkKind;
  readonly label?: string;
  readonly root?: string;
  readonly sourceBlockId?: string;
  readonly to: DocId;
}

/** Outgoing document link whose target could not be resolved to an existing document. */
export interface WorkspaceUnresolvedLink {
  readonly blockId?: string;
  readonly from: DocId;
  readonly kind: WorkspaceLinkKind;
  readonly label?: string;
  readonly root?: string;
  readonly sourceBlockId?: string;
  readonly target: string;
}

/** Result of resolving a title or alias target to workspace document IDs. */
export type WorkspaceAliasResolution =
  | Readonly<{ id: DocId; status: 'resolved' }>
  | Readonly<{ ids: readonly [DocId, DocId, ...DocId[]]; status: 'ambiguous' }>
  | Readonly<{ status: 'unresolved' }>;

/** Reachable graph traversal node reporting target document ID, depth, and cycle flag. */
export interface WorkspaceReachableNode {
  readonly cycle: boolean;
  readonly depth: number;
  readonly id: DocId;
  readonly via: WorkspaceLinkKind;
}

/** Read-only query interface over the workspace document link and backlink graph. */
export interface WorkspaceGraphReader {
  readonly backlinks: (
    id: DocId,
    options?: Readonly<{ kind?: WorkspaceLinkKind }>
  ) => readonly WorkspaceGraphEdge[];
  readonly hasCycle: (
    fromId: DocId,
    options?: Readonly<{ kind?: WorkspaceLinkKind; maxDepth?: number }>
  ) => boolean;
  readonly outgoing: (
    id: DocId,
    options?: Readonly<{ kind?: WorkspaceLinkKind }>
  ) => readonly WorkspaceGraphEdge[];
  readonly reachable: (
    fromId: DocId,
    options?: Readonly<{
      direction?: 'incoming' | 'outgoing';
      kind?: WorkspaceLinkKind;
      maxDepth?: number;
    }>
  ) => readonly WorkspaceReachableNode[];
  readonly resolveAlias: (target: string) => WorkspaceAliasResolution;
  readonly unresolved: (fromId?: DocId) => readonly WorkspaceUnresolvedLink[];
  readonly wouldCreateCycle: (
    fromId: DocId,
    toId: DocId,
    options?: Readonly<{ kind?: WorkspaceLinkKind; maxDepth?: number }>
  ) => boolean;
}

/** Allowed scalar key type for secondary workspace indexes. */
export type WorkspaceIndexKey = string | number;

/** Declares a typed secondary workspace index for `createWorkspace({ indexes })`. */
export function defineWorkspaceIndex<TKey extends WorkspaceIndexKey = string>(
  spec: Readonly<{
    key: string;
    keys: (summary: DocSummary) => readonly TKey[];
  }>
) {
  return Object.freeze({ ...spec });
}

/** Phantom-typed descriptor for a whole-workspace derived index. */
export interface WorkspaceIndex<out TValue> {
  readonly name: string;
  readonly '~value'?: TValue;
}

/** Phantom-typed descriptor for a key-addressable workspace index. */
export interface WorkspaceKeyedIndex<
  TKey extends WorkspaceIndexKey,
  out TValue,
> {
  readonly name: string;
  readonly '~key'?: (key: TKey) => void;
  readonly '~value'?: TValue;
}

/** Phantom-typed descriptor for a bucket index mapping keys to document IDs. */
export interface WorkspaceBucketIndex<TKey extends WorkspaceIndexKey> {
  readonly name: string;
  readonly '~key'?: (key: TKey) => void;
}

/** Overloaded reader function querying whole, keyed, or bucket workspace indexes. */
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

/** Summary of added, updated, removed, and revoked document IDs for a workspace commit. */
export interface WorkspaceCommit {
  readonly added: readonly DocId[];
  readonly author?: string;
  readonly changed: readonly DocId[];
  readonly origin?: string;
  readonly removed: readonly DocId[];
  readonly revision: number;
  readonly revoked: readonly DocId[];
  readonly txid?: string;
  readonly updated: readonly DocId[];
}

/** Granular record-level change description attached to a document upsert delta. */
export type WorkspaceRecordDelta =
  | Readonly<{ kind: 'unchanged' }>
  | Readonly<{
      kind: 'ops';
      ops: Readonly<Record<string, Readonly<Record<string, string | null>>>>;
    }>
  | Readonly<{ kind: 'replace' }>;

/** Reason explaining why a document was removed from a workspace view. */
export type WorkspaceRemoveReason = 'deleted' | 'revoked' | 'uncovered';

/** Single document upsert, removal, invalidation, or clear entry within a workspace delta. */
export type WorkspaceDocDelta =
  | Readonly<{
      bodyChanged: boolean;
      docId: DocId;
      kind: 'upsert';
      recordDelta: WorkspaceRecordDelta;
      summary: DocSummary;
      summaryChanged: boolean;
    }>
  | Readonly<{
      docId: DocId;
      kind: 'remove';
      reason: WorkspaceRemoveReason;
    }>
  | Readonly<{
      docId: DocId;
      kind: 'invalidate-content';
      summary: DocSummary;
    }>
  | Readonly<{
      kind: 'clear';
      reason: 'revoked';
    }>;

/** Ordered batch of document deltas and shape cursor updates emitted by a workspace. */
export interface WorkspaceDelta {
  readonly author?: string;
  readonly cursor?: ShapeCursor;
  readonly deltaSeq: number;
  readonly entries: readonly WorkspaceDocDelta[];
  readonly grantGeneration: number;
  readonly ops?: readonly WorkspaceShapeOp[];
  readonly origin?: string;
  readonly txid?: string;
}

/** Options controlling lens projection, link preloading, and cancellation when opening documents. */
export interface WorkspaceOpenOptions {
  readonly lens?: EditorLensPort;
  readonly resolve?: Readonly<{
    embeds?: boolean | number;
    links?: boolean | number;
    maxDocs?: number;
  }>;
  readonly signal?: AbortSignal;
}

/** Options for creating a new document with optional ID, value, and summary. */
export interface WorkspaceCreateDocOptions {
  readonly id?: DocId;
  readonly initialValue?: DocumentValue;
  readonly summary?: DocSummaryInput;
}

/** Context passed to a workspace's `createEditor` factory when hydrating a document. */
export interface WorkspaceCreateEditorContext {
  readonly docId: DocId;
  readonly initialValue?: DocumentValue;
  readonly summary?: DocSummary;
}

/** Active client connection handle sending workspace wire messages until closed. */
export interface WorkspaceTransportConnection {
  readonly close: () => void;
  readonly send: (message: WorkspaceWireClientMessage) => void;
}

/** Inbound message and close callbacks supplied when connecting a `WorkspaceTransport`. */
export interface WorkspaceTransportHandlers {
  readonly onClose: (reason?: string) => void;
  readonly onMessage: (message: WorkspaceWireServerMessage) => void;
}

/** Transport interface connecting a workspace client to a remote or local server. */
export interface WorkspaceTransport {
  readonly close?: () => void;
  readonly connect: (
    handlers: WorkspaceTransportHandlers
  ) => WorkspaceTransportConnection;
  readonly fetchDoc?: (docId: DocId) => Promise<DocumentValue | null>;
  readonly subscribeShape?: (
    spec: ShapeSpec,
    listener: (delta: WorkspaceDelta) => void
  ) => () => void;
}

/** Immutable state snapshot of a subscribed workspace shape query. */
export interface WorkspaceShapeSnapshot {
  readonly cursor: ShapeCursor | null;
  readonly docs: readonly DocSummary[];
  readonly status: 'closed' | 'connecting' | 'ready';
}

/** Live subscription handle tracking documents matching a workspace shape query. */
export interface WorkspaceShapeSubscription {
  readonly close: () => void;
  readonly snapshot: () => WorkspaceShapeSnapshot;
  readonly subscribe: (listener: () => void) => () => void;
}

/** Configuration options for creating a multi-document `Workspace` instance. */
export interface CreateWorkspaceOptions<TEditor = Editor> {
  readonly createEditor?: (context: WorkspaceCreateEditorContext) => TEditor;
  readonly createId?: () => DocId;
  readonly maxOpenDocs?: number;
  readonly projection?: DocProjectionSpec;
  readonly store?: WorkspaceStore;
  readonly transport?: WorkspaceTransport;
}

/** Multi-document workspace managing handles, link graph, indexes, queries, and sync transport. */
export interface Workspace<TEditor = Editor> {
  readonly closeDocument: (docId: DocId) => void;
  readonly create: (options?: WorkspaceCreateDocOptions) => DocHandle<TEditor>;
  readonly delete: (idOrUrl: DocId | DocUrl) => boolean;
  readonly deltaSeq: () => number;
  readonly destroy: () => void;
  readonly doc: (idOrUrl: DocId | DocUrl) => DocHandle<TEditor>;
  readonly evict: (idOrUrl: DocId | DocUrl) => boolean;
  readonly flush: () => Promise<void>;
  readonly getDocument: (docId: DocId) => DocumentValue | null;
  readonly graph: WorkspaceGraphReader;
  readonly importCold: (
    idOrUrl: DocId | DocUrl,
    document: DocumentValue,
    options?: Readonly<{
      summary?: DocSummaryInput;
      syncTransport?: boolean;
    }>
  ) => Promise<DocSummary>;
  readonly list: () => readonly DocSummary[];
  readonly listDocuments: () => readonly DocSummary[];
  readonly open: (
    idOrUrl: DocId | DocUrl,
    options?: WorkspaceOpenOptions
  ) => Promise<DocHandle<TEditor>>;
  readonly openDocument: (
    docId: DocId,
    initial: DocumentValue | readonly Descendant[],
    title?: string
  ) => void;
  readonly query: (filter?: ShapeFilter) => readonly DocSummary[];
  readonly readDocument: (
    idOrUrl: DocId | DocUrl
  ) => Promise<DocumentValue | null>;
  readonly readIndex: WorkspaceIndexReader;
  readonly revision: () => number;
  readonly store: WorkspaceStore;
  readonly subscribe: (
    listener: (commit: WorkspaceCommit) => void
  ) => () => void;
  readonly subscribeDeltas: (
    listener: (delta: WorkspaceDelta) => void
  ) => () => void;
  readonly subscribeIndex: {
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
  readonly subscribeShape: (spec: ShapeSpec) => WorkspaceShapeSubscription;
  readonly transport?: WorkspaceTransport;
}

/** Per-document change entry inside an atomic `workspace-submit` wire frame. */
export type WorkspaceSubmitDocEntry = Readonly<{
  baseVersion: number;
  change: Readonly<Record<string, unknown>>;
  docId: DocId;
}>;

/** Document creation entry inside an atomic `workspace-submit` wire frame. */
export type WorkspaceSubmitCreateEntry = Readonly<{
  docId?: DocId;
  initialValue?: DocumentValue;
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
