import {
  type DocumentValue,
  type Editor,
  cloneValue,
  sameValue,
  valueGet,
} from '../core';
import { validateSharedStateRecords } from '../core/persistence';
import type {
  CreateWorkspaceOptions,
  DocHandle,
  DocHandleSnapshot,
  DocSummaryInput,
  Workspace,
  WorkspaceAliasResolution,
  WorkspaceCommit,
  WorkspaceDelta,
  WorkspaceDocDelta,
  WorkspaceGraphEdge,
  WorkspaceGraphReader,
  WorkspaceIndexReader,
  WorkspaceReachableNode,
  WorkspaceShapeSnapshot,
  WorkspaceUnresolvedLink,
} from './client-types';
import { formatDocUrl, parseDocUrl } from './documents';
import { createPlateDocProjection, runDocProjection } from './projection';
import { sanitizeWorkspaceDocument } from './sanitize-import';
import { WorkspaceStore } from './store';
import {
  type DocId,
  type DocSummary,
  type ShapeFilter,
  type WorkspaceLinkKind,
  evaluateShapeFilter,
} from './types';

export * from './client-types';
export * from './documents';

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
