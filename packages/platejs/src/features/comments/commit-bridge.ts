import {
  type Commit,
  type Descendant,
  HistoryReplayPort,
  isElementNode,
  isTextNode,
  type Path,
  type Range,
  sameValue,
  subscribeEditorViewState,
  rangeIsCollapsed,
  selectionRoot,
  nodeKey,
} from '../../core';
import { EDITOR_INTERNALS, getRawSession } from '../../core/commit-pipeline';
import { mapPoint } from '../../core/steps';
import { resolveCommentAnchor } from '../../interchange/comment-anchor.internal';
import {
  mapLocalAnchorsForCommit,
  tryCarryCollapsedComments,
} from './anchor-mapping';
import {
  cloneAnchorMap,
  commentRangeInView,
  commentRevision,
  encodeCommentAnchor,
  isAnchorCollapsed,
  observations,
  readStream,
  storedStream,
} from './anchors';
import { readAuthoredChangeBridge, toDocRoot } from './outcomes';
import {
  type CommentsApiContext,
  getSessionState,
  listThreads,
  notifyActive,
  notifyAll,
  readAnchorsRecord,
} from './state';
import type {
  AttachmentChange,
  CommentAnchor,
  CommentAnchors,
  ObservedRange,
  SessionCommentsState,
} from './types';

export function handleCommit(ctx: CommentsApiContext, commit: Commit): void {
  const st = getSessionState(ctx);
  if (
    st.lastHandledCommit === commit ||
    (st.lastHandledCommit !== null &&
      !commit.sessionSwapped &&
      st.lastHandledCommit.before === commit.before &&
      st.lastHandledCommit.after === commit.after &&
      st.lastHandledCommit.steps === commit.steps)
  ) {
    return;
  }
  st.lastHandledCommit = commit;
  if (commit.sessionSwapped) {
    st.lastNotifiedSnapshot = null;
    st.anchorUndoStack.length = 0;
    st.anchorRedoStack.length = 0;
    st.carriedCutThreadIds.clear();
    notifyActive(ctx);
    notifyAll(ctx);
    return;
  }
  if (commit.kitChanged) {
    notifyAll(ctx, {
      reason: 'editor',
      commit,
      anchors: false,
      threads: false,
    });
    ctx.ensureHistoryRegistered();
    return;
  }
  if (!commit.docChanged) return;
  if (st.pendingRangeState) {
    const root = toDocRoot(selectionRoot(st.pendingRangeState));
    for (const step of commit.steps) {
      const anchor = mapPoint(st.pendingRangeState.anchor, step, root, 1);
      const focus = mapPoint(st.pendingRangeState.focus, step, root, -1);
      if (!anchor || !focus || rangeIsCollapsed({ anchor, focus })) {
        st.pendingRangeState = null;
        break;
      }
      st.pendingRangeState = { anchor, focus };
    }
  }
  if (st.pendingRangeState && commit.docChanged) {
    st.pendingAnchor =
      encodeCommentAnchor(ctx.rootEd, st.pendingRangeState) ?? undefined;
  }
  const origin = commit.meta.origin ?? '';
  if (origin.startsWith('comments:api:')) return;

  const restoreHistoricAnchors = (
    target: ReadonlyMap<string, CommentAnchor>
  ) => {
    const currentRevision = commentRevision(ctx.rootEd);
    for (const [k, v] of target) {
      if (!st.localAnchors.has(k)) continue;
      if (!isAnchorCollapsed(v)) {
        const stream = storedStream(ctx.rootEd, v.root);
        const matched = resolveCommentAnchor(stream, v, {
          allowTier3: false,
          currentRevision: v.revision ?? currentRevision,
          root: v.root,
        });
        if (matched?.tier === 1) {
          st.unresolved.delete(v);
          st.localAnchors.set(
            k,
            v.revision === currentRevision
              ? v
              : Object.freeze({ ...v, revision: currentRevision })
          );
          continue;
        }
      }
      st.localAnchors.set(k, v);
    }
  };

  if (origin === 'history:undo') {
    const entry = st.anchorUndoStack.pop();
    if (entry) {
      mapLocalAnchorsForCommit(ctx, commit, entry.before);
      restoreHistoricAnchors(entry.before);
      st.anchorRedoStack.push(entry);
      notifyAll(ctx, { commit });
      return;
    }
  }
  if (origin === 'history:redo') {
    const entry = st.anchorRedoStack.pop();
    if (entry) {
      mapLocalAnchorsForCommit(ctx, commit, entry.after);
      restoreHistoricAnchors(entry.after);
      st.anchorUndoStack.push(entry);
      notifyAll(ctx, { commit });
      return;
    }
  }

  const beforeAnchors = cloneAnchorMap(st.localAnchors);
  const localAnchorsMapped = mapLocalAnchorsForCommit(ctx, commit);

  const collapsedInThisCommit = new Set<string>();
  for (const [id, afterAnchor] of st.localAnchors) {
    const beforeAnchor = beforeAnchors.get(id);
    if (
      beforeAnchor &&
      !isAnchorCollapsed(beforeAnchor) &&
      isAnchorCollapsed(afterAnchor) &&
      afterAnchor.quote.exact.length > 0
    ) {
      st.lastEncoded.set(afterAnchor, beforeAnchor);
      collapsedInThisCommit.add(id);
      st.carriedCutThreadIds.add(id);
    }
  }

  const localAnchorsCarried = tryCarryCollapsedComments(
    ctx,
    commit,
    st,
    collapsedInThisCommit
  );

  const isHistoric =
    commit.tags.includes('historic') ||
    origin === 'history:undo' ||
    origin === 'history:redo';
  if (!isHistoric && commit.meta.save !== false) {
    const afterAnchors = cloneAnchorMap(st.localAnchors);
    const historyPort = ctx.rootEd.getPort(HistoryReplayPort);
    const undos = historyPort?.getSnapshot?.()?.undos;
    const historyDepth = undos?.length;
    const firstUndoTs = undos?.[0]?.timestamp;
    const lastUndoId = undos?.at(-1)?.id;
    const top = st.anchorUndoStack.at(-1);
    if (historyDepth === 0) {
      // History did not record an entry for this commit.
    } else if (
      historyDepth !== undefined &&
      top &&
      top.historyDepth === historyDepth &&
      ((lastUndoId !== undefined && top.lastUndoId === lastUndoId) ||
        historyDepth === 1 ||
        top.firstUndoTs === firstUndoTs)
    ) {
      top.after = afterAnchors;
    } else {
      st.anchorUndoStack.push({
        after: afterAnchors,
        before: beforeAnchors,
        ...(firstUndoTs !== undefined ? { firstUndoTs } : {}),
        ...(historyDepth !== undefined ? { historyDepth } : {}),
        ...(lastUndoId !== undefined ? { lastUndoId } : {}),
      });
      if (st.anchorUndoStack.length > 200) {
        st.anchorUndoStack.shift();
      }
    }
    st.anchorRedoStack.length = 0;
  }

  const commentRecordsChanged = commit.steps.some(
    (step) =>
      step.kind === 'recordOp' &&
      ['comments', 'commentMessages', 'commentMessageData'].includes(
        step.collection
      )
  );
  const anchorRecordsChanged = commit.steps.some(
    (step) => step.kind === 'recordOp' && step.collection === 'commentAnchors'
  );
  const structuralOrMarkChange = commit.changed.hasAny(
    'structure',
    'properties',
    'replace',
    'marks'
  );
  let spliceTouchedCommentLeaf = false;
  if (
    !localAnchorsMapped &&
    !localAnchorsCarried &&
    !structuralOrMarkChange &&
    !commentRecordsChanged &&
    !anchorRecordsChanged
  ) {
    const readLeafFromDoc = (
      doc: Commit['before'],
      path: Path,
      root: string | undefined
    ): Descendant | null => {
      const docRoot = toDocRoot(root);
      const rootChildren = !docRoot
        ? doc.children
        : doc.roots && Object.hasOwn(doc.roots, docRoot)
          ? (doc.roots[docRoot] ?? [])
          : [];
      let cur: Descendant | undefined = rootChildren[path[0] ?? -1];
      for (let i = 1; i < path.length; i += 1) {
        if (!cur || !isElementNode(cur)) return null;
        cur = cur.children[path[i]];
      }
      return cur ?? null;
    };
    const hasCommentMark = (leaf: Descendant | null): boolean => {
      if (!leaf || !isTextNode(leaf)) return false;
      if (leaf.comment) return true;
      for (const key of Object.keys(leaf)) {
        if (key.startsWith('comment_') && leaf[key]) return true;
      }
      return false;
    };
    for (const step of commit.steps) {
      if (step.kind !== 'spliceText') continue;
      if (
        hasCommentMark(readLeafFromDoc(commit.before, step.path, step.root)) ||
        hasCommentMark(readLeafFromDoc(commit.after, step.path, step.root))
      ) {
        spliceTouchedCommentLeaf = true;
        break;
      }
    }
  }
  const threadsChanged = commentRecordsChanged;
  const anchorsChanged =
    anchorRecordsChanged || localAnchorsMapped || localAnchorsCarried;
  const attachmentsChanged =
    threadsChanged ||
    anchorsChanged ||
    structuralOrMarkChange ||
    spliceTouchedCommentLeaf ||
    Boolean(commit.kitChanged) ||
    commit.docChanged;
  notifyAll(ctx, {
    commit,
    reason: 'editor',
    anchors: anchorsChanged,
    attachments: attachmentsChanged,
    snapshot:
      threadsChanged ||
      anchorsChanged ||
      attachmentsChanged ||
      st.pendingComment !== null,
    threads: threadsChanged,
  });
}

// Bridge external commits (e.g., session swaps, commands.addComment/removeComment/sync) on the root editor.
export function ensureCommitBridge(ctx: CommentsApiContext): void {
  const st = getSessionState(ctx);
  const boundHandle = (commit: Commit) => handleCommit(ctx, commit);
  if (!st.onCommit || ctx.ed === ctx.rootEd) {
    st.onCommit = boundHandle;
  }
  if (
    st.commitUnsub ||
    !(
      st.attachmentListeners.size ||
      st.snapshotListeners.size ||
      st.threadListeners.size ||
      st.anchorListeners.size ||
      ctx.activeListeners.size
    )
  ) {
    return;
  }
  const boundSession = getRawSession(ctx.rootEd);
  st.commitUnsub = ctx.rootEd.subscribeCommit((commit) => {
    if (commit.sessionSwapped) {
      (st.onCommit ?? boundHandle)(commit);
      return;
    }
    if (getRawSession(ctx.rootEd) !== boundSession) return;
    (st.onCommit ?? boundHandle)(commit);
  });
}

export function makeSubscribe<T extends (...args: never[]) => void>(
  ctx: CommentsApiContext,
  pick: (st: SessionCommentsState) => Set<T>
): (listener: T) => () => void {
  return (listener: T): (() => void) => {
    const st = getSessionState(ctx);
    if (EDITOR_INTERNALS.get(ctx.rootEd)?.isDestroyed()) return () => {};
    const set = pick(st);
    if (!st.attachmentListeners.size && !st.threadListeners.size) {
      st.notifiedThreads = new Map(listThreads(ctx).map((t) => [t.id, t]));
    }
    if (!st.attachmentListeners.size) {
      st.notifiedAnchors = new Map(Object.entries(readAnchorsRecord(ctx)));
    }

    set.add(listener);
    ensureCommitBridge(ctx);
    return () => {
      set.delete(listener);
      if (
        st.commitUnsub &&
        ctx.activeListeners.size === 0 &&
        st.threadListeners.size === 0 &&
        st.anchorListeners.size === 0 &&
        st.attachmentListeners.size === 0 &&
        st.snapshotListeners.size === 0
      ) {
        st.commitUnsub();
        st.commitUnsub = null;
      }
    };
  };
}

export function subscribeAttachments(
  ctx: CommentsApiContext,
  listener: (change: AttachmentChange) => void
): () => void {
  if (EDITOR_INTERNALS.get(ctx.rootEd)?.isDestroyed()) return () => {};
  const scoped = toDocRoot(ctx.ed.state.root);
  let previous = readAnchorsRecord(ctx);
  const tracked = new Set<CommentAnchor>();
  const observedRanges =
    observations.get(ctx.rootEd) ?? new WeakMap<CommentAnchor, ObservedRange>();
  observations.set(ctx.rootEd, observedRanges);
  const untrack = (anchor: CommentAnchor) => {
    tracked.delete(anchor);
    const item = observedRanges.get(anchor);
    if (!item) return;
    item.observers -= 1;
    if (item.observers === 0) {
      item.handle.release();
      observedRanges.delete(anchor);
    }
  };
  const track = (anchors: CommentAnchors) => {
    if (ctx.documentView || !readAuthoredChangeBridge(ctx.ed)) return;
    const live = new Set(Object.values(anchors));
    for (const anchor of tracked) if (!live.has(anchor)) untrack(anchor);
    for (const anchor of live) {
      if (tracked.has(anchor) || (scoped && scoped !== anchor.root)) {
        continue;
      }
      let item = observedRanges.get(anchor);
      if (!item) {
        const match = resolveCommentAnchor(
          storedStream(ctx.rootEd, anchor.root),
          anchor,
          { root: anchor.root, currentRevision: commentRevision(ctx.rootEd) }
        );
        if (!match) continue;
        item = { handle: ctx.rootEd.anchor<Range>(match.range), observers: 0 };
        observedRanges.set(anchor, item);
      }
      item.observers += 1;
      tracked.add(anchor);
    }
  };
  track(previous);
  let { schema } = ctx.ed.state;
  const preview = () => readAuthoredChangeBridge(ctx.ed)?.view?.()?.preview;
  const projected = () =>
    new Map(
      Object.entries(readAnchorsRecord(ctx))
        .filter(([, anchor]) => !scoped || scoped === anchor.root)
        .map(([id, anchor]) => [id, commentRangeInView(ctx.ed, anchor)])
    );
  let ranges =
    readAuthoredChangeBridge(ctx.ed) || ctx.documentView ? projected() : null;
  const refresh = (change?: AttachmentChange) => {
    const schemaChanged =
      schema !== ctx.ed.state.schema ||
      Boolean(
        change &&
        getSessionState(ctx).lastHandledCommit?.kitChanged &&
        change.reason === 'editor'
      );
    ({ schema } = ctx.ed.state);
    if (ctx.documentView && !schemaChanged) return;
    const next = readAnchorsRecord(ctx);
    const ids = new Set(
      change?.ids.filter(
        (id) => !scoped || scoped === (next[id] ?? previous[id])?.root
      )
    );
    previous = next;
    track(next);
    if (ranges || preview() || schemaChanged) {
      const current = projected();
      for (const [id, range] of current) {
        if (schemaChanged || (ranges && !sameValue(ranges.get(id), range))) {
          ids.add(id);
        }
      }
      ranges = current;
    }
    if (!ids.size) return;
    const keys = new Set(change?.nodeKeys);
    if (!change || schemaChanged) {
      for (const id of ids) {
        const anchor = next[id];
        if (!anchor) continue;
        const block = readStream(ctx.ed, anchor.root).blocksById.get(
          anchor.start.elementId
        )?.[0];
        for (const leaf of block?.segments ?? []) {
          const key = nodeKey(ctx.ed, leaf.path, anchor.root);
          if (key) keys.add(String(key));
        }
      }
    }
    listener({
      ids: [...ids],
      nodeKeys: [...keys],
      reason: schemaChanged ? 'comments' : (change?.reason ?? 'comments'),
    });
  };
  const unsubscribe = makeSubscribe(
    ctx,
    (st) => st.attachmentListeners
  )(refresh);
  const stopView = subscribeEditorViewState(ctx.ed, () => refresh());
  return () => {
    unsubscribe();
    stopView();
    for (const anchor of tracked) untrack(anchor);
  };
}
