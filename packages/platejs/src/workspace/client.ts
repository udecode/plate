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

export const DEFAULT_WORKSPACE_LEFT_PANEL_SIZE = 260;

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
        ? sanitizeImportDocument(createOpts.initialValue)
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
      }
      return existed;
    },
    deltaSeq: () => seq,
    destroy: () => {
      for (const unsub of editorUnsubs.values()) unsub();
      editorUnsubs.clear();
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
      const safeDocument = sanitizeImportDocument(document);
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
            initialDoc = sanitizeImportDocument(fetched);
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
      const sanitized = sanitizeImportDocument(docVal);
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
            fetched ? sanitizeImportDocument(fetched) : null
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

      return {
        close: () => {
          if (closed) return;
          closed = true;
          shapeNotifiers.delete(refresh);
          transportUnsub?.();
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

export type SyncedRootSnapshot = {
  readonly content: readonly Descendant[];
  readonly id: string;
  readonly lastWriteId?: string | null;
  readonly revision: number;
};

export type SyncedRootCacheEntry = {
  readonly dirty: boolean;
  readonly liveVersion: number;
  readonly serverRevision: number;
  readonly snapshot: SyncedRootSnapshot;
  readonly sourceDocId?: string;
};

export type SyncedRootReconciliation = {
  readonly content: readonly Descendant[];
  readonly snapshot: SyncedRootSnapshot;
};

/** Bounded global-LRU single-tab cache for live and server-backed synced roots. */
export class SyncedRootCache {
  private readonly max: number;
  private readonly map = new Map<
    string,
    { entry: SyncedRootCacheEntry; scope: string }
  >();
  private live = 0;

  constructor(options?: { readonly maxEntries?: number }) {
    this.max = Math.max(1, options?.maxEntries ?? 200);
  }

  private k(scope: string, id: string): string {
    return `${JSON.stringify(scope)}:${id}`;
  }

  private put(
    scope: string,
    id: string,
    entry: SyncedRootCacheEntry
  ): SyncedRootCacheEntry {
    const key = this.k(scope, id);
    this.map.delete(key);
    this.map.set(key, { entry, scope });
    while (this.map.size > this.max) {
      const drop =
        [...this.map].find(([, v]) => !v.entry.dirty)?.[0] ??
        this.map.keys().next().value;
      if (!drop) break;
      this.map.delete(drop);
    }
    return cloneValue(entry);
  }

  get(
    scope: string | null | undefined,
    id: string
  ): SyncedRootSnapshot | undefined {
    return this.getEntry(scope, id)?.snapshot;
  }

  getEntry(
    scope: string | null | undefined,
    id: string
  ): SyncedRootCacheEntry | undefined {
    if (!scope) return undefined;
    const key = this.k(scope, id);
    const item = this.map.get(key);
    if (!item) return undefined;
    this.map.delete(key);
    this.map.set(key, item);
    return cloneValue(item.entry);
  }

  set(scope: string | null | undefined, s: SyncedRootSnapshot): void {
    if (!scope) return;
    this.markSaved(scope, s);
  }

  merge(
    scope: string | null | undefined,
    inc: SyncedRootSnapshot
  ): SyncedRootSnapshot {
    if (!scope) {
      return cloneValue({ ...inc, lastWriteId: inc.lastWriteId ?? null });
    }
    const prev = this.map.get(this.k(scope, inc.id))?.entry;
    const stale =
      prev &&
      (prev.dirty
        ? inc.revision <= prev.serverRevision
        : inc.revision < prev.serverRevision);
    if (stale) return cloneValue(prev.snapshot);
    const saved = this.markSaved(scope, inc);
    return saved ? saved.snapshot : cloneValue(inc);
  }

  upsertLive(
    scope: string | null | undefined,
    id: string,
    content: readonly Descendant[],
    sourceDocId?: string
  ): SyncedRootSnapshot | undefined {
    if (!scope) return undefined;
    const prev = this.map.get(this.k(scope, id))?.entry;
    const rev = prev?.serverRevision ?? 0;
    this.live += 1;
    const snapshot: SyncedRootSnapshot = {
      content: cloneValue(content),
      id,
      lastWriteId: prev?.snapshot.lastWriteId ?? null,
      revision: Math.max(prev?.snapshot.revision ?? 0, rev) + 1,
    };
    return this.put(scope, id, {
      dirty: true,
      liveVersion: this.live,
      serverRevision: rev,
      snapshot,
      ...(sourceDocId ? { sourceDocId } : {}),
    }).snapshot;
  }

  markSaved(
    scope: string | null | undefined,
    saved: SyncedRootSnapshot,
    expectedLive?: number
  ): SyncedRootCacheEntry | undefined {
    if (!scope) return undefined;
    const prev = this.map.get(this.k(scope, saved.id))?.entry;
    if (
      prev?.dirty &&
      expectedLive !== undefined &&
      prev.liveVersion !== expectedLive
    ) {
      const serverRevision = Math.max(prev.serverRevision, saved.revision);
      const lastWriteId =
        saved.lastWriteId ?? prev.snapshot.lastWriteId ?? null;
      const snapshot: SyncedRootSnapshot = {
        ...prev.snapshot,
        lastWriteId,
        revision: Math.max(prev.snapshot.revision, serverRevision + 1),
      };
      return this.put(scope, saved.id, { ...prev, serverRevision, snapshot });
    }
    const snapshot: SyncedRootSnapshot = cloneValue({
      ...saved,
      lastWriteId: saved.lastWriteId ?? null,
    });
    return this.put(scope, saved.id, {
      dirty: false,
      liveVersion: prev?.liveVersion ?? this.live,
      serverRevision: snapshot.revision,
      snapshot,
    });
  }

  delete(scope: string | null | undefined, id: string): boolean {
    return scope ? this.map.delete(this.k(scope, id)) : false;
  }

  clearScope(scope: string | null | undefined): void {
    if (!scope) return;
    for (const [k, v] of this.map) {
      if (v.scope === scope) this.map.delete(k);
    }
  }

  clear(): void {
    this.map.clear();
  }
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

export interface WorkspaceSyncStatusLike {
  readonly access?: string;
  readonly connection: string;
  readonly stoppedReason?: string;
  readonly unsent: number;
}

export interface WorkspaceSyncApiLike {
  readonly flush?: () => Promise<void>;
  readonly getStatus?: () => string;
  readonly status?: () => WorkspaceSyncStatusLike;
  readonly subscribeStatus?: (listener: () => void) => () => void;
  readonly whenSynced?: () => Promise<void>;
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

export type LocalWorkspaceStorageKey = readonly string[];

export type LocalWorkspaceStorageAdapter = Readonly<{
  load: (key: LocalWorkspaceStorageKey) => Promise<Uint8Array | null>;
  remove: (key: LocalWorkspaceStorageKey) => Promise<void>;
  save: (key: LocalWorkspaceStorageKey, data: Uint8Array) => Promise<void>;
}>;

export type LocalWriteQueueOptions = Readonly<{
  lockName?: string;
}>;

export type LocalWriteQueue = Readonly<{
  enqueue: <T>(fn: () => Promise<T>) => Promise<T>;
  reset: () => void;
  withLock: <T>(fn: () => Promise<T>) => Promise<T>;
}>;

export type KeyedWriteQueue = Readonly<{
  clear: () => void;
  enqueue: <T>(key: string, task: () => Promise<T>) => Promise<T>;
  hasPending: (key: string) => boolean;
}>;

export type LocalWorkspaceStoreOptions<
  TState = Record<string, unknown>,
  TAdapter extends LocalWorkspaceStorageAdapter = LocalWorkspaceStorageAdapter,
> = Readonly<{
  adapter?: TAdapter;
  createAdapter?: () => TAdapter;
  createDefaultAdapter?: () => TAdapter;
  createInitialState?: () => TState;
  initialState?: TState | (() => TState);
  isState?: (value: unknown) => value is TState;
  key?: LocalWorkspaceStorageKey | string;
  lockName?: string;
  merge?: (
    stored: TState | null,
    unpersisted: TState,
    base: TState | null
  ) => TState;
  mergeUnpersisted?: (
    stored: TState | null,
    unpersisted: TState,
    base: TState | null
  ) => TState;
  storageKey?: LocalWorkspaceStorageKey | string;
  validate?: (value: unknown) => boolean;
}>;

export type LocalWorkspaceStore<
  TState = Record<string, unknown>,
  TAdapter extends LocalWorkspaceStorageAdapter = LocalWorkspaceStorageAdapter,
> = Readonly<{
  clear: () => Promise<void>;
  getAdapter: () => TAdapter;
  load: () => Promise<TState>;
  mutate: <TResult>(
    mutator: (state: TState) => Promise<TResult> | TResult
  ) => Promise<TResult>;
  peek: () => Promise<TState | null>;
  prune: (mutator: (state: TState) => number) => Promise<number>;
  reset: () => Promise<TState>;
  setAdapter: (adapter: TAdapter | null) => void;
}>;

const localTextEncoder = new TextEncoder();
const localTextDecoder = new TextDecoder();

function createMemoryLocalWorkspaceAdapter(): LocalWorkspaceStorageAdapter {
  const entries = new Map<string, Uint8Array>();
  const encodeKey = (key: LocalWorkspaceStorageKey): string =>
    JSON.stringify(key);
  return {
    load: (key) => {
      const found = entries.get(encodeKey(key));
      return Promise.resolve(found ? new Uint8Array(found) : null);
    },
    remove: (key) => {
      entries.delete(encodeKey(key));
      return Promise.resolve();
    },
    save: (key, data) => {
      entries.set(encodeKey(key), new Uint8Array(data));
      return Promise.resolve();
    },
  };
}

export function createLocalWriteQueue(
  _options?: LocalWriteQueueOptions
): LocalWriteQueue {
  let chain: Promise<unknown> = Promise.resolve();

  const withLock = <T>(fn: () => Promise<T>): Promise<T> => fn();

  const enqueue = <T>(fn: () => Promise<T>): Promise<T> => {
    const next = chain.then(() => withLock(fn));
    chain = next.then(
      () => undefined,
      () => undefined
    );
    return next;
  };

  const reset = (): void => {
    chain = Promise.resolve();
  };

  return { enqueue, reset, withLock };
}

export function createKeyedWriteQueue(): KeyedWriteQueue {
  const queues = new Map<string, LocalWriteQueue>();
  const pendingCounts = new Map<string, number>();

  const enqueue = <T>(key: string, task: () => Promise<T>): Promise<T> => {
    let queue = queues.get(key);
    if (!queue) {
      queue = createLocalWriteQueue();
      queues.set(key, queue);
    }
    pendingCounts.set(key, (pendingCounts.get(key) ?? 0) + 1);

    const run = queue.enqueue(task);
    run
      .then(
        () => {},
        () => {}
      )
      .finally(() => {
        const remaining = (pendingCounts.get(key) ?? 1) - 1;
        if (remaining <= 0) {
          pendingCounts.delete(key);
          queues.delete(key);
        } else {
          pendingCounts.set(key, remaining);
        }
      });

    return run;
  };

  return {
    clear: () => {
      queues.clear();
      pendingCounts.clear();
    },
    enqueue,
    hasPending: (key) => (pendingCounts.get(key) ?? 0) > 0,
  };
}

function normalizeLocalStorageKey(
  raw: LocalWorkspaceStorageKey | string | undefined
): LocalWorkspaceStorageKey {
  if (Array.isArray(raw) && raw.length > 0) return raw;
  if (typeof raw === 'string' && raw.length > 0) return [raw];
  return ['local-workspace-store'];
}

export function createLocalWorkspaceStore<
  TState = Record<string, unknown>,
  TAdapter extends LocalWorkspaceStorageAdapter = LocalWorkspaceStorageAdapter,
>(
  options: LocalWorkspaceStoreOptions<TState, TAdapter> = {}
): LocalWorkspaceStore<TState, TAdapter> {
  const storageKey = normalizeLocalStorageKey(
    options.key ?? options.storageKey
  );
  const createDefaultAdapter =
    options.createDefaultAdapter ??
    options.createAdapter ??
    (options.adapter
      ? () => options.adapter as TAdapter
      : () => createMemoryLocalWorkspaceAdapter() as TAdapter);
  const createInitialState = (): TState => {
    if (options.createInitialState) {
      return cloneValue(options.createInitialState());
    }
    if (typeof options.initialState === 'function') {
      return cloneValue((options.initialState as () => TState)());
    }
    if (options.initialState !== undefined) {
      return cloneValue(options.initialState);
    }
    return {} as TState;
  };
  const isState = (value: unknown): value is TState => {
    if (options.isState) return options.isState(value);
    if (options.validate) return options.validate(value);
    return value !== null && typeof value === 'object';
  };
  const mergeUnpersisted = options.mergeUnpersisted ?? options.merge;
  const queue = createLocalWriteQueue(
    options.lockName ? { lockName: options.lockName } : undefined
  );

  let activeAdapter: TAdapter | null = options.adapter ?? null;
  let cachedState: TState | null = null;
  let hasUnpersistedCache = false;
  let lastPersistedBase: TState | null = null;
  let epoch = 0;

  const getAdapter = (): TAdapter => {
    activeAdapter ??= createDefaultAdapter();
    return activeAdapter;
  };

  const setAdapter = (adapter: TAdapter | null): void => {
    epoch += 1;
    activeAdapter = adapter;
    cachedState = null;
    hasUnpersistedCache = false;
    lastPersistedBase = null;
    queue.reset();
  };

  const readStoredState = async (adapter: TAdapter): Promise<TState | null> => {
    try {
      const raw = await adapter.load(storageKey);
      if (!raw) return null;
      const parsed: unknown = JSON.parse(localTextDecoder.decode(raw));
      return isState(parsed) ? parsed : null;
    } catch {
      return null;
    }
  };

  const persistState = async (
    adapter: TAdapter,
    state: TState
  ): Promise<boolean> => {
    try {
      await adapter.save(
        storageKey,
        localTextEncoder.encode(JSON.stringify(state))
      );
      return true;
    } catch {
      return false;
    }
  };

  const reconcile = (
    stored: TState | null,
    unpersisted: TState,
    base: TState | null
  ): TState =>
    mergeUnpersisted
      ? mergeUnpersisted(stored, unpersisted, base)
      : cloneValue(unpersisted);

  const resetCache = (): void => {
    cachedState = null;
    hasUnpersistedCache = false;
    lastPersistedBase = null;
  };

  const peek = (): Promise<TState | null> =>
    queue.withLock(async () => {
      const stored = await readStoredState(getAdapter());
      if (hasUnpersistedCache && cachedState !== null) {
        return reconcile(stored, cachedState, lastPersistedBase);
      }
      return stored !== null ? cloneValue(stored) : null;
    });

  const prune = (mutator: (state: TState) => number): Promise<number> =>
    queue.enqueue(async () => {
      const runEpoch = epoch;
      const adapter = getAdapter();
      const stored = await readStoredState(adapter);
      const fresh =
        hasUnpersistedCache && cachedState !== null
          ? reconcile(stored, cachedState, lastPersistedBase)
          : stored;
      if (fresh === null) {
        if (epoch === runEpoch) resetCache();
        return 0;
      }

      const remaining = mutator(fresh);
      if (remaining <= 0) {
        try {
          await adapter.remove(storageKey);
        } catch {
          // Ignore storage removal errors in restricted environments.
        }
        if (epoch === runEpoch) resetCache();
        return 0;
      }

      if (epoch === runEpoch) cachedState = fresh;
      const saved = await persistState(adapter, fresh);
      if (epoch === runEpoch) {
        hasUnpersistedCache = !saved;
        if (saved) lastPersistedBase = cloneValue(fresh);
      }
      return remaining;
    });

  const clear = (): Promise<void> =>
    queue.enqueue(async () => {
      const runEpoch = epoch;
      try {
        await getAdapter().remove(storageKey);
      } catch {
        // Ignore storage removal errors in restricted environments.
      }
      if (epoch === runEpoch) resetCache();
    });

  const load = async (): Promise<TState> => {
    if (cachedState !== null) {
      return cloneValue(cachedState);
    }

    const runEpoch = epoch;
    const adapter = getAdapter();
    const stored = await readStoredState(adapter);
    if (stored !== null) {
      if (epoch === runEpoch) {
        cachedState = stored;
        lastPersistedBase = cloneValue(stored);
      }
      return cloneValue(stored);
    }

    return queue.enqueue(async () => {
      const queuedEpoch = epoch;
      if (hasUnpersistedCache && cachedState !== null) {
        return cloneValue(cachedState);
      }
      const latestAdapter = getAdapter();
      const latest = await readStoredState(latestAdapter);
      if (latest !== null) {
        if (epoch === queuedEpoch) {
          cachedState = latest;
          lastPersistedBase = cloneValue(latest);
        }
        return cloneValue(latest);
      }

      const seeded = createInitialState();
      if (epoch === queuedEpoch) cachedState = seeded;
      const saved = await persistState(latestAdapter, seeded);
      if (epoch === queuedEpoch) {
        hasUnpersistedCache = !saved;
        if (saved) lastPersistedBase = cloneValue(seeded);
      }
      return cloneValue(seeded);
    });
  };

  const mutate = <TResult>(
    mutator: (state: TState) => Promise<TResult> | TResult
  ): Promise<TResult> =>
    queue.enqueue(async () => {
      const runEpoch = epoch;
      const adapter = getAdapter();
      const stored = await readStoredState(adapter);
      if (epoch === runEpoch && !hasUnpersistedCache && stored !== null) {
        lastPersistedBase = cloneValue(stored);
      }
      const fresh =
        hasUnpersistedCache && cachedState !== null
          ? reconcile(stored, cachedState, lastPersistedBase)
          : (stored ?? createInitialState());
      const result = await mutator(fresh);
      if (epoch === runEpoch) cachedState = fresh;
      const saved = await persistState(adapter, fresh);
      if (epoch === runEpoch) {
        hasUnpersistedCache = !saved;
        if (saved) lastPersistedBase = cloneValue(fresh);
      }
      return result;
    });

  const reset = (): Promise<TState> =>
    queue.enqueue(async () => {
      const runEpoch = epoch;
      const adapter = getAdapter();
      try {
        await adapter.remove(storageKey);
      } catch {
        // Ignore storage removal errors in restricted environments.
      }
      const seeded = createInitialState();
      if (epoch === runEpoch) cachedState = seeded;
      const saved = await persistState(adapter, seeded);
      if (epoch === runEpoch) {
        hasUnpersistedCache = !saved;
        lastPersistedBase = saved ? cloneValue(seeded) : null;
      }
      return cloneValue(seeded);
    });

  return {
    clear,
    getAdapter,
    load,
    mutate,
    peek,
    prune,
    reset,
    setAdapter,
  };
}

export function createWorkspaceDocumentStore(): WorkspaceStore {
  return new WorkspaceStore();
}

export type DocumentHistoryEffectHandler = Readonly<{
  key: string;
  register: (
    editor: Editor,
    isReadOnly: () => boolean,
    getLatest?: () => DocumentHistoryEffectHandler | undefined
  ) => () => void;
  replayStep: (
    step: unknown
  ) => Promise<DocumentReplayResult | string> | DocumentReplayResult | string;
}>;

export function createDocumentHistoryEffectHandler<TStep>(
  effectOrReplay:
    | Readonly<{ key: string }>
    | ((payload: TStep) => void | Promise<unknown>),
  replay?: (
    step: TStep
  ) => Promise<DocumentReplayResult | string> | DocumentReplayResult | string
): DocumentHistoryEffectHandler | ((payload: TStep) => void) {
  if (typeof effectOrReplay === 'function') {
    return (payload: TStep) => {
      void effectOrReplay(payload);
    };
  }
  const replayFn = replay ?? (() => ({ ok: true }));
  return {
    key: effectOrReplay.key,
    register: (editor, isReadOnly, getLatest) => {
      const ed = editor as Editor & {
        readonly read?: { readonly readOnly?: () => boolean };
      };
      if (isReadOnly() || ed?.state.readOnly) return () => {};
      void getLatest;
      return () => {};
    },
    replayStep: (step) => replayFn(step as TStep),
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
  pageOrPages:
    | WorkspaceBreadcrumbPageLike
    | readonly WorkspaceBreadcrumbPageLike[]
    | undefined,
  currentIdOrAncestors?: string | readonly WorkspaceBreadcrumbPageLike[]
): readonly WorkspaceBreadcrumbPageLike[] {
  if (Array.isArray(pageOrPages) && typeof currentIdOrAncestors === 'string') {
    const byId = new Map(pageOrPages.map((p) => [p.id, p]));
    const chain: WorkspaceBreadcrumbPageLike[] = [];
    const seen = new Set<string>();
    let cur = byId.get(currentIdOrAncestors);
    while (cur && !seen.has(cur.id)) {
      seen.add(cur.id);
      chain.unshift(cur);
      cur = cur.parentId ? byId.get(cur.parentId) : undefined;
    }
    return chain;
  }
  const ancestors = Array.isArray(currentIdOrAncestors)
    ? currentIdOrAncestors
    : [];
  const page =
    pageOrPages && !Array.isArray(pageOrPages)
      ? (pageOrPages as WorkspaceBreadcrumbPageLike)
      : undefined;
  return page ? [...ancestors, page] : [...ancestors];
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

export type WorkspaceDocumentAccessInput = Readonly<{
  access?: Readonly<{
    canComment?: boolean;
    canUseAI?: boolean;
    role?: string;
    syncAccess?: string;
  }> | null;
  documentId?: string;
  documentUserId?: string | null;
  hasWindow?: boolean;
  isArchived?: boolean;
  isDatabase?: boolean;
  isLocked?: boolean;
  settling?: boolean;
  userId?: string | null;
}>;

/** Computed read, edit, comment, suggest, AI, and sync capabilities for a workspace document. */
export type ResolvedWorkspaceDocumentAccess = Readonly<{
  baseReadOnly: boolean;
  canComment: boolean;
  canEdit: boolean;
  canSuggest: boolean;
  canUseAI: boolean;
  guestSaveEnabled: boolean;
  isDatabase: boolean;
  isGuestMode: boolean;
  isOwner: boolean;
  syncEnabled: boolean;
}>;

const FAIL_CLOSED_WORKSPACE_ACCESS: ResolvedWorkspaceDocumentAccess =
  Object.freeze({
    baseReadOnly: true,
    canComment: false,
    canEdit: false,
    canSuggest: false,
    canUseAI: false,
    guestSaveEnabled: false,
    isDatabase: false,
    isGuestMode: false,
    isOwner: false,
    syncEnabled: false,
  });

export function resolveWorkspaceDocumentAccess(
  roleOrInput: string | WorkspaceDocumentAccessInput
): ResolvedWorkspaceDocumentAccess {
  if (typeof roleOrInput === 'string') {
    const normalized = roleOrInput.trim().toLowerCase();
    const isOwner = normalized === 'owner' || normalized === 'admin';
    const canEdit = isOwner || normalized === 'edit' || normalized === 'editor';
    const canSuggest = canEdit || normalized === 'suggest';
    const canComment =
      canSuggest || normalized === 'comment' || normalized === 'commenter';
    return {
      baseReadOnly: !canEdit && !canSuggest,
      canComment,
      canEdit,
      canSuggest,
      canUseAI: canEdit,
      guestSaveEnabled: false,
      isDatabase: false,
      isGuestMode: false,
      isOwner,
      syncEnabled: false,
    };
  }

  if (
    roleOrInput === null ||
    roleOrInput === undefined ||
    typeof roleOrInput !== 'object' ||
    Array.isArray(roleOrInput)
  ) {
    return FAIL_CLOSED_WORKSPACE_ACCESS;
  }

  const {
    access,
    documentId,
    documentUserId,
    hasWindow = true,
    isArchived = false,
    isDatabase = false,
    isLocked = false,
    settling = false,
    userId = null,
  } = roleOrInput;
  const isGuestMode = !userId;
  const rawRole = typeof access?.role === 'string' ? access.role.trim() : '';
  const hasExplicitRole = rawRole.length > 0;
  const normalizedRole = hasExplicitRole ? rawRole.toLowerCase() : 'none';
  const isGuestOwner = isGuestMode && !documentUserId && !hasExplicitRole;
  const isImplicitOwner =
    !hasExplicitRole &&
    Boolean(
      isGuestOwner || (userId && documentUserId && userId === documentUserId)
    );
  const isOwner = Boolean(
    isImplicitOwner || normalizedRole === 'owner' || normalizedRole === 'admin'
  );
  const roleAllowsEdit =
    isOwner || normalizedRole === 'edit' || normalizedRole === 'editor';
  const roleAllowsSuggest = roleAllowsEdit || normalizedRole === 'suggest';
  const roleAllowsCommentByRole =
    roleAllowsSuggest ||
    normalizedRole === 'comment' ||
    normalizedRole === 'commenter';
  const roleAllowsRead =
    roleAllowsCommentByRole ||
    normalizedRole === 'read' ||
    normalizedRole === 'reader' ||
    normalizedRole === 'view' ||
    normalizedRole === 'viewer';
  const roleAllowsComment =
    roleAllowsRead &&
    (typeof access?.canComment === 'boolean'
      ? access.canComment
      : roleAllowsCommentByRole);
  const normalizedSyncAccess =
    typeof access?.syncAccess === 'string'
      ? access.syncAccess.trim().toLowerCase()
      : '';
  const hasSyncAccess = normalizedSyncAccess.length > 0;
  const syncAllowedValue =
    normalizedSyncAccess === 'edit' ||
    normalizedSyncAccess === 'admin' ||
    normalizedSyncAccess === 'suggest' ||
    normalizedSyncAccess === 'read';
  const syncDenied = hasSyncAccess && !syncAllowedValue;
  const syncSuggestOnly = normalizedSyncAccess === 'suggest';
  const syncReadOnly = normalizedSyncAccess === 'read' || syncDenied;
  const editable = !isArchived && !isLocked && !settling && !syncReadOnly;
  const canEdit = editable && !syncSuggestOnly && roleAllowsEdit;
  const canSuggest = editable && roleAllowsSuggest;
  const canComment = Boolean(
    !isArchived &&
    !isLocked &&
    !isDatabase &&
    !settling &&
    !syncDenied &&
    roleAllowsComment
  );
  const explicitCanUseAI =
    typeof access?.canUseAI === 'boolean' ? access.canUseAI : undefined;
  const canUseAI = Boolean(
    userId &&
    !isDatabase &&
    !isArchived &&
    !isLocked &&
    canEdit &&
    (explicitCanUseAI ?? true)
  );
  const baseReadOnly = !canEdit && !canSuggest;
  const syncEnabled = Boolean(
    documentId &&
    userId &&
    !isGuestMode &&
    !isDatabase &&
    !isArchived &&
    hasWindow &&
    roleAllowsRead &&
    !syncDenied
  );
  const guestSaveEnabled = Boolean(
    documentId && isGuestMode && !isDatabase && canEdit
  );

  return {
    baseReadOnly,
    canComment,
    canEdit,
    canSuggest,
    canUseAI,
    guestSaveEnabled,
    isDatabase,
    isGuestMode,
    isOwner,
    syncEnabled,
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

export function sanitizeImportDocument(doc: DocumentValue): DocumentValue {
  const state: SanitizeImportState = {
    active: new WeakSet(),
    memo: new WeakMap(),
    visitedNodes: 0,
  };
  return sanitizeImportValue(doc, state, 0).value as DocumentValue;
}

export function shouldCloseWorkspaceRightPanelOnDocumentChange(
  mode: string | null
): boolean {
  return mode === 'versions' || mode === 'history';
}
