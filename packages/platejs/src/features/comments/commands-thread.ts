import { cloneValue, isSafeObjectKey, recordGet } from '../../core';
import { getRawSession } from '../../core/commit-pipeline';
import {
  getCommentBodyText,
  isPlainJsonValue,
  isPlainRecord,
  normalizeCommentBody,
  snapshotThread,
} from './admission';
import { recordCommentHistory, runExternalDecision } from './history';
import { clearCommentMarksForThread } from './outcomes';
import { deleteSharedThread, storeSharedThread } from './shared-threads';
import {
  allocateMessageId,
  COMMENT_RESOLUTION_HISTORY_EFFECT,
  type CommentsApiContext,
  enqueue,
  getSessionState,
  getStoredThread,
  invalidRes,
  isCrdtStorage,
  isEditorReadOnlyOrRootLocked,
  nextMutationId,
  notifyAll,
  pruneActiveId,
  readAnchorsRecord,
  resolveHistoryMode,
  staleRes,
  withDecisionVersion,
  writeComments,
} from './state';
import type {
  CommentBodyValue,
  CommentData,
  CommentMessage,
  CommentMutationOptions,
  CommentMutationResult,
  CommentOperation,
  CommentResolution,
  CommentResolutionHistoryValue,
  CommentThread,
  NotifyScope,
} from './types';

function runThreadMutation<T>(
  ctx: CommentsApiContext,
  cfg: {
    readonly buildProposed: (existing: CommentThread | undefined) =>
      | { readonly ok: false; readonly result: CommentMutationResult<T> }
      | {
          readonly ok: true;
          readonly previous: CommentThread | null;
          readonly proposed: CommentThread | null;
          readonly value: T;
        };
    readonly mergeLatest?: (
      latest: CommentThread | undefined,
      decided: CommentThread | null,
      version: number | undefined,
      hasExplicitThread: boolean
    ) =>
      | { readonly ok: false; readonly result: CommentMutationResult<T> }
      | { readonly ok: true; readonly next: CommentThread | null };
    readonly notify?: NotifyScope;
    readonly operation: Exclude<CommentOperation, 'createThread'>;
    readonly opts?: CommentMutationOptions;
    readonly origin: string;
    readonly threadId: string;
  }
): Promise<CommentMutationResult<T>> {
  return enqueue<T>(ctx, cfg.threadId, cfg.opts?.signal, async () => {
    if (!ctx.rootEd.kit.pluginsByKey.has('comments')) {
      return { status: 'stale' };
    }
    if (cfg.opts?.signal?.aborted) return { status: 'aborted' };
    if (!cfg.threadId || !isSafeObjectKey(cfg.threadId)) {
      return { reason: 'invalid-id', status: 'invalid' };
    }
    const startSession = getRawSession(ctx.rootEd);
    const initialAnchor = readAnchorsRecord(ctx)[cfg.threadId];
    if (isEditorReadOnlyOrRootLocked(ctx, ctx.ed, initialAnchor?.root)) {
      return { status: 'rejected' };
    }
    const existing = getStoredThread(ctx, cfg.threadId);
    const built = cfg.buildProposed(existing);
    if (!built.ok) return built.result;

    const decision = await runExternalDecision(ctx, {
      actorId: ctx.ed.userId || 'local',
      mutationId: nextMutationId(ctx),
      operation: cfg.operation,
      previous: built.previous,
      proposed: built.proposed,
      ...(cfg.opts?.signal ? { signal: cfg.opts.signal } : {}),
    });
    if (!decision.ok) return decision.result;
    if (
      !ctx.rootEd.kit.pluginsByKey.has('comments') ||
      getRawSession(ctx.rootEd) !== startSession
    ) {
      return { status: 'stale' };
    }

    const anchor = readAnchorsRecord(ctx)[cfg.threadId];
    if (isEditorReadOnlyOrRootLocked(ctx, ctx.ed, anchor?.root)) {
      return { status: 'rejected' };
    }

    const latest = getStoredThread(ctx, cfg.threadId);
    if (
      latest?.version !== undefined &&
      decision.version !== undefined &&
      latest.version > decision.version
    ) {
      return { status: 'stale' };
    }
    if (cfg.opts?.signal?.aborted && !decision.hasExplicitThread) {
      return { status: 'aborted' };
    }
    let nextThread: CommentThread | null;
    if (
      decision.hasExplicitThread &&
      decision.thread === null &&
      built.proposed !== null
    ) {
      nextThread = null;
    } else if (cfg.mergeLatest) {
      const merged = cfg.mergeLatest(
        latest,
        decision.thread,
        decision.version,
        decision.hasExplicitThread
      );
      if (!merged.ok) return merged.result;
      nextThread = merged.next;
    } else {
      const chosen = decision.hasExplicitThread
        ? decision.thread
        : (decision.thread ?? built.proposed);
      nextThread = chosen
        ? withDecisionVersion(chosen, decision.version)
        : null;
    }

    const sessionState = getSessionState(ctx);
    if (!nextThread && decision.version !== undefined) {
      sessionState.tombstones.set(cfg.threadId, decision.version);
    }
    const hasDocRecord =
      recordGet(ctx.ed, 'comments', cfg.threadId) !== undefined;
    const historyMode = resolveHistoryMode(ctx, cfg.opts?.history);
    if (isCrdtStorage(ctx) || hasDocRecord) {
      const committed = writeComments(
        ctx,
        (tx) => {
          if (!nextThread) {
            clearCommentMarksForThread(tx, ctx.ed, cfg.threadId, anchor?.root);
            deleteSharedThread(tx, cfg.threadId);
            tx.deleteRecord('commentAnchors', cfg.threadId);
          } else if (isCrdtStorage(ctx)) {
            storeSharedThread(tx, nextThread, anchor);
          } else tx.setRecord('comments', cfg.threadId, nextThread);
        },
        {
          merge: false,
          origin: cfg.origin,
          ...(isCrdtStorage(ctx) ||
          historyMode === 'skip' ||
          (cfg.operation !== 'resolve' && cfg.operation !== 'reopen')
            ? { save: false }
            : {}),
        }
      );
      if (!committed) return { status: 'rejected' };
    }
    if (isCrdtStorage(ctx)) {
      sessionState.localThreads.delete(cfg.threadId);
      sessionState.localAnchors.delete(cfg.threadId);
      sessionState.deletedRecordIds.delete(cfg.threadId);
      if (
        !nextThread ||
        nextThread.resolution !== null ||
        nextThread.resolved
      ) {
        pruneActiveId(ctx, cfg.threadId);
      }
    } else if (!nextThread) {
      sessionState.localThreads.delete(cfg.threadId);
      sessionState.localAnchors.delete(cfg.threadId);
      sessionState.deletedRecordIds.add(cfg.threadId);
      pruneActiveId(ctx, cfg.threadId);
    } else {
      sessionState.deletedRecordIds.delete(cfg.threadId);
      sessionState.localThreads.set(cfg.threadId, snapshotThread(nextThread));
      if (nextThread.resolution !== null || nextThread.resolved) {
        pruneActiveId(ctx, cfg.threadId);
      }
    }
    if (
      nextThread &&
      (isCrdtStorage(ctx) || !hasDocRecord) &&
      (cfg.operation === 'resolve' || cfg.operation === 'reopen') &&
      historyMode === 'record'
    ) {
      recordCommentHistory(ctx, COMMENT_RESOLUTION_HISTORY_EFFECT, {
        previous: built.previous?.resolution ?? null,
        threadId: cfg.threadId,
        value: nextThread.resolution,
      } satisfies CommentResolutionHistoryValue);
    }
    notifyAll(ctx, nextThread ? cfg.notify : undefined);
    return { status: 'applied', value: built.value };
  });
}

export function editThreadMessage(
  ctx: CommentsApiContext,
  threadId: string,
  messageId: string,
  body: CommentBodyValue | string,
  opts?: CommentMutationOptions
): Promise<CommentMutationResult> {
  const now = new Date().toISOString();
  const bodyValue = normalizeCommentBody(body);
  return runThreadMutation<undefined>(ctx, {
    buildProposed: (existing) => {
      if (!existing) return invalidRes('thread-not-found');
      if (!existing.messages.some((m) => m.id === messageId)) {
        return invalidRes('message-not-found');
      }
      const nextMessages = existing.messages.map((m) =>
        m.id === messageId ? { ...m, body: bodyValue, editedAt: now } : m
      );
      const proposed: CommentThread = {
        ...existing,
        ...(existing.messages[0]?.id === messageId
          ? { body: getCommentBodyText(bodyValue) }
          : {}),
        messages: nextMessages,
      };
      return { ok: true, previous: existing, proposed, value: undefined };
    },
    mergeLatest: (latest, decided, version) => {
      if (!latest || !latest.messages.some((m) => m.id === messageId)) {
        return staleRes();
      }
      const decidedMsg = decided?.messages.find((m) => m.id === messageId);
      const mergedMessages = latest.messages.map((m) =>
        m.id === messageId
          ? (decidedMsg ?? { ...m, body: bodyValue, editedAt: now })
          : m
      );
      const merged: CommentThread = {
        ...latest,
        ...(latest.messages[0]?.id === messageId
          ? {
              body: getCommentBodyText(
                decidedMsg ? decidedMsg.body : bodyValue
              ),
            }
          : {}),
        messages: mergedMessages,
      };
      return { ok: true, next: withDecisionVersion(merged, version) };
    },
    notify: { anchors: false, attachments: false, snapshot: false },
    operation: 'edit',
    opts,
    origin: 'comments:api:edit',
    threadId,
  });
}

export function setThreadResolution(
  ctx: CommentsApiContext,
  threadId: string,
  resolved: boolean,
  opts?: CommentMutationOptions
): Promise<CommentMutationResult> {
  const resolution: CommentResolution = resolved
    ? { resolvedAt: new Date().toISOString(), userId: ctx.ed.userId ?? null }
    : null;
  const effectiveOpts: CommentMutationOptions = {
    ...opts,
    history: resolveHistoryMode(ctx, opts?.history) ?? 'record',
  };
  return runThreadMutation<undefined>(ctx, {
    buildProposed: (existing) =>
      existing && Boolean(existing.resolution || existing.resolved) === resolved
        ? invalidRes(resolved ? 'thread-resolved' : 'not-resolved')
        : existing
          ? {
              ok: true,
              previous: existing,
              proposed: { ...existing, resolution, resolved },
              value: undefined,
            }
          : invalidRes('thread-not-found'),
    mergeLatest: (latest, decided, version) =>
      latest
        ? {
            ok: true,
            next: withDecisionVersion(
              {
                ...latest,
                resolution: decided?.resolution ?? resolution,
                resolved: decided?.resolved ?? resolved,
              },
              version
            ),
          }
        : staleRes(),
    operation: resolved ? 'resolve' : 'reopen',
    opts: effectiveOpts,
    origin: resolved ? 'comments:api:resolve' : 'comments:api:reopen',
    threadId,
  });
}

export function removeThread(
  ctx: CommentsApiContext,
  threadId: string,
  opts?: CommentMutationOptions
): Promise<CommentMutationResult> {
  return runThreadMutation<undefined>(ctx, {
    buildProposed: (existing) =>
      !existing && ctx.hasLens
        ? invalidRes('thread-not-found')
        : {
            ok: true,
            previous: existing ?? null,
            proposed: null,
            value: undefined,
          },
    mergeLatest: () => ({ ok: true, next: null }),
    operation: 'removeThread',
    opts,
    origin: 'comments:api:remove-thread',
    threadId,
  });
}

export function removeThreadMessage(
  ctx: CommentsApiContext,
  threadId: string,
  messageId: string,
  opts?: CommentMutationOptions
): Promise<CommentMutationResult> {
  return runThreadMutation<undefined>(ctx, {
    buildProposed: (existing) => {
      if (!existing) return invalidRes('thread-not-found');
      if (!existing.messages.some((m) => m.id === messageId)) {
        return invalidRes('message-not-found');
      }
      const nextMessages = existing.messages.filter((m) => m.id !== messageId);
      const proposed: CommentThread | null =
        nextMessages.length === 0
          ? null
          : {
              ...existing,
              ...(existing.messages[0]?.id === messageId
                ? { body: getCommentBodyText(nextMessages[0].body) }
                : {}),
              messages: nextMessages,
            };
      return { ok: true, previous: existing, proposed, value: undefined };
    },
    mergeLatest: (latest, decided, version, hasExplicitThread) => {
      if (!latest || !latest.messages.some((m) => m.id === messageId)) {
        return staleRes();
      }
      const remaining = latest.messages.filter((m) => m.id !== messageId);
      if (remaining.length === 0) {
        return {
          ok: true,
          next:
            hasExplicitThread && decided
              ? withDecisionVersion(decided, version)
              : null,
        };
      }
      const defaultBody =
        latest.messages[0]?.id === messageId
          ? getCommentBodyText(remaining[0].body)
          : latest.body;
      if (decided) {
        const decidedIds = new Set(decided.messages.map((m) => m.id));
        const concurrentReplies = remaining.filter(
          (m) => !decidedIds.has(m.id)
        );
        return {
          ok: true,
          next: withDecisionVersion(
            {
              ...latest,
              ...decided,
              body: decided.body ?? defaultBody,
              messages:
                concurrentReplies.length > 0
                  ? [...decided.messages, ...concurrentReplies]
                  : decided.messages,
            },
            version
          ),
        };
      }
      return {
        ok: true,
        next: withDecisionVersion(
          { ...latest, body: defaultBody, messages: remaining },
          version
        ),
      };
    },
    notify: { anchors: false, attachments: false },
    operation: 'removeMessage',
    opts,
    origin: 'comments:api:remove-message',
    threadId,
  });
}

export function replyToThread(
  ctx: CommentsApiContext,
  threadId: string,
  body: CommentBodyValue | string,
  opts?: CommentMutationOptions & { data?: CommentData }
): Promise<CommentMutationResult> {
  const now = new Date().toISOString();
  const bodyValue = normalizeCommentBody(body);
  const actor = ctx.ed.userId || 'local';
  let createdMsg: CommentMessage | null = null;
  return runThreadMutation<undefined>(ctx, {
    buildProposed: (existing) => {
      if (!existing) return invalidRes('thread-not-found');
      if (existing.resolution !== null || existing.resolved) {
        return invalidRes('thread-resolved');
      }
      const messageId = allocateMessageId(ctx, threadId, existing.messages);
      createdMsg = {
        body: bodyValue,
        ...(opts?.data ? { data: cloneValue(opts.data) } : {}),
        createdAt: now,
        id: messageId,
        userId: actor,
      };
      return {
        ok: true,
        previous: existing,
        proposed: {
          ...existing,
          messages: [...existing.messages, createdMsg],
        },
        value: undefined,
      };
    },
    mergeLatest: (latest, decided, version) => {
      if (
        !latest ||
        !createdMsg ||
        latest.resolution !== null ||
        latest.resolved
      ) {
        return staleRes();
      }
      const msgToAdd =
        decided?.messages.find((m) => m.id === createdMsg?.id) ?? createdMsg;
      const mergedMessages = latest.messages.some((m) => m.id === msgToAdd.id)
        ? latest.messages
        : [...latest.messages, msgToAdd];
      return {
        ok: true,
        next: withDecisionVersion(
          { ...latest, messages: mergedMessages },
          version
        ),
      };
    },
    notify: { anchors: false, attachments: false, snapshot: false },
    operation: 'reply',
    opts,
    origin: 'comments:api:reply',
    threadId,
  });
}

export function setThreadData(
  ctx: CommentsApiContext,
  threadId: string,
  data: CommentData | null | undefined,
  opts?: CommentMutationOptions & Readonly<{ messageId?: string }>
): Promise<CommentMutationResult> {
  if (data != null && (!isPlainRecord(data) || !isPlainJsonValue(data))) {
    return Promise.resolve({ reason: 'invalid-data', status: 'invalid' });
  }
  const normalizedData = data ?? undefined;
  return runThreadMutation<undefined>(ctx, {
    buildProposed: (existing) => {
      if (!existing) return invalidRes('thread-not-found');
      if (
        opts?.messageId &&
        !existing.messages.some((m) => m.id === opts.messageId)
      ) {
        return invalidRes('message-not-found');
      }
      const proposed: CommentThread = opts?.messageId
        ? {
            ...existing,
            messages: existing.messages.map((m) =>
              m.id === opts.messageId ? { ...m, data: normalizedData } : m
            ),
          }
        : { ...existing, data: normalizedData };
      return { ok: true, previous: existing, proposed, value: undefined };
    },
    mergeLatest: (latest, decided, version) => {
      if (!latest) return staleRes();
      if (opts?.messageId) {
        if (!latest.messages.some((m) => m.id === opts.messageId)) {
          return staleRes();
        }
        const decidedMsg = decided?.messages.find(
          (m) => m.id === opts.messageId
        );
        const nextData = decidedMsg ? decidedMsg.data : normalizedData;
        return {
          ok: true,
          next: withDecisionVersion(
            {
              ...latest,
              messages: latest.messages.map((m) =>
                m.id === opts.messageId ? { ...m, data: nextData } : m
              ),
            },
            version
          ),
        };
      }
      return {
        ok: true,
        next: withDecisionVersion(
          { ...latest, data: decided ? decided.data : normalizedData },
          version
        ),
      };
    },
    notify: { anchors: false, attachments: false, snapshot: false },
    operation: 'setData',
    opts,
    origin: 'comments:api:set-data',
    threadId,
  });
}

export function discardOrphanAnchor(
  ctx: CommentsApiContext,
  id: string
): 'discarded' | 'missing' {
  const st = getSessionState(ctx);
  if (getStoredThread(ctx, id) || !st.localAnchors.delete(id)) {
    return 'missing';
  }
  notifyAll(ctx, { threads: false });
  return 'discarded';
}
