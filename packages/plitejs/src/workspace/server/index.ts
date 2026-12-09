import { createBranch } from '../../core/branch';
import {
  DocumentChange,
  documentChangeBetween,
  rebaseDocumentChange,
} from '../../core/change/document-change';
import { cloneJson, jsonEqual } from '../../core/change/json';
import type { JsonEditorValue } from '../../core/change/tokens';
import type { EditorRuntimeCarrier } from '../../core/editor-runtime';
import {
  liftLensChange,
  projectDocumentChangeFromSnapshots,
} from '../../core/lens-change-project';
import { getViewLensSession } from '../../core/lens-host';
import { getEditorSessionRecords } from '../../core/owner-store';
import { EditorReadOnlyError } from '../../core/refusal';
import { runWithCohortObserverGuard } from '../../core/transaction-runner';
import { createEditorView } from '../../editor-runtime-view';
import type { Editor, EditorDocumentValue } from '../../interfaces/editor';
import type { EditorIndex } from '../../interfaces/index-engine';
import type { EditorJsonValue } from '../../interfaces/json';
import { type EditorLens, EditorLensError } from '../../interfaces/lens';
import { SYNC_REBASE } from '../../sync/wire/protocol';
import {
  buildIndexedDocumentBlocks,
  type DocumentBlockQuery,
  type IndexedDocumentBlocks,
  pageIndexedSkeleton,
  sliceIndexedDocumentBlocks,
} from '../../sync/wire/skeleton';
import { assertClosedWorkspaceOptions, WorkspaceError } from '../errors';
import {
  createDocSummaryIndex,
  defaultDocProjection,
  normalizeDocSummary,
  summaryContentEqual,
} from '../projection';
import {
  assertValidShapeFilter,
  canonicalShapeKey,
  evaluateShapeFilter,
} from '../shape-filter';
import type {
  DocId,
  DocProjectionSpec,
  DocSummary,
  DocSummaryInput,
  ShapeSpec,
  WorkspaceCreateDocOptions,
  WorkspaceDocCohortOp,
  WorkspaceLinkRef,
  WorkspaceShapeOp,
  WorkspaceSubmitReceipt,
  WorkspaceTransport,
  WorkspaceWireClientMessage,
  WorkspaceWireServerMessage,
} from '../types';
import { isValidDocId, parseDocId } from '../url';

const DEFAULT_MAX_LOG_ENTRIES = 10_000;
const SERVER_ALLOWED_KEYS = new Set([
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

type ServerDocRecord<TEditor extends EditorRuntimeCarrier> = {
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

type PeerDocProjectionState = {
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

type HandleLog = {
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

type ConnectedPeer = {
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

const mergeServerSummaryMeta = (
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

const isLensPermittingDocLifecycle = (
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
export const createWorkspaceSyncServer = <
  TEditor extends EditorRuntimeCarrier = Editor,
>(
  options: CreateWorkspaceSyncServerOptions<TEditor>
): WorkspaceSyncServer<TEditor> => {
  assertClosedWorkspaceOptions(
    options,
    SERVER_ALLOWED_KEYS,
    'createWorkspaceSyncServer'
  );
  if (typeof options.authorize !== 'function') {
    throw new TypeError(
      'createWorkspaceSyncServer requires an authorize function.'
    );
  }
  if (typeof options.createEditor !== 'function') {
    throw new TypeError(
      'createWorkspaceSyncServer requires a createEditor factory.'
    );
  }

  const projection = options.projection ?? defaultDocProjection;
  const storage = options.storage ?? memoryWorkspaceStorage();
  const maxLogEntries = Math.max(
    1,
    Math.floor(options.maxLogEntries ?? DEFAULT_MAX_LOG_ENTRIES)
  );
  const docs = new Map<DocId, ServerDocRecord<TEditor>>();
  const peers = new Map<string, ConnectedPeer>();
  const handleLogs = new Map<string, HandleLog>();
  const globalCommitLog: Array<Readonly<{ docId: DocId; seq: number }>> = [];

  let globalCommitSeq = 0;
  let globalCommitFloor = 0;
  let peerSeq = 0;
  let docIdSeq = 0;
  let destroyed = false;

  const assertAlive = (): void => {
    if (destroyed) {
      throw new WorkspaceError(
        'destroyed',
        'WorkspaceSyncServer has been destroyed.'
      );
    }
  };

  const mintDocId = (): DocId => {
    if (options.createId) {
      const id = options.createId();

      if (!isValidDocId(id)) {
        throw new WorkspaceError(
          'invalid-doc-id',
          `Custom createId() returned invalid DocId "${String(id)}".`
        );
      }

      return id;
    }
    docIdSeq += 1;
    const candidate = parseDocId(`doc-${docIdSeq}`);

    if (!candidate) {
      throw new WorkspaceError(
        'invalid-doc-id',
        'Failed to generate workspace DocId.'
      );
    }

    return candidate;
  };

  const getOrCreateHandleLog = (handle: string): HandleLog => {
    let log = handleLogs.get(handle);

    if (!log) {
      log = {
        entries: [],
        floor: 0,
        offset: 0,
        offsetToSeq: new Map([[0, globalCommitSeq]]),
      };
      handleLogs.set(handle, log);
    }

    return log;
  };

  const appendHandleLog = (
    handle: string,
    docIds: readonly DocId[],
    commitSeq: number
  ): number => {
    const log = getOrCreateHandleLog(handle);

    if (docIds.length === 0) return log.offset;
    log.offset += 1;
    log.offsetToSeq.set(log.offset, commitSeq);
    for (const docId of docIds) {
      log.entries.push(Object.freeze({ docId, offset: log.offset }));
    }
    if (log.entries.length > maxLogEntries) {
      const dropCount = log.entries.length - maxLogEntries;
      const dropped = log.entries.splice(0, dropCount);
      const lastDropped = dropped.at(-1);

      if (lastDropped) {
        log.floor = Math.max(log.floor, lastDropped.offset);
      }
      for (const offsetKey of log.offsetToSeq.keys()) {
        if (offsetKey < log.floor) {
          log.offsetToSeq.delete(offsetKey);
        }
      }
    }

    return log.offset;
  };

  const recordGlobalCommit = (docIds: readonly DocId[]): number => {
    if (docIds.length === 0) return globalCommitSeq;
    globalCommitSeq += 1;
    for (const docId of docIds) {
      globalCommitLog.push(Object.freeze({ docId, seq: globalCommitSeq }));
    }
    if (globalCommitLog.length > maxLogEntries) {
      const dropCount = globalCommitLog.length - maxLogEntries;
      const dropped = globalCommitLog.splice(0, dropCount);
      const lastDropped = dropped.at(-1);

      if (lastDropped) {
        globalCommitFloor = Math.max(globalCommitFloor, lastDropped.seq);
      }
    }

    return globalCommitSeq;
  };

  const actorSeenReceipts = new Map<
    string,
    Map<string, WorkspaceSubmitReceipt>
  >();

  const lookupActorReceipt = (
    actor: string,
    txid: string
  ): WorkspaceSubmitReceipt | undefined =>
    actorSeenReceipts.get(actor)?.get(txid);

  const findHistoryDuplicateReceipt = (
    peer: ConnectedPeer,
    message: Extract<WorkspaceWireClientMessage, { type: 'workspace-submit' }>
  ): WorkspaceSubmitReceipt | undefined => {
    if (
      message.docs.length === 0 ||
      (message.creates?.length ?? 0) > 0 ||
      (message.deletes?.length ?? 0) > 0
    ) {
      return undefined;
    }
    const docVersions: Record<string, number> = {};

    for (const item of message.docs) {
      const doc = docs.get(item.docId);

      if (!doc) return undefined;
      const match = doc.history.find(
        (h) => h.actor === peer.grant.actor && h.txid === message.txid
      );

      if (!match) return undefined;
      docVersions[item.docId] = match.version;
    }

    return Object.freeze({
      created: Object.freeze({}),
      docVersions: Object.freeze(docVersions),
      grantGeneration: peer.grantGeneration,
      status: 'duplicate' as const,
      txid: message.txid,
    });
  };

  const recordSeenReceipt = (
    peer: ConnectedPeer,
    txid: string,
    receipt: WorkspaceSubmitReceipt
  ): void => {
    if (receipt.status === 'refused' && receipt.reason === 'stale-base') {
      return;
    }
    peer.seenReceipts.set(txid, receipt);
    while (peer.seenReceipts.size > maxLogEntries) {
      const oldest = peer.seenReceipts.keys().next().value;

      if (oldest === undefined) break;
      peer.seenReceipts.delete(oldest);
    }
    // Keep cross-reconnect dedup strictly per-actor and accepted-only so refused
    // submits or another peer's traffic can never evict an actor's accepted txids.
    if (receipt.status === 'refused') return;
    let perActor = actorSeenReceipts.get(peer.grant.actor);

    if (!perActor) {
      perActor = new Map();
      actorSeenReceipts.set(peer.grant.actor, perActor);
    }
    perActor.set(txid, receipt);
    const maxPerActorReceipts = Math.max(maxLogEntries, 2048);

    while (perActor.size > maxPerActorReceipts) {
      const oldest = perActor.keys().next().value;

      if (oldest === undefined) break;
      perActor.delete(oldest);
    }
  };

  const recordProjectedMapping = (
    openState: PeerDocProjectionState,
    projectedVersion: number,
    canonicalVersion: number,
    change: DocumentChange,
    document: EditorDocumentValue
  ): void => {
    openState.projectedToCanonical.set(projectedVersion, canonicalVersion);
    while (openState.projectedToCanonical.size > maxLogEntries) {
      const oldest = openState.projectedToCanonical.keys().next().value;

      if (oldest === undefined) break;
      openState.projectedToCanonical.delete(oldest);
    }
    openState.projectedHistory.push(
      Object.freeze({
        change,
        document,
        version: projectedVersion,
      })
    );
    if (openState.projectedHistory.length > maxLogEntries) {
      openState.projectedHistory.splice(
        0,
        openState.projectedHistory.length - maxLogEntries
      );
    }
  };

  const commitStorageBatch = (
    ops: readonly WorkspaceServerStorageBatchOp[]
  ): void => {
    if (ops.length === 0) return;
    if (storage.commitBatch) {
      storage.commitBatch(ops);

      return;
    }
    for (const op of ops) {
      if (op.op === 'put') {
        storage.put(op.docId, op.entry);
      } else {
        storage.delete(op.docId);
      }
    }
  };

  const deriveSummaryFromEditor = (
    docId: DocId,
    editor: Editor,
    summaryIndex: EditorIndex<DocSummaryInput>,
    baseMeta: DocSummaryInput | undefined,
    prevSummary?: DocSummary
  ): DocSummary => {
    const projected = editor.read.index(summaryIndex);
    const merged = mergeServerSummaryMeta(projected, baseMeta);
    const candidate = normalizeDocSummary(
      docId,
      merged,
      prevSummary?.summaryRevision ?? 1
    );

    if (prevSummary && summaryContentEqual(prevSummary, candidate)) {
      return prevSummary;
    }

    return normalizeDocSummary(
      docId,
      merged,
      (prevSummary?.summaryRevision ?? 0) + 1
    );
  };

  const makeShapeHandle = (peer: ConnectedPeer, specKey: string): string =>
    `${peer.grant.projectionKey}|g${peer.grantGeneration}|${specKey}`;

  /**
   * Computes a peer's authorized view of `doc`:
   * - returns `null` when `grant.access === 'none'` (existence hidden)
   * - projects document and summary through `grant.lens` (WITHOUT leaking canonical `baseSummaryMeta`)
   * - applies `grant.projectSummary` redaction BEFORE any Shape filter runs
   */
  const computePeerDocView = (
    peer: ConnectedPeer,
    doc: ServerDocRecord<TEditor>,
    includeDocument: boolean,
    cloneNonLens = true
  ): Readonly<{
    access: 'edit' | 'read' | 'suggest';
    document?: EditorDocumentValue;
    lens: EditorLens | null;
    summary: DocSummary;
  }> | null => {
    const access = peer.grant.access(doc.id, doc.canonicalSummary);

    if (access === 'none') return null;

    const lens = peer.grant.lens?.(doc.id, doc.canonicalSummary) ?? null;
    let peerDoc: EditorDocumentValue | undefined;
    let peerSummary: DocSummary;

    if (lens !== null) {
      const view = createEditorView(doc.editor as unknown as Editor, { lens });

      if (includeDocument) {
        peerDoc = cloneJson(view.read.value());
      }
      // Never merge canonical `doc.baseSummaryMeta` through a lens.
      peerSummary = deriveSummaryFromEditor(
        doc.id,
        view,
        doc.summaryIndex,
        undefined
      );
    } else {
      if (includeDocument) {
        const rawValue = (doc.editor as unknown as Editor).read.value();

        peerDoc = cloneNonLens ? cloneJson(rawValue) : rawValue;
      }
      peerSummary = doc.canonicalSummary;
    }

    if (peer.grant.projectSummary) {
      peerSummary = peer.grant.projectSummary(peerSummary);
    }

    return Object.freeze({
      access,
      ...(peerDoc !== undefined ? { document: peerDoc } : {}),
      lens,
      summary: peerSummary,
    });
  };

  type CohortDocDelta = Readonly<{
    change?: DocumentChange;
    docId: DocId;
    originCorrectionChange?: DocumentChange;
    originCorrectionVersion?: number;
    rebased?: boolean;
  }>;

  const fanoutCommit = (
    deltas: readonly CohortDocDelta[],
    origin?: Readonly<{ peerId: string; txid?: string }>
  ): void => {
    if (deltas.length === 0) return;

    const commitSeq = recordGlobalCommit(deltas.map((d) => d.docId));
    const committedHandleOffsets = new Map<string, number>();

    for (const peer of peers.values()) {
      if (peer.closed) continue;

      const isOriginPeer = origin !== undefined && peer.id === origin.peerId;
      const peerTxid = isOriginPeer ? origin.txid : undefined;

      // 1. Update every active Shape subscription using project-before-filter & equality cutoff.
      for (const sub of peer.shapes.values()) {
        const ops: WorkspaceShapeOp[] = [];
        const changedIds: DocId[] = [];

        for (const delta of deltas) {
          const { docId } = delta;
          const doc = docs.get(docId);
          const prevSent = sub.lastSentSummaries.get(docId);
          const wasMatched = prevSent !== undefined;

          if (!doc) {
            if (wasMatched) {
              sub.lastSentSummaries.delete(docId);
              ops.push(Object.freeze({ docId, op: 'remove' as const }));
              changedIds.push(docId);
            }
            continue;
          }

          const view = computePeerDocView(peer, doc, false);
          const matches =
            view !== null &&
            (!sub.spec.where ||
              evaluateShapeFilter(view.summary, sub.spec.where));

          if (matches && view !== null) {
            if (!wasMatched || !summaryContentEqual(prevSent, view.summary)) {
              sub.lastSentSummaries.set(docId, view.summary);
              peer.knownDocs.add(docId);
              ops.push(
                Object.freeze({ op: 'upsert' as const, summary: view.summary })
              );
              changedIds.push(docId);
            }
          } else if (wasMatched) {
            // Identical wire op for both where-miss and ACL-loss (zero existence oracle).
            sub.lastSentSummaries.delete(docId);
            ops.push(Object.freeze({ docId, op: 'remove' as const }));
            changedIds.push(docId);
          }
        }

        if (ops.length > 0) {
          let nextOffset = committedHandleOffsets.get(sub.handle);

          if (nextOffset === undefined) {
            nextOffset = appendHandleLog(sub.handle, changedIds, commitSeq);
            committedHandleOffsets.set(sub.handle, nextOffset);
          }

          peer.onMessage({
            grantGeneration: peer.grantGeneration,
            handle: sub.handle,
            offset: nextOffset,
            ops: Object.freeze(ops),
            subscriptionId: sub.subscriptionId,
            ...(peerTxid !== undefined ? { txid: peerTxid } : {}),
            type: 'shape-data',
          });
        }
      }

      // 2. Bundle open-doc updates/revocations into ONE atomic `doc-cohort` frame.
      const cohortOps: WorkspaceDocCohortOp[] = [];

      for (const delta of deltas) {
        const { docId } = delta;
        const openState = peer.openDocs.get(docId);

        if (!openState) continue;

        const doc = docs.get(docId);

        if (!doc) {
          peer.openDocs.delete(docId);
          peer.knownDocs.delete(docId);
          cohortOps.push(Object.freeze({ docId, op: 'revoked' as const }));
          continue;
        }

        const view = computePeerDocView(peer, doc, true);

        if (!view || !view.document) {
          peer.openDocs.delete(docId);
          peer.knownDocs.delete(docId);
          cohortOps.push(Object.freeze({ docId, op: 'revoked' as const }));
          continue;
        }

        if (isOriginPeer) {
          // Origin peer already reconciled its in-flight change locally via OT before receipt;
          // emit a delta update only when the server rewrote projected content (e.g., ID remint).
          if (
            delta.originCorrectionChange &&
            !delta.originCorrectionChange.empty &&
            delta.originCorrectionVersion !== undefined
          ) {
            cohortOps.push(
              Object.freeze({
                change: delta.originCorrectionChange.toJSON(),
                docId,
                op: 'update' as const,
                summary: view.summary,
                version: delta.originCorrectionVersion,
              })
            );
          }
          continue;
        }

        if (view.lens !== null) {
          // Skip broadcasting hidden-only commits so lens peers see zero hidden activity.
          if (jsonEqual(openState.lastProjectedDoc, view.document)) {
            continue;
          }
          const projectedDelta = projectDocumentChangeFromSnapshots(
            doc.editor as unknown as Editor,
            openState.lastProjectedDoc,
            view.document
          );

          if (projectedDelta.empty) {
            openState.lastProjectedDoc = view.document;
            continue;
          }

          openState.projectedVersion += 1;
          openState.lastProjectedDoc = view.document;
          openState.access = view.access;
          openState.lens = view.lens;
          recordProjectedMapping(
            openState,
            openState.projectedVersion,
            doc.version,
            projectedDelta,
            view.document
          );
          cohortOps.push(
            Object.freeze({
              change: projectedDelta.toJSON(),
              docId,
              op: 'update' as const,
              summary: view.summary,
              version: openState.projectedVersion,
            })
          );
          continue;
        }

        // Non-lens remote peer: always emit delta update so live editors survive in place.
        const remoteDelta =
          delta.change && !delta.change.empty
            ? delta.change
            : documentChangeBetween(
                openState.lastProjectedDoc,
                view.document,
                {}
              );

        openState.lastProjectedDoc = view.document;
        openState.projectedVersion = doc.version;
        openState.access = view.access;
        openState.lens = null;
        recordProjectedMapping(
          openState,
          doc.version,
          doc.version,
          remoteDelta,
          view.document
        );

        cohortOps.push(
          Object.freeze({
            change: remoteDelta.toJSON(),
            docId,
            op: 'update' as const,
            summary: view.summary,
            version: doc.version,
          })
        );
      }

      if (cohortOps.length > 0) {
        peer.onMessage({
          grantGeneration: peer.grantGeneration,
          ops: Object.freeze(cohortOps),
          ...(peerTxid !== undefined ? { txid: peerTxid } : {}),
          type: 'doc-cohort',
        });
      }

      // 3. Notify peers tracking unopened skeleton views of changed or revoked docs.
      for (const delta of deltas) {
        const { docId } = delta;
        const prevCached = peer.projectedBlockCache.get(docId);

        peer.projectedBlockCache.delete(docId);
        if (!peer.skeletonDocs.has(docId)) continue;

        const doc = docs.get(docId);

        if (!doc) {
          peer.skeletonDocs.delete(docId);
          peer.knownDocs.delete(docId);
          if (
            !cohortOps.some((op) => op.docId === docId && op.op === 'revoked')
          ) {
            peer.onMessage({
              docId,
              grantGeneration: peer.grantGeneration,
              type: 'doc-revoked',
            });
          }
          continue;
        }

        const view = computePeerDocView(peer, doc, true, false);

        if (!view || !view.document) {
          peer.skeletonDocs.delete(docId);
          peer.knownDocs.delete(docId);
          if (
            !cohortOps.some((op) => op.docId === docId && op.op === 'revoked')
          ) {
            peer.onMessage({
              docId,
              grantGeneration: peer.grantGeneration,
              type: 'doc-revoked',
            });
          }
          continue;
        }

        const revisionContext =
          view.lens !== null
            ? `ws:${peer.grant.projectionKey}:g${peer.grantGeneration}:${doc.id}`
            : `ws:${peer.grant.projectionKey}:g${peer.grantGeneration}:${doc.id}:v${doc.version}`;
        const nextIndexed = buildIndexedDocumentBlocks(view.document, {
          revisionContext,
        });

        peer.projectedBlockCache.set(docId, {
          docVersion: doc.version,
          grantGeneration: peer.grantGeneration,
          indexed: nextIndexed,
        });

        // Skip invalidating lens skeleton views when hidden-only edits leave the projected blocks identical.
        if (
          view.lens !== null &&
          prevCached !== undefined &&
          prevCached.indexed.viewRevision === nextIndexed.viewRevision
        ) {
          continue;
        }

        peer.onMessage({
          docId,
          grantGeneration: peer.grantGeneration,
          type: 'doc-skeleton-invalidated',
          viewRevision: nextIndexed.viewRevision,
        });
      }
    }
  };

  const trimDocHistory = (doc: ServerDocRecord<TEditor>): void => {
    if (doc.history.length <= maxLogEntries) return;
    const dropCount = doc.history.length - maxLogEntries;
    const dropped = doc.history.splice(0, dropCount);
    const lastDropped = dropped.at(-1);

    if (lastDropped) {
      doc.compactedFloorVersion = Math.max(
        doc.compactedFloorVersion,
        lastDropped.version
      );
    }
  };

  const installDocRecord = (
    docId: DocId,
    editor: TEditor,
    baseSummaryMeta: DocSummaryInput | undefined,
    version: number
  ): ServerDocRecord<TEditor> => {
    const rawEditor = editor as unknown as Editor;
    const initialDoc = cloneJson(rawEditor.read.value());
    const summaryIndex = createDocSummaryIndex(docId, projection);
    const summary = deriveSummaryFromEditor(
      docId,
      rawEditor,
      summaryIndex,
      baseSummaryMeta
    );
    const record: ServerDocRecord<TEditor> = {
      baseSummaryMeta:
        baseSummaryMeta !== undefined ? cloneJson(baseSummaryMeta) : undefined,
      canonicalSummary: summary,
      compactedFloorVersion: version,
      editor,
      history: [
        Object.freeze({
          change: DocumentChange.empty,
          document: initialDoc,
          version,
        }),
      ],
      id: docId,
      summaryIndex,
      version,
    };

    docs.set(docId, record);

    return record;
  };

  // Hydrate pre-existing durable records WITHOUT mutating stored versions or losing summary metadata.
  for (const id of storage.listIds()) {
    const stored = storage.get(id);

    if (!stored) continue;
    const editor = options.createEditor({
      docId: id,
      initialValue: cloneJson(stored.document),
    });

    installDocRecord(id, editor, stored.summary, stored.version);
  }

  const handlePeerSubmit = (
    peer: ConnectedPeer,
    message: Extract<WorkspaceWireClientMessage, { type: 'workspace-submit' }>
  ): void => {
    const startGrant = peer.grant;
    const startGrantGen = peer.grantGeneration;

    const existingReceipt =
      peer.seenReceipts.get(message.txid) ??
      lookupActorReceipt(peer.grant.actor, message.txid) ??
      findHistoryDuplicateReceipt(peer, message);

    if (existingReceipt) {
      const dupReceipt: WorkspaceSubmitReceipt =
        existingReceipt.status === 'refused'
          ? {
              ...existingReceipt,
              grantGeneration: peer.grantGeneration,
            }
          : Object.freeze({
              ...existingReceipt,
              grantGeneration: peer.grantGeneration,
              status: 'duplicate' as const,
            });

      peer.onMessage({ receipt: dupReceipt, type: 'workspace-receipt' });

      return;
    }

    const refuse = (
      reason: Extract<WorkspaceSubmitReceipt, { status: 'refused' }>['reason'],
      errMessage: string,
      docId?: DocId
    ): void => {
      const receipt: WorkspaceSubmitReceipt = Object.freeze({
        ...(docId !== undefined ? { docId } : {}),
        grantGeneration: peer.grantGeneration,
        message: errMessage,
        reason,
        status: 'refused' as const,
        txid: message.txid,
      });

      recordSeenReceipt(peer, message.txid, receipt);
      peer.onMessage({ receipt, type: 'workspace-receipt' });
    };

    if (
      typeof message.txid !== 'string' ||
      message.txid.length === 0 ||
      !Array.isArray(message.docs) ||
      (message.creates !== undefined && !Array.isArray(message.creates)) ||
      (message.deletes !== undefined && !Array.isArray(message.deletes))
    ) {
      refuse('validation-failed', 'Malformed workspace-submit frame.');

      return;
    }

    if (
      message.grantGeneration !== undefined &&
      message.grantGeneration > startGrantGen
    ) {
      refuse('stale-base', 'Stale grant generation.');

      return;
    }

    const preparedCreates: Array<
      Readonly<{
        docId: DocId;
        document: EditorDocumentValue;
        editor: TEditor;
        summary?: DocSummaryInput;
      }>
    > = [];
    const preparedDeletes: DocId[] = [];
    const preparedEdits: Array<
      Readonly<{
        baseProjectedVersion: number;
        doc: ServerDocRecord<TEditor>;
        finalChange: DocumentChange;
        headAfterDoc: EditorDocumentValue;
        lens: EditorLens | null;
        rebased: boolean;
        submittedChange: DocumentChange;
      }>
    > = [];

    const cleanupPreparedCreates = (): void => {
      for (const item of preparedCreates) {
        try {
          (item.editor as unknown as Editor).destroy();
        } catch {
          // Ignore teardown errors during rollback.
        }
      }
      preparedCreates.length = 0;
    };

    try {
      const seenDocIds = new Set<DocId>();

      // --- PHASE 1: Validate & prepare ALL creates, deletes, and edits ---
      for (const createEntry of message.creates ?? []) {
        const docId = createEntry.docId ?? mintDocId();

        if (!isValidDocId(docId)) {
          cleanupPreparedCreates();
          refuse('validation-failed', `Invalid docId "${String(docId)}".`);

          return;
        }
        if (seenDocIds.has(docId)) {
          cleanupPreparedCreates();
          refuse(
            'validation-failed',
            `Duplicate docId "${docId}" in workspace-submit.`,
            docId
          );

          return;
        }
        seenDocIds.add(docId);

        // Check creation permission BEFORE checking existence (zero existence oracle).
        const createAccess = startGrant.access(docId, null);

        if (createAccess !== 'edit') {
          cleanupPreparedCreates();
          refuse('write-denied', 'Write denied.', docId);

          return;
        }

        const existing = docs.get(docId);

        if (existing) {
          const access = startGrant.access(docId, existing.canonicalSummary);

          cleanupPreparedCreates();
          refuse(
            access === 'none' ? 'write-denied' : 'doc-exists',
            access === 'none'
              ? 'Write denied.'
              : `Document "${docId}" already exists.`,
            docId
          );

          return;
        }

        const candidateEditor = options.createEditor({
          docId,
          initialValue: createEntry.initialValue
            ? cloneJson(createEntry.initialValue)
            : undefined,
        });
        const rawCandidate = candidateEditor as unknown as Editor;
        const candidateDocValue = cloneJson(rawCandidate.read.value());

        preparedCreates.push({
          docId,
          document: candidateDocValue,
          editor: candidateEditor,
          summary: createEntry.summary,
        });

        const candidateSummaryIndex = createDocSummaryIndex(docId, projection);
        const candidateSummary = deriveSummaryFromEditor(
          docId,
          rawCandidate,
          candidateSummaryIndex,
          createEntry.summary
        );

        if (startGrant.access(docId, candidateSummary) !== 'edit') {
          cleanupPreparedCreates();
          refuse('write-denied', 'Write denied.', docId);

          return;
        }

        const createLens =
          startGrant.lens?.(docId, candidateSummary) ??
          startGrant.lens?.(docId, null) ??
          null;

        if (
          createLens !== null &&
          !isLensPermittingDocLifecycle(rawCandidate, createLens, 'create')
        ) {
          cleanupPreparedCreates();
          refuse('write-denied', 'Write denied.', docId);

          return;
        }
        if (options.onAdmit) {
          const verdict = options.onAdmit({
            docId,
            document: candidateDocValue,
            grant: startGrant,
          });

          if (!verdict.ok) {
            cleanupPreparedCreates();
            refuse(
              'validation-failed',
              verdict.message ?? 'Server admission rejected document creation.',
              docId
            );

            return;
          }
        }
      }

      for (const docId of message.deletes ?? []) {
        if (!isValidDocId(docId)) {
          cleanupPreparedCreates();
          refuse('validation-failed', `Invalid docId "${String(docId)}".`);

          return;
        }
        if (seenDocIds.has(docId)) {
          cleanupPreparedCreates();
          refuse(
            'validation-failed',
            `Duplicate or conflicting docId "${docId}" in workspace-submit.`,
            docId
          );

          return;
        }
        seenDocIds.add(docId);

        const doc = docs.get(docId);

        if (!doc) {
          cleanupPreparedCreates();
          refuse('write-denied', 'Write denied.', docId);

          return;
        }
        const access = startGrant.access(docId, doc.canonicalSummary);

        if (access !== 'edit') {
          cleanupPreparedCreates();
          refuse('write-denied', 'Write denied.', docId);

          return;
        }
        const deleteLens =
          startGrant.lens?.(docId, doc.canonicalSummary) ?? null;

        if (
          deleteLens !== null &&
          !isLensPermittingDocLifecycle(
            doc.editor as unknown as Editor,
            deleteLens,
            'delete'
          )
        ) {
          cleanupPreparedCreates();
          refuse('write-denied', 'Write denied.', docId);

          return;
        }
        if (options.onAdmit) {
          const verdict = options.onAdmit({
            docId,
            document: (doc.editor as unknown as Editor).read.value(),
            grant: startGrant,
          });

          if (!verdict.ok) {
            cleanupPreparedCreates();
            refuse(
              'validation-failed',
              verdict.message ?? 'Server admission rejected document deletion.',
              docId
            );

            return;
          }
        }
        preparedDeletes.push(docId);
      }

      for (const docEntry of message.docs) {
        const { docId } = docEntry;

        if (!isValidDocId(docId)) {
          cleanupPreparedCreates();
          refuse('validation-failed', `Invalid docId "${String(docId)}".`);

          return;
        }
        if (seenDocIds.has(docId)) {
          cleanupPreparedCreates();
          refuse(
            'validation-failed',
            `Duplicate or conflicting docId "${docId}" in workspace-submit.`,
            docId
          );

          return;
        }
        seenDocIds.add(docId);

        const doc = docs.get(docId);

        if (!doc) {
          cleanupPreparedCreates();
          refuse('write-denied', 'Write denied.', docId);

          return;
        }
        const access = startGrant.access(docId, doc.canonicalSummary);

        if (access !== 'edit') {
          cleanupPreparedCreates();
          refuse('write-denied', 'Write denied.', docId);

          return;
        }

        const openStateForGrant = peer.openDocs.get(docId);

        if (
          openStateForGrant &&
          message.grantGeneration !== undefined &&
          message.grantGeneration < openStateForGrant.minAcceptedGrantGen
        ) {
          cleanupPreparedCreates();
          refuse('stale-base', 'Stale grant generation.', docId);

          return;
        }

        const lens = startGrant.lens?.(docId, doc.canonicalSummary) ?? null;
        let baseCanonicalVersion = docEntry.baseVersion;

        if (lens !== null) {
          const openState = peer.openDocs.get(docId);
          const mapped = openState?.projectedToCanonical.get(
            docEntry.baseVersion
          );

          if (mapped === undefined) {
            cleanupPreparedCreates();
            refuse(
              'stale-base',
              `Unknown projected baseVersion ${docEntry.baseVersion} for "${docId}".`,
              docId
            );

            return;
          }
          baseCanonicalVersion = mapped;
        }

        if (
          baseCanonicalVersion < doc.compactedFloorVersion ||
          baseCanonicalVersion > doc.version
        ) {
          cleanupPreparedCreates();
          refuse(
            'stale-base',
            `Base version ${baseCanonicalVersion} is out of server history window [${doc.compactedFloorVersion}, ${doc.version}].`,
            docId
          );

          return;
        }

        const baseHistory = doc.history.find(
          (h) => h.version === baseCanonicalVersion
        );

        if (!baseHistory) {
          cleanupPreparedCreates();
          refuse(
            'stale-base',
            `Base version ${baseCanonicalVersion} unavailable for "${docId}".`,
            docId
          );

          return;
        }

        let submittedChange: DocumentChange;

        try {
          submittedChange = DocumentChange.fromJSON(docEntry.change);
        } catch (error) {
          cleanupPreparedCreates();
          refuse(
            'validation-failed',
            error instanceof Error
              ? error.message
              : 'Invalid DocumentChange JSON.',
            docId
          );

          return;
        }

        let canonicalChangeAtBase = submittedChange;

        if (lens !== null && !submittedChange.empty) {
          try {
            canonicalChangeAtBase = liftLensChange({
              base: baseHistory.document,
              change: submittedChange,
              editor: doc.editor as unknown as Editor,
              lens,
            });
          } catch (error) {
            cleanupPreparedCreates();
            refuse(
              error instanceof EditorLensError ||
                error instanceof EditorReadOnlyError
                ? 'write-denied'
                : 'validation-failed',
              error instanceof Error
                ? error.message
                : 'Lens write lift failed.',
              docId
            );

            return;
          }
        }

        let finalCanonicalChange = canonicalChangeAtBase;
        let didRebase = false;

        if (baseCanonicalVersion < doc.version && !finalCanonicalChange.empty) {
          const gapEntries = doc.history.filter(
            (h) => h.version > baseCanonicalVersion
          );
          let cursorDoc = baseHistory.document as unknown as JsonEditorValue;

          for (const gap of gapEntries) {
            if (gap.change.empty) {
              cursorDoc = gap.document;
              continue;
            }
            const rebased = rebaseDocumentChange(
              gap.change,
              finalCanonicalChange,
              cursorDoc,
              SYNC_REBASE
            );

            if (rebased.kind !== 'pair') {
              cleanupPreparedCreates();
              refuse(
                'conflict',
                `Concurrent conflict rebasing onto version ${gap.version}.`,
                docId
              );

              return;
            }
            finalCanonicalChange = rebased.b;
            didRebase = true;
            cursorDoc = gap.document;
          }
        }

        // Full admission at canonical head via temporary branch + current-head lens verification + onAdmit!
        const rawEditor = doc.editor as unknown as Editor;
        const candidateBranch = createBranch(rawEditor);
        let headAfterDoc: EditorDocumentValue;

        try {
          if (!finalCanonicalChange.empty) {
            candidateBranch.update((tx) => {
              tx.changes.apply(finalCanonicalChange);
            });
          }

          const headBeforeDoc = rawEditor.read.value();

          headAfterDoc = cloneJson(candidateBranch.read.value());

          if (lens !== null && !finalCanonicalChange.empty) {
            const headView = createEditorView(rawEditor, { lens });
            const headSession = getViewLensSession(headView);

            if (!headSession) {
              cleanupPreparedCreates();
              refuse('write-denied', 'Lens session unavailable.', docId);

              return;
            }
            headSession.verifyCanonicalTransition(
              headBeforeDoc,
              headAfterDoc,
              getEditorSessionRecords(rawEditor),
              getEditorSessionRecords(candidateBranch),
              finalCanonicalChange
            );
          }

          if (options.onAdmit) {
            const verdict = options.onAdmit({
              docId,
              document: headAfterDoc,
              grant: startGrant,
            });

            if (!verdict.ok) {
              cleanupPreparedCreates();
              refuse(
                'validation-failed',
                verdict.message ?? 'Server onAdmit guard rejected change.',
                docId
              );

              return;
            }
          }
        } catch (error) {
          cleanupPreparedCreates();
          refuse(
            error instanceof EditorLensError ||
              error instanceof EditorReadOnlyError
              ? 'write-denied'
              : 'validation-failed',
            error instanceof Error
              ? error.message
              : 'Canonical server editor refused the change.',
            docId
          );

          return;
        } finally {
          try {
            candidateBranch.destroy();
          } catch {
            // Ignore teardown errors.
          }
        }

        preparedEdits.push({
          baseProjectedVersion: docEntry.baseVersion,
          doc,
          finalChange: finalCanonicalChange,
          headAfterDoc,
          lens,
          rebased: didRebase,
          submittedChange,
        });
      }

      // Guard against re-entrant grant mutation inside host callbacks (`onAdmit`/`createEditor`).
      if (peer.closed || peer.grantGeneration !== startGrantGen) {
        cleanupPreparedCreates();
        refuse('stale-base', 'Grant changed during submission.');

        return;
      }

      // --- PHASE 2A: Commit durable storage BEFORE mutating live server memory ---
      const storageOps: WorkspaceServerStorageBatchOp[] = [];

      for (const item of preparedEdits) {
        storageOps.push({
          docId: item.doc.id,
          entry: {
            document: item.headAfterDoc,
            ...(item.doc.baseSummaryMeta !== undefined
              ? { summary: item.doc.baseSummaryMeta }
              : {}),
            version: item.doc.version + 1,
          },
          op: 'put',
        });
      }
      for (const createItem of preparedCreates) {
        storageOps.push({
          docId: createItem.docId,
          entry: {
            document: createItem.document,
            ...(createItem.summary !== undefined
              ? { summary: createItem.summary }
              : {}),
            version: 1,
          },
          op: 'put',
        });
      }
      for (const docId of preparedDeletes) {
        storageOps.push({ docId, op: 'delete' });
      }

      commitStorageBatch(storageOps);

      // --- PHASE 2B: Apply ALL prepared edits/creates/deletes atomically in memory ---
      const createdMap: Record<string, DocId> = {};
      const docVersions: Record<string, number> = {};
      const cohortDeltas: CohortDocDelta[] = [];
      const targetEditors = preparedEdits.map(
        (item) => item.doc.editor as unknown as Editor
      );

      runWithCohortObserverGuard(targetEditors, () => {
        for (const item of preparedEdits) {
          const {
            baseProjectedVersion,
            doc,
            finalChange,
            lens,
            rebased,
            submittedChange,
          } = item;
          const rawEditor = doc.editor as unknown as Editor;
          const prevCanonicalDoc = cloneJson(rawEditor.read.value());

          if (!finalChange.empty) {
            rawEditor.update((tx) => {
              tx.changes.apply(finalChange);
            });
          }
          doc.version += 1;
          const nextDoc = cloneJson(rawEditor.read.value());

          doc.history.push(
            Object.freeze({
              actor: peer.grant.actor,
              change: finalChange,
              document: nextDoc,
              txid: message.txid,
              version: doc.version,
            })
          );
          trimDocHistory(doc);
          doc.canonicalSummary = deriveSummaryFromEditor(
            doc.id,
            rawEditor,
            doc.summaryIndex,
            doc.baseSummaryMeta,
            doc.canonicalSummary
          );

          let originCorrectionChange: DocumentChange | undefined;
          let originCorrectionVersion: number | undefined;

          if (lens !== null) {
            const openState = peer.openDocs.get(doc.id);

            if (openState) {
              const view = computePeerDocView(peer, doc, true);
              let expectedClientDoc: EditorDocumentValue | null = null;
              const baseProjEntry = openState.projectedHistory.find(
                (h) => h.version === baseProjectedVersion
              );

              if (baseProjEntry) {
                try {
                  let curProjChange = submittedChange;
                  let cursorDoc =
                    baseProjEntry.document as unknown as JsonEditorValue;
                  let ok = true;

                  for (const h of openState.projectedHistory) {
                    if (h.version <= baseProjectedVersion) continue;
                    if (!h.change.empty) {
                      const reb = rebaseDocumentChange(
                        h.change,
                        curProjChange,
                        cursorDoc,
                        SYNC_REBASE
                      );

                      if (reb.kind !== 'pair') {
                        ok = false;
                        break;
                      }
                      curProjChange = reb.b;
                    }
                    cursorDoc = h.document;
                  }
                  if (ok) {
                    expectedClientDoc = curProjChange.apply(
                      openState.lastProjectedDoc
                    );
                  }
                } catch {
                  expectedClientDoc = null;
                }
              }

              const actualViewDoc =
                view?.document ?? openState.lastProjectedDoc;

              openState.projectedVersion += 1;
              const receiptProjVer = openState.projectedVersion;

              docVersions[doc.id] = receiptProjVer;

              if (
                expectedClientDoc !== null &&
                jsonEqual(expectedClientDoc, actualViewDoc)
              ) {
                const projDelta = projectDocumentChangeFromSnapshots(
                  doc.editor as unknown as Editor,
                  openState.lastProjectedDoc,
                  actualViewDoc
                );

                openState.lastProjectedDoc = actualViewDoc;
                recordProjectedMapping(
                  openState,
                  receiptProjVer,
                  doc.version,
                  projDelta,
                  actualViewDoc
                );
              } else {
                const intermediateDoc =
                  expectedClientDoc ?? openState.lastProjectedDoc;
                const preDelta = projectDocumentChangeFromSnapshots(
                  doc.editor as unknown as Editor,
                  openState.lastProjectedDoc,
                  intermediateDoc
                );

                recordProjectedMapping(
                  openState,
                  receiptProjVer,
                  doc.version,
                  preDelta,
                  intermediateDoc
                );

                const corrDelta = projectDocumentChangeFromSnapshots(
                  doc.editor as unknown as Editor,
                  intermediateDoc,
                  actualViewDoc
                );

                if (!corrDelta.empty) {
                  openState.projectedVersion += 1;
                  originCorrectionVersion = openState.projectedVersion;
                  originCorrectionChange = corrDelta;
                  openState.lastProjectedDoc = actualViewDoc;
                  recordProjectedMapping(
                    openState,
                    originCorrectionVersion,
                    doc.version,
                    corrDelta,
                    actualViewDoc
                  );
                } else {
                  openState.lastProjectedDoc = actualViewDoc;
                }
              }
            } else {
              docVersions[doc.id] = doc.version;
            }
          } else {
            docVersions[doc.id] = doc.version;
            const openState = peer.openDocs.get(doc.id);

            if (openState) {
              let expectedCanonicalDoc: EditorDocumentValue | null = null;

              try {
                expectedCanonicalDoc = finalChange.apply(prevCanonicalDoc);
              } catch {
                expectedCanonicalDoc = null;
              }
              openState.lastProjectedDoc = nextDoc;
              openState.projectedVersion = doc.version;
              recordProjectedMapping(
                openState,
                doc.version,
                doc.version,
                finalChange,
                nextDoc
              );
              if (
                expectedCanonicalDoc !== null &&
                !jsonEqual(expectedCanonicalDoc, nextDoc)
              ) {
                const corrDelta = documentChangeBetween(
                  expectedCanonicalDoc,
                  nextDoc,
                  {}
                );

                if (!corrDelta.empty) {
                  originCorrectionChange = corrDelta;
                  originCorrectionVersion = doc.version;
                }
              }
            }
          }

          cohortDeltas.push({
            change: finalChange,
            docId: doc.id,
            ...(originCorrectionChange !== undefined
              ? { originCorrectionChange, originCorrectionVersion }
              : {}),
            rebased,
          });
        }

        for (const createItem of preparedCreates) {
          const record = installDocRecord(
            createItem.docId,
            createItem.editor,
            createItem.summary,
            1
          );

          // Auto-open created doc on the creating peer so it receives future remote edits.
          const creatorView = computePeerDocView(peer, record, true);

          if (creatorView?.document) {
            const initialProjVersion =
              creatorView.lens !== null ? 1 : record.version;

            peer.knownDocs.add(createItem.docId);
            peer.openDocs.set(createItem.docId, {
              access: creatorView.access,
              lastProjectedDoc: creatorView.document,
              lens: creatorView.lens,
              minAcceptedGrantGen: peer.grantGeneration,
              projectedHistory: [
                Object.freeze({
                  change: DocumentChange.empty,
                  document: creatorView.document,
                  version: initialProjVersion,
                }),
              ],
              projectedToCanonical: new Map([
                [initialProjVersion, record.version],
              ]),
              projectedVersion: initialProjVersion,
            });
            docVersions[createItem.docId] = initialProjVersion;
          } else {
            docVersions[createItem.docId] = record.version;
          }

          createdMap[createItem.docId] = createItem.docId;
          cohortDeltas.push({ docId: createItem.docId, rebased: false });
        }

        for (const docId of preparedDeletes) {
          const doc = docs.get(docId);

          if (doc) {
            try {
              (doc.editor as unknown as Editor).destroy();
            } catch {
              // Ignore teardown error.
            }
            docs.delete(docId);
          }
          peer.openDocs.delete(docId);
          peer.knownDocs.delete(docId);
          cohortDeltas.push({ docId, rebased: false });
        }
      });

      const receipt: WorkspaceSubmitReceipt = Object.freeze({
        created: Object.freeze(createdMap),
        docVersions: Object.freeze(docVersions),
        grantGeneration: peer.grantGeneration,
        status: 'accepted' as const,
        txid: message.txid,
      });

      recordSeenReceipt(peer, message.txid, receipt);
      peer.onMessage({ receipt, type: 'workspace-receipt' });

      fanoutCommit(cohortDeltas, { peerId: peer.id, txid: message.txid });
    } catch (error) {
      cleanupPreparedCreates();
      refuse(
        'validation-failed',
        error instanceof Error ? error.message : 'Workspace submit failed.'
      );
    }
  };

  const isValidBlockQuery = (value: unknown): value is DocumentBlockQuery => {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      return false;
    }
    const q = value as Record<string, unknown>;

    if (
      q.expectedRevision !== undefined &&
      typeof q.expectedRevision !== 'string'
    ) {
      return false;
    }
    if (
      q.maxBytes !== undefined &&
      (typeof q.maxBytes !== 'number' ||
        !Number.isFinite(q.maxBytes) ||
        q.maxBytes <= 0)
    ) {
      return false;
    }
    if (q.knownHashes !== undefined) {
      if (
        typeof q.knownHashes !== 'object' ||
        q.knownHashes === null ||
        Array.isArray(q.knownHashes)
      ) {
        return false;
      }
      for (const val of Object.values(q.knownHashes)) {
        if (typeof val !== 'string') return false;
      }
    }
    if ('range' in q && q.range !== undefined) {
      if (
        typeof q.range !== 'object' ||
        q.range === null ||
        Array.isArray(q.range)
      ) {
        return false;
      }
      const r = q.range as Record<string, unknown>;

      return (
        typeof r.start === 'number' &&
        Number.isSafeInteger(r.start) &&
        r.start >= 0 &&
        typeof r.end === 'number' &&
        Number.isSafeInteger(r.end) &&
        r.end >= r.start
      );
    }
    if ('blockIds' in q && Array.isArray(q.blockIds)) {
      return (
        q.blockIds.length <= 5000 &&
        q.blockIds.every((id) => typeof id === 'string')
      );
    }

    return false;
  };

  const handlePeerMessage = (
    peer: ConnectedPeer,
    message: WorkspaceWireClientMessage
  ): void => {
    if (destroyed || peer.closed) return;
    if (
      typeof message !== 'object' ||
      message === null ||
      Array.isArray(message) ||
      typeof (message as { type?: unknown }).type !== 'string'
    ) {
      return;
    }

    switch (message.type) {
      case 'shape-subscribe': {
        if (
          typeof message.subscriptionId !== 'string' ||
          message.subscriptionId.length === 0 ||
          typeof message.spec !== 'object' ||
          message.spec === null ||
          Array.isArray(message.spec)
        ) {
          return;
        }
        try {
          if (message.spec.where) {
            assertValidShapeFilter(message.spec.where);
          }
        } catch {
          return;
        }

        const specKey = canonicalShapeKey(message.spec.where);
        const expectedHandle = makeShapeHandle(peer, specKey);
        const handleLog = getOrCreateHandleLog(expectedHandle);
        const { cursor } = message;

        let resumeCursorSeq: number | undefined;

        if (cursor !== undefined) {
          if (cursor.handle !== expectedHandle) {
            peer.onMessage({
              grantGeneration: peer.grantGeneration,
              handle: expectedHandle,
              kind: 'must-refetch',
              reason: 'acl-changed',
              subscriptionId: message.subscriptionId,
              type: 'shape-control',
            });

            return;
          }
          resumeCursorSeq = handleLog.offsetToSeq.get(cursor.offset);
          if (
            cursor.offset < handleLog.floor ||
            cursor.offset > handleLog.offset ||
            resumeCursorSeq === undefined ||
            resumeCursorSeq < globalCommitFloor
          ) {
            peer.onMessage({
              grantGeneration: peer.grantGeneration,
              handle: expectedHandle,
              kind: 'must-refetch',
              reason: 'compacted',
              subscriptionId: message.subscriptionId,
              type: 'shape-control',
            });

            return;
          }
        }

        const lastSentSummaries = new Map<DocId, DocSummary>();
        const ops: WorkspaceShapeOp[] = [];

        if (cursor !== undefined && resumeCursorSeq !== undefined) {
          // Resume: compute exact upsert + remove delta for docs touched since `resumeCursorSeq`,
          // including mutations that occurred while zero peers were subscribed to this handle.
          const touchedSinceCursor = new Set<DocId>();

          for (const entry of handleLog.entries) {
            if (entry.offset > cursor.offset) {
              touchedSinceCursor.add(entry.docId);
            }
          }
          for (const entry of globalCommitLog) {
            if (entry.seq > resumeCursorSeq) {
              touchedSinceCursor.add(entry.docId);
            }
          }

          for (const doc of docs.values()) {
            const view = computePeerDocView(peer, doc, false);

            if (!view) continue;
            if (
              !message.spec.where ||
              evaluateShapeFilter(view.summary, message.spec.where)
            ) {
              lastSentSummaries.set(doc.id, view.summary);
              peer.knownDocs.add(doc.id);
              if (touchedSinceCursor.has(doc.id)) {
                ops.push(
                  Object.freeze({
                    op: 'upsert' as const,
                    summary: view.summary,
                  })
                );
              }
            }
          }

          for (const docId of touchedSinceCursor) {
            if (!lastSentSummaries.has(docId)) {
              ops.push(Object.freeze({ docId, op: 'remove' as const }));
            }
          }
          if (ops.length > 0 && handleLog.offset === cursor.offset) {
            appendHandleLog(
              expectedHandle,
              [...touchedSinceCursor],
              globalCommitSeq
            );
          }
        } else {
          for (const doc of docs.values()) {
            const view = computePeerDocView(peer, doc, false);

            if (!view) continue;
            if (
              !message.spec.where ||
              evaluateShapeFilter(view.summary, message.spec.where)
            ) {
              lastSentSummaries.set(doc.id, view.summary);
              peer.knownDocs.add(doc.id);
              ops.push(
                Object.freeze({ op: 'upsert' as const, summary: view.summary })
              );
            }
          }
        }

        peer.shapes.set(message.subscriptionId, {
          handle: expectedHandle,
          lastSentSummaries,
          spec: Object.freeze({ ...message.spec }),
          specKey,
          subscriptionId: message.subscriptionId,
        });

        if (ops.length > 0) {
          peer.onMessage({
            grantGeneration: peer.grantGeneration,
            handle: expectedHandle,
            offset: handleLog.offset,
            ops: Object.freeze(ops),
            subscriptionId: message.subscriptionId,
            type: 'shape-data',
          });
        }
        peer.onMessage({
          grantGeneration: peer.grantGeneration,
          handle: expectedHandle,
          kind: 'up-to-date',
          offset: handleLog.offset,
          subscriptionId: message.subscriptionId,
          type: 'shape-control',
        });
        break;
      }
      case 'shape-unsubscribe': {
        peer.shapes.delete(message.subscriptionId);
        break;
      }
      case 'doc-open': {
        const doc = docs.get(message.docId);

        if (!doc) {
          peer.onMessage({
            docId: message.docId,
            grantGeneration: peer.grantGeneration,
            type: 'doc-unavailable',
          });

          return;
        }
        const view = computePeerDocView(peer, doc, true);

        if (!view || !view.document) {
          // Zero existence oracle: unauthorized returns identical `doc-unavailable`.
          peer.onMessage({
            docId: message.docId,
            grantGeneration: peer.grantGeneration,
            type: 'doc-unavailable',
          });

          return;
        }

        const existingOpen = peer.openDocs.get(message.docId);
        const projectedVersion =
          view.lens !== null
            ? (existingOpen?.projectedVersion ?? 0) + 1
            : doc.version;
        const map =
          existingOpen?.projectedToCanonical ?? new Map<number, number>();

        peer.knownDocs.add(message.docId);
        const nextOpenState: PeerDocProjectionState = {
          access: view.access,
          lastProjectedDoc: view.document,
          lens: view.lens,
          minAcceptedGrantGen: peer.grantGeneration,
          projectedHistory: existingOpen?.projectedHistory ?? [],
          projectedToCanonical: map,
          projectedVersion,
        };

        recordProjectedMapping(
          nextOpenState,
          projectedVersion,
          doc.version,
          DocumentChange.empty,
          view.document
        );
        peer.openDocs.set(message.docId, nextOpenState);

        peer.onMessage({
          access: view.access,
          docId: message.docId,
          document: view.document,
          grantGeneration: peer.grantGeneration,
          projected: view.lens !== null,
          replace: true,
          summary: view.summary,
          type: 'doc-snapshot',
          version: projectedVersion,
        });
        break;
      }
      case 'doc-close': {
        if (typeof message.docId !== 'string') return;
        peer.openDocs.delete(message.docId);
        break;
      }
      case 'doc-skeleton-close': {
        if (typeof message.docId !== 'string') return;
        peer.skeletonDocs.delete(message.docId);
        peer.projectedBlockCache.delete(message.docId);
        break;
      }
      case 'doc-skeleton': {
        if (
          typeof message.docId !== 'string' ||
          typeof message.requestId !== 'string' ||
          message.requestId.length === 0 ||
          (message.start !== undefined &&
            (typeof message.start !== 'number' ||
              !Number.isSafeInteger(message.start) ||
              message.start < 0)) ||
          (message.limit !== undefined &&
            (typeof message.limit !== 'number' ||
              !Number.isSafeInteger(message.limit) ||
              message.limit <= 0))
        ) {
          return;
        }
        const doc = docs.get(message.docId);

        if (!doc) {
          peer.onMessage({
            docId: message.docId,
            grantGeneration: peer.grantGeneration,
            requestId: message.requestId,
            skeleton: null,
            type: 'doc-skeleton-data',
          });

          return;
        }
        const cached = peer.projectedBlockCache.get(message.docId);
        let indexed: IndexedDocumentBlocks | null = null;

        if (
          cached &&
          cached.docVersion === doc.version &&
          cached.grantGeneration === peer.grantGeneration
        ) {
          ({ indexed } = cached);
        } else {
          const view = computePeerDocView(peer, doc, true, false);

          if (!view || !view.document) {
            peer.projectedBlockCache.delete(message.docId);
            peer.skeletonDocs.delete(message.docId);
            peer.onMessage({
              docId: message.docId,
              grantGeneration: peer.grantGeneration,
              requestId: message.requestId,
              skeleton: null,
              type: 'doc-skeleton-data',
            });

            return;
          }
          const revisionContext =
            view.lens !== null
              ? `ws:${peer.grant.projectionKey}:g${peer.grantGeneration}:${doc.id}`
              : `ws:${peer.grant.projectionKey}:g${peer.grantGeneration}:${doc.id}:v${doc.version}`;

          indexed = buildIndexedDocumentBlocks(view.document, {
            revisionContext,
          });
          peer.projectedBlockCache.set(message.docId, {
            docVersion: doc.version,
            grantGeneration: peer.grantGeneration,
            indexed,
          });
        }

        peer.knownDocs.add(message.docId);
        peer.skeletonDocs.add(message.docId);

        const skeleton = pageIndexedSkeleton(indexed, {
          limit: message.limit,
          start: message.start,
        });

        peer.onMessage({
          docId: message.docId,
          grantGeneration: peer.grantGeneration,
          requestId: message.requestId,
          skeleton,
          type: 'doc-skeleton-data',
        });
        break;
      }
      case 'doc-blocks': {
        if (
          typeof message.docId !== 'string' ||
          typeof message.requestId !== 'string' ||
          message.requestId.length === 0 ||
          !isValidBlockQuery(message.query)
        ) {
          return;
        }
        const doc = docs.get(message.docId);

        if (!doc) {
          peer.onMessage({
            batch: null,
            docId: message.docId,
            grantGeneration: peer.grantGeneration,
            requestId: message.requestId,
            type: 'doc-blocks-data',
          });

          return;
        }
        const cached = peer.projectedBlockCache.get(message.docId);
        let indexed: IndexedDocumentBlocks | null = null;

        if (
          cached &&
          cached.docVersion === doc.version &&
          cached.grantGeneration === peer.grantGeneration
        ) {
          ({ indexed } = cached);
        } else {
          const view = computePeerDocView(peer, doc, true, false);

          if (!view || !view.document) {
            peer.projectedBlockCache.delete(message.docId);
            peer.skeletonDocs.delete(message.docId);
            peer.onMessage({
              batch: null,
              docId: message.docId,
              grantGeneration: peer.grantGeneration,
              requestId: message.requestId,
              type: 'doc-blocks-data',
            });

            return;
          }
          const revisionContext =
            view.lens !== null
              ? `ws:${peer.grant.projectionKey}:g${peer.grantGeneration}:${doc.id}`
              : `ws:${peer.grant.projectionKey}:g${peer.grantGeneration}:${doc.id}:v${doc.version}`;

          indexed = buildIndexedDocumentBlocks(view.document, {
            revisionContext,
          });
          peer.projectedBlockCache.set(message.docId, {
            docVersion: doc.version,
            grantGeneration: peer.grantGeneration,
            indexed,
          });
        }

        peer.knownDocs.add(message.docId);
        peer.skeletonDocs.add(message.docId);

        const batch = sliceIndexedDocumentBlocks(indexed, message.query);

        peer.onMessage({
          batch,
          docId: message.docId,
          grantGeneration: peer.grantGeneration,
          requestId: message.requestId,
          type: 'doc-blocks-data',
        });
        break;
      }
      case 'workspace-submit': {
        handlePeerSubmit(peer, message);
        break;
      }
    }
  };

  return Object.freeze({
    compactLog: (keepLast = 0) => {
      assertAlive();
      const keep = Math.max(0, Math.floor(keepLast));

      for (const log of handleLogs.values()) {
        if (keep === 0) {
          log.floor = log.offset + 1;
          log.entries.length = 0;
          log.offsetToSeq.clear();
        } else if (log.entries.length > keep) {
          const dropCount = log.entries.length - keep;
          const dropped = log.entries.splice(0, dropCount);
          const lastDropped = dropped.at(-1);

          if (lastDropped) {
            log.floor = Math.max(log.floor, lastDropped.offset + 1);
          }
          for (const offsetKey of log.offsetToSeq.keys()) {
            if (offsetKey < log.floor) {
              log.offsetToSeq.delete(offsetKey);
            }
          }
        }
      }
      if (keep === 0) {
        globalCommitFloor = globalCommitSeq + 1;
        globalCommitLog.length = 0;
      } else if (globalCommitLog.length > keep) {
        const dropCount = globalCommitLog.length - keep;
        const dropped = globalCommitLog.splice(0, dropCount);
        const lastDropped = dropped.at(-1);

        if (lastDropped) {
          globalCommitFloor = Math.max(globalCommitFloor, lastDropped.seq + 1);
        }
      }
    },
    connect: (request, handlers) => {
      assertAlive();
      const grant = options.authorize(request);

      if (!grant) {
        handlers.onClose('unauthorized');

        return Object.freeze({
          close: () => {},
          peerId: 'unauthorized',
          send: () => {},
        });
      }

      peerSeq += 1;
      const peerId = `peer-${peerSeq}`;
      const peer: ConnectedPeer = {
        closed: false,
        grant,
        grantGeneration: 1,
        id: peerId,
        knownDocs: new Set(),
        onClose: handlers.onClose,
        onMessage: handlers.onMessage,
        openDocs: new Map(),
        projectedBlockCache: new Map(),
        seenReceipts: new Map(),
        shapes: new Map(),
        skeletonDocs: new Set(),
      };

      peers.set(peerId, peer);

      return Object.freeze({
        close: () => {
          if (peer.closed) return;
          peer.closed = true;
          peers.delete(peerId);
          peer.shapes.clear();
          peer.openDocs.clear();
          peer.skeletonDocs.clear();
          peer.projectedBlockCache.clear();
          peer.onClose('closed');
        },
        peerId,
        send: (message) => {
          handlePeerMessage(peer, message);
        },
      });
    },
    createDoc: (createOpts) => {
      assertAlive();
      const docId = createOpts.id ?? mintDocId();

      if (!isValidDocId(docId)) {
        throw new WorkspaceError(
          'invalid-doc-id',
          `Invalid workspace document ID: "${String(docId)}".`
        );
      }
      if (docs.has(docId)) {
        throw new WorkspaceError(
          'doc-exists',
          `Document "${docId}" already exists.`,
          { docId }
        );
      }

      const editor = options.createEditor({
        docId,
        initialValue: createOpts.initialValue
          ? cloneJson(createOpts.initialValue)
          : undefined,
      });
      const record = installDocRecord(docId, editor, createOpts.summary, 1);

      commitStorageBatch([
        {
          docId,
          entry: {
            document: cloneJson((editor as unknown as Editor).read.value()),
            ...(record.baseSummaryMeta !== undefined
              ? { summary: record.baseSummaryMeta }
              : {}),
            version: record.version,
          },
          op: 'put',
        },
      ]);

      fanoutCommit([{ docId, rebased: false }]);

      return Object.freeze({ docId, version: record.version });
    },
    deleteDoc: (docId) => {
      assertAlive();
      const doc = docs.get(docId);

      if (!doc) return false;
      try {
        (doc.editor as unknown as Editor).destroy();
      } catch {
        // Ignore teardown error.
      }
      docs.delete(docId);
      commitStorageBatch([{ docId, op: 'delete' }]);
      fanoutCommit([{ docId, rebased: false }]);

      return true;
    },
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      for (const peer of peers.values()) {
        if (!peer.closed) {
          peer.closed = true;
          peer.shapes.clear();
          peer.openDocs.clear();
          peer.skeletonDocs.clear();
          peer.projectedBlockCache.clear();
          peer.onClose('server-destroyed');
        }
      }
      peers.clear();
      for (const doc of docs.values()) {
        try {
          (doc.editor as unknown as Editor).destroy();
        } catch {
          // Ignore teardown error.
        }
      }
      docs.clear();
      handleLogs.clear();
    },
    getDocument: (docId) => {
      const doc = docs.get(docId);

      if (!doc) return null;

      return Object.freeze({
        document: cloneJson((doc.editor as unknown as Editor).read.value()),
        version: doc.version,
      });
    },
    listPeerIds: () => Object.freeze([...peers.keys()]),
    updateDoc: (docId, updater) => {
      assertAlive();
      const doc = docs.get(docId);

      if (!doc) {
        throw new WorkspaceError(
          'doc-not-found',
          `Document "${docId}" does not exist.`,
          { docId }
        );
      }

      const rawEditor = doc.editor as unknown as Editor;
      let capturedChange = DocumentChange.empty;
      const stopCapture = rawEditor.subscribeCommit((commit) => {
        capturedChange = capturedChange.compose(commit.changes);
      });

      try {
        updater(doc.editor);
      } finally {
        stopCapture();
      }

      doc.version += 1;
      const nextDoc = cloneJson(rawEditor.read.value());

      doc.history.push(
        Object.freeze({
          change: capturedChange,
          document: nextDoc,
          version: doc.version,
        })
      );
      trimDocHistory(doc);
      doc.canonicalSummary = deriveSummaryFromEditor(
        docId,
        rawEditor,
        doc.summaryIndex,
        doc.baseSummaryMeta,
        doc.canonicalSummary
      );
      commitStorageBatch([
        {
          docId,
          entry: {
            document: nextDoc,
            ...(doc.baseSummaryMeta !== undefined
              ? { summary: doc.baseSummaryMeta }
              : {}),
            version: doc.version,
          },
          op: 'put',
        },
      ]);

      fanoutCommit([{ change: capturedChange, docId, rebased: false }]);

      return doc.version;
    },
    updateGrant: (peerId, nextGrant) => {
      assertAlive();
      const peer = peers.get(peerId);

      if (!peer || peer.closed) return;

      peer.grantGeneration += 1;
      peer.projectedBlockCache.clear();

      const allKnownDocIds = new Set<DocId>([
        ...peer.knownDocs,
        ...peer.openDocs.keys(),
        ...peer.skeletonDocs,
      ]);

      for (const sub of peer.shapes.values()) {
        for (const docId of sub.lastSentSummaries.keys()) {
          allKnownDocIds.add(docId);
        }
      }

      if (nextGrant === null) {
        for (const docId of allKnownDocIds) {
          peer.onMessage({
            docId,
            grantGeneration: peer.grantGeneration,
            type: 'doc-revoked',
          });
        }
        peer.knownDocs.clear();
        peer.openDocs.clear();
        peer.skeletonDocs.clear();
        peer.projectedBlockCache.clear();
        peer.shapes.clear();
        peer.closed = true;
        peers.delete(peerId);
        peer.onClose('grant-revoked');

        return;
      }

      peer.grant = nextGrant;

      // 1. Revoke all newly inaccessible open, evicted, skeleton, or shape-cached docs, and
      // re-snapshot open docs ONLY when access, lens, or projected document actually changed.
      const cohortOps: WorkspaceDocCohortOp[] = [];
      const skeletonInvalidations: Array<
        Readonly<{ docId: DocId; viewRevision: string }>
      > = [];

      for (const docId of allKnownDocIds) {
        const isOpen = peer.openDocs.has(docId);
        const isSkeleton = peer.skeletonDocs.has(docId);
        const doc = docs.get(docId);

        if (!doc) {
          peer.openDocs.delete(docId);
          peer.skeletonDocs.delete(docId);
          peer.knownDocs.delete(docId);
          cohortOps.push(Object.freeze({ docId, op: 'revoked' as const }));
          continue;
        }

        const view = computePeerDocView(peer, doc, isOpen || isSkeleton);

        if (!view) {
          peer.openDocs.delete(docId);
          peer.skeletonDocs.delete(docId);
          peer.knownDocs.delete(docId);
          cohortOps.push(Object.freeze({ docId, op: 'revoked' as const }));
          continue;
        }

        if (isSkeleton && view.document) {
          const revisionContext =
            view.lens !== null
              ? `ws:${peer.grant.projectionKey}:g${peer.grantGeneration}:${doc.id}`
              : `ws:${peer.grant.projectionKey}:g${peer.grantGeneration}:${doc.id}:v${doc.version}`;
          const nextIndexed = buildIndexedDocumentBlocks(view.document, {
            revisionContext,
          });

          peer.projectedBlockCache.set(docId, {
            docVersion: doc.version,
            grantGeneration: peer.grantGeneration,
            indexed: nextIndexed,
          });
          skeletonInvalidations.push({
            docId,
            viewRevision: nextIndexed.viewRevision,
          });
        }

        if (isOpen && view.document) {
          const openState = peer.openDocs.get(docId);
          const unchanged =
            openState !== undefined &&
            openState.access === view.access &&
            openState.lens === view.lens &&
            jsonEqual(openState.lastProjectedDoc, view.document);

          if (unchanged) {
            continue;
          }

          const nextProjVer =
            view.lens !== null
              ? (openState?.projectedVersion ?? 0) + 1
              : doc.version;
          const nextOpenState: PeerDocProjectionState = {
            access: view.access,
            lastProjectedDoc: view.document,
            lens: view.lens,
            minAcceptedGrantGen: peer.grantGeneration,
            projectedHistory: [],
            projectedToCanonical: new Map(),
            projectedVersion: nextProjVer,
          };

          recordProjectedMapping(
            nextOpenState,
            nextProjVer,
            doc.version,
            DocumentChange.empty,
            view.document
          );
          peer.openDocs.set(docId, nextOpenState);
          cohortOps.push(
            Object.freeze({
              access: view.access,
              docId,
              document: view.document,
              op: 'snapshot' as const,
              projected: view.lens !== null,
              replace: true,
              summary: view.summary,
              version: nextProjVer,
            })
          );
        }
      }

      if (cohortOps.length > 0) {
        peer.onMessage({
          grantGeneration: peer.grantGeneration,
          ops: Object.freeze(cohortOps),
          type: 'doc-cohort',
        });
      }

      for (const inv of skeletonInvalidations) {
        peer.onMessage({
          docId: inv.docId,
          grantGeneration: peer.grantGeneration,
          type: 'doc-skeleton-invalidated',
          viewRevision: inv.viewRevision,
        });
      }

      // 2. Invalidate every active Shape subscription via must-refetch (acl-changed).
      for (const sub of peer.shapes.values()) {
        const nextHandle = makeShapeHandle(peer, sub.specKey);

        sub.handle = nextHandle;
        sub.lastSentSummaries.clear();
        peer.onMessage({
          grantGeneration: peer.grantGeneration,
          handle: nextHandle,
          kind: 'must-refetch',
          reason: 'acl-changed',
          subscriptionId: sub.subscriptionId,
          type: 'shape-control',
        });
      }
    },
  });
};

/**
 * In-process synchronous loopback `WorkspaceTransport` binding a client
 * `createWorkspace` directly to a `WorkspaceSyncServer` without network serialization.
 */
export const loopbackWorkspaceTransport = <
  TEditor extends EditorRuntimeCarrier = Editor,
>(
  server: WorkspaceSyncServer<TEditor>,
  request: WorkspaceAuthRequest
): WorkspaceTransport =>
  Object.freeze({
    connect: (handlers) => {
      const conn = server.connect(request, handlers);

      return Object.freeze({
        close: conn.close,
        send: conn.send,
      });
    },
  });

export {
  createWorkspaceSocketCodec,
  type WorkspaceSocketCodec,
  type WorkspaceSocketCodecOptions,
} from '../socket-codec';
export {
  loopbackWorkspaceMuxDial,
  type MultiplexedWorkspaceSocketConnection,
  multiplexWorkspaceSocket,
  type WorkspaceMuxWebSocketLike,
} from './multiplex';
