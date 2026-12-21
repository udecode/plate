import {
  isElementNode,
  isSafeObjectKey,
  isTextNode,
  type Path,
  type Point,
  type Range,
  RangeApi,
  sameValue,
  SelectionApi,
  type TextNode,
} from '../../core';
import { EDITOR_INTERNALS, getRawSession } from '../../core/commit-pipeline';
import {
  getCommentBodyText,
  hasCommentBodyText,
  isValidCommentThread,
  isValidStrictCommentTarget,
  normalizeCommentBody,
  snapshotComment,
  snapshotThread,
} from './admission';
import { encodeCommentAnchor, isAnchorCollapsed } from './anchors';
import { recordCommentHistory, runExternalDecision } from './history';
import {
  clearCommentMarksForThread,
  collectTextLeavesInDoc,
  findCommentElement,
  getRootNodes,
  readAuthoredChangeBridge,
  toDocRoot,
} from './outcomes';
import { deleteSharedThread, storeSharedThread } from './shared-threads';
import {
  COMMENT_CREATION_HISTORY_EFFECT,
  type CommentsApiContext,
  dispatch,
  enqueue,
  getExternalMutator,
  getSessionState,
  getStoredThread,
  isCrdtStorage,
  isEditorReadOnlyOrRootLocked,
  nextMutationId,
  notifyActive,
  notifyAll,
  pruneActiveId,
  readAnchorsRecord,
  reanchorStoredAnchor,
  resolveHistoryMode,
  withDecisionVersion,
  writeComments,
} from './state';
import type {
  CommentAnchor,
  CommentBodyValue,
  CommentCreateOptions,
  CommentCreationHistoryValue,
  CommentInvalidReason,
  CommentMutationResult,
  CommentRemoteDelete,
  CommentRemoteUpdate,
  CommentRemoteUpsert,
  CommentTarget,
  CommentThread,
  CreateCommentThreadInput,
} from './types';

export async function createThreadImpl(
  ctx: CommentsApiContext,
  input: CreateCommentThreadInput,
  submittedPendingId: string | null = null
): Promise<CommentMutationResult<string>> {
  const inv = (
    reason: CommentInvalidReason
  ): CommentMutationResult<string> => ({
    reason,
    status: 'invalid',
  });
  if (EDITOR_INTERNALS.get(ctx.rootEd)?.isDestroyed()) {
    return { status: 'stale' };
  }
  if (input.signal?.aborted) return { status: 'aborted' };
  const startSession = getRawSession(ctx.rootEd);
  const sessionState = getSessionState(ctx);
  sessionState.mutationSeq += 1;
  const id =
    input.id ??
    submittedPendingId ??
    `comment-${Date.now()}-${sessionState.mutationSeq}`;
  if (!id || !isSafeObjectKey(id)) return inv('invalid-id');
  if (ctx.documentView) return inv('document-view');
  const originalAnchor = sessionState.localAnchors.get(id);
  if (getStoredThread(ctx, id)) {
    return inv('duplicate-id');
  }

  let targetRoot: string | undefined;
  try {
    targetRoot =
      input.target.type === 'element'
        ? input.target.root
        : input.target.type === 'range'
          ? SelectionApi.root(
              input.target.range ??
                sessionState.pendingRangeState ??
                ctx.ed.read.selection()
            )
          : undefined;
  } catch {
    return inv('invalid-range');
  }
  if (isEditorReadOnlyOrRootLocked(ctx, ctx.ed, targetRoot)) {
    return { status: 'rejected' };
  }

  const author = ctx.ed.userId || 'local';
  const now = new Date().toISOString();
  const bodyValue = normalizeCommentBody(input.body);
  if (!hasCommentBodyText(bodyValue)) return inv('empty-body');
  let targetRange: Range | null = null;
  let anchor: CommentAnchor | undefined;
  const target: CommentTarget =
    input.target.type === 'change' ? input.target : { type: 'range' };

  if (!isValidStrictCommentTarget(target)) return inv('invalid-target');
  if (
    input.target.type === 'range' &&
    (input.target.range || input.data?.scope !== 'page')
  ) {
    const rawSel = ctx.ed.read.selection();
    targetRange =
      input.target.range ??
      sessionState.pendingRangeState ??
      (RangeApi.isRange(rawSel) ? rawSel : null);
    if (!targetRange) return inv('anchor-unavailable');
    const [start, end] = RangeApi.edges(targetRange);
    if (toDocRoot(start.root) !== toDocRoot(end.root)) {
      return inv('invalid-range');
    }
    if (RangeApi.isCollapsed(targetRange)) return inv('empty-range');
    const encoded = encodeCommentAnchor(ctx.ed, targetRange);
    if (!encoded) {
      const points = [targetRange.anchor, targetRange.focus];
      return inv(
        points.every((pt) => {
          const leaf = ctx.rootEd.read.node(pt.path, pt.root);
          return (
            isTextNode(leaf) && pt.offset >= 0 && pt.offset <= leaf.text.length
          );
        })
          ? 'empty-range'
          : 'invalid-range'
      );
    }
    if (!encoded.quote.exact) return inv('empty-range');
    anchor = encoded;
  } else if (input.target.type === 'element') {
    const { occurrence, quote, root, projection } = input.target;
    if (
      projection !== undefined &&
      projection !== 'stored' &&
      (!['accepted', 'proposed'].includes(projection) ||
        !readAuthoredChangeBridge(ctx.ed))
    ) {
      return inv('invalid-projection');
    }
    const viewRoot = toDocRoot(ctx.ed.read.view.root());
    if (viewRoot && root !== undefined && viewRoot !== toDocRoot(root)) {
      return inv('wrong-root');
    }
    if (
      occurrence !== undefined &&
      (typeof occurrence !== 'number' ||
        !Number.isInteger(occurrence) ||
        occurrence < 1)
    ) {
      return inv('invalid-occurrence');
    }
    if (occurrence !== undefined && !quote) {
      return inv('invalid-occurrence');
    }
    const docRoot = toDocRoot(root) ?? viewRoot;
    if (
      docRoot &&
      !Object.hasOwn(ctx.rootEd.read.value().roots ?? {}, docRoot)
    ) {
      return inv('root-not-found');
    }
    const entry = findCommentElement(
      getRootNodes(ctx.rootEd, docRoot),
      input.target.id
    );
    if (!entry) return inv('element-not-found');
    const [node, path] = entry;
    if (
      node.children.some(
        (child) =>
          isElementNode(child) && !ctx.rootEd.read.schema.isInline(child)
      )
    ) {
      return inv('empty-range');
    }
    const hidden = (leaf: TextNode) =>
      Array.isArray(leaf.authored) &&
      leaf.authored.some(
        (mark) =>
          mark.kind === (projection === 'accepted' ? 'insert' : 'delete')
      );
    const leaves = collectTextLeavesInDoc(node.children, path).filter(
      ({ node: leaf }) =>
        !projection || projection === 'stored' || !hidden(leaf)
    );
    const text = leaves.map(({ node: leaf }) => leaf.text).join('');
    if (!text) return inv('empty-range');
    let offset = 0;
    if (quote) {
      for (let index = 0; index < (occurrence ?? 1); index += 1) {
        offset = text.indexOf(quote, index ? offset + quote.length : 0);
        if (offset === -1) {
          return inv(index ? 'occurrence-out-of-range' : 'quote-not-found');
        }
      }
      if (!occurrence && text.includes(quote, offset + quote.length)) {
        return inv('ambiguous-quote');
      }
    }
    const pointAt = (position: number, end: boolean): Point | null => {
      let start = 0;
      for (const leaf of leaves) {
        const next = start + leaf.node.text.length;
        if (position < next || (end && position === next)) {
          return {
            path: leaf.path,
            offset: position - start,
            ...(docRoot ? { root: docRoot } : {}),
          };
        }
        start = next;
      }
      return null;
    };
    const first = pointAt(offset, false);
    const last = pointAt(offset + (quote ?? text).length, true);
    if (!first || !last) return inv('empty-range');
    targetRange = { anchor: first, focus: last };
    anchor = encodeCommentAnchor(ctx.rootEd, targetRange) ?? undefined;
    if (!anchor) return inv('anchor-unavailable');
  }

  const proposed: CommentThread = {
    authorId: author,
    body: getCommentBodyText(bodyValue),
    createdAt: now,
    ...(input.data ? { data: input.data } : {}),
    excerpt:
      input.excerpt ??
      anchor?.quote.exact.split('\n').filter(Boolean).join(' · ') ??
      '',
    id,
    messages: [
      {
        body: bodyValue,
        createdAt: now,
        id: `${id}-msg-0`,
        userId: author,
      },
    ],
    resolution: null,
    resolved: false,
    target,
    userId: author,
  };
  const mutationId = nextMutationId(ctx);
  const liveRangeAnchor =
    targetRange && typeof ctx.ed.createRangeAnchor === 'function'
      ? ctx.ed.createRangeAnchor(
          targetRange.anchor,
          targetRange.focus,
          toDocRoot(targetRoot)
        )
      : null;
  if (anchor && getExternalMutator(ctx)) {
    sessionState.localAnchors.set(id, anchor);
    ctx.ensureCommitBridge();
    dispatch(ctx, sessionState.anchorListeners, undefined);
    anchor = sessionState.localAnchors.get(id);
    if (!anchor || EDITOR_INTERNALS.get(ctx.rootEd)?.isDestroyed()) {
      liveRangeAnchor?.destroy();
      return { status: 'stale' };
    }
  }
  if (
    submittedPendingId &&
    sessionState.pendingComment?.id === submittedPendingId
  ) {
    sessionState.pendingActivation = {
      id,
      activate: () => {
        if (!input.signal?.aborted) {
          ctx.presentation.ids = Object.freeze([id]);
          notifyActive(ctx);
        }
      },
    };
  }
  let decision: Awaited<ReturnType<typeof runExternalDecision>>;
  try {
    decision = await runExternalDecision(ctx, {
      actorId: author,
      ...(anchor ? { anchor } : {}),
      mutationId,
      operation: 'createThread',
      previous: null,
      proposed,
      ...(input.signal ? { signal: input.signal } : {}),
    });
    if (liveRangeAnchor && decision.ok) {
      const updatedRange = liveRangeAnchor.read();
      if (updatedRange) {
        targetRange = updatedRange;
        const reencoded = encodeCommentAnchor(ctx.ed, updatedRange);
        if (reencoded) anchor = reencoded;
        else if (!getExternalMutator(ctx)) return inv('anchor-unavailable');
      }
    }
    if (!decision.ok && !getStoredThread(ctx, id)) {
      if (originalAnchor) sessionState.localAnchors.set(id, originalAnchor);
      else sessionState.localAnchors.delete(id);
    }
  } finally {
    if (sessionState.pendingActivation?.id === id) {
      delete sessionState.pendingActivation;
    }
    liveRangeAnchor?.destroy();
  }
  if (!decision.ok) return decision.result;
  if (
    !ctx.rootEd.kit.pluginsByKey.has('comments') ||
    getRawSession(ctx.rootEd) !== startSession
  ) {
    return { status: 'stale' };
  }
  if (
    isEditorReadOnlyOrRootLocked(ctx, ctx.ed, targetRoot) ||
    (decision.hasExplicitThread && decision.thread === null)
  ) {
    return { status: 'rejected' };
  }

  const committedThread = withDecisionVersion(
    decision.thread ?? proposed,
    decision.version
  );
  if (!isSafeObjectKey(committedThread.id)) return inv('invalid-id');
  const duplicate = getStoredThread(ctx, committedThread.id);
  if (duplicate) {
    if (
      (submittedPendingId || decision.hasExplicitThread) &&
      sameValue(duplicate, committedThread)
    ) {
      if (
        !isCrdtStorage(ctx) &&
        !input.signal?.aborted &&
        resolveHistoryMode(ctx, input.history) !== 'skip'
      ) {
        recordCommentHistory(ctx, COMMENT_CREATION_HISTORY_EFFECT, {
          anchor,
          previous: null,
          threadId: committedThread.id,
          value: committedThread,
        });
      }
      return { status: 'applied', value: committedThread.id };
    }
    return inv('duplicate-id');
  }

  const rawOptions = ctx.scope?.at(-1)?.rawOptions;
  const historyMode =
    input.signal?.aborted ||
    rawOptions?.writePolicy === 'propose-only' ||
    rawOptions?.proposeOnly ||
    (rawOptions?.authored as { proposeOnly?: boolean } | undefined)?.proposeOnly
      ? 'skip'
      : resolveHistoryMode(ctx, input.history);
  if (isCrdtStorage(ctx)) {
    const committed = writeComments(
      ctx,
      (tx) => {
        storeSharedThread(tx, committedThread, anchor);
      },
      {
        merge: false,
        origin: 'comments:api:create',
        save: false,
      }
    );
    if (!committed) return { status: 'rejected' };
    sessionState.deletedRecordIds.delete(committedThread.id);
    sessionState.localThreads.delete(committedThread.id);
    sessionState.localAnchors.delete(committedThread.id);
  } else {
    sessionState.deletedRecordIds.delete(committedThread.id);
    sessionState.localThreads.set(
      committedThread.id,
      snapshotThread(committedThread)
    );
    if (anchor) {
      sessionState.localAnchors.set(committedThread.id, anchor);
      ctx.ensureCommitBridge();
    }
  }
  if (
    sessionState.pendingComment?.id ===
    (submittedPendingId ?? committedThread.id)
  ) {
    sessionState.pendingComment = null;
    sessionState.pendingRangeState = null;
    if (!input.signal?.aborted) {
      ctx.presentation.ids = Object.freeze([committedThread.id]);
      notifyActive(ctx);
    }
  }
  if (historyMode !== 'skip' && !ctx.ed.read.view.isReadOnly()) {
    recordCommentHistory(ctx, COMMENT_CREATION_HISTORY_EFFECT, {
      ...(anchor ? { anchor } : {}),
      previous: null,
      threadId: committedThread.id,
      value: committedThread,
    } satisfies CommentCreationHistoryValue);
  }
  notifyAll(ctx);
  return { status: 'applied', value: committedThread.id };
}

export function beginPendingComment(
  ctx: CommentsApiContext,
  opts?: Range | Readonly<{ range?: Range }>
): boolean {
  if (ctx.documentView) return false;
  const rawSel = ctx.ed.read.selection();
  let range =
    (opts && 'anchor' in opts && 'focus' in opts ? opts : opts?.range) ??
    (RangeApi.isRange(rawSel) ? rawSel : null);
  if (!range) return false;
  const scopedRoot = ctx.ed.read.view.root();
  if (scopedRoot && scopedRoot !== 'main' && !SelectionApi.root(range)) {
    range = {
      anchor: { ...range.anchor, root: scopedRoot },
      focus: { ...range.focus, root: scopedRoot },
    };
  }
  if (RangeApi.isCollapsed(range) || !encodeCommentAnchor(ctx.ed, range)) {
    const root = toDocRoot(SelectionApi.root(range));
    let blockPath: Path = range.anchor.path.slice(0, -1);
    while (blockPath.length > 1) {
      const candidate = ctx.ed.read.node(blockPath, root);
      if (
        candidate &&
        isElementNode(candidate) &&
        !ctx.ed.read.schema.isInline(candidate.type)
      ) {
        break;
      }
      blockPath = blockPath.slice(0, -1);
    }
    if (blockPath.length === 0 && range.anchor.path.length > 0) {
      blockPath = [range.anchor.path[0]];
    }
    const blockNode =
      blockPath.length > 0 ? ctx.ed.read.node(blockPath, root) : undefined;
    if (blockNode && isElementNode(blockNode)) {
      const leaves = collectTextLeavesInDoc(blockNode.children, blockPath);
      const firstLeaf = leaves[0];
      const lastLeaf = leaves.at(-1);
      if (firstLeaf && lastLeaf) {
        const rootOpt = root ? { root } : {};
        range = {
          anchor: { offset: 0, path: firstLeaf.path, ...rootOpt },
          focus: {
            offset: lastLeaf.node.text.length,
            path: lastLeaf.path,
            ...rootOpt,
          },
          ...rootOpt,
        };
      }
    }
  }
  const anchor = encodeCommentAnchor(ctx.ed, range);
  if (!anchor) return false;
  const st = getSessionState(ctx);
  let pendingId = '';
  do {
    st.pendingSeq += 1;
    pendingId = `pending-${st.pendingSeq}`;
  } while (getStoredThread(ctx, pendingId));
  if (ctx.presentation.ids.length) {
    ctx.presentation.ids = [];
    notifyActive(ctx);
  }
  ctx.ensureCommitBridge();
  st.pendingAnchor = anchor;
  st.pendingRangeState = { anchor: range.anchor, focus: range.focus };
  st.pendingComment = Object.freeze({
    excerpt: anchor.quote.exact.split('\n').filter(Boolean).join(' · '),
    id: pendingId,
  });
  notifyAll(ctx, { anchors: false, attachments: false, threads: false });
  return true;
}

export function cancelPendingComment(ctx: CommentsApiContext): void {
  if (ctx.documentView) return;
  const st = getSessionState(ctx);
  if (st.pendingComment === null && st.pendingRangeState === null) return;
  st.pendingComment = null;
  st.pendingRangeState = null;
  notifyAll(ctx, { anchors: false, attachments: false, threads: false });
}

export function createFromPending(
  ctx: CommentsApiContext,
  body: CommentBodyValue | string,
  opts?: CommentCreateOptions
): Promise<CommentMutationResult<string>> {
  const st = getSessionState(ctx);
  if (ctx.documentView) {
    return Promise.resolve({
      reason: 'document-view',
      status: 'invalid',
    });
  }
  if (EDITOR_INTERNALS.get(ctx.rootEd)?.isDestroyed()) {
    return Promise.resolve({ status: 'stale' });
  }
  const pendingRange = st.pendingRangeState;
  const submittedPendingId = st.pendingComment?.id ?? null;
  if (!submittedPendingId) {
    return Promise.resolve({
      status: 'invalid',
      reason: 'no-pending-comment',
    });
  }
  if (!pendingRange) {
    return Promise.resolve({ reason: 'empty-range', status: 'invalid' });
  }
  return enqueue(ctx, submittedPendingId, opts?.signal, () =>
    createThreadImpl(
      ctx,
      {
        body,
        ...(opts?.history ? { history: opts.history } : {}),
        ...(opts?.signal ? { signal: opts.signal } : {}),
        target: {
          ...(pendingRange ? { range: pendingRange } : {}),
          type: 'range',
        },
      },
      submittedPendingId
    )
  );
}

export function applyRemoteUpdate(
  ctx: CommentsApiContext,
  input: CommentRemoteUpdate
): boolean {
  for (const [key, label] of [
    ['upserts', 'upsert'],
    ['deletes', 'delete'],
  ] as const) {
    const entries = Object.getOwnPropertyDescriptor(input, key)?.value;
    if (Array.isArray(entries)) {
      for (let i = 0; i < entries.length; i += 1) {
        if (!Object.hasOwn(entries, i)) {
          throw new Error(`Invalid remote comment ${label}`);
        }
      }
    }
  }
  const update = snapshotComment(input);
  const st = getSessionState(ctx);
  const versions = new Map<string, number>();
  const accepts = (id: string, version?: number) => {
    const prior =
      versions.get(id) ??
      st.tombstones.get(id) ??
      getStoredThread(ctx, id)?.version;
    if (prior !== undefined && (version === undefined || version <= prior)) {
      return false;
    }
    if (version !== undefined) versions.set(id, version);
    return true;
  };
  const upserts = new Map<string, CommentRemoteUpsert>();
  const deletes = new Map<string, CommentRemoteDelete>();
  for (const entry of update.upserts ?? []) {
    if (
      !isValidCommentThread(entry?.thread) ||
      !isSafeObjectKey(entry.thread.id)
    ) {
      continue;
    }
    const { thread, mutationId } = entry;
    if (!accepts(thread.id, thread.version)) continue;
    const pending = mutationId && st.inFlight.get(mutationId);
    if (pending && pending.id === thread.id) {
      pending.echo = { status: 'commit', thread };
      continue;
    }
    upserts.set(thread.id, entry);
  }
  for (const del of update.deletes ?? []) {
    if (
      !del ||
      typeof del.id !== 'string' ||
      !del.id ||
      !isSafeObjectKey(del.id) ||
      !accepts(del.id, del.version)
    ) {
      continue;
    }
    const pending = del.mutationId && st.inFlight.get(del.mutationId);
    if (pending && pending.id === del.id) {
      pending.echo = {
        status: 'commit',
        thread: null,
        version: del.version,
      };
      continue;
    }
    upserts.delete(del.id);
    deletes.set(del.id, del);
  }
  const validUpserts = [...upserts.values()];
  const validDeletes = [...deletes.values()];
  if (!validUpserts.length && !validDeletes.length) return false;
  const anchorsBefore = readAnchorsRecord(ctx);
  if (isCrdtStorage(ctx)) {
    const committed = writeComments(
      ctx,
      (tx) => {
        for (const entry of validUpserts) {
          const anchor = anchorsBefore[entry.thread.id] ?? entry.anchor;
          storeSharedThread(tx, entry.thread, anchor);
        }
        for (const del of validDeletes) {
          const anchor = Object.hasOwn(anchorsBefore, del.id)
            ? anchorsBefore[del.id]
            : undefined;
          clearCommentMarksForThread(tx, ctx.ed, del.id, anchor?.root);
          deleteSharedThread(tx, del.id);
          tx.deleteRecord('commentAnchors', del.id);
        }
      },
      { merge: false, origin: 'comments:api:remote', save: false }
    );
    if (!committed) return false;
  }
  for (const entry of validUpserts) {
    const { id } = entry.thread;
    st.tombstones.delete(id);
    st.deletedRecordIds.delete(id);
    if (!isCrdtStorage(ctx)) st.localThreads.set(id, entry.thread);
    const currentAnchor = st.localAnchors.get(id);
    if (entry.thread.target.type === 'change') st.localAnchors.delete(id);
    else if (
      entry.anchor &&
      (!currentAnchor || isAnchorCollapsed(currentAnchor)) &&
      !isCrdtStorage(ctx)
    ) {
      st.localAnchors.set(id, reanchorStoredAnchor(ctx, entry.anchor));
      ctx.ensureCommitBridge();
    }
    if (st.pendingComment?.id === id) {
      st.pendingComment = null;
      st.pendingRangeState = null;
      if (st.pendingActivation?.id === id) {
        st.pendingActivation.activate();
      }
    }
    if (entry.thread.resolution !== null || entry.thread.resolved) {
      pruneActiveId(ctx, entry.thread.id);
    }
  }
  for (const del of validDeletes) {
    if (del.version !== undefined) st.tombstones.set(del.id, del.version);
    st.localThreads.delete(del.id);
    st.localAnchors.delete(del.id);
    st.deletedRecordIds.add(del.id);
    pruneActiveId(ctx, del.id);
  }
  notifyAll(ctx);
  return true;
}
