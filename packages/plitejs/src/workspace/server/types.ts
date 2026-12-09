import type { DocumentChange } from '../../core/change/document-change';
import { cloneJson, jsonEqual } from '../../core/change/json';
import type { EditorRuntimeCarrier } from '../../core/editor-runtime';
import { getViewLensSession } from '../../core/lens-host';
import { getEditorSessionRecords } from '../../core/owner-store';
import { createEditorView } from '../../editor-runtime-view';
import type { Editor, EditorDocumentValue } from '../../interfaces/editor';
import type { EditorIndex } from '../../interfaces/index-engine';
import type { EditorJsonValue } from '../../interfaces/json';
import type { EditorLens } from '../../interfaces/lens';
import type { IndexedDocumentBlocks } from '../../sync/wire/skeleton';
import type {
  DocId,
  DocProjectionSpec,
  DocSummary,
  DocSummaryInput,
  ShapeSpec,
  WorkspaceCreateDocOptions,
  WorkspaceLinkRef,
  WorkspaceSubmitReceipt,
  WorkspaceWireClientMessage,
  WorkspaceWireServerMessage,
} from '../types';

export type CohortDocDelta = Readonly<{
  change?: DocumentChange;
  docId: DocId;
  originCorrectionChange?: DocumentChange;
  originCorrectionVersion?: number;
  rebased?: boolean;
}>;

export const DEFAULT_MAX_LOG_ENTRIES = 10_000;
export const SERVER_ALLOWED_KEYS = new Set([
  'authorize',
  'createEditor',
  'createId',
  'maxLogEntries',
  'onAdmit',
  'projection',
  'storage',
]);

/** Authorization level granted to a peer for one document. */
export type WorkspaceAccessLevel = 'edit' | 'none' | 'read' | 'suggest';

/** Server-side authorization grant evaluated for every shape read and document operation. */
export type WorkspaceGrant = Readonly<{
  /** Returns the peer's access level for `docId`. `'none'` hides existence completely. */
  access: (docId: DocId, summary: DocSummary | null) => WorkspaceAccessLevel;
  /** Authenticated actor identity. */
  actor: string;
  /** Optional `#4 EditorLens` enforced on both wire reads and wire writes. */
  lens?: (docId: DocId, summary: DocSummary | null) => EditorLens | null;
  /** Optional grant-level summary redaction applied before evaluating any Shape `where` filter. */
  projectSummary?: (summary: DocSummary) => DocSummary;
  /** Stable cache/cursor key identifying this grant's effective visibility class. */
  projectionKey: string;
}>;

/** Authentication payload presented when connecting a peer to a `WorkspaceSyncServer`. */
export type WorkspaceAuthRequest = Readonly<{
  actor: string;
  meta?: Readonly<Record<string, EditorJsonValue>>;
  token?: string;
}>;

/** Durable snapshot entry stored per document in `WorkspaceServerStorage`. */
export type WorkspaceServerStorageEntry = Readonly<{
  document: EditorDocumentValue;
  summary?: DocSummaryInput;
  version: number;
}>;

/** Atomic storage batch operation passed to `WorkspaceServerStorage.commitBatch`. */
export type WorkspaceServerStorageBatchOp =
  | Readonly<{
      docId: DocId;
      entry: WorkspaceServerStorageEntry;
      op: 'put';
    }>
  | Readonly<{
      docId: DocId;
      op: 'delete';
    }>;

/** Minimal server-side durable snapshot storage port. */
export type WorkspaceServerStorage = Readonly<{
  commitBatch?: (ops: readonly WorkspaceServerStorageBatchOp[]) => void;
  delete: (docId: DocId) => void;
  get: (docId: DocId) => WorkspaceServerStorageEntry | null;
  listIds: () => readonly DocId[];
  put: (docId: DocId, entry: WorkspaceServerStorageEntry) => void;
}>;

/** Creates an in-memory `WorkspaceServerStorage` adapter for tests and local hosts. */
export const memoryWorkspaceStorage = (): WorkspaceServerStorage => {
  const store = new Map<DocId, WorkspaceServerStorageEntry>();

  const cloneEntry = (
    entry: WorkspaceServerStorageEntry
  ): WorkspaceServerStorageEntry =>
    Object.freeze({
      document: cloneJson(entry.document),
      ...(entry.summary !== undefined
        ? { summary: cloneJson(entry.summary) }
        : {}),
      version: entry.version,
    });

  return Object.freeze({
    commitBatch: (ops) => {
      const staged = ops.map((op) =>
        op.op === 'put'
          ? { docId: op.docId, entry: cloneEntry(op.entry), op: 'put' as const }
          : op
      );

      for (const op of staged) {
        if (op.op === 'put') {
          store.set(op.docId, op.entry);
        } else {
          store.delete(op.docId);
        }
      }
    },
    delete: (docId) => {
      store.delete(docId);
    },
    get: (docId) => {
      const entry = store.get(docId);

      if (!entry) return null;

      return cloneEntry(entry);
    },
    listIds: () => Object.freeze([...store.keys()].sort()),
    put: (docId, entry) => {
      store.set(docId, cloneEntry(entry));
    },
  });
};

/** Options for `createWorkspaceSyncServer`. */
export type CreateWorkspaceSyncServerOptions<
  TEditor extends EditorRuntimeCarrier = Editor,
> = Readonly<{
  /** Authenticates a connecting peer and returns its `WorkspaceGrant` or `null`. */
  authorize: (request: WorkspaceAuthRequest) => WorkspaceGrant | null;
  /** Factory constructing a headless server editor for each document. */
  createEditor: (
    options: Readonly<{ docId: DocId; initialValue?: EditorDocumentValue }>
  ) => TEditor;
  /** Optional custom `DocId` generator for server-minted creates. */
  createId?: () => DocId;
  /** Maximum shape and document history entries retained before compaction (default `10_000`). */
  maxLogEntries?: number;
  /** Optional server-side admission guard evaluated after lens/rebase checks. */
  onAdmit?: (
    context: Readonly<{
      docId: DocId;
      document: EditorDocumentValue;
      grant: WorkspaceGrant;
    }>
  ) => Readonly<{ message?: string; ok: boolean }>;
  /** Optional `#2` summary projection spec (defaults to `defaultDocProjection`). */
  projection?: DocProjectionSpec;
  /** Optional durable snapshot storage adapter (defaults to `memoryWorkspaceStorage()`). */
  storage?: WorkspaceServerStorage;
}>;

/** Headless server authority for multi-document Shape partial sync and atomic cohort settlement. */
export type WorkspaceSyncServer<TEditor extends EditorRuntimeCarrier = Editor> =
  Readonly<{
    /** Compacts the shape log, advancing the compaction floor so stale cursors receive `must-refetch`. */
    compactLog: (keepLast?: number) => void;
    /** Connects one multiplexed peer session. */
    connect: (
      request: WorkspaceAuthRequest,
      handlers: Readonly<{
        onClose: (reason?: string) => void;
        onMessage: (message: WorkspaceWireServerMessage) => void;
      }>
    ) => Readonly<{
      close: () => void;
      peerId: string;
      send: (message: WorkspaceWireClientMessage) => void;
    }>;
    /** Creates a document directly on the server and fans out matching Shape ops. */
    createDoc: (
      options: WorkspaceCreateDocOptions
    ) => Readonly<{ docId: DocId; version: number }>;
    /** Deletes a document directly on the server and fans out removals/revocations. */
    deleteDoc: (docId: DocId) => boolean;
    /** Destroys all server editors and disconnects all peers. */
    destroy: () => void;
    /** Reads the authoritative canonical document snapshot and version. */
    getDocument: (
      docId: DocId
    ) => Readonly<{ document: EditorDocumentValue; version: number }> | null;
    /** Lists currently connected peer IDs. */
    listPeerIds: () => readonly string[];
    /** Applies an authoritative server-side edit to one document and fans out projected updates. */
    updateDoc: (docId: DocId, updater: (editor: TEditor) => void) => number;
    /**
     * Updates a connected peer's authorization grant atomically, bumping its
     * `grantGeneration`, revoking inaccessible open/cached docs, re-snapshotting narrowed
     * lens docs, and emitting `must-refetch (reason: 'acl-changed')` on active Shapes.
     */
    updateGrant: (peerId: string, nextGrant: WorkspaceGrant | null) => void;
  }>;

type ServerDocHistoryEntry = Readonly<{
  actor?: string;
  change: DocumentChange;
  document: EditorDocumentValue;
  txid?: string;
  version: number;
}>;

export type ServerDocRecord<TEditor extends EditorRuntimeCarrier> = {
  baseSummaryMeta?: DocSummaryInput;
  canonicalSummary: DocSummary;
  compactedFloorVersion: number;
  editor: TEditor;
  history: ServerDocHistoryEntry[];
  id: DocId;
  summaryIndex: EditorIndex<DocSummaryInput>;
  version: number;
};

type PeerProjectedHistoryEntry = Readonly<{
  change: DocumentChange;
  document: EditorDocumentValue;
  version: number;
}>;

export type PeerDocProjectionState = {
  access: 'edit' | 'read' | 'suggest';
  lastProjectedDoc: EditorDocumentValue;
  lens: EditorLens | null;
  minAcceptedGrantGen: number;
  projectedHistory: PeerProjectedHistoryEntry[];
  projectedToCanonical: Map<number, number>;
  projectedVersion: number;
};

type PeerShapeState = {
  handle: string;
  lastSentSummaries: Map<DocId, DocSummary>;
  spec: ShapeSpec;
  specKey: string;
  subscriptionId: string;
};

export type HandleLog = {
  entries: Array<Readonly<{ docId: DocId; offset: number }>>;
  floor: number;
  offset: number;
  offsetToSeq: Map<number, number>;
};

type PeerCachedSkeleton = Readonly<{
  docVersion: number;
  grantGeneration: number;
  indexed: IndexedDocumentBlocks;
}>;

export type ConnectedPeer = {
  closed: boolean;
  grant: WorkspaceGrant;
  grantGeneration: number;
  id: string;
  knownDocs: Set<DocId>;
  onClose: (reason?: string) => void;
  onMessage: (message: WorkspaceWireServerMessage) => void;
  openDocs: Map<DocId, PeerDocProjectionState>;
  projectedBlockCache: Map<DocId, PeerCachedSkeleton>;
  seenReceipts: Map<string, WorkspaceSubmitReceipt>;
  shapes: Map<string, PeerShapeState>;
  skeletonDocs: Set<DocId>;
};

const linkIdentityKey = (link: WorkspaceLinkRef): string =>
  link.resolved
    ? `r|${link.targetId}|${link.kind}|${link.root ?? ''}|${link.blockId ?? ''}|${link.sourceBlockId ?? ''}`
    : `u|${link.unresolvedTarget}|${link.kind}|${link.root ?? ''}|${link.blockId ?? ''}|${link.sourceBlockId ?? ''}|${link.label ?? ''}`;

const mergeSummaryLinks = (
  projectedLinks: readonly WorkspaceLinkRef[] | undefined,
  baseLinks: readonly WorkspaceLinkRef[] | undefined
): readonly WorkspaceLinkRef[] | undefined => {
  if (!baseLinks || baseLinks.length === 0) return projectedLinks;
  if (!projectedLinks || projectedLinks.length === 0) return baseLinks;

  const seen = new Set<string>();
  const merged: WorkspaceLinkRef[] = [];

  for (const link of baseLinks) {
    const key = linkIdentityKey(link);

    if (!seen.has(key)) {
      seen.add(key);
      merged.push(link);
    }
  }
  for (const link of projectedLinks) {
    const key = linkIdentityKey(link);

    if (!seen.has(key)) {
      seen.add(key);
      merged.push(link);
    }
  }

  return merged;
};

export const mergeServerSummaryMeta = (
  projected: DocSummaryInput,
  baseMeta?: DocSummaryInput
): DocSummaryInput => {
  if (!baseMeta) return projected;

  return {
    aliases:
      projected.aliases !== undefined ? projected.aliases : baseMeta.aliases,
    collection: projected.collection ?? baseMeta.collection,
    links: mergeSummaryLinks(projected.links, baseMeta.links),
    properties:
      projected.properties !== undefined
        ? { ...baseMeta.properties, ...projected.properties }
        : baseMeta.properties,
    tags: projected.tags !== undefined ? projected.tags : baseMeta.tags,
    title: projected.title !== undefined ? projected.title : baseMeta.title,
  };
};

export const isLensPermittingDocLifecycle = (
  canonicalEditor: Editor,
  lens: EditorLens,
  mode: 'create' | 'delete'
): boolean => {
  const view = createEditorView(canonicalEditor, { lens });
  const session = getViewLensSession(view);

  if (!session) return false;
  if (session.isReadOnly() || session.isBlocksReadOnly()) return false;

  const canonicalValue = canonicalEditor.read.value();

  if (!jsonEqual(view.read.value(), canonicalValue)) {
    return false;
  }

  const snap = session.project(
    canonicalValue,
    getEditorSessionRecords(canonicalEditor),
    'stored'
  );

  for (const [root, mapping] of snap.rootMappings) {
    if (mapping.missingSubtree) return false;
    const indices = mapping.canonicalChildren.map((_, idx) => idx);

    if (indices.length === 0) continue;
    try {
      if (mode === 'delete') {
        session.assertBlocksRemovable(indices, root, snap);
      } else {
        session.assertBlocksWritable(indices, root, snap);
      }
    } catch {
      return false;
    }
  }

  return true;
};

/**
 * Creates a pure-TypeScript server authority enforcing project-before-filter
 * Shape ACLs, historical-base `#4 EditorLens` wire write confinement,
 * grant-bound resumable cursors, and all-or-nothing multi-doc `workspace-submit`.
 */

export type PeerSubmitHandlerDeps<TEditor extends EditorRuntimeCarrier> =
  Readonly<{
    commitStorageBatch: (ops: readonly WorkspaceServerStorageBatchOp[]) => void;
    computePeerDocView: (
      peer: ConnectedPeer,
      doc: ServerDocRecord<TEditor>,
      includeDocument: boolean,
      cloneNonLens?: boolean
    ) => Readonly<{
      access: 'edit' | 'read' | 'suggest';
      document?: EditorDocumentValue;
      lens: EditorLens | null;
      summary: DocSummary;
    }> | null;
    deriveSummaryFromEditor: (
      docId: DocId,
      editor: Editor,
      summaryIndex: EditorIndex<DocSummaryInput>,
      baseMeta: DocSummaryInput | undefined,
      prevSummary?: DocSummary
    ) => DocSummary;
    docs: Map<DocId, ServerDocRecord<TEditor>>;
    fanoutCommit: (
      deltas: readonly CohortDocDelta[],
      origin?: Readonly<{ peerId: string; txid?: string }>
    ) => void;
    findHistoryDuplicateReceipt: (
      peer: ConnectedPeer,
      message: Extract<WorkspaceWireClientMessage, { type: 'workspace-submit' }>
    ) => WorkspaceSubmitReceipt | undefined;
    installDocRecord: (
      docId: DocId,
      editor: TEditor,
      baseSummaryMeta: DocSummaryInput | undefined,
      version: number
    ) => ServerDocRecord<TEditor>;
    lookupActorReceipt: (
      actor: string,
      txid: string
    ) => WorkspaceSubmitReceipt | undefined;
    mintDocId: () => DocId;
    options: CreateWorkspaceSyncServerOptions<TEditor>;
    projection: DocProjectionSpec;
    recordProjectedMapping: (
      openState: PeerDocProjectionState,
      projectedVersion: number,
      canonicalVersion: number,
      change: DocumentChange,
      document: EditorDocumentValue
    ) => void;
    recordSeenReceipt: (
      peer: ConnectedPeer,
      txid: string,
      receipt: WorkspaceSubmitReceipt
    ) => void;
    trimDocHistory: (doc: ServerDocRecord<TEditor>) => void;
  }>;
