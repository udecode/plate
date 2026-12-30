import type { DocumentJSON, Editor } from '../core';
import {
  createShapeSubscription,
  createWorkspaceGraph,
  listWorkspaceSummaries,
  matchesShapeFilter,
} from './client-graph';
import {
  type DirtyCheckEntry,
  type ReadyWaiter,
  type WorkspaceRuntime,
  bindWorkspaceEditor,
  buildDocSummary,
  createDocHandle,
  extractPlainTextFromEditor,
  flushWorkspaceDocs,
  isPlateEditor,
  readEditorDocumentValue,
} from './client-handle';
import { createWorkspaceIndexManager } from './client-index';
import type {
  CreateWorkspaceOptions,
  DocHandle,
  DocSummaryInput,
  Workspace,
  WorkspaceCommit,
  WorkspaceDelta,
} from './client-types';
import { parseDocUrl } from './documents';
import { sanitizeWorkspaceDocument } from './sanitize-import';
import { WorkspaceStore } from './store';
import type { DocId, DocSummary, ShapeFilter } from './types';
import {
  cloneValue,
  validateSharedStateRecords,
  type WorkspaceLensLike,
} from './value-utils.internal';

export * from './client-types';
export * from './documents';

const LAZY_SUMMARY_KEYS = [
  'aliases',
  'links',
  'properties',
  'tags',
  'title',
  'updatedAt',
] as const;
const OPTIONAL_SUMMARY_KEYS = ['collection', 'sensitivity', 'version'] as const;

function normalizeDocIdInput(idOrUrl: DocId | string): DocId {
  const parsed = parseDocUrl(String(idOrUrl));
  return (parsed ? parsed.id : String(idOrUrl)) as DocId;
}

function createEmptyWorkspaceDoc(): DocumentJSON {
  return { children: [{ children: [{ text: '' }], type: 'paragraph' }] };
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
  let destroyed = false;
  const editors = new Map<DocId, TEditor>();
  const editorUnsubs = new Map<DocId, () => void>();
  const dirtyDocs = new Set<DocId>();
  const summarySyncedRev = new Map<DocId, number>();
  const lazySummaryCache = new Map<
    DocId,
    Readonly<{ readonly rev: number; readonly view: DocSummary }>
  >();
  const dirtyCheckCache = new Map<DocId, DirtyCheckEntry>();
  const persistedDocs = new Map<DocId, DocumentJSON>();
  const summaries = new Map<DocId, DocSummary>();
  const summaryOverrides = new Map<DocId, DocSummaryInput>();
  const handles = new Map<DocId, DocHandle<TEditor>>();
  const handleLenses = new Map<DocId, WorkspaceLensLike[]>();
  const handleListeners = new Map<DocId, Set<() => void>>();
  const openingDocs = new Set<DocId>();
  const openingTokens = new Map<DocId, Set<symbol>>();
  const docGenerations = new Map<DocId, number>();
  const invalidatedAtGen = new Map<
    DocId,
    Readonly<{ readonly gen: number; readonly reason: 'closed' | 'deleted' }>
  >();
  const readyWaiters = new Map<DocId, Set<ReadyWaiter<TEditor>>>();
  const commitListeners = new Set<(commit: WorkspaceCommit) => void>();
  const deltaListeners = new Set<(delta: WorkspaceDelta) => void>();
  const shapeNotifiers = new Set<() => void>();
  const shapeTransportUnsubs = new Set<() => void>();

  const bumpDocGeneration = (
    docId: DocId,
    reason?: 'closed' | 'deleted'
  ): number => {
    const next = (docGenerations.get(docId) ?? 0) + 1;
    docGenerations.set(docId, next);
    if (reason) invalidatedAtGen.set(docId, { gen: next, reason });
    return next;
  };

  const clearDocTracking = (docId: DocId) => {
    openingDocs.delete(docId);
    openingTokens.delete(docId);
    handleLenses.delete(docId);
  };

  const clearDocDirtyState = (docId: DocId) => {
    dirtyDocs.delete(docId);
    summarySyncedRev.delete(docId);
    lazySummaryCache.delete(docId);
    dirtyCheckCache.delete(docId);
  };

  const addListener = <T>(set: Set<T>, listener: T): (() => void) => {
    set.add(listener);
    return () => {
      set.delete(listener);
    };
  };

  const toSummary = (
    docId: DocId,
    input?: DocSummaryInput,
    doc?: DocumentJSON
  ): DocSummary => buildDocSummary(docId, rev, options?.projection, input, doc);

  const hasExistingDoc = (docId: DocId): boolean =>
    summaries.has(docId) ||
    persistedDocs.has(docId) ||
    editors.has(docId) ||
    store.getDocument(docId) !== undefined;

  const allocateDocId = (): DocId => {
    if (options?.createId) {
      let candidate = options.createId();
      for (let i = 0; hasExistingDoc(candidate) && i < 10_000; i += 1) {
        const next = options.createId();
        if (next === candidate) break;
        candidate = next;
      }
      if (!hasExistingDoc(candidate)) return candidate;
    }
    let candidate: DocId;
    do {
      docSeq += 1;
      candidate = `doc-${docSeq}` as DocId;
    } while (hasExistingDoc(candidate));
    return candidate;
  };

  const notifyHandle = (docId: DocId) => {
    const set = handleListeners.get(docId);
    if (set) for (const l of [...set]) l();
  };

  const settleReadyWaiters = (
    docId: DocId,
    settle: (waiter: ReadyWaiter<TEditor>) => void
  ) => {
    const waiters = readyWaiters.get(docId);
    if (!waiters?.size) return;
    readyWaiters.delete(docId);
    for (const waiter of [...waiters]) {
      waiter.cleanup();
      settle(waiter);
    }
  };

  const syncDirtySummary = (id: DocId): DocSummary | undefined => {
    if (!dirtyDocs.has(id) || summarySyncedRev.get(id) === rev) {
      return summaries.get(id);
    }
    const ed = editors.get(id);
    const doc = ed ? readEditorDocumentValue(ed) : null;
    if (!doc) return summaries.get(id);
    const next = toSummary(id, summaryOverrides.get(id), doc);
    summaries.set(id, next);
    summarySyncedRev.set(id, rev);
    return next;
  };

  const syncDirtySummaries = () => {
    for (const id of dirtyDocs) syncDirtySummary(id);
  };

  const getSummaryView = (id: DocId): DocSummary | null => {
    const base = summaries.get(id);
    if (!base) return null;
    if (!dirtyDocs.has(id) || summarySyncedRev.get(id) === rev) return base;
    const cached = lazySummaryCache.get(id);
    if (cached?.rev === rev) return cached.view;

    const snapshotRev = rev;
    let materialized: DocSummary | undefined;
    const materialize = (): DocSummary =>
      (materialized ??=
        (snapshotRev === rev ? syncDirtySummary(id) : undefined) ??
        summaries.get(id) ??
        base);

    let hasBodyText = false;
    let cachedBodyText: string | undefined;
    const readBodyText = (): string | undefined => {
      if (hasBodyText) return cachedBodyText;
      hasBodyText = true;
      const overrideBody = summaryOverrides.get(id)?.bodyText;
      if (overrideBody) return (cachedBodyText = overrideBody);
      if (snapshotRev === rev && !options?.projection) {
        const ed = editors.get(id);
        if (isPlateEditor(ed)) {
          const text = extractPlainTextFromEditor(ed);
          return (cachedBodyText = text.length > 0 ? text : undefined);
        }
      }
      return (cachedBodyText = materialize().bodyText);
    };

    const descriptors: PropertyDescriptorMap = {
      bodyText: { enumerable: true, get: readBodyText },
      docId: { enumerable: true, value: base.docId ?? id },
      id: { enumerable: true, value: base.id },
      summaryRevision: { enumerable: true, value: snapshotRev },
    };
    for (const key of LAZY_SUMMARY_KEYS) {
      descriptors[key] = { enumerable: true, get: () => materialize()[key] };
    }
    for (const key of OPTIONAL_SUMMARY_KEYS) {
      if (
        base[key] !== undefined ||
        (key === 'collection' && options?.projection)
      ) {
        descriptors[key] = { enumerable: true, get: () => materialize()[key] };
      }
    }
    const view = Object.defineProperties({} as DocSummary, descriptors);
    lazySummaryCache.set(id, { rev: snapshotRev, view });
    return view;
  };

  const graph = createWorkspaceGraph(summaries, syncDirtySummaries);
  const listSummaries = () =>
    listWorkspaceSummaries(summaries, store, getSummaryView);
  const indexManager = createWorkspaceIndexManager({
    getSummary: getSummaryView,
    graph,
    listSummaries,
  });

  const emitCommitAndDelta = (
    commit: WorkspaceCommit,
    delta: WorkspaceDelta
  ) => {
    for (const l of [...commitListeners]) l(commit);
    for (const l of [...deltaListeners]) l(delta);
    for (const notify of [...shapeNotifiers]) notify();
    indexManager.notifyChange();
  };

  const notifyUpsert = (
    docId: DocId,
    summary: DocSummary,
    existed: boolean
  ) => {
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
  };

  const detachEditor = (docId: DocId): boolean => {
    const unsub = editorUnsubs.get(docId);
    if (unsub) {
      unsub();
      editorUnsubs.delete(docId);
    }
    return editors.delete(docId);
  };

  const runtime: WorkspaceRuntime<TEditor> = {
    bumpRev: () => (rev += 1),
    bumpSeq: () => (seq += 1),
    detachEditor,
    dirtyCheckCache,
    dirtyDocs,
    editorUnsubs,
    editors,
    emitCommitAndDelta,
    getRev: () => rev,
    handleLenses,
    handleListeners,
    notifyHandle,
    openingDocs,
    persistedDocs,
    readyWaiters,
    store,
    summaries,
    summaryOverrides,
    toSummary,
  };

  const mountEditor = (
    docId: DocId,
    doc: DocumentJSON,
    summary: DocSummary
  ) => {
    if (!options?.createEditor) return;
    bindWorkspaceEditor(
      docId,
      options.createEditor({ docId, initialValue: cloneValue(doc), summary }),
      runtime
    );
  };

  const rebindOrDetachActiveEditor = (
    docId: DocId,
    doc: DocumentJSON,
    summary: DocSummary
  ) => {
    if (!editors.has(docId)) return;
    if (options?.createEditor) mountEditor(docId, doc, summary);
    else detachEditor(docId);
    dirtyDocs.delete(docId);
    dirtyCheckCache.delete(docId);
  };

  const getOrCreateHandle = (docId: DocId): DocHandle<TEditor> => {
    let handle = handles.get(docId);
    if (!handle) {
      handle = createDocHandle(docId, runtime);
      handles.set(docId, handle);
    }
    return handle;
  };

  const readCurrentDocument = (docId: DocId): DocumentJSON | null => {
    if (dirtyDocs.has(docId)) {
      const ed = editors.get(docId);
      const live = ed ? readEditorDocumentValue(ed) : null;
      if (live) return live;
    }
    return (
      persistedDocs.get(docId) ??
      store.getDocument(docId)?.session.state.doc.toJSON() ??
      null
    );
  };

  const querySummaries = (
    filter?: ShapeFilter | ((summary: DocSummary) => boolean)
  ): readonly DocSummary[] => {
    const all = listSummaries();
    return filter
      ? all.filter((summary) => matchesShapeFilter(summary, filter))
      : all;
  };

  const writeDoc = (
    docId: DocId,
    doc: DocumentJSON,
    cfg: Readonly<{
      clearOverride?: boolean;
      mount: 'always' | 'rebind';
      override?: DocSummaryInput;
      storeTitle?: string;
      summaryInput?: DocSummaryInput;
    }>
  ): DocSummary => {
    const nextRev = rev + 1;
    const summary = buildDocSummary(
      docId,
      nextRev,
      options?.projection,
      cfg.summaryInput,
      doc
    );
    // Validate and write into the store before mutating workspace state.
    store.putDocument(docId, doc, cfg.storeTitle ?? summary.title);
    bumpDocGeneration(docId);
    rev = nextRev;
    seq += 1;
    if (cfg.override !== undefined) summaryOverrides.set(docId, cfg.override);
    else if (cfg.clearOverride) summaryOverrides.delete(docId);
    summaries.set(docId, summary);
    persistedDocs.set(docId, cloneValue(doc));
    clearDocDirtyState(docId);
    if (cfg.mount === 'always') mountEditor(docId, doc, summary);
    else rebindOrDetachActiveEditor(docId, doc, summary);
    return summary;
  };

  return {
    closeDocument: (docId) => {
      bumpDocGeneration(docId, 'closed');
      clearDocTracking(docId);
      detachEditor(docId);
      clearDocDirtyState(docId);
      store.closeDocument(docId);
      const err = new Error(
        `Document "${docId}" was closed before becoming ready.`
      );
      settleReadyWaiters(docId, (w) => w.reject(err));
      notifyHandle(docId);
    },
    create: (createOpts) => {
      const docId = createOpts?.id ?? allocateDocId();
      const initialDoc: DocumentJSON = createOpts?.initialValue
        ? sanitizeWorkspaceDocument(createOpts.initialValue)
        : createEmptyWorkspaceDoc();
      const existed = hasExistingDoc(docId);
      const summary = writeDoc(docId, initialDoc, {
        clearOverride: true,
        mount: 'always',
        override: createOpts?.summary,
        summaryInput: createOpts?.summary,
      });
      const handle = getOrCreateHandle(docId);
      if (editors.has(docId) && summaries.has(docId)) {
        settleReadyWaiters(docId, (w) => w.resolve(handle));
      }
      notifyUpsert(docId, summary, existed);
      return handle;
    },
    delete: (idOrUrl) => {
      const docId = normalizeDocIdInput(idOrUrl);
      bumpDocGeneration(docId, 'deleted');
      clearDocTracking(docId);
      const existed = [
        summaries.delete(docId),
        detachEditor(docId),
        persistedDocs.delete(docId),
        store.closeDocument(docId),
      ].some(Boolean);
      summaryOverrides.delete(docId);
      clearDocDirtyState(docId);
      const err = new Error(
        `Document "${docId}" was deleted before becoming ready.`
      );
      settleReadyWaiters(docId, (w) => w.reject(err));
      handles.delete(docId);
      if (existed) {
        rev += 1;
        seq += 1;
        notifyHandle(docId);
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
            entries: [{ docId, kind: 'remove', reason: 'deleted' }],
            grantGeneration: 0,
          }
        );
      } else if (!handleListeners.get(docId)?.size) {
        handleListeners.delete(docId);
      }
      return existed;
    },
    deltaSeq: () => seq,
    destroy: () => {
      destroyed = true;
      for (const docId of new Set([
        ...docGenerations.keys(),
        ...openingTokens.keys(),
      ])) {
        bumpDocGeneration(docId);
      }
      for (const docId of [...readyWaiters.keys()]) {
        const err = new Error(
          `Workspace destroyed before document "${docId}" was ready.`
        );
        settleReadyWaiters(docId, (w) => w.reject(err));
      }
      for (const unsub of editorUnsubs.values()) unsub();
      editorUnsubs.clear();
      for (const unsub of [...shapeTransportUnsubs]) unsub();
      shapeTransportUnsubs.clear();
      for (const col of [
        editors,
        dirtyDocs,
        summarySyncedRev,
        lazySummaryCache,
        dirtyCheckCache,
        persistedDocs,
        summaries,
        summaryOverrides,
        handles,
        handleLenses,
        handleListeners,
        openingDocs,
        openingTokens,
        commitListeners,
        deltaListeners,
        shapeNotifiers,
      ]) {
        col.clear();
      }
      indexManager.clear();
      options?.transport?.close?.();
    },
    doc: (idOrUrl) => getOrCreateHandle(normalizeDocIdInput(idOrUrl)),
    evict: (idOrUrl) => {
      const docId = normalizeDocIdInput(idOrUrl);
      const removed = detachEditor(docId);
      clearDocDirtyState(docId);
      if (removed) notifyHandle(docId);
      return removed;
    },
    flush: () => {
      lazySummaryCache.clear();
      summarySyncedRev.clear();
      return flushWorkspaceDocs(runtime);
    },
    getDocument: (docId) => {
      const saved = readCurrentDocument(docId);
      return saved ? cloneValue(saved) : null;
    },
    graph,
    importCold: (idOrUrl, document, importOpts) => {
      const docId = normalizeDocIdInput(idOrUrl);
      validateSharedStateRecords(document.records);
      const safeDocument = sanitizeWorkspaceDocument(document);
      const existed = summaries.has(docId) || persistedDocs.has(docId);
      const summary = writeDoc(docId, safeDocument, {
        mount: 'rebind',
        override: importOpts?.summary,
        summaryInput: importOpts?.summary,
      });
      notifyUpsert(docId, summary, existed);
      return Promise.resolve(summary);
    },
    list: listSummaries,
    listDocuments: listSummaries,
    open: async (idOrUrl, openOpts) => {
      const docId = normalizeDocIdInput(idOrUrl);
      if (destroyed) {
        throw new Error(
          `Workspace destroyed; cannot open document "${docId}".`
        );
      }
      const gen = bumpDocGeneration(docId);
      if (openOpts?.lens) {
        const list = handleLenses.get(docId) ?? [];
        handleLenses.set(docId, list);
        if (!list.includes(openOpts.lens)) list.push(openOpts.lens);
      }
      const token = Symbol('open');
      let trackedOpening = false;
      if (!(editors.has(docId) && summaries.has(docId))) {
        trackedOpening = true;
        const tokens = openingTokens.get(docId) ?? new Set<symbol>();
        openingTokens.set(docId, tokens);
        tokens.add(token);
        openingDocs.add(docId);
        notifyHandle(docId);
      }
      const releaseOpening = () => {
        if (!trackedOpening) return;
        trackedOpening = false;
        const tokens = openingTokens.get(docId);
        if (!tokens) return;
        tokens.delete(token);
        if (tokens.size === 0) {
          openingTokens.delete(docId);
          openingDocs.delete(docId);
        }
      };
      try {
        let summaryAdded = false;
        if (!editors.has(docId)) {
          let initialDoc =
            persistedDocs.get(docId) ??
            store.getDocument(docId)?.session.state.doc.toJSON();
          if (!initialDoc && options?.transport?.fetchDoc) {
            const fetched = await options.transport.fetchDoc(docId);
            if (fetched) initialDoc = sanitizeWorkspaceDocument(fetched);
          }
          if (destroyed) {
            throw new Error(
              `Workspace destroyed while opening document "${docId}".`
            );
          }
          if (openOpts?.signal?.aborted) {
            throw new Error(`Aborted opening document "${docId}"`);
          }
          const invalidation = invalidatedAtGen.get(docId);
          if (invalidation && invalidation.gen > gen) {
            throw new Error(
              `Document "${docId}" was ${invalidation.reason} while opening.`
            );
          }
          if (docGenerations.get(docId) !== gen) {
            releaseOpening();
            return getOrCreateHandle(docId);
          }
          const resolvedDoc = cloneValue(
            initialDoc ?? createEmptyWorkspaceDoc()
          );
          if (!store.getDocument(docId)) {
            store.putDocument(
              docId,
              resolvedDoc,
              summaries.get(docId)?.title ?? docId
            );
          }
          if (!persistedDocs.has(docId)) {
            persistedDocs.set(docId, cloneValue(resolvedDoc));
          }
          const hadSummary = summaries.has(docId);
          const summary =
            summaries.get(docId) ??
            toSummary(docId, summaryOverrides.get(docId), resolvedDoc);
          summaries.set(docId, summary);
          summaryAdded = !hadSummary;
          mountEditor(docId, resolvedDoc, summary);
          clearDocDirtyState(docId);
        }
        if (openOpts?.signal?.aborted) {
          throw new Error(`Aborted opening document "${docId}"`);
        }
        releaseOpening();
        const handle = getOrCreateHandle(docId);
        if (editors.has(docId) && summaries.has(docId)) {
          settleReadyWaiters(docId, (w) => w.resolve(handle));
        }
        notifyHandle(docId);
        if (summaryAdded) indexManager.notifyChange();
        return handle;
      } catch (error) {
        releaseOpening();
        const isCurrent = !destroyed && docGenerations.get(docId) === gen;
        if (
          isCurrent &&
          !openOpts?.signal?.aborted &&
          !openingDocs.has(docId)
        ) {
          settleReadyWaiters(docId, (w) => w.reject(error));
        }
        if (isCurrent) notifyHandle(docId);
        throw error;
      }
    },
    openDocument: (docId, initial, title) => {
      const docVal: DocumentJSON = Array.isArray(initial)
        ? { children: initial }
        : (initial as DocumentJSON);
      const sanitized = sanitizeWorkspaceDocument(docVal);
      const existed = summaries.has(docId) || persistedDocs.has(docId);
      const summary = writeDoc(docId, sanitized, {
        mount: 'rebind',
        override: title !== undefined ? { title } : undefined,
        storeTitle: title,
        summaryInput: title ? { title } : undefined,
      });
      notifyUpsert(docId, summary, existed);
    },
    query: querySummaries,
    readDocument: (idOrUrl) => {
      const docId = normalizeDocIdInput(idOrUrl);
      const saved = readCurrentDocument(docId);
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
    readIndex: indexManager.readIndex,
    revision: () => rev,
    store,
    subscribe: (listener) => addListener(commitListeners, listener),
    subscribeDeltas: (listener) => addListener(deltaListeners, listener),
    subscribeIndex: indexManager.subscribeIndex,
    subscribeShape: (spec) => {
      shapeSubSeq += 1;
      return createShapeSubscription(`shape-${shapeSubSeq}`, spec, {
        getSeq: () => seq,
        querySummaries,
        shapeNotifiers,
        shapeTransportUnsubs,
        transport: options?.transport,
      });
    },
    transport: options?.transport,
  };
}
