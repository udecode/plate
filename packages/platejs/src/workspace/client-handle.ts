import {
  type DocumentValue,
  type Editor,
  cloneValue,
  sameValue,
  valueGet,
} from '../core';
import type {
  DocHandle,
  DocHandleSnapshot,
  DocSummaryInput,
  WorkspaceCommit,
  WorkspaceDelta,
  WorkspaceDocDelta,
} from './client-types';
import { formatDocUrl } from './documents';
import {
  type DocProjectionSpec,
  defaultDocProjection,
  runDocProjection,
} from './projection';
import type { WorkspaceStore } from './store';
import type { DocId, DocSummary } from './types';

export interface DirtyCheckEntry {
  readonly dirty: boolean;
  readonly live: DocumentValue;
  readonly saved: DocumentValue;
}

export function buildDocSummary(
  docId: DocId,
  rev: number,
  projection: DocProjectionSpec | undefined,
  input?: DocSummaryInput,
  doc?: DocumentValue
): DocSummary {
  const projected = doc
    ? runDocProjection(projection ?? defaultDocProjection, doc, docId)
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
}

function readEditorDocumentValue(editor: unknown): DocumentValue | null {
  if (!editor || typeof editor !== 'object') return null;
  if ('~state' in editor || 'state' in editor) {
    try {
      return valueGet(editor as Editor);
    } catch {
      // Fall through to duck-typed reader objects.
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

export function bindWorkspaceEditor<TEditor>(
  docId: DocId,
  ed: TEditor,
  ctx: Readonly<{
    bumpCounters: () => { readonly rev: number; readonly seq: number };
    detachEditor: (id: DocId) => boolean;
    dirtyDocs: Set<DocId>;
    editorUnsubs: Map<DocId, () => void>;
    editors: Map<DocId, TEditor>;
    emitCommitAndDelta: (
      commit: WorkspaceCommit,
      delta: WorkspaceDelta
    ) => void;
    notifyHandle: (id: DocId) => void;
    persistedDocs: Map<DocId, DocumentValue>;
    summaries: Map<DocId, DocSummary>;
    summaryOverrides: ReadonlyMap<DocId, DocSummaryInput>;
    toSummary: (
      id: DocId,
      input?: DocSummaryInput,
      doc?: DocumentValue
    ) => DocSummary;
  }>
): void {
  ctx.detachEditor(docId);
  ctx.editors.set(docId, ed);
  const unsub = subscribeEditorCommits(ed, (docChanged, meta) => {
    if (!docChanged) return;
    if (ctx.editors.get(docId) !== ed) return;
    ctx.dirtyDocs.add(docId);
    const liveDoc = readEditorDocumentValue(ed) ?? undefined;
    if (liveDoc) {
      ctx.persistedDocs.set(docId, cloneValue(liveDoc));
    }
    const prevSummary = ctx.summaries.get(docId);
    const nextSummary = ctx.toSummary(
      docId,
      ctx.summaryOverrides.get(docId),
      liveDoc
    );
    const summaryChanged = !sameValue(prevSummary, nextSummary);
    ctx.summaries.set(docId, nextSummary);
    const { rev, seq } = ctx.bumpCounters();
    const author = typeof meta?.author === 'string' ? meta.author : undefined;
    const origin = typeof meta?.origin === 'string' ? meta.origin : undefined;
    const txid = typeof meta?.txid === 'string' ? meta.txid : undefined;
    ctx.emitCommitAndDelta(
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
    ctx.notifyHandle(docId);
  });
  if (unsub) {
    ctx.editorUnsubs.set(docId, unsub);
  }
}

export function isWorkspaceDocDirty<TEditor>(
  docId: DocId,
  ctx: Readonly<{
    dirtyCheckCache: Map<DocId, DirtyCheckEntry>;
    dirtyDocs: ReadonlySet<DocId>;
    editorUnsubs: ReadonlyMap<DocId, () => void>;
    editors: ReadonlyMap<DocId, TEditor>;
    persistedDocs: ReadonlyMap<DocId, DocumentValue>;
    store: WorkspaceStore;
  }>
): boolean {
  if (ctx.dirtyDocs.has(docId)) return true;
  const ed = ctx.editors.get(docId);
  if (!ed) return false;
  if (ctx.editorUnsubs.has(docId)) return false;
  const liveVal = readEditorDocumentValue(ed);
  const savedVal =
    ctx.persistedDocs.get(docId) ??
    ctx.store.getDocument(docId)?.session.value();
  if (!liveVal || !savedVal) return false;
  if (liveVal === savedVal) return false;
  const cached = ctx.dirtyCheckCache.get(docId);
  if (cached && cached.live === liveVal && cached.saved === savedVal) {
    return cached.dirty;
  }
  const dirty = !sameValue(liveVal, savedVal);
  ctx.dirtyCheckCache.set(docId, { dirty, live: liveVal, saved: savedVal });
  return dirty;
}

export function flushWorkspaceDocs<TEditor>(
  ctx: Readonly<{
    bumpRev: () => number;
    bumpSeq: () => number;
    dirtyDocs: Set<DocId>;
    editors: ReadonlyMap<DocId, TEditor>;
    emitCommitAndDelta: (
      commit: WorkspaceCommit,
      delta: WorkspaceDelta
    ) => void;
    getRev: () => number;
    notifyHandle: (id: DocId) => void;
    persistedDocs: Map<DocId, DocumentValue>;
    store: WorkspaceStore;
    summaries: Map<DocId, DocSummary>;
    summaryOverrides: ReadonlyMap<DocId, DocSummaryInput>;
    toSummary: (
      id: DocId,
      input?: DocSummaryInput,
      doc?: DocumentValue
    ) => DocSummary;
  }>
): Promise<void> {
  const toFlush = new Set<DocId>(ctx.dirtyDocs);
  for (const [docId, ed] of ctx.editors) {
    const liveVal = readEditorDocumentValue(ed);
    const savedVal =
      ctx.persistedDocs.get(docId) ??
      ctx.store.getDocument(docId)?.session.value();
    if (liveVal && (!savedVal || !sameValue(liveVal, savedVal))) {
      toFlush.add(docId);
    }
  }
  if (toFlush.size === 0) return Promise.resolve();

  const updatedIds: DocId[] = [];
  const deltaEntries: WorkspaceDocDelta[] = [];

  for (const docId of toFlush) {
    const ed = ctx.editors.get(docId);
    ctx.dirtyDocs.delete(docId);
    if (!ed) continue;
    const liveVal = readEditorDocumentValue(ed);
    if (!liveVal) continue;
    const clonedVal = cloneValue(liveVal);
    ctx.persistedDocs.set(docId, clonedVal);
    const prevSummary = ctx.summaries.get(docId);
    const override = ctx.summaryOverrides.get(docId);
    ctx.bumpRev();
    const nextSummary = ctx.toSummary(docId, override, clonedVal);
    ctx.summaries.set(docId, nextSummary);
    ctx.store.putDocument(docId, clonedVal, nextSummary.title);
    updatedIds.push(docId);
    deltaEntries.push({
      bodyChanged: true,
      docId,
      kind: 'upsert',
      recordDelta: { kind: 'replace' },
      summary: nextSummary,
      summaryChanged: !sameValue(prevSummary, nextSummary),
    });
    ctx.notifyHandle(docId);
  }

  if (updatedIds.length > 0) {
    const seq = ctx.bumpSeq();
    ctx.emitCommitAndDelta(
      {
        added: [],
        changed: updatedIds,
        removed: [],
        revision: ctx.getRev(),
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
}

export function createDocHandle<TEditor>(
  docId: DocId,
  ctx: Readonly<{
    editors: ReadonlyMap<DocId, TEditor>;
    handleListeners: Map<DocId, Set<() => void>>;
    isDocDirty: (id: DocId) => boolean;
    summaries: ReadonlyMap<DocId, DocSummary>;
  }>
): DocHandle<TEditor> {
  let retainCount = 0;
  let cachedSnapshot: DocHandleSnapshot<TEditor> | null = null;
  let cachedDirty = false;

  const readSnapshot = (): DocHandleSnapshot<TEditor> => {
    const ed = ctx.editors.get(docId) ?? null;
    const sum = ctx.summaries.get(docId) ?? null;
    const dirty = ctx.isDocDirty(docId);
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
    editor: () => ctx.editors.get(docId) ?? null,
    id: docId,
    isDirty: () => ctx.isDocDirty(docId),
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
      ctx.editors.has(docId) && ctx.summaries.has(docId) ? 'ready' : 'idle',
    subscribe: (listener) => {
      let set = ctx.handleListeners.get(docId);
      if (!set) {
        set = new Set();
        ctx.handleListeners.set(docId, set);
      }
      set.add(listener);
      return () => {
        set?.delete(listener);
        if (set && set.size === 0) {
          ctx.handleListeners.delete(docId);
        }
      };
    },
    summary: () => ctx.summaries.get(docId) ?? null,
    url: formatDocUrl(docId),
    view: () => ctx.editors.get(docId) ?? null,
    whenReady: () => Promise.resolve(handle),
  };

  return handle;
}
