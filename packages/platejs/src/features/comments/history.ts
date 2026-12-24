import { type Editor, HistoryReplayPort, sameValue } from '../../core';
import { EDITOR_INTERNALS } from '../../core/commit-pipeline';
import { resolveCommentAnchor } from '../../interchange/comment-anchor.internal';
import {
  isAdmissibleInitialThread,
  isPlainRecord,
  snapshotComment,
  snapshotThread,
} from './admission';
import { commentRevision, readStream, storedStream } from './anchors';
import { getCommentsEditorRuntime } from './plugin';
import { deleteSharedThread, storeSharedThread } from './shared-threads';
import {
  COMMENT_CREATION_HISTORY_EFFECT,
  COMMENT_RESOLUTION_HISTORY_EFFECT,
  type CommentsApiContext,
  getExternalMutator,
  getSessionState,
  getStoredThread,
  isCrdtStorage,
  isEditorReadOnlyOrRootLocked,
  nextMutationId,
  notifyAll,
  pruneActiveId,
  readAnchorsRecord,
  reportCommitError,
  withDecisionVersion,
  writeComments,
} from './state';
import type {
  CommentCreationHistoryValue,
  CommentMutationRequest,
  CommentMutationResult,
  CommentResolutionHistoryValue,
  CommentThread,
  ExternalCommentMutateDecision,
  HistoryPortWithEffects,
} from './types';

export async function runExternalDecision(
  ctx: CommentsApiContext,
  request: CommentMutationRequest
): Promise<
  | {
      readonly hasExplicitThread: boolean;
      readonly ok: true;
      readonly thread: CommentThread | null;
      readonly version?: number;
    }
  | { readonly ok: false; readonly result: CommentMutationResult<never> }
> {
  const fail = (result: CommentMutationResult<never>) => ({
    ok: false as const,
    result,
  });
  const { signal } = request;
  if (signal?.aborted) return fail({ status: 'aborted' });
  const mutator = getExternalMutator(ctx);
  if (!mutator) {
    return {
      hasExplicitThread: false,
      ok: true,
      thread: request.proposed,
    };
  }
  let decision: ExternalCommentMutateDecision;
  const st = getSessionState(ctx);
  const pending: { id: string; echo?: ExternalCommentMutateDecision } = {
    id: (request.proposed ?? request.previous)?.id ?? '',
  };
  st.inFlight.set(request.mutationId, pending);
  try {
    decision = await mutator(
      Object.freeze({
        ...request,
        ...(request.anchor ? { anchor: snapshotComment(request.anchor) } : {}),
        proposed: request.proposed ? snapshotThread(request.proposed) : null,
      })
    );
  } catch (error) {
    if (!pending.echo) {
      if (signal?.aborted) return fail({ status: 'aborted' });
      throw error;
    }
    decision = pending.echo;
  } finally {
    st.inFlight.delete(request.mutationId);
  }
  if (pending.echo) decision = pending.echo;
  if (decision === false || decision === null) {
    return fail({ status: 'rejected' });
  }
  if (decision && typeof decision === 'object') {
    const rec = decision as Record<string, unknown>;
    if (rec.status === 'aborted' || rec.status === 'stale') {
      return fail({ status: rec.status });
    }
    if (
      rec.status === 'reject' ||
      rec.status === 'rejected' ||
      rec.ok === false
    ) {
      const code =
        typeof rec.code === 'string'
          ? rec.code
          : typeof rec.reason === 'string'
            ? rec.reason
            : undefined;
      return fail({ ...(code ? { code } : {}), status: 'rejected' });
    }
    if (rec.status === 'commit') {
      const hasExplicitThread = 'thread' in rec;
      if (
        hasExplicitThread &&
        isPlainRecord(rec.thread) &&
        (rec.thread.id !== (request.proposed ?? request.previous)?.id ||
          !sameValue(
            rec.thread.target,
            (request.proposed ?? request.previous)?.target
          ))
      ) {
        throw new Error(
          'Comment mutation cannot replace thread identity or target'
        );
      }
      if (
        hasExplicitThread &&
        rec.thread !== null &&
        (!isAdmissibleInitialThread(rec.thread) ||
          rec.thread.id !== (request.proposed ?? request.previous)?.id ||
          !sameValue(
            rec.thread.target,
            (request.proposed ?? request.previous)?.target
          ))
      ) {
        throw new Error('Invalid canonical comment thread');
      }
      return {
        hasExplicitThread,
        ok: true,
        thread: hasExplicitThread
          ? (rec.thread as CommentThread | null)
          : request.proposed,
        version:
          typeof rec.version === 'number'
            ? rec.version
            : (rec.thread as CommentThread | null)?.version,
      };
    }
  }
  return {
    hasExplicitThread: false,
    ok: true,
    thread: request.proposed,
  };
}

function mapDecisionFailureToReplayOutcome(
  result: CommentMutationResult<never>
): { readonly reason: string; readonly status: 'blocked' | 'skipped' } {
  if (result.status === 'rejected') {
    const { code } = result;
    return {
      reason: code ? `comments-${code}` : 'comments-rejected',
      status: 'blocked',
    };
  }
  return {
    reason: `comments-${result.status}`,
    status: 'blocked',
  };
}

async function replayCreationHistory(
  ctx: CommentsApiContext,
  transition: CommentCreationHistoryValue,
  replayCtx?: { readonly direction: 'redo' | 'undo'; readonly editor: Editor }
): Promise<
  | { readonly reason: string; readonly status: 'blocked' | 'skipped' }
  | {
      readonly status: 'applied';
      readonly value: CommentCreationHistoryValue;
    }
> {
  const replayEd = replayCtx?.editor ?? ctx.rootEd;
  const waiting = getSessionState(ctx).mutations.get(transition.threadId);
  if (waiting) await waiting;
  const current = getStoredThread(ctx, transition.threadId) ?? null;
  const isRemoving = transition.value === null;
  if (isRemoving) {
    if (!current || current.messages.length !== 1) {
      return { reason: 'comments-thread-changed', status: 'skipped' };
    }
  } else if (current !== null) {
    return { reason: 'comments-thread-changed', status: 'skipped' };
  }

  let currentAnchor = isRemoving
    ? (readAnchorsRecord(ctx)[transition.threadId] ?? transition.anchor)
    : (transition.anchor ?? readAnchorsRecord(ctx)[transition.threadId]);
  if (!isRemoving && currentAnchor) {
    const stream = storedStream(ctx.rootEd, currentAnchor.root);
    const block = stream.blocksById.get(currentAnchor.start.elementId)?.[0];
    if (
      block &&
      currentAnchor.start.elementId === currentAnchor.end.elementId &&
      block.text === currentAnchor.quote.exact
    ) {
      currentAnchor = {
        ...currentAnchor,
        revision: commentRevision(ctx.rootEd),
      };
    }
  }
  if (isEditorReadOnlyOrRootLocked(ctx, replayEd, currentAnchor?.root)) {
    return { reason: 'read-only', status: 'blocked' };
  }

  const st = getSessionState(ctx);
  const resolved =
    !isRemoving && currentAnchor
      ? resolveCommentAnchor(
          storedStream(ctx.rootEd, currentAnchor.root),
          currentAnchor,
          {
            root: currentAnchor.root,
            currentRevision: commentRevision(ctx.rootEd),
          }
        )
      : null;
  const live = resolved
    ? ctx.rootEd.createRangeAnchor(
        resolved.range.anchor,
        resolved.range.focus,
        currentAnchor?.root
      )
    : null;
  if (!isRemoving && currentAnchor && !isCrdtStorage(ctx)) {
    st.localAnchors.set(transition.threadId, currentAnchor);
  }
  let decision: Awaited<ReturnType<typeof runExternalDecision>>;
  try {
    decision = await runExternalDecision(ctx, {
      actorId: replayEd.userId || ctx.rootEd.userId || 'local',
      ...(!isRemoving && currentAnchor ? { anchor: currentAnchor } : {}),
      mutationId: nextMutationId(ctx),
      operation: isRemoving ? 'removeThread' : 'createThread',
      previous: current,
      proposed: transition.value,
    });
    if (!decision.ok) {
      if (!isRemoving) st.localAnchors.delete(transition.threadId);
      return mapDecisionFailureToReplayOutcome(decision.result);
    }
  } catch (error) {
    EDITOR_INTERNALS.get(ctx.rootEd)
      ?.getRawSession()
      .getActiveHost()
      ?.reportError?.({
        cause: error,
        phase: 'replay',
        source: 'history',
        direction: replayCtx?.direction,
      });
    return { reason: 'comments-mutation-failed', status: 'blocked' };
  } finally {
    live?.destroy();
  }
  const chosen = decision.hasExplicitThread
    ? decision.thread
    : (decision.thread ?? transition.value);
  const nextThread = chosen
    ? withDecisionVersion(chosen, decision.version)
    : null;

  const sessionState = getSessionState(ctx);
  if (isCrdtStorage(ctx)) {
    if (
      !writeComments(
        ctx,
        (tx) => {
          if (nextThread) storeSharedThread(tx, nextThread, currentAnchor);
          else deleteSharedThread(tx, transition.threadId);
        },
        { merge: false, origin: 'comments:api:history', save: false }
      )
    ) {
      return { reason: 'read-only', status: 'blocked' };
    }
    if (!nextThread) pruneActiveId(ctx, transition.threadId);
  } else if (!nextThread) {
    if (decision.version !== undefined) {
      sessionState.tombstones.set(transition.threadId, decision.version);
    }
    sessionState.localThreads.delete(transition.threadId);
    sessionState.localAnchors.delete(transition.threadId);
    sessionState.deletedRecordIds.add(transition.threadId);
    pruneActiveId(ctx, transition.threadId);
  } else {
    sessionState.tombstones.delete(transition.threadId);
    sessionState.deletedRecordIds.delete(transition.threadId);
    sessionState.localThreads.set(transition.threadId, nextThread);
    if (currentAnchor) {
      sessionState.localAnchors.set(transition.threadId, currentAnchor);
      ctx.ensureCommitBridge();
    }
  }
  notifyAll(ctx);
  return {
    status: 'applied',
    value: {
      ...(currentAnchor ? { anchor: currentAnchor } : {}),
      previous: current,
      threadId: transition.threadId,
      value: nextThread,
    },
  };
}

async function replayResolutionHistory(
  ctx: CommentsApiContext,
  transition: CommentResolutionHistoryValue,
  replayCtx?: { readonly direction: 'redo' | 'undo'; readonly editor: Editor }
): Promise<
  | { readonly reason: string; readonly status: 'blocked' | 'skipped' }
  | {
      readonly status: 'applied';
      readonly value: CommentResolutionHistoryValue;
    }
> {
  const replayEd = replayCtx?.editor ?? ctx.rootEd;
  const waiting = getSessionState(ctx).mutations.get(transition.threadId);
  if (waiting) await waiting;
  const current = getStoredThread(ctx, transition.threadId) ?? null;
  if (!current || !sameValue(current.resolution, transition.previous)) {
    return { reason: 'comments-resolution-changed', status: 'skipped' };
  }
  const anchor = readAnchorsRecord(ctx)[transition.threadId];
  if (isEditorReadOnlyOrRootLocked(ctx, replayEd, anchor?.root)) {
    return { reason: 'read-only', status: 'blocked' };
  }
  const proposed: CommentThread = {
    ...current,
    resolution: transition.value,
    resolved: transition.value !== null,
  };
  let decision: Awaited<ReturnType<typeof runExternalDecision>>;
  try {
    decision = await runExternalDecision(ctx, {
      actorId: replayEd.userId || ctx.rootEd.userId || 'local',
      mutationId: nextMutationId(ctx),
      operation: transition.value ? 'resolve' : 'reopen',
      previous: current,
      proposed,
    });
  } catch (error) {
    EDITOR_INTERNALS.get(ctx.rootEd)
      ?.getRawSession()
      .getActiveHost()
      ?.reportError?.({
        cause: error,
        phase: 'replay',
        source: 'history',
        direction: replayCtx?.direction,
      });
    return { reason: 'comments-mutation-failed', status: 'blocked' };
  }
  if (!decision.ok) {
    return mapDecisionFailureToReplayOutcome(decision.result);
  }
  const latest = getStoredThread(ctx, transition.threadId);
  if (!latest || !sameValue(latest.resolution, transition.previous)) {
    return { reason: 'comments-resolution-changed', status: 'skipped' };
  }
  const nextResolution = decision.thread
    ? decision.thread.resolution
    : transition.value;
  const nextThread = withDecisionVersion(
    {
      ...latest,
      resolution: nextResolution,
      resolved: nextResolution !== null,
    },
    decision.version
  );
  const sessionState = getSessionState(ctx);
  sessionState.deletedRecordIds.delete(transition.threadId);
  if (isCrdtStorage(ctx)) {
    if (
      !writeComments(ctx, (tx) => storeSharedThread(tx, nextThread, anchor), {
        merge: false,
        origin: 'comments:api:history',
        save: false,
      })
    ) {
      return { reason: 'read-only', status: 'blocked' };
    }
  } else sessionState.localThreads.set(transition.threadId, nextThread);
  if (nextThread.resolution !== null || nextThread.resolved) {
    pruneActiveId(ctx, transition.threadId);
  }
  notifyAll(ctx);
  return {
    status: 'applied',
    value: {
      previous: current.resolution,
      threadId: transition.threadId,
      value: nextThread.resolution,
    },
  };
}

function getHistoryPort(
  ctx: CommentsApiContext
): HistoryPortWithEffects | null {
  const port: HistoryPortWithEffects | undefined =
    ctx.rootEd.getPort(HistoryReplayPort);
  if (
    !port ||
    typeof port.register !== 'function' ||
    typeof port.record !== 'function'
  ) {
    return null;
  }
  return port;
}

export function ensureHistoryRegistered(
  ctx: CommentsApiContext
): HistoryPortWithEffects | null {
  if (ctx.ed !== ctx.rootEd) {
    getCommentsEditorRuntime(ctx.rootEd);
    return getHistoryPort(ctx);
  }
  const port = getHistoryPort(ctx);
  if (!port) {
    ctx.disposeCreationHistory?.();
    ctx.disposeCreationHistory = null;
    ctx.disposeResolutionHistory?.();
    ctx.disposeResolutionHistory = null;
    ctx.registeredHistoryPort = null;
    return null;
  }
  if (ctx.registeredHistoryPort === port) return port;
  ctx.disposeCreationHistory?.();
  ctx.disposeResolutionHistory?.();
  ctx.disposeCreationHistory =
    port.register?.(COMMENT_CREATION_HISTORY_EFFECT, {
      replay: (value, replayCtx) =>
        replayCreationHistory(ctx, value, replayCtx),
    }) ?? null;
  ctx.disposeResolutionHistory =
    port.register?.(COMMENT_RESOLUTION_HISTORY_EFFECT, {
      replay: (value, replayCtx) =>
        replayResolutionHistory(ctx, value, replayCtx),
    }) ?? null;
  ctx.registeredHistoryPort = port;
  return port;
}

export function recordCommentHistory(
  ctx: CommentsApiContext,
  effect: unknown,
  value: CommentCreationHistoryValue | CommentResolutionHistoryValue
): void {
  const port = ensureHistoryRegistered(ctx);
  if (!port) return;
  const ownerLens = ctx.scope?.findLast((entry) => entry.lens)?.lens;
  port.record?.(effect, value, {
    visible: (viewer) => {
      const lens = EDITOR_INTERNALS.get(viewer)
        ?.getViewScopeChain?.()
        .findLast((entry) => entry.lens)?.lens;
      if (!lens) return true;
      if (lens !== ownerLens) return false;
      const anchor =
        readAnchorsRecord(ctx)[value.threadId] ??
        ('anchor' in value ? value.anchor : undefined);
      if (!anchor) return 'unavailable';
      const stream = readStream(viewer, anchor.root);
      return (
        (stream.blocksById.has(anchor.start.elementId) &&
          stream.blocksById.has(anchor.end.elementId)) ||
        'unavailable'
      );
    },
  });
  try {
    ctx.ed.tx((tx) => tx.effects.emit(effect, value), {
      origin: 'comments:api:history',
      save: false,
    });
  } catch (error) {
    reportCommitError(ctx, error);
  }
}
