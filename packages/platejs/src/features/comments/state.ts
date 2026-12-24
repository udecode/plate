import {
  type Editor,
  hasPlugin,
  isSafeObjectKey,
  type NodeKey,
  nodeKey,
  recordGet,
  recordsGet,
  sameValue,
  SyncPolicyPort,
} from '../../core';
import {
  EDITOR_INTERNALS,
  getRawDocumentValue,
  getRawSession,
} from '../../core/commit-pipeline';
import { EDITOR_PRESENTATIONS } from '../../core/presentation-bindings';
import {
  encodeCommentAnchorFromStream,
  resolveCommentAnchor,
} from '../../interchange/comment-anchor.internal';
import {
  isAdmissibleInitialThread,
  isPlainJsonValue,
  isPlainRecord,
  isValidCommentAnchor,
  isValidCommentThread,
  sameIssuesList,
  sameStringList,
  snapshotThread,
} from './admission';
import {
  commentRevision,
  readStream,
  storedStream,
  streamForNodes,
} from './anchors';
import { getRootEditor, isRootLocked, toDocRoot } from './outcomes';
import { readSharedThread } from './shared-threads';
import type {
  CommentAnchor,
  CommentAnchors,
  CommentCreationHistoryValue,
  CommentHistoryMode,
  CommentInvalidReason,
  CommentMessage,
  CommentMutationResult,
  CommentResolutionHistoryValue,
  CommentsLoadIssue,
  CommentsPluginOptions,
  CommentsSnapshot,
  CommentThread,
  ExternalCommentMutator,
  HistoryPortWithEffects,
  NotifyScope,
  SessionCommentsState,
} from './types';

export const COMMENT_CREATION_HISTORY_EFFECT = Object.freeze({
  invert: (step: CommentCreationHistoryValue): CommentCreationHistoryValue => ({
    ...(step.anchor ? { anchor: step.anchor } : {}),
    previous: step.value,
    threadId: step.threadId,
    value: step.previous,
  }),
  key: 'comments:creation',
});

export const COMMENT_RESOLUTION_HISTORY_EFFECT = Object.freeze({
  invert: (
    step: CommentResolutionHistoryValue
  ): CommentResolutionHistoryValue => ({
    previous: step.value,
    threadId: step.threadId,
    value: step.previous,
  }),
  key: 'comments:resolution',
});

const presentations = new WeakMap<
  object,
  { ids: readonly string[]; listeners: Set<() => void> }
>();

export const SHARED_COMMENT_SESSION_STATES = new WeakMap<
  object,
  SessionCommentsState
>();

export interface CommentsApiContext {
  readonly activeListeners: Set<() => void>;
  disposeCreationHistory: (() => void) | null;
  disposeResolutionHistory: (() => void) | null;
  documentSnapshot: CommentsSnapshot | undefined;
  readonly documentView: boolean;
  readonly ed: Editor;
  ensureCommitBridge: () => void;
  ensureHistoryRegistered: () => HistoryPortWithEffects | null;
  readonly hasLens: boolean;
  readonly presentation: { ids: readonly string[]; listeners: Set<() => void> };
  registeredHistoryPort: HistoryPortWithEffects | null;
  readonly resolvedOptions: CommentsPluginOptions;
  readonly rootEd: Editor;
  readonly scope:
    | ReadonlyArray<{
        readonly lens?: unknown;
        readonly rawOptions?: Readonly<Record<string, unknown>>;
      }>
    | undefined;
  readonly state: { readonly get?: () => unknown } | undefined;
}

export function createCommentsApiContext(
  ed: Editor,
  options: CommentsPluginOptions | undefined,
  state: { readonly get?: () => unknown } | undefined
): CommentsApiContext {
  const rootEd = getRootEditor(ed);
  const documentView = Boolean(
    (ed as Editor & { options?: { document?: unknown } }).options?.document
  );
  const resolvedOptions = options ?? {};
  const scope = EDITOR_INTERNALS.get(ed)?.getViewScopeChain?.();
  const hasLens = Boolean(
    scope?.some((entry) => Boolean(entry.rawOptions?.lens))
  );
  const owner = documentView
    ? ed
    : (EDITOR_PRESENTATIONS.get(ed) ?? scope?.[0] ?? ed);
  const presentation = presentations.get(owner) ?? {
    ids: [],
    listeners: new Set<() => void>(),
  };
  presentations.set(owner, presentation);

  return {
    activeListeners: presentation.listeners,
    disposeCreationHistory: null,
    disposeResolutionHistory: null,
    documentSnapshot: undefined,
    documentView,
    ed,
    ensureCommitBridge: () => {},
    ensureHistoryRegistered: () => null,
    hasLens,
    presentation,
    registeredHistoryPort: null,
    resolvedOptions,
    rootEd,
    scope,
    state,
  };
}

export function getSessionState(ctx: CommentsApiContext): SessionCommentsState {
  const session = getRawSession(ctx.rootEd);
  let st = SHARED_COMMENT_SESSION_STATES.get(session);
  if (!st) {
    st = {
      mutations: new Map(),
      notifiedThreads: new Map(),
      notifiedAnchors: new Map(),
      anchorListeners: new Set(),
      anchorRedoStack: [],
      anchorUndoStack: [],
      attachmentListeners: new Set(),
      carriedCutThreadIds: new Set(),
      commitUnsub: null,
      deletedRecordIds: new Set(),
      inFlight: new Map(),
      tombstones: new Map(),
      lastHandledCommit: null,
      lastNotifiedSnapshot: null,
      lastSnapshot: null,
      loadIssues: [],
      localAnchors: new Map(),
      lastEncoded: new WeakMap(),
      unresolved: new WeakSet(),
      localThreads: new Map(),
      messageSeq: 0,
      mutationSeq: 0,
      onCommit: null,
      pendingComment: null,
      pendingRangeState: null,
      pendingSeq: 0,
      seeded: false,
      snapshotListeners: new Set(),
      threadListeners: new Set(),
    };
    SHARED_COMMENT_SESSION_STATES.set(session, st);
  }
  return st;
}

function visibleAnchor(
  ctx: CommentsApiContext,
  anchor: CommentAnchor | undefined
): boolean {
  if (!ctx.hasLens || !anchor) return true;
  const { blocksById } = readStream(ctx.ed, anchor.root);
  return (
    blocksById.has(anchor.start.elementId) &&
    blocksById.has(anchor.end.elementId)
  );
}

function visibleThread(
  ctx: CommentsApiContext,
  thread: CommentThread
): boolean {
  return (
    !ctx.hasLens ||
    visibleAnchor(
      ctx,
      getSessionState(ctx).localAnchors.get(thread.id) ??
        (thread as CommentThread & { anchor?: CommentAnchor }).anchor
    )
  );
}

export function dispatch<T>(
  ctx: CommentsApiContext,
  listeners: Set<(change: T) => void>,
  change: T,
  phase = 'snapshot-listener'
): void {
  for (const listener of [...listeners]) {
    if (
      !listeners.has(listener) ||
      EDITOR_INTERNALS.get(ctx.rootEd)?.isDestroyed()
    ) {
      continue;
    }
    try {
      listener(change);
    } catch (error) {
      try {
        EDITOR_INTERNALS.get(ctx.rootEd)
          ?.getRawSession()
          .getActiveHost()
          ?.reportError?.({ cause: error, phase, pluginName: 'comments' });
      } catch {
        /* Continue notifying the remaining listeners. */
      }
    }
  }
}

export function notifyActive(ctx: CommentsApiContext): void {
  dispatch(ctx, ctx.activeListeners, undefined);
}

export function pruneActiveId(ctx: CommentsApiContext, threadId: string): void {
  if (!ctx.presentation.ids.includes(threadId)) return;
  ctx.presentation.ids = Object.freeze(
    ctx.presentation.ids.filter((id) => id !== threadId)
  );
  notifyActive(ctx);
}

export const invalidRes = (reason: CommentInvalidReason) => ({
  ok: false as const,
  result: { reason, status: 'invalid' as const },
});

export const staleRes = () => ({
  ok: false as const,
  result: { status: 'stale' as const },
});

export function reanchorStoredAnchor(
  ctx: CommentsApiContext,
  anchor: CommentAnchor,
  allowTier3 = true
): CommentAnchor {
  const stream = storedStream(ctx.rootEd, anchor.root);
  const currentRevision = commentRevision(ctx.rootEd);
  const resolved = resolveCommentAnchor(stream, anchor, {
    allowTier3,
    currentRevision,
    root: anchor.root,
  });
  if (!resolved) {
    getSessionState(ctx).unresolved.add(anchor);
    return anchor;
  }
  getSessionState(ctx).unresolved.delete(anchor);
  if (resolved.tier === 1 && anchor.revision) return anchor;
  const next = encodeCommentAnchorFromStream(stream, resolved.range, {
    root: anchor.root,
    revision: currentRevision,
  });
  return !next || sameValue(anchor, next) ? anchor : next;
}

export function seedInitialComments(ctx: CommentsApiContext): void {
  // Seed initialComments into local session store without mutating DocumentValue.
  const storedState =
    ctx.state && typeof ctx.state.get === 'function'
      ? (ctx.state.get() as
          | {
              readonly initialComments?: unknown;
              readonly mutate?: unknown;
              readonly storage?: unknown;
            }
          | undefined)
      : undefined;
  const initialComments =
    ctx.resolvedOptions.initialComments ??
    ctx.resolvedOptions.initialState?.initialComments ??
    storedState?.initialComments ??
    null;
  const hasSharedThreads =
    (ctx.resolvedOptions.storage ??
      ctx.resolvedOptions.initialState?.storage ??
      storedState?.storage) === 'crdt' &&
    recordsGet(ctx.rootEd).comments !== undefined;
  if (
    hasSharedThreads ||
    initialComments === null ||
    initialComments === undefined
  ) {
    return;
  }
  const initState = getSessionState(ctx);
  if (initState.seeded) return;
  initState.seeded = true;
  if (
    !isPlainRecord(initialComments) ||
    !Array.isArray(initialComments.threads) ||
    (initialComments.anchors !== undefined &&
      !isPlainRecord(initialComments.anchors))
  ) {
    throw new Error(
      'Saved comments need a threads array and an anchors record'
    );
  }
  const loadedThreadIds = new Set<string>();
  for (const row of initialComments.threads as readonly unknown[]) {
    const rawId = isPlainRecord(row) ? row.id : undefined;
    if (!isPlainJsonValue(row) || !isAdmissibleInitialThread(row)) {
      initState.loadIssues.push(
        Object.freeze({
          code: 'invalid-thread' as const,
          id: typeof rawId === 'string' && rawId.length > 0 ? rawId : null,
        })
      );
      continue;
    }
    if (loadedThreadIds.has(row.id)) {
      initState.loadIssues.push(
        Object.freeze({ code: 'duplicate-thread' as const, id: row.id })
      );
      continue;
    }
    loadedThreadIds.add(row.id);
    initState.localThreads.set(row.id, snapshotThread(row));
  }
  for (const [anchorId, rawAnchor] of Object.entries(
    initialComments.anchors ?? {}
  )) {
    if (!isValidCommentAnchor(rawAnchor)) {
      initState.loadIssues.push(
        Object.freeze({
          code: 'invalid-anchor' as const,
          id: isSafeObjectKey(anchorId) ? anchorId : null,
        })
      );
      continue;
    }
    const thread = initState.localThreads.get(anchorId);
    if (thread && thread.target.type !== 'range') {
      initState.loadIssues.push(
        Object.freeze({ code: 'invalid-anchor' as const, id: anchorId })
      );
      continue;
    }
    initState.localAnchors.set(anchorId, reanchorStoredAnchor(ctx, rawAnchor));
  }
}

export function listThreads(ctx: CommentsApiContext): CommentThread[] {
  const st = getSessionState(ctx);
  if (
    EDITOR_INTERNALS.get(ctx.rootEd)?.isDestroyed() ||
    !hasPlugin(ctx.rootEd, 'comments')
  ) {
    return [];
  }
  const merged = new Map<string, CommentThread>();
  const col = recordsGet(ctx.rootEd).comments ?? {};
  for (const [id, raw] of Object.entries(col)) {
    if (isSafeObjectKey(id) && !st.deletedRecordIds.has(id)) {
      const thread = readSharedThread(ctx.rootEd, raw);
      if (thread) merged.set(id, thread);
    }
  }
  for (const [id, thread] of st.localThreads) {
    if (isValidCommentThread(thread)) merged.set(id, thread);
  }
  return Array.from(merged.values()).filter((thread) =>
    visibleThread(ctx, thread)
  );
}

export function getStoredThread(
  ctx: CommentsApiContext,
  id: string
): CommentThread | undefined {
  if (
    !id ||
    EDITOR_INTERNALS.get(ctx.rootEd)?.isDestroyed() ||
    !hasPlugin(ctx.rootEd, 'comments')
  ) {
    return undefined;
  }
  const st = getSessionState(ctx);
  if (st.deletedRecordIds.has(id)) return undefined;
  const local = st.localThreads.get(id);
  if (local) {
    return isValidCommentThread(local) && visibleThread(ctx, local)
      ? local
      : undefined;
  }
  if (!isSafeObjectKey(id)) return undefined;
  const rec = recordGet(ctx.rootEd, 'comments', id);
  const thread = readSharedThread(ctx.rootEd, rec);
  return thread && visibleThread(ctx, thread) ? thread : undefined;
}

export function readAnchorsRecord(ctx: CommentsApiContext): CommentAnchors {
  if (
    EDITOR_INTERNALS.get(ctx.rootEd)?.isDestroyed() ||
    EDITOR_INTERNALS.get(ctx.rootEd)?.getRawSession().destroyed
  ) {
    throw new Error('Cannot read comment anchors after destroy');
  }
  const storedAnchors = (recordsGet(ctx.rootEd).commentAnchors ?? {}) as Record<
    string,
    CommentAnchor
  >;
  const sessionAnchors = getSessionState(ctx).localAnchors;
  const out: Record<string, CommentAnchor> = Object.create(null) as Record<
    string,
    CommentAnchor
  >;
  for (const thread of listThreads(ctx)) {
    const anchor =
      sessionAnchors.get(thread.id) ??
      (thread as CommentThread & { anchor?: CommentAnchor }).anchor ??
      (Object.hasOwn(storedAnchors, thread.id)
        ? storedAnchors[thread.id]
        : undefined);
    if (anchor) {
      out[thread.id] = anchor;
    }
  }
  for (const [anchorId, anchor] of sessionAnchors) {
    if (
      isSafeObjectKey(anchorId) &&
      !Object.hasOwn(out, anchorId) &&
      visibleAnchor(ctx, anchor)
    ) {
      out[anchorId] = anchor;
    }
  }
  return out;
}

export function computeSnapshot(ctx: CommentsApiContext): CommentsSnapshot {
  const st = getSessionState(ctx);
  const threads = listThreads(ctx);
  const threadIds = threads.map((t) => t.id);
  const threadIdSet = new Set(threadIds);
  const visibleThreadIds = threads
    .filter((t) => t.resolution === null && !t.resolved)
    .map((t) => t.id);
  const issues: CommentsLoadIssue[] = [...st.loadIssues];
  for (const anchorId of st.localAnchors.keys()) {
    if (!threadIdSet.has(anchorId)) {
      issues.push(
        Object.freeze({ code: 'orphan-anchor' as const, id: anchorId })
      );
    }
  }
  const pending = ctx.documentView ? null : st.pendingComment;
  const prev = ctx.documentView ? ctx.documentSnapshot : st.lastSnapshot;
  if (
    prev &&
    prev.pending === pending &&
    sameStringList(prev.threadIds, threadIds) &&
    sameStringList(prev.visibleThreadIds, visibleThreadIds) &&
    sameIssuesList(prev.issues, issues)
  ) {
    return prev;
  }
  const nextSnapshot: CommentsSnapshot = Object.freeze({
    issues: Object.freeze(issues),
    pending,
    threadIds: Object.freeze(threadIds),
    visibleThreadIds: Object.freeze(visibleThreadIds),
  });
  if (ctx.documentView) ctx.documentSnapshot = nextSnapshot;
  else st.lastSnapshot = nextSnapshot;
  return nextSnapshot;
}

export function notifyAll(ctx: CommentsApiContext, opts?: NotifyScope): void {
  const st = getSessionState(ctx);
  const ids = new Set<string>();
  if (
    opts?.threads !== false &&
    (st.threadListeners.size || st.attachmentListeners.size)
  ) {
    const next = new Map(listThreads(ctx).map((t) => [t.id, t]));
    for (const [id, t] of next) {
      if (!sameValue(t, st.notifiedThreads.get(id))) ids.add(id);
    }
    for (const id of st.notifiedThreads.keys()) {
      if (!next.has(id)) ids.add(id);
    }
    st.notifiedThreads = next;
    if (ids.size) dispatch(ctx, st.threadListeners, { ids: [...ids] });
  }
  if (
    opts?.anchors !== false &&
    (opts?.reason !== 'editor' ||
      opts.commit?.steps.some((step) => step.kind === 'spliceChildren'))
  ) {
    dispatch(ctx, st.anchorListeners, undefined);
  }
  if (opts?.attachments !== false && st.attachmentListeners.size) {
    const next = new Map(Object.entries(readAnchorsRecord(ctx)));
    const changedAttachments = new Set<string>();
    const nodeKeys = new Set<NodeKey>();
    const commit = opts?.commit;
    const changedRoots = new Set(
      commit?.steps.flatMap((step) => {
        if (step.kind === 'moveNode') {
          return [toDocRoot(step.fromRoot), toDocRoot(step.toRoot)];
        }
        if (step.kind === 'spliceText' && !step.removed.length) return [];
        return [toDocRoot('root' in step ? step.root : undefined)];
      })
    );
    for (const [id, anchor] of next) {
      const root = toDocRoot(anchor.root);
      if (
        commit &&
        changedRoots.has(root) &&
        anchor === st.notifiedAnchors.get(id)
      ) {
        const before = root
          ? commit.before.roots && Object.hasOwn(commit.before.roots, root)
            ? (commit.before.roots[root] ?? [])
            : []
          : commit.before.children;
        const prev = streamForNodes(before, ctx.rootEd.state.schema);
        const current = storedStream(ctx.rootEd, root);
        if (prev !== current) {
          const range = (stream: typeof prev) =>
            resolveCommentAnchor(stream, anchor, {
              root,
              allowTier3: false,
              currentRevision: anchor.revision,
            })?.range;
          if (!sameValue(range(prev), range(current))) {
            ids.add(id);
            changedAttachments.add(id);
          }
        }
      }
      if (!sameValue(anchor, st.notifiedAnchors.get(id))) {
        ids.add(id);
        changedAttachments.add(id);
      }
    }
    for (const id of st.notifiedAnchors.keys()) {
      if (!next.has(id)) {
        ids.add(id);
        changedAttachments.add(id);
      }
    }
    for (const id of ids) {
      const anchor = next.get(id) ?? st.notifiedAnchors.get(id);
      if (!anchor) continue;

      const stream = storedStream(ctx.rootEd, anchor.root);
      const first = stream.blocksById.get(anchor.start.elementId)?.[0];
      const last = stream.blocksById.get(anchor.end.elementId)?.[0];
      if (!first || !last) continue;
      for (const block of first === last ? [first] : stream.blocks) {
        if (
          block.streamStart < first.streamStart ||
          block.streamEnd > last.streamEnd
        ) {
          continue;
        }
        for (const leaf of block.segments) {
          const key = nodeKey(ctx.rootEd, leaf.path, anchor.root);
          if (key) nodeKeys.add(String(key));
        }
      }
    }
    st.notifiedAnchors = next;
    if (ids.size || commit?.kitChanged || commit?.docChanged) {
      dispatch(
        ctx,
        st.attachmentListeners,
        {
          reason: opts?.reason ?? 'comments',
          ids: [...(opts?.reason === 'editor' ? changedAttachments : ids)],
          nodeKeys: [...nodeKeys],
        },
        'commit-listener'
      );
    }
  }
  if (opts?.snapshot !== false && st.snapshotListeners.size > 0) {
    const nextSnapshot = computeSnapshot(ctx);
    if (nextSnapshot !== st.lastNotifiedSnapshot) {
      st.lastNotifiedSnapshot = nextSnapshot;
      dispatch(ctx, st.snapshotListeners, undefined);
    }
  }
}

export function getExternalMutator(
  ctx: CommentsApiContext
): ExternalCommentMutator | undefined {
  const storedState =
    ctx.state && typeof ctx.state.get === 'function'
      ? (ctx.state.get() as
          | {
              readonly initialComments?: unknown;
              readonly mutate?: unknown;
              readonly storage?: unknown;
            }
          | undefined)
      : undefined;
  const fn =
    ctx.resolvedOptions.mutate ??
    ctx.resolvedOptions.onMutate ??
    ctx.resolvedOptions.initialState?.mutate ??
    storedState?.mutate;
  return typeof fn === 'function' ? (fn as ExternalCommentMutator) : undefined;
}

export function isCrdtStorage(ctx: CommentsApiContext): boolean {
  const storedState =
    ctx.state && typeof ctx.state.get === 'function'
      ? (ctx.state.get() as
          | {
              readonly initialComments?: unknown;
              readonly mutate?: unknown;
              readonly storage?: unknown;
            }
          | undefined)
      : undefined;
  return (
    (ctx.resolvedOptions.storage ??
      ctx.resolvedOptions.initialState?.storage ??
      storedState?.storage) === 'crdt'
  );
}

export function isEditorReadOnlyOrRootLocked(
  ctx: CommentsApiContext,
  target: Editor,
  root?: string
): boolean {
  return (
    isRootLocked(target, root) ||
    (Boolean(target.getPort(SyncPolicyPort)?.isReadOnly()) &&
      (isCrdtStorage(ctx) || !getExternalMutator(ctx)))
  );
}

export function resolveHistoryMode(
  ctx: CommentsApiContext,
  override?: CommentHistoryMode
): CommentHistoryMode | undefined {
  if (override !== undefined) return override;
  const storedState =
    ctx.state && typeof ctx.state.get === 'function'
      ? (ctx.state.get() as { readonly history?: unknown } | undefined)
      : undefined;
  if (storedState?.history === 'record' || storedState?.history === 'skip') {
    return storedState.history;
  }
  return (
    ctx.resolvedOptions.history ?? ctx.resolvedOptions.initialState?.history
  );
}

export function allocateMessageId(
  ctx: CommentsApiContext,
  threadId: string,
  messages: readonly CommentMessage[]
): string {
  if (isCrdtStorage(ctx)) return crypto.randomUUID();
  const prefix = `${threadId}-msg-`;
  let maxNum = 0;
  for (const m of messages) {
    if (m.id.startsWith(prefix)) {
      const suffix = Number(m.id.slice(prefix.length));
      if (Number.isSafeInteger(suffix) && suffix > maxNum) {
        maxNum = suffix;
      }
    }
  }
  const st = getSessionState(ctx);
  st.messageSeq = Math.max(st.messageSeq + 1, maxNum + 1);
  return `${prefix}${st.messageSeq}`;
}

export const withDecisionVersion = (
  thread: CommentThread,
  version: number | undefined
): CommentThread => (version !== undefined ? { ...thread, version } : thread);

export function nextMutationId(ctx: CommentsApiContext): string {
  const st = getSessionState(ctx);
  st.mutationSeq += 1;
  return `cmut-${Date.now()}-${st.mutationSeq}`;
}

export function reportCommitError(
  ctx: CommentsApiContext,
  error: unknown
): void {
  EDITOR_INTERNALS.get(ctx.rootEd)
    ?.getRawSession()
    .getActiveHost()
    ?.reportError?.({
      cause: error,
      phase: 'after-commit',
      pluginName: 'comments',
    });
}

export function writeComments(
  ctx: CommentsApiContext,
  ...args: Parameters<Editor['tx']>
): boolean {
  const before = getRawDocumentValue(ctx.ed);
  try {
    return Boolean(ctx.ed.tx(...args));
  } catch (error) {
    if (before === getRawDocumentValue(ctx.ed)) {
      if (error instanceof Error && 'refusal' in error) return false;
      throw error;
    }
    reportCommitError(ctx, error);
    return true;
  }
}

export function enqueue<T>(
  ctx: CommentsApiContext,
  id: string,
  signal: AbortSignal | undefined,
  run: () => Promise<CommentMutationResult<T>>
): Promise<CommentMutationResult<T>> {
  if (ctx.documentView) {
    return Promise.resolve({ reason: 'document-view', status: 'invalid' });
  }
  const { mutations } = getSessionState(ctx);
  const prev = mutations.get(id);
  const result = prev ? prev.then(run) : run();
  const clear = () => {
    if (mutations.get(id) === tail) mutations.delete(id);
  };
  const tail = result.then(clear, clear);
  mutations.set(id, tail);
  if (!prev || !signal) return result;
  if (signal.aborted) return Promise.resolve({ status: 'aborted' });
  return new Promise((resolve, reject) => {
    const abort = () => resolve({ status: 'aborted' });
    signal.addEventListener('abort', abort, { once: true });
    result
      .then(resolve, reject)
      .finally(() => signal.removeEventListener('abort', abort));
  });
}
