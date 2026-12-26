import {
  cloneValue,
  type Descendant,
  type DocumentValue,
  type Editor,
  type EditorLensPort,
  isSafeObjectKey,
  sameValue,
  valueGet,
} from '../core';
import { validateSharedStateRecords } from '../core/persistence';
import { isResourceBearingCss } from '../interchange/css-safety';
import {
  isForbiddenCssProperty,
  isSafeInterchangeCssValue,
  sanitizeInterchangeStyleString,
  sanitizeInterchangeUrl,
} from '../interchange/policy';
import {
  hasAsciiControl,
  hasDangerousUrlScheme,
  isSafeRasterDataImageUrl,
  sanitizeInterchangeSrcset,
} from '../interchange/url-policy';
import {
  createPlateDocProjection,
  type DocProjectionSpec,
  runDocProjection,
} from './projection';
import { WorkspaceStore } from './store';
import {
  type DocId,
  type DocSummary,
  evaluateShapeFilter,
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

/** Canonical `doc://` URL string identifying a workspace document or block. */
export type DocUrl = `doc://${string}`;

/** Parsed components of a `doc://` URL including document ID, root, and block ID. */
export interface ParsedDocUrl {
  readonly blockId?: string;
  readonly id: DocId;
  readonly root?: string;
}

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

function normalizeDocIdInput(idOrUrl: DocId | string): DocId {
  const parsed = parseDocUrl(String(idOrUrl));
  return (parsed ? parsed.id : String(idOrUrl)) as DocId;
}

function matchesShapeFilter(
  summary: DocSummary,
  filter: ShapeFilter | ((summary: DocSummary) => boolean) | undefined
): boolean {
  if (filter === undefined) return true;
  if (typeof filter === 'function') return Boolean(filter(summary));
  if (filter.op === 'and') {
    return (
      Array.isArray(filter.filters) &&
      filter.filters.every((f) => matchesShapeFilter(summary, f))
    );
  }
  if (filter.op === 'or') {
    return (
      Array.isArray(filter.filters) &&
      filter.filters.some((f) => matchesShapeFilter(summary, f))
    );
  }
  if (filter.op === 'not') {
    return !matchesShapeFilter(summary, filter.filter);
  }
  if ('field' in filter && filter.field === 'collection') {
    const val = summary.collection;
    if (filter.op === 'exists') {
      const present = val !== undefined && val !== null;
      return filter.value === false ? !present : present;
    }
    if (filter.op === 'eq') return val === filter.value;
    if (filter.op === 'neq') return val !== filter.value;
    if (filter.op === 'in') {
      return Array.isArray(filter.values) && filter.values.includes(val);
    }
    if (filter.op === 'contains') {
      return (
        typeof val === 'string' &&
        typeof filter.value === 'string' &&
        val.includes(filter.value)
      );
    }
    return false;
  }
  return evaluateShapeFilter(summary, filter);
}

function readEditorDocumentValue(editor: unknown): DocumentValue | null {
  if (!editor || typeof editor !== 'object') return null;
  if ('~state' in editor || 'state' in editor) {
    try {
      return valueGet(editor as Editor);
    } catch {
      // Fall through to legacy duck-typed reader objects.
    }
  }
  const candidate = editor as {
    readonly read?: { readonly value?: () => DocumentValue };
  };
  if (typeof candidate.read?.value === 'function') {
    return candidate.read.value();
  }
  return null;
}

function subscribeEditorCommits(
  editor: unknown,
  listener: (
    docChanged: boolean,
    meta?: Readonly<{
      readonly author?: string;
      readonly origin?: string;
      readonly txid?: string;
    }>
  ) => void
): (() => void) | null {
  if (!editor || typeof editor !== 'object') return null;
  type CommitLike = {
    readonly docChanged?: boolean;
    readonly meta?: Readonly<{
      readonly author?: string;
      readonly origin?: string;
      readonly txid?: string;
    }>;
  };
  const candidate = editor as {
    readonly subscribe?: (cb: (commit?: CommitLike) => void) => () => void;
    readonly subscribeCommit?: (
      cb: (commit?: CommitLike) => void
    ) => () => void;
  };
  if (typeof candidate.subscribeCommit === 'function') {
    return candidate.subscribeCommit((commit) => {
      listener(commit?.docChanged !== false, commit?.meta);
    });
  }
  if (typeof candidate.subscribe === 'function') {
    return candidate.subscribe((commit) => {
      listener(commit?.docChanged !== false, commit?.meta);
    });
  }
  return null;
}

/** Creates a multi-document `Workspace` managing documents, graph queries, and optional sync. */
export function createWorkspace<TEditor = Editor>(
  options?: CreateWorkspaceOptions<TEditor>
): Workspace<TEditor> {
  const store = options?.store ?? new WorkspaceStore();
  let rev = 0;
  let seq = 0;
  let docSeq = 0;
  let shapeSubSeq = 0;
  const editors = new Map<DocId, TEditor>();
  const editorUnsubs = new Map<DocId, () => void>();
  const dirtyDocs = new Set<DocId>();
  const dirtyCheckCache = new Map<
    DocId,
    {
      readonly dirty: boolean;
      readonly live: DocumentValue;
      readonly saved: DocumentValue;
    }
  >();
  const persistedDocs = new Map<DocId, DocumentValue>();
  const summaries = new Map<DocId, DocSummary>();
  const summaryOverrides = new Map<DocId, DocSummaryInput>();
  const handles = new Map<DocId, DocHandle<TEditor>>();
  const handleListeners = new Map<DocId, Set<() => void>>();
  const commitListeners = new Set<(commit: WorkspaceCommit) => void>();
  const deltaListeners = new Set<(delta: WorkspaceDelta) => void>();
  const shapeNotifiers = new Set<() => void>();
  const shapeTransportUnsubs = new Set<() => void>();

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
    const resolvedTitle =
      input?.title && input.title.length > 0
        ? input.title
        : (projected?.title ?? input?.title ?? '');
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
      title: resolvedTitle,
      updatedAt: Date.now(),
    };
  };

  const notifyHandle = (docId: DocId) => {
    const set = handleListeners.get(docId);
    if (!set) return;
    for (const l of [...set]) l();
  };

  const notifyShapes = () => {
    for (const notify of [...shapeNotifiers]) notify();
  };

  const emitCommitAndDelta = (
    commit: WorkspaceCommit,
    delta: WorkspaceDelta
  ) => {
    for (const l of [...commitListeners]) l(commit);
    for (const l of [...deltaListeners]) l(delta);
    notifyShapes();
  };

  const detachEditor = (docId: DocId): boolean => {
    const unsub = editorUnsubs.get(docId);
    if (unsub) {
      unsub();
      editorUnsubs.delete(docId);
    }
    return editors.delete(docId);
  };

  const attachEditor = (docId: DocId, ed: TEditor): void => {
    detachEditor(docId);
    editors.set(docId, ed);
    const unsub = subscribeEditorCommits(ed, (docChanged, meta) => {
      if (!docChanged) return;
      if (editors.get(docId) !== ed) return;
      dirtyDocs.add(docId);
      const liveDoc = readEditorDocumentValue(ed) ?? undefined;
      if (liveDoc) {
        persistedDocs.set(docId, cloneValue(liveDoc));
      }
      const prevSummary = summaries.get(docId);
      const nextSummary = toSummary(
        docId,
        summaryOverrides.get(docId),
        liveDoc
      );
      const summaryChanged = !sameValue(prevSummary, nextSummary);
      summaries.set(docId, nextSummary);
      rev += 1;
      seq += 1;
      const author = typeof meta?.author === 'string' ? meta.author : undefined;
      const origin = typeof meta?.origin === 'string' ? meta.origin : undefined;
      const txid = typeof meta?.txid === 'string' ? meta.txid : undefined;
      emitCommitAndDelta(
        Object.freeze({
          added: Object.freeze([]),
          ...(author !== undefined ? { author } : {}),
          changed: Object.freeze([docId]),
          ...(origin !== undefined ? { origin } : {}),
          removed: Object.freeze([]),
          revision: rev,
          revoked: Object.freeze([]),
          ...(txid !== undefined ? { txid } : {}),
          updated: Object.freeze([docId]),
        }),
        Object.freeze({
          ...(author !== undefined ? { author } : {}),
          deltaSeq: seq,
          entries: Object.freeze([
            Object.freeze({
              bodyChanged: true,
              docId,
              kind: 'upsert' as const,
              recordDelta: Object.freeze({ kind: 'unchanged' as const }),
              summary: nextSummary,
              summaryChanged,
            }),
          ]),
          grantGeneration: 0,
          ...(origin !== undefined ? { origin } : {}),
          revision: rev,
          ...(txid !== undefined ? { txid } : {}),
        })
      );
      notifyHandle(docId);
    });
    if (unsub) {
      editorUnsubs.set(docId, unsub);
    }
  };

  const isDocDirty = (docId: DocId): boolean => {
    if (dirtyDocs.has(docId)) return true;
    const ed = editors.get(docId);
    if (!ed) return false;
    if (editorUnsubs.has(docId)) return false;
    const liveVal = readEditorDocumentValue(ed);
    const savedVal =
      persistedDocs.get(docId) ?? store.getDocument(docId)?.session.value();
    if (!liveVal || !savedVal) return false;
    if (liveVal === savedVal) return false;
    const cached = dirtyCheckCache.get(docId);
    if (cached && cached.live === liveVal && cached.saved === savedVal) {
      return cached.dirty;
    }
    const dirty = !sameValue(liveVal, savedVal);
    dirtyCheckCache.set(docId, { dirty, live: liveVal, saved: savedVal });
    return dirty;
  };

  const getOrCreateHandle = (docId: DocId): DocHandle<TEditor> => {
    const existing = handles.get(docId);
    if (existing) return existing;
    let retainCount = 0;
    let cachedSnapshot: DocHandleSnapshot<TEditor> | null = null;
    let cachedDirty = false;
    const readSnapshot = (): DocHandleSnapshot<TEditor> => {
      const ed = editors.get(docId) ?? null;
      const sum = summaries.get(docId) ?? null;
      const dirty = isDocDirty(docId);
      const ready = Boolean(ed && sum);
      const nextStatus = ready ? ('ready' as const) : ('idle' as const);
      const nextEditor = ready ? ed : null;
      if (
        cachedSnapshot &&
        cachedSnapshot.status === nextStatus &&
        cachedSnapshot.editor === nextEditor &&
        cachedSnapshot.summary === sum &&
        cachedDirty === dirty
      ) {
        return cachedSnapshot;
      }
      cachedDirty = dirty;
      cachedSnapshot =
        ready && ed && sum
          ? Object.freeze({
              editor: ed,
              status: 'ready' as const,
              summary: sum,
            })
          : Object.freeze({
              editor: null,
              status: 'idle' as const,
              summary: sum,
            });
      return cachedSnapshot;
    };
    const handle: DocHandle<TEditor> = {
      editor: () => editors.get(docId) ?? null,
      id: docId,
      isDirty: () => isDocDirty(docId),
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
      snapshot: readSnapshot,
      status: () =>
        editors.has(docId) && summaries.has(docId) ? 'ready' : 'idle',
      subscribe: (listener) => {
        let set = handleListeners.get(docId);
        if (!set) {
          set = new Set();
          handleListeners.set(docId, set);
        }
        set.add(listener);
        return () => {
          set?.delete(listener);
          if (set && set.size === 0) {
            handleListeners.delete(docId);
          }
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

  const resolveAliasTarget = (target: string): WorkspaceAliasResolution => {
    const norm = target.trim().toLowerCase();
    if (!norm) return { status: 'unresolved' };
    const matches: DocId[] = [];
    for (const sum of summaries.values()) {
      if (
        sum.id.toLowerCase() === norm ||
        sum.title.trim().toLowerCase() === norm ||
        sum.aliases.some((a) => a.trim().toLowerCase() === norm)
      ) {
        matches.push(sum.id);
      }
    }
    if (matches.length === 0) return { status: 'unresolved' };
    if (matches.length === 1) return { id: matches[0], status: 'resolved' };
    return {
      ids: matches as [DocId, DocId, ...DocId[]],
      status: 'ambiguous',
    };
  };

  const getOutgoingEdges = (
    id: DocId,
    kind?: WorkspaceLinkKind
  ): WorkspaceGraphEdge[] => {
    const sum = summaries.get(id);
    if (!sum?.links) return [];
    const out: WorkspaceGraphEdge[] = [];
    for (const ref of sum.links) {
      if (kind && ref.kind !== kind) continue;
      let targetId: DocId | null = null;
      if (ref.resolved) {
        ({ targetId } = ref);
      } else {
        const res = resolveAliasTarget(ref.unresolvedTarget);
        if (res.status === 'resolved') targetId = res.id;
      }
      if (!targetId) continue;
      out.push({
        ...(ref.blockId !== undefined ? { blockId: ref.blockId } : {}),
        from: id,
        kind: ref.kind,
        ...(ref.label !== undefined ? { label: ref.label } : {}),
        ...(ref.root !== undefined ? { root: ref.root } : {}),
        ...(ref.sourceBlockId !== undefined
          ? { sourceBlockId: ref.sourceBlockId }
          : {}),
        to: targetId,
      });
    }
    return out;
  };

  const getBacklinkEdges = (
    id: DocId,
    kind?: WorkspaceLinkKind
  ): WorkspaceGraphEdge[] => {
    const out: WorkspaceGraphEdge[] = [];
    for (const fromId of summaries.keys()) {
      for (const edge of getOutgoingEdges(fromId, kind)) {
        if (edge.to === id) out.push(edge);
      }
    }
    return out;
  };

  const graph: WorkspaceGraphReader = {
    backlinks: (id, opts) => getBacklinkEdges(id, opts?.kind),
    hasCycle: (fromId, opts) => {
      const maxDepth = opts?.maxDepth ?? 64;
      const visited = new Set<DocId>();
      const queue: Array<{ depth: number; id: DocId }> = [
        { depth: 0, id: fromId },
      ];
      while (queue.length > 0) {
        const cur = queue.shift();
        if (!cur) break;
        if (cur.depth >= maxDepth) continue;
        for (const edge of getOutgoingEdges(cur.id, opts?.kind)) {
          if (edge.to === fromId) return true;
          if (!visited.has(edge.to)) {
            visited.add(edge.to);
            queue.push({ depth: cur.depth + 1, id: edge.to });
          }
        }
      }
      return false;
    },
    outgoing: (id, opts) => getOutgoingEdges(id, opts?.kind),
    reachable: (fromId, opts) => {
      const direction = opts?.direction ?? 'outgoing';
      const maxDepth = opts?.maxDepth ?? 64;
      const visited = new Set<DocId>([fromId]);
      const result: WorkspaceReachableNode[] = [];
      const queue: Array<{ depth: number; id: DocId }> = [
        { depth: 0, id: fromId },
      ];
      while (queue.length > 0) {
        const cur = queue.shift();
        if (!cur) break;
        if (cur.depth >= maxDepth) continue;
        const edges =
          direction === 'incoming'
            ? getBacklinkEdges(cur.id, opts?.kind)
            : getOutgoingEdges(cur.id, opts?.kind);
        for (const edge of edges) {
          const nextId = direction === 'incoming' ? edge.from : edge.to;
          const isCycle = visited.has(nextId);
          result.push({
            cycle: isCycle,
            depth: cur.depth + 1,
            id: nextId,
            via: edge.kind,
          });
          if (!isCycle) {
            visited.add(nextId);
            queue.push({ depth: cur.depth + 1, id: nextId });
          }
        }
      }
      return result;
    },
    resolveAlias: resolveAliasTarget,
    unresolved: (fromId) => {
      const out: WorkspaceUnresolvedLink[] = [];
      const ids = fromId ? [fromId] : [...summaries.keys()];
      for (const id of ids) {
        const sum = summaries.get(id);
        if (!sum?.links) continue;
        for (const ref of sum.links) {
          if (ref.resolved) continue;
          if (resolveAliasTarget(ref.unresolvedTarget).status === 'resolved') {
            continue;
          }
          out.push({
            ...(ref.blockId !== undefined ? { blockId: ref.blockId } : {}),
            from: id,
            kind: ref.kind,
            ...(ref.label !== undefined ? { label: ref.label } : {}),
            ...(ref.root !== undefined ? { root: ref.root } : {}),
            ...(ref.sourceBlockId !== undefined
              ? { sourceBlockId: ref.sourceBlockId }
              : {}),
            target: ref.unresolvedTarget,
          });
        }
      }
      return out;
    },
    wouldCreateCycle: (fromId, toId, opts) => {
      if (fromId === toId) return true;
      const maxDepth = opts?.maxDepth ?? 64;
      const visited = new Set<DocId>([toId]);
      const queue: Array<{ depth: number; id: DocId }> = [
        { depth: 0, id: toId },
      ];
      while (queue.length > 0) {
        const cur = queue.shift();
        if (!cur) break;
        if (cur.depth >= maxDepth) continue;
        for (const edge of getOutgoingEdges(cur.id, opts?.kind)) {
          if (edge.to === fromId) return true;
          if (!visited.has(edge.to)) {
            visited.add(edge.to);
            queue.push({ depth: cur.depth + 1, id: edge.to });
          }
        }
      }
      return false;
    },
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

  const querySummaries = (
    filter?: ShapeFilter | ((summary: DocSummary) => boolean)
  ): readonly DocSummary[] => {
    const all = listSummaries();
    if (!filter) return all;
    return all.filter((summary) => matchesShapeFilter(summary, filter));
  };

  return {
    closeDocument: (docId) => {
      detachEditor(docId);
      dirtyDocs.delete(docId);
      store.closeDocument(docId);
      notifyHandle(docId);
    },
    create: (createOpts) => {
      docSeq += 1;
      const docId =
        createOpts?.id ?? options?.createId?.() ?? (`doc-${docSeq}` as DocId);
      const initialDoc: DocumentValue = createOpts?.initialValue
        ? sanitizeWorkspaceDocument(createOpts.initialValue)
        : {
            children: [{ children: [{ text: '' }], type: 'p' }],
          };
      rev += 1;
      seq += 1;
      if (createOpts?.summary) {
        summaryOverrides.set(docId, createOpts.summary);
      } else {
        summaryOverrides.delete(docId);
      }
      const summary = toSummary(docId, createOpts?.summary, initialDoc);
      summaries.set(docId, summary);
      persistedDocs.set(docId, cloneValue(initialDoc));
      dirtyDocs.delete(docId);
      store.putDocument(docId, initialDoc, summary.title);
      if (options?.createEditor) {
        const ed = options.createEditor({
          docId,
          initialValue: cloneValue(initialDoc),
          summary,
        });
        attachEditor(docId, ed);
      }
      const handle = getOrCreateHandle(docId);
      notifyHandle(docId);
      emitCommitAndDelta(
        {
          added: [docId],
          changed: [docId],
          removed: [],
          revision: rev,
          revoked: [],
          updated: [],
        },
        {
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
        }
      );
      return handle;
    },
    delete: (idOrUrl) => {
      const docId = normalizeDocIdInput(idOrUrl);
      const hadSummary = summaries.delete(docId);
      const hadEditor = detachEditor(docId);
      const hadPersisted = persistedDocs.delete(docId);
      const hadStore = store.closeDocument(docId);
      summaryOverrides.delete(docId);
      dirtyDocs.delete(docId);
      dirtyCheckCache.delete(docId);
      const existed = hadSummary || hadEditor || hadPersisted || hadStore;
      if (existed) {
        rev += 1;
        seq += 1;
        notifyHandle(docId);
        handles.delete(docId);
        handleListeners.delete(docId);
        emitCommitAndDelta(
          {
            added: [],
            changed: [docId],
            removed: [docId],
            revision: rev,
            revoked: [],
            updated: [],
          },
          {
            deltaSeq: seq,
            entries: [
              {
                docId,
                kind: 'remove',
                reason: 'deleted',
              },
            ],
            grantGeneration: 0,
          }
        );
      } else {
        handles.delete(docId);
        const listeners = handleListeners.get(docId);
        if (!listeners || listeners.size === 0) {
          handleListeners.delete(docId);
        }
      }
      return existed;
    },
    deltaSeq: () => seq,
    destroy: () => {
      for (const unsub of editorUnsubs.values()) unsub();
      editorUnsubs.clear();
      for (const unsub of [...shapeTransportUnsubs]) unsub();
      shapeTransportUnsubs.clear();
      editors.clear();
      dirtyDocs.clear();
      dirtyCheckCache.clear();
      persistedDocs.clear();
      summaries.clear();
      summaryOverrides.clear();
      handles.clear();
      handleListeners.clear();
      commitListeners.clear();
      deltaListeners.clear();
      shapeNotifiers.clear();
      options?.transport?.close?.();
    },
    doc: (idOrUrl) => getOrCreateHandle(normalizeDocIdInput(idOrUrl)),
    evict: (idOrUrl) => {
      const docId = normalizeDocIdInput(idOrUrl);
      const removed = detachEditor(docId);
      dirtyDocs.delete(docId);
      if (removed) {
        notifyHandle(docId);
      }
      return removed;
    },
    flush: () => {
      const toFlush = new Set<DocId>(dirtyDocs);
      for (const [docId, ed] of editors) {
        const liveVal = readEditorDocumentValue(ed);
        const savedVal =
          persistedDocs.get(docId) ?? store.getDocument(docId)?.session.value();
        if (liveVal && (!savedVal || !sameValue(liveVal, savedVal))) {
          toFlush.add(docId);
        }
      }
      if (toFlush.size === 0) return Promise.resolve();

      const updatedIds: DocId[] = [];
      const deltaEntries: WorkspaceDocDelta[] = [];

      for (const docId of toFlush) {
        const ed = editors.get(docId);
        dirtyDocs.delete(docId);
        if (!ed) continue;
        const liveVal = readEditorDocumentValue(ed);
        if (!liveVal) continue;
        const clonedVal = cloneValue(liveVal);
        persistedDocs.set(docId, clonedVal);
        const prevSummary = summaries.get(docId);
        const override = summaryOverrides.get(docId);
        rev += 1;
        const nextSummary = toSummary(docId, override, clonedVal);
        summaries.set(docId, nextSummary);
        store.putDocument(docId, clonedVal, nextSummary.title);
        updatedIds.push(docId);
        deltaEntries.push({
          bodyChanged: true,
          docId,
          kind: 'upsert',
          recordDelta: { kind: 'replace' },
          summary: nextSummary,
          summaryChanged: !sameValue(prevSummary, nextSummary),
        });
        notifyHandle(docId);
      }

      if (updatedIds.length > 0) {
        seq += 1;
        emitCommitAndDelta(
          {
            added: [],
            changed: updatedIds,
            removed: [],
            revision: rev,
            revoked: [],
            updated: updatedIds,
          },
          {
            deltaSeq: seq,
            entries: deltaEntries,
            grantGeneration: 0,
          }
        );
      }
      return Promise.resolve();
    },
    getDocument: (docId) => {
      const saved =
        persistedDocs.get(docId) ?? store.getDocument(docId)?.session.value();
      return saved ? cloneValue(saved) : null;
    },
    graph,
    importCold: (idOrUrl, document, importOpts) => {
      const docId = normalizeDocIdInput(idOrUrl);
      validateSharedStateRecords(document.records);
      const safeDocument = sanitizeWorkspaceDocument(document);
      const existed = summaries.has(docId) || persistedDocs.has(docId);
      rev += 1;
      seq += 1;
      if (importOpts?.summary) {
        summaryOverrides.set(docId, importOpts.summary);
      }
      const summary = toSummary(docId, importOpts?.summary, safeDocument);
      summaries.set(docId, summary);
      persistedDocs.set(docId, cloneValue(safeDocument));
      dirtyDocs.delete(docId);
      store.putDocument(docId, safeDocument, summary.title);
      if (editors.has(docId) && options?.createEditor) {
        const refreshed = options.createEditor({
          docId,
          initialValue: cloneValue(safeDocument),
          summary,
        });
        attachEditor(docId, refreshed);
        dirtyDocs.delete(docId);
      }
      notifyHandle(docId);
      emitCommitAndDelta(
        {
          added: existed ? [] : [docId],
          changed: [docId],
          removed: [],
          revision: rev,
          revoked: [],
          updated: existed ? [docId] : [],
        },
        {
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
        }
      );
      return Promise.resolve(summary);
    },
    list: listSummaries,
    listDocuments: listSummaries,
    open: async (idOrUrl, openOpts) => {
      const docId = normalizeDocIdInput(idOrUrl);
      if (!editors.has(docId)) {
        let initialDoc =
          persistedDocs.get(docId) ?? store.getDocument(docId)?.session.value();
        if (!initialDoc && options?.transport?.fetchDoc) {
          const fetched = await options.transport.fetchDoc(docId);
          if (fetched) {
            initialDoc = sanitizeWorkspaceDocument(fetched);
          }
        }
        const resolvedDoc: DocumentValue = cloneValue(
          initialDoc ?? {
            children: [{ children: [{ text: '' }], type: 'p' }],
          }
        );
        if (!persistedDocs.has(docId)) {
          persistedDocs.set(docId, cloneValue(resolvedDoc));
        }
        if (!store.getDocument(docId)) {
          store.putDocument(
            docId,
            resolvedDoc,
            summaries.get(docId)?.title ?? docId
          );
        }
        const summary =
          summaries.get(docId) ??
          toSummary(docId, summaryOverrides.get(docId), resolvedDoc);
        summaries.set(docId, summary);
        if (options?.createEditor) {
          const ed = options.createEditor({
            docId,
            initialValue: cloneValue(resolvedDoc),
            summary,
          });
          attachEditor(docId, ed);
        }
        dirtyDocs.delete(docId);
      }
      if (openOpts?.signal?.aborted) {
        throw new Error(`Aborted opening document "${docId}"`);
      }
      const handle = getOrCreateHandle(docId);
      notifyHandle(docId);
      return handle;
    },
    openDocument: (docId, initial, title) => {
      const docVal: DocumentValue = Array.isArray(initial)
        ? { children: initial }
        : (initial as DocumentValue);
      const sanitized = sanitizeWorkspaceDocument(docVal);
      const existed = summaries.has(docId) || persistedDocs.has(docId);
      rev += 1;
      seq += 1;
      store.putDocument(docId, sanitized, title);
      persistedDocs.set(docId, cloneValue(sanitized));
      dirtyCheckCache.delete(docId);
      if (title !== undefined) {
        summaryOverrides.set(docId, { title });
      }
      const summary = toSummary(
        docId,
        title ? { title } : undefined,
        sanitized
      );
      summaries.set(docId, summary);
      notifyHandle(docId);
      emitCommitAndDelta(
        {
          added: existed ? [] : [docId],
          changed: [docId],
          removed: [],
          revision: rev,
          revoked: [],
          updated: existed ? [docId] : [],
        },
        {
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
        }
      );
    },
    query: querySummaries,
    readDocument: (idOrUrl) => {
      const docId = normalizeDocIdInput(idOrUrl);
      const saved =
        persistedDocs.get(docId) ?? store.getDocument(docId)?.session.value();
      if (saved) return Promise.resolve(cloneValue(saved));
      if (options?.transport?.fetchDoc) {
        return options.transport
          .fetchDoc(docId)
          .then((fetched) =>
            fetched ? sanitizeWorkspaceDocument(fetched) : null
          );
      }
      return Promise.resolve(null);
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
    subscribeShape: (spec) => {
      shapeSubSeq += 1;
      const subHandle = `shape-${shapeSubSeq}`;
      const listeners = new Set<() => void>();
      let closed = false;

      const computeDocs = (): readonly DocSummary[] => {
        const filtered = querySummaries(spec?.where);
        const limited =
          typeof spec?.limit === 'number' &&
          Number.isInteger(spec.limit) &&
          spec.limit >= 0
            ? filtered.slice(0, spec.limit)
            : filtered;
        return Object.freeze([...limited]);
      };

      let snap: WorkspaceShapeSnapshot = Object.freeze({
        cursor: { handle: subHandle, offset: seq },
        docs: computeDocs(),
        status: 'ready' as const,
      });

      const refresh = () => {
        if (closed) return;
        const nextDocs = computeDocs();
        if (sameValue(snap.docs, nextDocs)) return;
        snap = Object.freeze({
          cursor: { handle: subHandle, offset: seq },
          docs: nextDocs,
          status: 'ready' as const,
        });
        for (const listener of [...listeners]) listener();
      };

      shapeNotifiers.add(refresh);

      const transportUnsub = options?.transport?.subscribeShape?.(spec, () => {
        refresh();
      });
      let releaseTransport: (() => void) | undefined;
      if (transportUnsub) {
        let transportReleased = false;
        const release = () => {
          if (transportReleased) return;
          transportReleased = true;
          shapeTransportUnsubs.delete(release);
          transportUnsub();
        };
        releaseTransport = release;
        shapeTransportUnsubs.add(release);
      }

      return {
        close: () => {
          if (closed) return;
          closed = true;
          shapeNotifiers.delete(refresh);
          releaseTransport?.();
          snap = Object.freeze({
            cursor: snap.cursor,
            docs: snap.docs,
            status: 'closed' as const,
          });
          listeners.clear();
        },
        snapshot: () => snap,
        subscribe: (listener) => {
          if (closed) return () => {};
          listeners.add(listener);
          return () => {
            listeners.delete(listener);
          };
        },
      };
    },
    transport: options?.transport,
  };
}

/** Formats a document ID or parsed target into a canonical `doc://` URL. */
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

/** Parses a `doc://` URL into its validated document ID, root, and block ID. */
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

/** Type guard checking whether a value is a valid `doc://` URL. */
export function isDocUrl(value: unknown): value is DocUrl {
  return typeof value === 'string' && parseDocUrl(value) !== null;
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

const IMPORT_URL_PROP_KEYS = new Set([
  'action',
  'cite',
  'dynsrc',
  'formaction',
  'href',
  'longdesc',
  'lowsrc',
  'ping',
  'poster',
  'sourceurl',
  'src',
  'srcset',
  'url',
  'usemap',
  'xlink:href',
  'xlinkhref',
  'xml:base',
]);

const IMPORT_FORBIDDEN_ATTR_KEYS = new Set([
  '-moz-binding',
  'behavior',
  'dangerouslysetinnerhtml',
  'innerhtml',
  'mozbinding',
  'outerhtml',
  'srcdoc',
]);

const INLINE_EVENT_KEY_RE = /^on[a-z]/i;
const STYLE_CLOSE_TAG_RE = /<\/\s*style\b/iu;
const MAX_IMPORT_DEPTH = 128;
const MAX_IMPORT_NODES = 100_000;

function sanitizeImportUrlValue(raw: string): string | null {
  if (hasAsciiControl(raw)) return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  if (isDocUrl(trimmed)) return trimmed;
  if (isSafeRasterDataImageUrl(trimmed)) return trimmed;
  if (hasDangerousUrlScheme(trimmed)) return null;
  return sanitizeInterchangeUrl(trimmed, 'navigation');
}

function sanitizeImportPingValue(raw: string): string | null {
  if (hasAsciiControl(raw)) return null;
  const parts = raw.trim().split(/\s+/u).filter(Boolean);
  if (parts.length === 0) return null;
  const sanitized: string[] = [];
  for (const part of parts) {
    const safe = sanitizeImportUrlValue(part);
    if (safe === null) return null;
    sanitized.push(safe);
  }
  return sanitized.join(' ');
}

interface SanitizeImportState {
  readonly active: WeakSet<object>;
  readonly memo: WeakMap<object, unknown>;
  visitedNodes: number;
}

interface SanitizeImportResult {
  readonly truncated: boolean;
  readonly value: unknown;
}

function sanitizeImportStyleObject(
  record: Readonly<Record<string, unknown>>
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(record)) {
    if (!isSafeObjectKey(key) || key !== key.trim()) continue;
    if (isForbiddenCssProperty(key)) continue;
    const val = record[key];
    if (typeof val === 'string') {
      if (isSafeInterchangeCssValue(val, key)) out[key] = val;
    } else if (typeof val === 'number' && Number.isFinite(val)) {
      out[key] = val;
    }
  }
  return out;
}

function sanitizeImportValue(
  value: unknown,
  state: SanitizeImportState,
  depth: number
): SanitizeImportResult {
  if (value === null || value === undefined || typeof value !== 'object') {
    return { truncated: false, value };
  }
  if (depth > MAX_IMPORT_DEPTH || state.visitedNodes >= MAX_IMPORT_NODES) {
    return { truncated: true, value: undefined };
  }
  if (state.active.has(value)) return { truncated: true, value: undefined };
  if (state.memo.has(value)) {
    return { truncated: false, value: state.memo.get(value) };
  }

  state.visitedNodes += 1;

  if (value instanceof Date) {
    const copy = new Date(value);
    state.memo.set(value, copy);
    return { truncated: false, value: copy };
  }
  if (value instanceof RegExp) {
    const copy = new RegExp(value.source, value.flags);
    state.memo.set(value, copy);
    return { truncated: false, value: copy };
  }
  if (value instanceof ArrayBuffer) {
    const copy = value.slice(0);
    state.memo.set(value, copy);
    return { truncated: false, value: copy };
  }
  if (ArrayBuffer.isView(value)) {
    const copy = cloneValue(value);
    state.memo.set(value, copy);
    return { truncated: false, value: copy };
  }

  state.active.add(value);
  try {
    let truncated = false;
    if (value instanceof Set) {
      const out = new Set<unknown>();
      for (const item of value) {
        if (typeof item === 'string') {
          if (!hasDangerousUrlScheme(item)) out.add(item);
        } else {
          const child = sanitizeImportValue(item, state, depth + 1);
          if (child.truncated) truncated = true;
          out.add(child.value);
        }
      }
      if (!truncated) state.memo.set(value, out);
      return { truncated, value: out };
    }
    if (value instanceof Map) {
      const out = new Map<unknown, unknown>();
      for (const [k, v] of value) {
        if (typeof k === 'string' && hasDangerousUrlScheme(k)) continue;
        if (typeof v === 'string' && hasDangerousUrlScheme(v)) continue;
        const sk =
          typeof k === 'string'
            ? { truncated: false, value: k }
            : sanitizeImportValue(k, state, depth + 1);
        const sv =
          typeof v === 'string'
            ? { truncated: false, value: v }
            : sanitizeImportValue(v, state, depth + 1);
        if (sk.truncated || sv.truncated) truncated = true;
        out.set(sk.value, sv.value);
      }
      if (!truncated) state.memo.set(value, out);
      return { truncated, value: out };
    }
    if (Array.isArray(value)) {
      const arr: unknown[] = [];
      for (const item of value) {
        if (typeof item === 'string') {
          if (!hasDangerousUrlScheme(item)) arr.push(item);
        } else {
          const child = sanitizeImportValue(item, state, depth + 1);
          if (child.truncated) truncated = true;
          arr.push(child.value);
        }
      }
      if (!truncated) state.memo.set(value, arr);
      return { truncated, value: arr };
    }

    const record = value as Record<string, unknown>;
    const isObjectOrEmbed = record.type === 'object' || record.type === 'embed';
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
      if (lowerKey === 'style') {
        if (typeof rawVal === 'string') {
          const safeCss = sanitizeInterchangeStyleString(rawVal);
          if (safeCss.length > 0) out[key] = safeCss;
        } else if (
          rawVal !== null &&
          typeof rawVal === 'object' &&
          !Array.isArray(rawVal)
        ) {
          out[key] = sanitizeImportStyleObject(
            rawVal as Readonly<Record<string, unknown>>
          );
        }
        continue;
      }
      if (typeof rawVal === 'string') {
        if (lowerKey === 'srcset') {
          const safe = sanitizeInterchangeSrcset(rawVal, 'image');
          if (safe !== null) out[key] = safe;
          continue;
        }
        if (lowerKey === 'ping') {
          const safe = sanitizeImportPingValue(rawVal);
          if (safe !== null) out[key] = safe;
          continue;
        }
        if (
          IMPORT_URL_PROP_KEYS.has(lowerKey) ||
          (lowerKey === 'data' && isObjectOrEmbed)
        ) {
          const safe = sanitizeImportUrlValue(rawVal);
          if (safe !== null) out[key] = safe;
          continue;
        }
        if (
          lowerKey !== 'text' &&
          (hasDangerousUrlScheme(rawVal) ||
            isResourceBearingCss(rawVal) ||
            STYLE_CLOSE_TAG_RE.test(rawVal))
        ) {
          continue;
        }
        out[key] = rawVal;
        continue;
      }
      const child = sanitizeImportValue(rawVal, state, depth + 1);
      if (child.truncated) truncated = true;
      out[key] = child.value;
    }
    if (!truncated) state.memo.set(value, out);
    return { truncated, value: out };
  } finally {
    state.active.delete(value);
  }
}

function sanitizeWorkspaceDocument(doc: DocumentValue): DocumentValue {
  const state: SanitizeImportState = {
    active: new WeakSet(),
    memo: new WeakMap(),
    visitedNodes: 0,
  };
  return sanitizeImportValue(doc, state, 0).value as DocumentValue;
}
