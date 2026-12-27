import { type DocumentValue, type Editor, cloneValue } from '../core';
import { validateSharedStateRecords } from '../core/persistence';
import {
  createShapeSubscription,
  createWorkspaceGraph,
  listWorkspaceSummaries,
  matchesShapeFilter,
} from './client-graph';
import {
  type DirtyCheckEntry,
  bindWorkspaceEditor,
  buildDocSummary,
  createDocHandle,
  flushWorkspaceDocs,
  isWorkspaceDocDirty,
} from './client-handle';
import type {
  CreateWorkspaceOptions,
  DocHandle,
  DocSummaryInput,
  Workspace,
  WorkspaceCommit,
  WorkspaceDelta,
  WorkspaceIndexReader,
} from './client-types';
import { parseDocUrl } from './documents';
import { sanitizeWorkspaceDocument } from './sanitize-import';
import { WorkspaceStore } from './store';
import type { DocId, DocSummary, ShapeFilter } from './types';

export * from './client-types';
export * from './documents';

function normalizeDocIdInput(idOrUrl: DocId | string): DocId {
  const parsed = parseDocUrl(String(idOrUrl));
  return (parsed ? parsed.id : String(idOrUrl)) as DocId;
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
  const dirtyCheckCache = new Map<DocId, DirtyCheckEntry>();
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
  ): DocSummary => buildDocSummary(docId, rev, options?.projection, input, doc);

  const notifyHandle = (docId: DocId) => {
    const set = handleListeners.get(docId);
    if (!set) return;
    for (const l of [...set]) l();
  };

  const emitCommitAndDelta = (
    commit: WorkspaceCommit,
    delta: WorkspaceDelta
  ) => {
    for (const l of [...commitListeners]) l(commit);
    for (const l of [...deltaListeners]) l(delta);
    for (const notify of [...shapeNotifiers]) notify();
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

  const attachEditor = (docId: DocId, ed: TEditor): void => {
    bindWorkspaceEditor(docId, ed, {
      bumpCounters: () => {
        rev += 1;
        seq += 1;
        return { rev, seq };
      },
      detachEditor,
      dirtyDocs,
      editorUnsubs,
      editors,
      emitCommitAndDelta,
      notifyHandle,
      persistedDocs,
      summaries,
      summaryOverrides,
      toSummary,
    });
  };

  const mountEditor = (
    docId: DocId,
    doc: DocumentValue,
    summary: DocSummary
  ) => {
    if (!options?.createEditor) return;
    attachEditor(
      docId,
      options.createEditor({ docId, initialValue: cloneValue(doc), summary })
    );
  };

  const isDocDirty = (docId: DocId): boolean =>
    isWorkspaceDocDirty(docId, {
      dirtyCheckCache,
      dirtyDocs,
      editorUnsubs,
      editors,
      persistedDocs,
      store,
    });

  const getOrCreateHandle = (docId: DocId): DocHandle<TEditor> => {
    const existing = handles.get(docId);
    if (existing) return existing;
    const handle = createDocHandle(docId, {
      editors,
      handleListeners,
      isDocDirty,
      summaries,
    });
    handles.set(docId, handle);
    return handle;
  };

  const graph = createWorkspaceGraph(summaries);
  const listSummaries = () => listWorkspaceSummaries(summaries, store);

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
        : { children: [{ children: [{ text: '' }], type: 'p' }] };
      rev += 1;
      seq += 1;
      if (createOpts?.summary) summaryOverrides.set(docId, createOpts.summary);
      else summaryOverrides.delete(docId);
      const summary = toSummary(docId, createOpts?.summary, initialDoc);
      summaries.set(docId, summary);
      persistedDocs.set(docId, cloneValue(initialDoc));
      dirtyDocs.delete(docId);
      store.putDocument(docId, initialDoc, summary.title);
      mountEditor(docId, initialDoc, summary);
      const handle = getOrCreateHandle(docId);
      notifyUpsert(docId, summary, false);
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
            entries: [{ docId, kind: 'remove', reason: 'deleted' }],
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
      if (removed) notifyHandle(docId);
      return removed;
    },
    flush: () =>
      flushWorkspaceDocs({
        bumpRev: () => {
          rev += 1;
          return rev;
        },
        bumpSeq: () => {
          seq += 1;
          return seq;
        },
        dirtyDocs,
        editors,
        emitCommitAndDelta,
        getRev: () => rev,
        notifyHandle,
        persistedDocs,
        store,
        summaries,
        summaryOverrides,
        toSummary,
      }),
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
      if (importOpts?.summary) summaryOverrides.set(docId, importOpts.summary);
      const summary = toSummary(docId, importOpts?.summary, safeDocument);
      summaries.set(docId, summary);
      persistedDocs.set(docId, cloneValue(safeDocument));
      dirtyDocs.delete(docId);
      store.putDocument(docId, safeDocument, summary.title);
      if (editors.has(docId)) {
        mountEditor(docId, safeDocument, summary);
        dirtyDocs.delete(docId);
      }
      notifyUpsert(docId, summary, existed);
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
          if (fetched) initialDoc = sanitizeWorkspaceDocument(fetched);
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
        mountEditor(docId, resolvedDoc, summary);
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
      if (title !== undefined) summaryOverrides.set(docId, { title });
      const summary = toSummary(
        docId,
        title ? { title } : undefined,
        sanitized
      );
      summaries.set(docId, summary);
      notifyUpsert(docId, summary, existed);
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
