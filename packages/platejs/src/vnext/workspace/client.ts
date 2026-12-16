import {
  cloneValue,
  type Descendant,
  type DocumentValue,
  type Editor,
  type EditorLensPort,
  isSafeObjectKey,
  sameValue,
  sanitizeUrl,
} from '../core';
import {
  createPlateDocProjection,
  type DocProjectionSpec,
  runDocProjection,
} from './projection';
import { WorkspaceStore } from './store';
import {
  type DocId,
  type DocSummary,
  isValidDocId,
  type ShapeCursor,
  type ShapeFilter,
  type ShapeSpec,
  type WorkspaceLinkKind,
  type WorkspaceLinkRef,
  type WorkspaceShapeOp,
  type WorkspaceWireClientMessage,
  type WorkspaceWireServerMessage,
} from './types';

export const DEFAULT_WORKSPACE_LEFT_PANEL_SIZE = 260;

export type DocUrl = `doc://${string}`;

export interface ParsedDocUrl {
  readonly blockId?: string;
  readonly id: DocId;
  readonly root?: string;
}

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

export type DocHandleStatus = 'idle' | 'opening' | 'ready' | 'unavailable';

export type DocHandleSnapshot<TEditor = Editor> =
  | Readonly<{ editor: null; status: 'idle'; summary: DocSummary | null }>
  | Readonly<{ editor: null; status: 'opening'; summary: DocSummary | null }>
  | Readonly<{ editor: TEditor; status: 'ready'; summary: DocSummary }>
  | Readonly<{ editor: null; status: 'unavailable'; summary: null }>;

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

export interface WorkspaceGraphEdge {
  readonly blockId?: string;
  readonly from: DocId;
  readonly kind: WorkspaceLinkKind;
  readonly label?: string;
  readonly root?: string;
  readonly sourceBlockId?: string;
  readonly to: DocId;
}

export interface WorkspaceUnresolvedLink {
  readonly blockId?: string;
  readonly from: DocId;
  readonly kind: WorkspaceLinkKind;
  readonly label?: string;
  readonly root?: string;
  readonly sourceBlockId?: string;
  readonly target: string;
}

export type WorkspaceAliasResolution =
  | Readonly<{ id: DocId; status: 'resolved' }>
  | Readonly<{ ids: readonly [DocId, DocId, ...DocId[]]; status: 'ambiguous' }>
  | Readonly<{ status: 'unresolved' }>;

export interface WorkspaceReachableNode {
  readonly cycle: boolean;
  readonly depth: number;
  readonly id: DocId;
  readonly via: WorkspaceLinkKind;
}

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

export type WorkspaceIndexKey = string | number;

export interface WorkspaceIndex<out TValue> {
  readonly name: string;
  readonly '~value'?: TValue;
}

export interface WorkspaceKeyedIndex<
  TKey extends WorkspaceIndexKey,
  out TValue,
> {
  readonly name: string;
  readonly '~key'?: (key: TKey) => void;
  readonly '~value'?: TValue;
}

export interface WorkspaceBucketIndex<TKey extends WorkspaceIndexKey> {
  readonly name: string;
  readonly '~key'?: (key: TKey) => void;
}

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

export type WorkspaceRecordDelta =
  | Readonly<{ kind: 'unchanged' }>
  | Readonly<{
      kind: 'ops';
      ops: Readonly<Record<string, Readonly<Record<string, string | null>>>>;
    }>
  | Readonly<{ kind: 'replace' }>;

export type WorkspaceRemoveReason = 'deleted' | 'revoked' | 'uncovered';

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

export interface WorkspaceOpenOptions {
  readonly lens?: EditorLensPort;
  readonly resolve?: Readonly<{
    embeds?: boolean | number;
    links?: boolean | number;
    maxDocs?: number;
  }>;
  readonly signal?: AbortSignal;
}

export interface WorkspaceCreateDocOptions {
  readonly id?: DocId;
  readonly initialValue?: DocumentValue;
  readonly summary?: DocSummaryInput;
}

export interface WorkspaceCreateEditorContext {
  readonly docId: DocId;
  readonly initialValue?: DocumentValue;
  readonly summary?: DocSummary;
}

export interface WorkspaceTransportConnection {
  readonly close: () => void;
  readonly send: (message: WorkspaceWireClientMessage) => void;
}

export interface WorkspaceTransportHandlers {
  readonly onClose: (reason?: string) => void;
  readonly onMessage: (message: WorkspaceWireServerMessage) => void;
}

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

export interface WorkspaceShapeSnapshot {
  readonly cursor: ShapeCursor | null;
  readonly docs: readonly DocSummary[];
  readonly status: 'closed' | 'connecting' | 'ready';
}

export interface WorkspaceShapeSubscription {
  readonly close: () => void;
  readonly snapshot: () => WorkspaceShapeSnapshot;
  readonly subscribe: (listener: () => void) => () => void;
}

export interface CreateWorkspaceOptions<TEditor = Editor> {
  readonly createEditor?: (context: WorkspaceCreateEditorContext) => TEditor;
  readonly createId?: () => DocId;
  readonly maxOpenDocs?: number;
  readonly projection?: DocProjectionSpec;
  readonly store?: WorkspaceStore;
  readonly transport?: WorkspaceTransport;
}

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

function normalizeDocIdInput(idOrUrl: DocId | string): DocId {
  const parsed = parseDocUrl(String(idOrUrl));
  return (parsed ? parsed.id : String(idOrUrl)) as DocId;
}

export function createWorkspace<TEditor = Editor>(
  options?: CreateWorkspaceOptions<TEditor>
): Workspace<TEditor> {
  const store = options?.store ?? new WorkspaceStore();
  let rev = 0;
  let seq = 0;
  let docSeq = 0;
  const editors = new Map<DocId, TEditor>();
  const summaries = new Map<DocId, DocSummary>();
  const handles = new Map<DocId, DocHandle<TEditor>>();
  const handleListeners = new Map<DocId, Set<() => void>>();
  const commitListeners = new Set<(commit: WorkspaceCommit) => void>();
  const deltaListeners = new Set<(delta: WorkspaceDelta) => void>();

  const toSummary = (
    docId: DocId,
    input?: DocSummaryInput,
    doc?: DocumentValue
  ): DocSummary => {
    const projected = doc
      ? runDocProjection(
          options?.projection ?? createPlateDocProjection(),
          doc,
          docId
        )
      : undefined;
    return {
      aliases: [...(input?.aliases ?? projected?.aliases ?? [])],
      ...((input?.bodyText ?? projected?.bodyText)
        ? { bodyText: input?.bodyText ?? projected?.bodyText }
        : {}),
      ...((input?.collection ?? projected?.collection)
        ? { collection: input?.collection ?? projected?.collection }
        : {}),
      docId,
      id: docId,
      links: [...(input?.links ?? projected?.links ?? [])],
      properties: {
        ...projected?.properties,
        ...input?.properties,
      },
      summaryRevision: rev,
      tags: [...(input?.tags ?? projected?.tags ?? [])],
      title: input?.title ?? projected?.title ?? '',
    };
  };

  const notifyHandle = (docId: DocId) => {
    const set = handleListeners.get(docId);
    if (!set) return;
    for (const l of [...set]) l();
  };

  const getOrCreateHandle = (docId: DocId): DocHandle<TEditor> => {
    const existing = handles.get(docId);
    if (existing) return existing;
    let retainCount = 0;
    const handle: DocHandle<TEditor> = {
      editor: () => editors.get(docId) ?? null,
      id: docId,
      isDirty: () => false,
      isRetained: () => retainCount > 0,
      retain: () => {
        retainCount += 1;
        let released = false;
        return () => {
          if (released) return;
          released = true;
          retainCount = Math.max(0, retainCount - 1);
        };
      },
      snapshot: () => {
        const ed = editors.get(docId) ?? null;
        const sum = summaries.get(docId) ?? null;
        if (ed && sum) {
          return { editor: ed, status: 'ready' as const, summary: sum };
        }
        return { editor: null, status: 'idle' as const, summary: sum };
      },
      status: () => (editors.has(docId) ? 'ready' : 'idle'),
      subscribe: (listener) => {
        let set = handleListeners.get(docId);
        if (!set) {
          set = new Set();
          handleListeners.set(docId, set);
        }
        set.add(listener);
        return () => {
          set?.delete(listener);
        };
      },
      summary: () => summaries.get(docId) ?? null,
      url: formatDocUrl(docId),
      view: () => editors.get(docId) ?? null,
      whenReady: () => Promise.resolve(handle),
    };
    handles.set(docId, handle);
    return handle;
  };

  const graph: WorkspaceGraphReader = {
    backlinks: () => [],
    hasCycle: () => false,
    outgoing: () => [],
    reachable: () => [],
    resolveAlias: () => ({ status: 'unresolved' }),
    unresolved: () => [],
    wouldCreateCycle: () => false,
  };

  const listSummaries = (): readonly DocSummary[] => {
    const byId = new Map<DocId, DocSummary>(summaries);
    for (const entry of store.listDocuments()) {
      const id = entry.id as DocId;
      if (!byId.has(id)) {
        byId.set(id, {
          aliases: [],
          docId: id,
          id,
          links: [],
          properties: {},
          tags: [],
          title: entry.title,
        });
      }
    }
    return [...byId.values()].sort((a, b) => a.id.localeCompare(b.id));
  };

  return {
    closeDocument: (docId) => {
      store.closeDocument(docId);
    },
    create: (createOpts) => {
      docSeq += 1;
      const docId =
        createOpts?.id ?? options?.createId?.() ?? (`doc-${docSeq}` as DocId);
      const initialDoc: DocumentValue = createOpts?.initialValue ?? {
        children: [{ children: [{ text: '' }], type: 'p' }],
      };
      rev += 1;
      seq += 1;
      const summary = toSummary(docId, createOpts?.summary, initialDoc);
      summaries.set(docId, summary);
      store.openDocument(docId, initialDoc, summary.title);
      if (options?.createEditor) {
        const ed = options.createEditor({
          docId,
          initialValue: initialDoc,
          summary,
        });
        editors.set(docId, ed);
      }
      const handle = getOrCreateHandle(docId);
      notifyHandle(docId);
      const commit: WorkspaceCommit = {
        added: [docId],
        changed: [docId],
        removed: [],
        revision: rev,
        revoked: [],
        updated: [],
      };
      for (const l of [...commitListeners]) l(commit);
      const delta: WorkspaceDelta = {
        deltaSeq: seq,
        entries: [
          {
            bodyChanged: true,
            docId,
            kind: 'upsert',
            recordDelta: { kind: 'replace' },
            summary,
            summaryChanged: true,
          },
        ],
        grantGeneration: 0,
      };
      for (const l of [...deltaListeners]) l(delta);
      return handle;
    },
    delete: (idOrUrl) => {
      const docId = normalizeDocIdInput(idOrUrl);
      const existed = summaries.delete(docId) || editors.delete(docId);
      store.closeDocument(docId);
      if (existed) {
        rev += 1;
        seq += 1;
        notifyHandle(docId);
      }
      return existed;
    },
    deltaSeq: () => seq,
    destroy: () => {
      editors.clear();
      summaries.clear();
      handles.clear();
      handleListeners.clear();
      commitListeners.clear();
      deltaListeners.clear();
      options?.transport?.close?.();
    },
    doc: (idOrUrl) => getOrCreateHandle(normalizeDocIdInput(idOrUrl)),
    evict: (idOrUrl) => {
      const docId = normalizeDocIdInput(idOrUrl);
      return editors.delete(docId);
    },
    flush: () => Promise.resolve(),
    getDocument: (docId) => store.getDocument(docId)?.session.value() ?? null,
    graph,
    importCold: (idOrUrl, document, importOpts) => {
      const docId = normalizeDocIdInput(idOrUrl);
      const safeDocument = sanitizeImportDocument(document);
      rev += 1;
      seq += 1;
      const summary = toSummary(docId, importOpts?.summary, safeDocument);
      summaries.set(docId, summary);
      store.openDocument(docId, safeDocument, summary.title);
      notifyHandle(docId);
      return Promise.resolve(summary);
    },
    list: listSummaries,
    listDocuments: listSummaries,
    open: (idOrUrl) => {
      const docId = normalizeDocIdInput(idOrUrl);
      if (!editors.has(docId) && options?.createEditor) {
        const initialDoc = store.getDocument(docId)?.session.value() ?? {
          children: [{ children: [{ text: '' }], type: 'p' }],
        };
        const summary =
          summaries.get(docId) ?? toSummary(docId, undefined, initialDoc);
        summaries.set(docId, summary);
        editors.set(
          docId,
          options.createEditor({ docId, initialValue: initialDoc, summary })
        );
      }
      const handle = getOrCreateHandle(docId);
      notifyHandle(docId);
      return Promise.resolve(handle);
    },
    openDocument: (docId, initial, title) => {
      store.openDocument(docId, initial, title);
      const docVal: DocumentValue = Array.isArray(initial)
        ? { children: initial }
        : (initial as DocumentValue);
      summaries.set(docId, toSummary(docId, { title }, docVal));
    },
    query: listSummaries,
    readDocument: (idOrUrl) => {
      const docId = normalizeDocIdInput(idOrUrl);
      return Promise.resolve(store.getDocument(docId)?.session.value() ?? null);
    },
    readIndex: (() => undefined) as unknown as WorkspaceIndexReader,
    revision: () => rev,
    store,
    subscribe: (listener) => {
      commitListeners.add(listener);
      return () => {
        commitListeners.delete(listener);
      };
    },
    subscribeDeltas: (listener) => {
      deltaListeners.add(listener);
      return () => {
        deltaListeners.delete(listener);
      };
    },
    subscribeIndex: () => () => {},
    subscribeShape: () => {
      const snap: WorkspaceShapeSnapshot = {
        cursor: null,
        docs: listSummaries(),
        status: 'ready',
      };
      return {
        close: () => {},
        snapshot: () => snap,
        subscribe: () => () => {},
      };
    },
    transport: options?.transport,
  };
}

export function formatDocUrl(target: DocId | ParsedDocUrl | string): DocUrl {
  if (typeof target === 'string') {
    if (target.startsWith('doc://')) {
      return target as DocUrl;
    }
    return `doc://${encodeURIComponent(target)}`;
  }
  let url = `doc://${target.id}`;
  if (target.root !== undefined) {
    url += `?root=${encodeURIComponent(target.root)}`;
  }
  if (target.blockId !== undefined) {
    url += `#${encodeURIComponent(target.blockId)}`;
  }
  return url as DocUrl;
}

export function parseDocUrl(url: string): ParsedDocUrl | null {
  if (typeof url !== 'string' || !url.startsWith('doc://')) return null;
  const rest = url.slice('doc://'.length);
  if (rest.length === 0) return null;
  let beforeHash = rest;
  let blockId: string | undefined;
  const hashIdx = rest.indexOf('#');
  if (hashIdx !== -1) {
    beforeHash = rest.slice(0, hashIdx);
    const rawBlock = rest.slice(hashIdx + 1);
    if (!rawBlock) return null;
    try {
      blockId = decodeURIComponent(rawBlock);
    } catch {
      return null;
    }
  }
  let rawId = beforeHash;
  let root: string | undefined;
  const qIdx = beforeHash.indexOf('?');
  if (qIdx !== -1) {
    rawId = beforeHash.slice(0, qIdx);
    const rawQuery = beforeHash.slice(qIdx + 1);
    if (!rawQuery.startsWith('root=')) return null;
    try {
      root = decodeURIComponent(rawQuery.slice('root='.length));
    } catch {
      return null;
    }
  }
  let decodedId = rawId;
  try {
    decodedId = decodeURIComponent(rawId);
  } catch {
    return null;
  }
  if (!isValidDocId(decodedId)) return null;
  return Object.freeze({
    id: decodedId,
    ...(root !== undefined ? { root } : {}),
    ...(blockId !== undefined ? { blockId } : {}),
  });
}

export function isDocUrl(value: unknown): value is DocUrl {
  return typeof value === 'string' && parseDocUrl(value) !== null;
}

export function extractPlateDocProjection(
  doc: DocumentValue,
  docId?: DocId
): DocSummaryInput {
  return runDocProjection(
    createPlateDocProjection(),
    doc,
    (docId ?? 'doc') as DocId
  );
}

export type DocumentReplayErrorKind =
  | 'conflict'
  | 'not-found'
  | 'permission'
  | 'validation';

export interface DocumentReplayResult {
  readonly errorKind?: DocumentReplayErrorKind;
  readonly message?: string;
  readonly ok: boolean;
}

export interface SyncedRootSnapshot {
  readonly children: readonly Descendant[];
  readonly revision: number;
  readonly root: string;
}

export interface SyncedRootCacheEntry {
  readonly root: string;
  readonly snapshot: SyncedRootSnapshot;
  readonly updatedAt: number;
}

export interface SyncedRootReconciliation {
  readonly added: readonly string[];
  readonly removed: readonly string[];
  readonly updated: readonly string[];
}

export interface SyncedRootCache {
  readonly get: (root: string) => SyncedRootCacheEntry | undefined;
  readonly reconcile: (
    next: Readonly<Record<string, SyncedRootSnapshot>>
  ) => SyncedRootReconciliation;
  readonly set: (root: string, snapshot: SyncedRootSnapshot) => void;
}

export interface WorkspaceBreadcrumbPageLike {
  readonly icon?: string | null;
  readonly id: string;
  readonly parentId?: string | null;
  readonly title: string;
}

export interface WorkspaceDefaultTemplateSelection {
  readonly scopeId?: string;
  readonly templateId: string | null;
}

export type WorkspaceExportFormat =
  | 'docx'
  | 'html'
  | 'json'
  | 'markdown'
  | 'pdf';
export type WorkspaceExportPageFormat = 'a4' | 'letter';

export interface WorkspaceHomeCard {
  readonly id: string;
  readonly title: string;
  readonly updatedAt: number;
}

export type WorkspaceHomeViewMode = 'grid' | 'list';
export type WorkspaceInboxDateBucket =
  | 'earlier'
  | 'this-week'
  | 'today'
  | 'yesterday';

export interface WorkspaceInboxListState {
  readonly archivedIds: ReadonlySet<string>;
  readonly readIds: ReadonlySet<string>;
}

export interface WorkspaceMenuActionSpec {
  readonly disabled?: boolean;
  readonly group?: string;
  readonly id: string;
  readonly keywords?: readonly string[];
  readonly label: string;
  readonly run?: () => void | Promise<void>;
}

export interface ResolvedWorkspaceMenuAction extends WorkspaceMenuActionSpec {
  readonly visible: boolean;
}

export interface WorkspacePanelLayout {
  readonly leftOpen: boolean;
  readonly leftSize: number;
  readonly rightMode: string | null;
  readonly rightOpen: boolean;
}

export interface WorkspaceSidebarPrefs {
  readonly expandedIds: readonly string[];
  readonly leftSize: number;
}

export interface WorkspaceSaveQueue {
  readonly enqueue: <T>(task: () => Promise<T>) => Promise<T>;
  readonly isIdle: () => boolean;
  readonly pendingCount: () => number;
}

export interface WorkspaceSubmitDocEntry {
  readonly docId: string;
  readonly title?: string;
}

export interface WorkspaceSubmitCreateEntry {
  readonly parentId?: string | null;
  readonly title: string;
}

export interface WorkspaceSubmitReceipt {
  readonly accepted: boolean;
  readonly docId: string;
  readonly revision?: number;
}

export interface WorkspaceSyncApiLike {
  readonly flush?: () => Promise<void>;
  readonly getStatus?: () => string;
}

export type WorkspaceTemplateFilter = 'all' | 'custom' | 'system';

export interface WorkspaceTemplateItem {
  readonly category?: string;
  readonly id: string;
  readonly isSystem?: boolean;
  readonly title: string;
}

export type WorkspaceTrashScope = 'all' | 'mine' | 'team';

export interface WorkspaceTreeDragPayload {
  readonly docId: string;
  readonly parentId?: string | null;
}

export type WorkspaceVersionGroupMode = 'day' | 'hour' | 'none';
export type WorkspaceVersionViewMode = 'diff' | 'preview';

export interface WorkspaceVersionGroup {
  readonly id: string;
  readonly label: string;
  readonly versionIds: readonly string[];
}

export function createWorkspaceSaveQueue(): WorkspaceSaveQueue {
  let pending = 0;
  let chain: Promise<unknown> = Promise.resolve();
  return {
    enqueue: <T>(task: () => Promise<T>): Promise<T> => {
      pending += 1;
      const run = chain.then(task);
      chain = run.then(
        () => {
          pending = Math.max(0, pending - 1);
        },
        () => {
          pending = Math.max(0, pending - 1);
        }
      );
      return run;
    },
    isIdle: () => pending === 0,
    pendingCount: () => pending,
  };
}

export function isRetryableWorkspaceSaveError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return /timeout|network|503|429|temporarily/i.test(error.message);
}

export async function retryWorkspaceSaveUntilDecided<T>(
  task: () => Promise<T>,
  maxAttempts = 3
): Promise<T> {
  let lastError: unknown;
  for (let i = 0; i < Math.max(1, maxAttempts); i += 1) {
    try {
      return await task();
    } catch (error) {
      lastError = error;
      if (!isRetryableWorkspaceSaveError(error) || i === maxAttempts - 1) {
        throw error;
      }
    }
  }
  throw lastError;
}

export function createLocalWorkspaceStore(): WorkspaceStore {
  return new WorkspaceStore();
}

export function createWorkspaceDocumentStore(): WorkspaceStore {
  return new WorkspaceStore();
}

export function createDocumentHistoryEffectHandler<T>(
  onReplay: (payload: T) => void
) {
  return (payload: T) => {
    onReplay(payload);
  };
}

export function createDocumentTitleBurstController(
  onFlush: (title: string) => void
) {
  let latest = '';
  return {
    flush: () => {
      onFlush(latest);
    },
    push: (title: string) => {
      latest = title;
      onFlush(title);
    },
  };
}

export function createWorkspaceSessionModeController(
  initial: 'edit' | 'read' | 'suggest' = 'edit'
) {
  let mode = initial;
  const listeners = new Set<(m: typeof mode) => void>();
  return {
    getMode: () => mode,
    setMode: (next: 'edit' | 'read' | 'suggest') => {
      if (mode === next) return;
      mode = next;
      for (const l of listeners) l(mode);
    },
    subscribe: (listener: (m: typeof mode) => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export function createWorkspaceTreeDragCodec() {
  return {
    decode: (raw: string): WorkspaceTreeDragPayload | null => {
      try {
        const parsed = JSON.parse(raw) as Record<string, unknown>;
        if (typeof parsed.docId !== 'string') return null;
        return {
          docId: parsed.docId,
          parentId:
            typeof parsed.parentId === 'string' || parsed.parentId === null
              ? parsed.parentId
              : undefined,
        };
      } catch {
        return null;
      }
    },
    encode: (payload: WorkspaceTreeDragPayload): string =>
      JSON.stringify(payload),
  };
}

export function attachWorkspaceTreeDragGhost(
  dataTransfer: {
    setDragImage?: (el: unknown, x: number, y: number) => void;
  } | null,
  ghostEl: unknown
): void {
  dataTransfer?.setDragImage?.(ghostEl, 8, 8);
}

export function buildWorkspaceBreadcrumbs(
  pages: readonly WorkspaceBreadcrumbPageLike[],
  currentId: string
): readonly WorkspaceBreadcrumbPageLike[] {
  const byId = new Map(pages.map((p) => [p.id, p]));
  const chain: WorkspaceBreadcrumbPageLike[] = [];
  const seen = new Set<string>();
  let cur = byId.get(currentId);
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    chain.unshift(cur);
    cur = cur.parentId ? byId.get(cur.parentId) : undefined;
  }
  return chain;
}

export function buildWorkspaceCommentReplyRequest(
  threadId: string,
  body: string,
  authorId: string
) {
  return { authorId, body, kind: 'reply' as const, threadId };
}

export function buildWorkspaceTrashQuery(
  scope: WorkspaceTrashScope,
  query = ''
) {
  return { query: query.trim(), scope };
}

export function classifyWorkspaceCommentMutationDecision(result: {
  readonly ok: boolean;
  readonly reason?: string;
}): 'applied' | 'conflict' | 'denied' {
  if (result.ok) return 'applied';
  return result.reason === 'permission' ? 'denied' : 'conflict';
}

export function openWorkspaceRightPanel(
  layout: WorkspacePanelLayout,
  mode: string
): WorkspacePanelLayout {
  return { ...layout, rightMode: mode, rightOpen: true };
}

export function closeWorkspaceRightPanel(
  layout: WorkspacePanelLayout
): WorkspacePanelLayout {
  return { ...layout, rightMode: null, rightOpen: false };
}

export function toggleWorkspaceLeftPanel(
  layout: WorkspacePanelLayout
): WorkspacePanelLayout {
  return { ...layout, leftOpen: !layout.leftOpen };
}

export function toggleWorkspaceRightPanel(
  layout: WorkspacePanelLayout,
  mode: string
): WorkspacePanelLayout {
  if (layout.rightOpen && layout.rightMode === mode) {
    return closeWorkspaceRightPanel(layout);
  }
  return openWorkspaceRightPanel(layout, mode);
}

export function toggleWorkspaceTreeNodeExpansion(
  expanded: ReadonlySet<string>,
  nodeId: string
): Set<string> {
  const next = new Set(expanded);
  if (next.has(nodeId)) next.delete(nodeId);
  else next.add(nodeId);
  return next;
}

export function dedupeWorkspaceRecentItems<T extends { readonly id: string }>(
  items: readonly T[]
): readonly T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const item of items) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    out.push(item);
  }
  return out;
}

export function filterWorkspaceMenuActions(
  actions: readonly WorkspaceMenuActionSpec[],
  query: string
): readonly WorkspaceMenuActionSpec[] {
  const q = query.trim().toLowerCase();
  if (!q) return actions;
  return actions.filter(
    (a) =>
      a.label.toLowerCase().includes(q) ||
      (a.keywords ?? []).some((k) => k.toLowerCase().includes(q))
  );
}

export function resolveWorkspaceMenuActions(
  actions: readonly WorkspaceMenuActionSpec[]
): readonly ResolvedWorkspaceMenuAction[] {
  return actions.map((a) => ({ ...a, visible: !a.disabled }));
}

export async function dispatchWorkspaceMenuAction(
  action: WorkspaceMenuActionSpec
): Promise<boolean> {
  if (action.disabled || !action.run) return false;
  await action.run();
  return true;
}

export async function executeWorkspaceVersionRestore(
  restore: () => Promise<boolean> | boolean
): Promise<boolean> {
  return Boolean(await restore());
}

export async function fetchWorkspacePdfExport(
  fetcher: (url: string) => Promise<Uint8Array>,
  url: string
): Promise<Uint8Array> {
  return fetcher(url);
}

export function filterWorkspaceLinkSuggestions<
  T extends { readonly title: string },
>(items: readonly T[], query: string): readonly T[] {
  const q = query.trim().toLowerCase();
  if (!q) return items;
  return items.filter((item) => item.title.toLowerCase().includes(q));
}

export function headerPatchMergeKey(docId: string, field: string): string {
  return `header:${docId}:${field}`;
}

export function isWorkspaceEmbed(node: unknown): boolean {
  return (
    typeof node === 'object' &&
    node !== null &&
    ((node as { type?: unknown }).type === 'workspace-embed' ||
      (node as { type?: unknown }).type === 'transclusion')
  );
}

export function mergeIdentifiedList3Way<T extends { readonly id: string }>(
  base: readonly T[],
  left: readonly T[],
  right: readonly T[]
): readonly T[] {
  const baseMap = new Map(base.map((x) => [x.id, x]));
  const rightMap = new Map(right.map((x) => [x.id, x]));
  const seen = new Set<string>();
  const out: T[] = [];
  for (const item of left) {
    seen.add(item.id);
    const r = rightMap.get(item.id);
    const b = baseMap.get(item.id);
    if (r && sameValue(item, b)) out.push(r);
    else out.push(item);
  }
  for (const item of right) {
    if (!seen.has(item.id) && !baseMap.has(item.id)) out.push(item);
  }
  return out;
}

export function mergeRecordMap3Way<T>(
  base: Readonly<Record<string, T>>,
  left: Readonly<Record<string, T>>,
  right: Readonly<Record<string, T>>
): Record<string, T> {
  const keys = new Set([
    ...Object.keys(base),
    ...Object.keys(left),
    ...Object.keys(right),
  ]);
  const out: Record<string, T> = {};
  for (const k of keys) {
    if (!isSafeObjectKey(k)) continue;
    const hasL = Object.hasOwn(left, k);
    const hasR = Object.hasOwn(right, k);
    const lChanged = !sameValue(left[k], base[k]);
    const rChanged = !sameValue(right[k], base[k]);
    if (lChanged) {
      if (hasL) out[k] = left[k];
    } else if (rChanged) {
      if (hasR) out[k] = right[k];
    } else if (hasL) {
      out[k] = left[k];
    }
  }
  return out;
}

export function navigateWorkspaceTreeDom(
  items: readonly string[],
  currentId: string,
  direction: 'next' | 'prev'
): string | null {
  const idx = items.indexOf(currentId);
  if (idx === -1) return items[0] ?? null;
  const nextIdx = direction === 'next' ? idx + 1 : idx - 1;
  return items[nextIdx] ?? null;
}

export function orderWorkspaceSidebarItems<
  T extends {
    readonly id: string;
    readonly order?: number;
    readonly title?: string;
  },
>(items: readonly T[]): readonly T[] {
  return [...items].sort(
    (a, b) =>
      (a.order ?? Number.MAX_SAFE_INTEGER) -
        (b.order ?? Number.MAX_SAFE_INTEGER) ||
      (a.title ?? a.id).localeCompare(b.title ?? b.id)
  );
}

export function patchWorkspaceInboxItemArchive(
  state: WorkspaceInboxListState,
  id: string,
  archived: boolean
): WorkspaceInboxListState {
  const archivedIds = new Set(state.archivedIds);
  if (archived) archivedIds.add(id);
  else archivedIds.delete(id);
  return { ...state, archivedIds };
}

export function patchWorkspaceInboxItemRead(
  state: WorkspaceInboxListState,
  id: string,
  read: boolean
): WorkspaceInboxListState {
  const readIds = new Set(state.readIds);
  if (read) readIds.add(id);
  else readIds.delete(id);
  return { ...state, readIds };
}

export function patchWorkspaceInboxMarkAllRead(
  state: WorkspaceInboxListState,
  ids: readonly string[]
): WorkspaceInboxListState {
  const readIds = new Set(state.readIds);
  for (const id of ids) readIds.add(id);
  return { ...state, readIds };
}

export function projectWorkspaceHomeLists<
  T extends {
    readonly favorite?: boolean;
    readonly id: string;
    readonly updatedAt: number;
  },
>(
  items: readonly T[]
): {
  readonly favorites: readonly T[];
  readonly recents: readonly T[];
} {
  const sorted = [...items].sort((a, b) => b.updatedAt - a.updatedAt);
  return {
    favorites: sorted.filter((i) => i.favorite),
    recents: sorted,
  };
}

export function projectWorkspaceSidebarFavorites<
  T extends { readonly favorite?: boolean },
>(items: readonly T[]): readonly T[] {
  return items.filter((i) => i.favorite);
}

export function projectWorkspaceSidebarRecents<
  T extends { readonly id: string; readonly updatedAt: number },
>(items: readonly T[], limit = 10): readonly T[] {
  return dedupeWorkspaceRecentItems(
    [...items].sort((a, b) => b.updatedAt - a.updatedAt)
  ).slice(0, limit);
}

export function resolveWorkspaceDocumentAccess(role: string): {
  readonly canComment: boolean;
  readonly canEdit: boolean;
  readonly canSuggest: boolean;
} {
  return {
    canComment: role !== 'none',
    canEdit:
      role === 'owner' ||
      role === 'admin' ||
      role === 'edit' ||
      role === 'editor',
    canSuggest:
      role === 'owner' ||
      role === 'admin' ||
      role === 'edit' ||
      role === 'editor' ||
      role === 'suggest',
  };
}

export function resolveWorkspaceHomeGreeting(
  hour: number,
  name?: string
): string {
  const base =
    hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
  return name ? `${base}, ${name}` : base;
}

export function resolveWorkspaceLeftPanelPresentation(
  layout: WorkspacePanelLayout
) {
  return { open: layout.leftOpen, width: layout.leftSize };
}

export function resolveWorkspaceRightPanelPresentation(
  layout: WorkspacePanelLayout
) {
  return { mode: layout.rightMode, open: layout.rightOpen };
}

export function resolveWorkspacePreviewPolicy(readOnly: boolean) {
  return { allowEdit: !readOnly, showPreviewBanner: readOnly };
}

export function resolveWorkspaceVersionSelection(
  versionIds: readonly string[],
  selectedId: string | null
): string | null {
  if (selectedId && versionIds.includes(selectedId)) return selectedId;
  return versionIds[0] ?? null;
}

const IMPORT_URL_PROP_KEYS = new Set([
  'action',
  'cite',
  'formaction',
  'href',
  'poster',
  'sourceurl',
  'src',
  'url',
  'xlink:href',
  'xlinkhref',
]);

const IMPORT_FORBIDDEN_ATTR_KEYS = new Set([
  'dangerouslysetinnerhtml',
  'innerhtml',
  'outerhtml',
  'srcdoc',
]);

const INLINE_EVENT_KEY_RE = /^on[a-z]/i;
const DANGEROUS_SCHEME_RE =
  /^(?:javascript|vbscript|data\s*:\s*text\/html)\s*:/i;

function hasDangerousScheme(raw: string): boolean {
  let start = 0;
  while (start < raw.length && raw.charCodeAt(start) <= 0x20) {
    start += 1;
  }
  return DANGEROUS_SCHEME_RE.test(raw.slice(start));
}

function sanitizeImportUrlValue(raw: string): string | null {
  if (isDocUrl(raw)) return raw;
  return sanitizeUrl(raw);
}

function sanitizeImportValue(value: unknown, seen: WeakSet<object>): unknown {
  if (value === null || value === undefined || typeof value !== 'object') {
    return value;
  }
  if (seen.has(value)) return undefined;
  seen.add(value);

  if (Array.isArray(value)) {
    const arr: unknown[] = [];
    for (const item of value) {
      arr.push(sanitizeImportValue(item, seen));
    }
    return arr;
  }

  const record = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(record)) {
    if (!isSafeObjectKey(key)) continue;
    const lowerKey = key.toLowerCase();
    if (
      INLINE_EVENT_KEY_RE.test(key) ||
      IMPORT_FORBIDDEN_ATTR_KEYS.has(lowerKey)
    ) {
      continue;
    }
    const rawVal = record[key];
    if (typeof rawVal === 'string') {
      if (IMPORT_URL_PROP_KEYS.has(lowerKey)) {
        const safe = sanitizeImportUrlValue(rawVal);
        if (safe !== null) out[key] = safe;
        continue;
      }
      if (lowerKey !== 'text' && hasDangerousScheme(rawVal)) {
        continue;
      }
      out[key] = rawVal;
      continue;
    }
    out[key] = sanitizeImportValue(rawVal, seen);
  }
  return out;
}

export function sanitizeImportDocument(doc: DocumentValue): DocumentValue {
  const cloned = cloneValue(doc);
  return sanitizeImportValue(cloned, new WeakSet()) as DocumentValue;
}

export function shouldCloseWorkspaceRightPanelOnDocumentChange(
  mode: string | null
): boolean {
  return mode === 'versions' || mode === 'history';
}
