import {
  type Editor,
  ends,
  getPluginStore,
  historyOf,
  type NodeKey,
  type Point,
  type Receipt,
  recordDelete,
  recordGet,
  recordSet,
  type Selection,
  span,
  type Span,
} from '../../core';
import {
  cloneJsonValue,
  hasCommentBodyText,
  isPlainJsonValue,
  isPlainRecord,
  isValidCommentAnchor,
  isValidCommentThread,
  isValidCommentVersion,
  normalizeCommentBody,
  sameIssuesList,
  sameJsonValue,
  sameStringList,
  snapshotComment,
  snapshotThread,
} from './admission';
import {
  elementIdAtSpan,
  encodeCommentAnchor,
  resolveCommentAnchorSpan,
  textInSpan,
} from './anchors';
import { createCommentsCrdtStore, type CrdtWriteHint } from './crdt-store';
import {
  addCommentIdToMarkRange,
  addSimpleCommentRecord,
  COMMENT_ANCHORS_COLLECTION,
  COMMENT_MARK,
  COMMENT_MESSAGES_COLLECTION,
  COMMENT_THREADS_COLLECTION,
  commentIdsAtLocation,
  findMarkedSpanForComment,
  isSpanLike,
  nextMonotonicCreatedAt,
  normalizeExternalDecision,
  normalizeIdList,
  readActorId,
  readPluginConfig,
  remapPendingSpan,
  removeCommentIdFromDoc,
  removeSimpleCommentRecord,
  resolveChangeAttachment,
  resolveCreateTargetRange,
  seedInitialComments,
  selectionSpan,
  stripInlineMessagesForCrdt,
} from './runtime-helpers';
import type {
  AttachmentChange,
  CommentAnchor,
  CommentAnchors,
  CommentAttachment,
  CommentBodyValue,
  CommentCreateOptions,
  CommentData,
  CommentHistoryMode,
  CommentInvalidReason,
  CommentMessage,
  CommentMutationOptions,
  CommentMutationRequest,
  CommentMutationResult,
  CommentOperation,
  CommentRemoteUpdate,
  CommentsChange,
  CommentsLoadIssue,
  CommentsSnapshot,
  CommentThread,
  CreateCommentThreadInput,
  NotifyScope,
  PendingComment,
} from './types';

export {
  COMMENT_ANCHORS_COLLECTION,
  COMMENT_MARK,
  COMMENT_MESSAGES_COLLECTION,
  COMMENT_THREADS_COLLECTION,
};

export interface CommentsEditorRuntime {
  activeIds(): readonly string[];
  anchors(): CommentAnchors;
  applyRemote(input: CommentRemoteUpdate): boolean;
  attachment(id: string): CommentAttachment | null;
  begin(opts?: Span | Readonly<{ range?: Span }>): boolean;
  cancel(): void;
  create(
    body: CommentBodyValue | string,
    opts?: CommentCreateOptions
  ): Promise<CommentMutationResult<string>>;
  createThread(
    input: CreateCommentThreadInput
  ): Promise<CommentMutationResult<string>>;
  discardOrphan(id: string): string;
  edit(
    threadId: string,
    messageId: string,
    body: CommentBodyValue | string,
    opts?: CommentMutationOptions
  ): Promise<CommentMutationResult>;
  getSnapshot(): CommentsSnapshot;
  getThread(id: string): CommentThread | undefined;
  getThreads(): readonly CommentThread[];
  idsAt(
    location: Point | Span | Selection | NodeKey | string | null
  ): readonly string[];
  onCommit(receipt: Receipt): void;
  pendingRange(): Span | null;
  removeMessage(
    threadId: string,
    messageId: string,
    opts?: CommentMutationOptions
  ): Promise<CommentMutationResult>;
  removeThread(
    threadId: string,
    opts?: CommentMutationOptions
  ): Promise<CommentMutationResult>;
  reopen(
    threadId: string,
    opts?: CommentMutationOptions
  ): Promise<CommentMutationResult>;
  reply(
    threadId: string,
    body: CommentBodyValue | string,
    opts?: CommentMutationOptions & { data?: CommentData }
  ): Promise<CommentMutationResult>;
  resolve(
    threadId: string,
    opts?: CommentMutationOptions
  ): Promise<CommentMutationResult>;
  setActive(ids: readonly string[] | string | null): void;
  setData(
    threadId: string,
    data: CommentData | null | undefined,
    opts?: CommentMutationOptions & Readonly<{ messageId?: string }>
  ): Promise<CommentMutationResult>;
  subscribeActive(listener: () => void): () => void;
  subscribeAnchors(listener: () => void): () => void;
  subscribeAttachments(
    listener: (change: AttachmentChange) => void
  ): () => void;
  subscribeSnapshot(listener: () => void): () => void;
  subscribeThread(id: string, listener: () => void): () => void;
  subscribeThreads(listener: (change: CommentsChange) => void): () => void;
}

const runtimes = new WeakMap<object, CommentsEditorRuntime>();

const runtimeKeyOf = (editor: Editor): object => {
  try {
    return getPluginStore(editor, COMMENT_MARK);
  } catch {
    return editor;
  }
};

function createCommentsEditorRuntime(editor: Editor): CommentsEditorRuntime {
  const cfg = readPluginConfig(editor);
  const localThreads = new Map<string, CommentThread>();
  const localAnchors = new Map<string, CommentAnchor>();
  const loadIssues: CommentsLoadIssue[] = [];
  const tombstones = new Map<string, number>();

  const liveAnchors = new Map<string, ReturnType<Editor['doc']['anchor']>>();
  const activeListeners = new Set<() => void>();
  const anchorListeners = new Set<() => void>();
  const attachmentListeners = new Set<(change: AttachmentChange) => void>();
  const snapshotListeners = new Set<() => void>();
  const threadListeners = new Set<(change: CommentsChange) => void>();
  const singleThreadListeners = new Map<string, Set<() => void>>();

  let activeIdsState: readonly string[] = [];
  let pendingComment: PendingComment | null = null;
  let pendingAnchor: CommentAnchor | null = null;
  let pendingRangeState: Span | null = null;
  let lastSnapshot: CommentsSnapshot | null = null;

  const isCrdt = (): boolean => cfg.storage === 'crdt';
  const crdt = createCommentsCrdtStore(editor, isCrdt);
  const nextId = (prefix: string): string =>
    crdt.nextId(prefix, new Set(localThreads.keys()));
  const readThreadsMap = (): Map<string, CommentThread> =>
    crdt.readThreadsMap(localThreads);
  const readAnchorsMap = (): Map<string, CommentAnchor> =>
    crdt.readAnchorsMap(localAnchors);
  const getKnownThreadIdList = (): readonly string[] => {
    if (!isCrdt()) return [...localThreads.keys()];
    const out = new Set<string>(localThreads.keys());
    for (const id of crdt.getKnownThreadIds()) out.add(id);
    return [...out];
  };

  if (cfg.initialComments) {
    seedInitialComments(
      editor,
      cfg.initialComments,
      isCrdt(),
      localThreads,
      localAnchors,
      loadIssues
    );
    for (const t of localThreads.values()) crdt.noteLocalThread(t);
  }

  const getThread = (id: string): CommentThread | undefined => {
    if (isCrdt()) {
      const assembled = crdt.getThread(id);
      if (assembled) return assembled;
    }
    return localThreads.get(id);
  };

  const getAnchor = (id: string): CommentAnchor | undefined => {
    if (isCrdt()) {
      const rec = recordGet(editor.state, COMMENT_ANCHORS_COLLECTION, id);
      if (isValidCommentAnchor(rec)) return rec;
    }
    return localAnchors.get(id);
  };

  const attachment = (id: string): CommentAttachment | null => {
    const thread = getThread(id);
    if (!thread) return null;
    if (thread.target.type === 'change') {
      return resolveChangeAttachment(editor, thread.target);
    }

    const liveAnchor = liveAnchors.get(id);
    if (liveAnchor) {
      const located = editor.doc.locate(liveAnchor);
      if (!located.conflicts.includes('wrong-session')) {
        const first = located.pieces[0];
        const last = located.pieces.at(-1);
        if (first && last) {
          const f = ends(first);
          const l = ends(last);
          if (f.root === l.root && l.to > f.from) {
            const liveRange = span(f.from, l.to, f.root);
            return {
              type: 'range',
              status: 'attached',
              range: liveRange,
              quote: textInSpan(editor, liveRange),
              elementId: elementIdAtSpan(editor, liveRange),
            };
          }
        }
        return { type: 'range', status: 'unavailable' };
      }
    }

    const markedRange = findMarkedSpanForComment(editor, id);
    if (markedRange) {
      return {
        type: 'range',
        status: 'attached',
        range: markedRange,
        quote: textInSpan(editor, markedRange),
        elementId: elementIdAtSpan(editor, markedRange),
      };
    }

    const anchor = getAnchor(id);
    const resolvedAnchor = anchor
      ? resolveCommentAnchorSpan(editor, anchor)
      : null;
    if (resolvedAnchor) {
      return {
        type: 'range',
        status: 'attached',
        range: resolvedAnchor,
        quote: textInSpan(editor, resolvedAnchor),
        elementId: elementIdAtSpan(editor, resolvedAnchor),
      };
    }
    return { type: 'range', status: 'unavailable' };
  };

  const computeSnapshot = (): CommentsSnapshot => {
    const threads = readThreadsMap();
    const threadIds = [...threads.keys()];
    const visibleThreadIds = threadIds.filter((id) => {
      const att = attachment(id);
      if (!att) return false;
      return att.type === 'range'
        ? att.status === 'attached'
        : att.status !== 'unavailable';
    });
    const next: CommentsSnapshot = Object.freeze({
      issues: Object.freeze([...loadIssues]),
      pending: pendingComment,
      threadIds: Object.freeze(threadIds),
      visibleThreadIds: Object.freeze(visibleThreadIds),
    });
    if (
      lastSnapshot &&
      sameStringList(lastSnapshot.threadIds, next.threadIds) &&
      sameStringList(lastSnapshot.visibleThreadIds, next.visibleThreadIds) &&
      sameIssuesList(lastSnapshot.issues, next.issues) &&
      lastSnapshot.pending?.id === next.pending?.id &&
      lastSnapshot.pending?.excerpt === next.pending?.excerpt
    ) {
      return lastSnapshot;
    }
    lastSnapshot = next;
    return next;
  };

  const notify = (ids: readonly string[], scope: NotifyScope = {}): void => {
    const uniqueIds = [...new Set(ids)];
    if (scope.threads) {
      for (const listener of threadListeners) {
        listener({ ids: uniqueIds });
      }
      for (const id of uniqueIds) {
        const listeners = singleThreadListeners.get(id);
        if (!listeners) continue;
        for (const listener of listeners) listener();
      }
    }
    if (scope.anchors) {
      for (const listener of anchorListeners) listener();
    }
    if (scope.attachments) {
      const change: AttachmentChange = {
        ids: uniqueIds,
        reason: scope.reason ?? 'comments',
        nodeKeys: [],
      };
      for (const listener of attachmentListeners) listener(change);
    }
    if (scope.snapshot) {
      computeSnapshot();
      for (const listener of snapshotListeners) listener();
    }
  };

  const writeThreadAndAnchor = (
    thread: CommentThread | null,
    threadId: string,
    anchor: CommentAnchor | undefined,
    range: Span | null,
    historyMode: CommentHistoryMode,
    hint?: CrdtWriteHint
  ): void => {
    if (isCrdt()) {
      crdt.write(thread, threadId, anchor, range, historyMode, hint);
      return;
    }
    const meta =
      historyMode === 'skip'
        ? { save: false, tags: ['comments'] }
        : { tags: ['comments'] };
    if (thread === null) {
      localThreads.delete(threadId);
      localAnchors.delete(threadId);
    } else {
      const frozen = snapshotThread(thread);
      localThreads.set(threadId, frozen);
      crdt.noteLocalThread(frozen);
      if (anchor) localAnchors.set(threadId, snapshotComment(anchor));
    }
    if (range && thread !== null) {
      editor.update((tx) => {
        addCommentIdToMarkRange(tx, range, threadId);
      }, meta);
    } else if (thread === null) {
      editor.update((tx) => {
        removeCommentIdFromDoc(tx, threadId);
      }, meta);
    }
  };

  const pruneActiveIds = (idsToRemove: readonly string[]): void => {
    if (idsToRemove.length === 0 || activeIdsState.length === 0) return;
    const removeSet = new Set(idsToRemove);
    const next = activeIdsState.filter((entry) => !removeSet.has(entry));
    if (next.length === activeIdsState.length) return;
    activeIdsState = next;
    for (const listener of activeListeners) listener();
  };

  const runMutation = async <T>(
    operation: CommentOperation,
    threadId: string,
    previous: CommentThread | null,
    proposed: CommentThread | null,
    value: T,
    opts?: Readonly<{
      actorId?: string;
      anchor?: CommentAnchor;
      deletedMessageId?: string;
      history?: CommentHistoryMode;
      range?: Span | null;
      signal?: AbortSignal;
      touchedMessage?: CommentMessage;
    }>
  ): Promise<CommentMutationResult<T>> => {
    if (opts?.signal?.aborted) return { status: 'aborted' };
    const historyMode = opts?.history ?? cfg.history;
    if (isCrdt()) {
      writeThreadAndAnchor(
        proposed,
        threadId,
        opts?.anchor,
        opts?.range ?? null,
        historyMode,
        {
          deletedMessageId: opts?.deletedMessageId,
          operation,
          previousMessages: previous?.messages,
          touchedMessage: opts?.touchedMessage,
        }
      );
      if (proposed === null) {
        liveAnchors.delete(threadId);
      } else if (opts?.range) {
        try {
          liveAnchors.set(threadId, editor.doc.anchor(opts.range));
        } catch {
          // Ignore if range cannot be anchored on current doc.
        }
      }
      if (
        operation === 'resolve' ||
        operation === 'removeThread' ||
        proposed === null
      ) {
        pruneActiveIds([threadId]);
      }
      notify([threadId], {
        threads: true,
        anchors: Boolean(opts?.anchor) || proposed === null,
        attachments: true,
        snapshot: true,
      });
      return { status: 'applied', value };
    }

    const mutationId = nextId('mut');
    const request: CommentMutationRequest = {
      actorId: opts?.actorId ?? readActorId(editor),
      ...(opts?.anchor ? { anchor: opts.anchor } : {}),
      mutationId,
      operation,
      previous,
      proposed,
      ...(opts?.signal ? { signal: opts.signal } : {}),
    };
    const raw = await cfg.mutate(request);
    if (opts?.signal?.aborted) return { status: 'aborted' };
    const decision = normalizeExternalDecision(raw, proposed);
    if (decision.status === 'reject') {
      return {
        status: 'rejected',
        ...(decision.code ? { code: decision.code } : {}),
      };
    }
    const committed =
      decision.thread && decision.version !== undefined
        ? { ...decision.thread, version: decision.version }
        : decision.thread;
    const effectiveId = committed?.id ?? threadId;
    const liveRange = opts?.anchor
      ? (resolveCommentAnchorSpan(editor, opts.anchor) ?? opts.range ?? null)
      : (opts?.range ?? null);
    const liveAnchor =
      liveRange && opts?.anchor
        ? (encodeCommentAnchor(editor, liveRange) ?? opts.anchor)
        : opts?.anchor;
    writeThreadAndAnchor(
      committed,
      effectiveId,
      liveAnchor,
      liveRange,
      historyMode
    );
    if (committed === null) {
      liveAnchors.delete(threadId);
      liveAnchors.delete(effectiveId);
    } else if (liveRange) {
      try {
        liveAnchors.set(effectiveId, editor.doc.anchor(liveRange));
      } catch {
        // Ignore if range cannot be anchored on current doc.
      }
    }
    if (
      (operation === 'resolve' || operation === 'reopen') &&
      historyMode !== 'skip' &&
      committed !== null
    ) {
      const history = historyOf(editor);
      history?.boundary();
      editor.update(
        (tx) => {
          recordSet(tx, COMMENT_THREADS_COLLECTION, effectiveId, {
            resolved: committed.resolution !== null,
          });
        },
        { tags: ['comments'] }
      );
      history?.boundary();
    }
    if (
      operation === 'resolve' ||
      operation === 'removeThread' ||
      committed === null
    ) {
      pruneActiveIds([threadId, effectiveId]);
    }
    notify(effectiveId === threadId ? [threadId] : [threadId, effectiveId], {
      threads: true,
      anchors: Boolean(opts?.anchor) || committed === null,
      attachments: true,
      snapshot: true,
    });
    return {
      status: 'applied',
      value:
        operation === 'createThread' ? (effectiveId as unknown as T) : value,
    };
  };

  const invalid = <T = undefined>(
    reason: CommentInvalidReason
  ): Promise<CommentMutationResult<T>> =>
    Promise.resolve({ status: 'invalid', reason });

  const runtime: CommentsEditorRuntime = {
    activeIds: () => activeIdsState,
    anchors: () => Object.fromEntries(readAnchorsMap()),

    applyRemote: (input) => {
      let changed = false;
      const changedIds: string[] = [];
      for (const upsert of input.upserts ?? []) {
        if (!isValidCommentThread(upsert.thread)) continue;
        const { id } = upsert.thread;
        const nextVer = upsert.thread.version;
        if (nextVer !== undefined && !isValidCommentVersion(nextVer)) continue;
        const existing = getThread(id);
        const tombVer = tombstones.get(id);
        if (
          tombVer !== undefined &&
          nextVer !== undefined &&
          nextVer <= tombVer
        ) {
          continue;
        }
        if (
          existing &&
          existing.version !== undefined &&
          nextVer !== undefined &&
          nextVer <= existing.version
        ) {
          continue;
        }
        const frozen = snapshotThread(upsert.thread);
        const anchor =
          upsert.anchor && isValidCommentAnchor(upsert.anchor)
            ? snapshotComment(upsert.anchor)
            : undefined;
        writeThreadAndAnchor(frozen, id, anchor, null, 'skip', {
          operation: 'remoteUpsert',
        });
        changed = true;
        changedIds.push(id);
      }
      for (const del of input.deletes ?? []) {
        if (del.version !== undefined && !isValidCommentVersion(del.version)) {
          continue;
        }
        const existing = getThread(del.id);
        const tombVer = tombstones.get(del.id);
        if (del.version !== undefined) {
          if (
            existing?.version !== undefined &&
            del.version <= existing.version
          ) {
            continue;
          }
          if (tombVer !== undefined && del.version <= tombVer) {
            continue;
          }
          tombstones.set(del.id, del.version);
        }
        if (!existing) continue;
        writeThreadAndAnchor(null, del.id, undefined, null, 'skip', {
          operation: 'removeThread',
          previousMessages: existing.messages,
        });
        changed = true;
        changedIds.push(del.id);
      }
      if (changed) {
        notify(changedIds, {
          threads: true,
          anchors: true,
          attachments: true,
          snapshot: true,
        });
      }
      return changed;
    },

    attachment,

    begin: (opts) => {
      const candidate = isSpanLike(opts)
        ? opts
        : opts && 'range' in opts && opts.range
          ? opts.range
          : selectionSpan(editor);
      if (!candidate) return false;
      const { from, to } = ends(candidate);
      if (from >= to) return false;
      const anchor = encodeCommentAnchor(editor, candidate);
      if (!anchor) return false;
      pendingRangeState = candidate;
      pendingAnchor = anchor;
      pendingComment = Object.freeze({
        id: nextId('pending'),
        excerpt: textInSpan(editor, candidate),
      });
      notify([], { snapshot: true, attachments: true });
      return true;
    },

    cancel: () => {
      if (!pendingComment && !pendingRangeState) return;
      pendingComment = null;
      pendingAnchor = null;
      pendingRangeState = null;
      notify([], { snapshot: true, attachments: true });
    },

    create: async (body, opts) => {
      if (!pendingComment || !pendingRangeState) {
        return invalid('no-pending-comment');
      }
      const pendingId = pendingComment.id;
      const range = pendingRangeState;
      const { excerpt } = pendingComment;
      const result = await runtime.createThread({
        body,
        excerpt,
        history: opts?.history,
        signal: opts?.signal,
        target: { type: 'range', range },
      });
      if (result.status === 'applied' && pendingComment?.id === pendingId) {
        pendingComment = null;
        pendingAnchor = null;
        pendingRangeState = null;
        activeIdsState = [result.value];
        notify([result.value], { snapshot: true });
        for (const listener of activeListeners) listener();
      }
      return result;
    },

    createThread: async (input) => {
      if (input.id !== undefined) {
        if (typeof input.id !== 'string' || input.id.length === 0) {
          return invalid('invalid-id');
        }
        if (getThread(input.id)) return invalid('duplicate-id');
      }
      if (
        input.data !== undefined &&
        (!isPlainRecord(input.data) || !isPlainJsonValue(input.data))
      ) {
        return invalid('invalid-data');
      }
      const normalizedBody = normalizeCommentBody(input.body);
      if (!hasCommentBodyText(normalizedBody)) return invalid('empty-body');

      const resolved = resolveCreateTargetRange(editor, input.target);
      if (!resolved.ok) return invalid(resolved.reason);

      const anchor = resolved.range
        ? (encodeCommentAnchor(editor, resolved.range) ?? pendingAnchor)
        : undefined;
      if (resolved.commentTarget.type === 'range' && !anchor) {
        return invalid('anchor-unavailable');
      }

      const actorId =
        typeof input.userId === 'string' && input.userId.length > 0
          ? input.userId
          : readActorId(editor);
      const now = new Date().toISOString();
      const id = input.id ?? nextId('comment');
      const message: CommentMessage = {
        id: nextId('msg'),
        userId: actorId,
        createdAt: now,
        body: normalizedBody,
      };
      const excerpt =
        input.excerpt ??
        (resolved.range ? textInSpan(editor, resolved.range) : '');
      const thread: CommentThread = snapshotThread({
        id,
        userId: actorId,
        createdAt: now,
        excerpt,
        target: resolved.commentTarget,
        resolution: null,
        messages: [message],
        ...(input.data ? { data: input.data } : {}),
      });

      const result = await runMutation('createThread', id, null, thread, id, {
        actorId,
        anchor: anchor ?? undefined,
        history: input.history,
        range: resolved.range,
        signal: input.signal,
      });
      return result;
    },

    discardOrphan: (id) => {
      if (isCrdt()) {
        editor.update(
          (tx) => {
            recordDelete(tx, COMMENT_ANCHORS_COLLECTION, id);
          },
          { save: false, tags: ['comments'] }
        );
      } else {
        localAnchors.delete(id);
      }
      notify([id], { anchors: true, attachments: true, snapshot: true });
      return id;
    },

    edit: async (threadId, messageId, body, opts) => {
      const existing = getThread(threadId);
      if (!existing) return invalid('thread-not-found');
      const idx = existing.messages.findIndex((m) => m.id === messageId);
      if (idx === -1) return invalid('message-not-found');
      const normalizedBody = normalizeCommentBody(body);
      if (!hasCommentBodyText(normalizedBody)) return invalid('empty-body');
      const editedAt = new Date().toISOString();
      const updatedMsg: CommentMessage = {
        ...existing.messages[idx],
        body: normalizedBody,
        editedAt,
      };
      const nextMessages = existing.messages.map((m, i) =>
        i === idx ? updatedMsg : m
      );
      const proposed = snapshotThread({ ...existing, messages: nextMessages });
      return runMutation('edit', threadId, existing, proposed, undefined, {
        ...opts,
        touchedMessage: proposed.messages[idx],
      });
    },

    getSnapshot: () => computeSnapshot(),
    getThread,
    getThreads: () => [...readThreadsMap().values()],

    idsAt: (location) => commentIdsAtLocation(editor, location),

    onCommit: (receipt) => {
      const touched = crdt.syncCommit(receipt);
      const docChanged = receipt.before.doc !== receipt.after.doc;
      let pendingInvalidated = false;

      if (docChanged && pendingRangeState) {
        const nextRange = remapPendingSpan(
          editor,
          receipt,
          pendingRangeState,
          pendingAnchor
        );
        if (nextRange) {
          pendingRangeState = nextRange;
          pendingAnchor =
            encodeCommentAnchor(editor, nextRange) ?? pendingAnchor;
        } else {
          pendingRangeState = null;
          pendingAnchor = null;
          pendingComment = null;
          pendingInvalidated = true;
        }
      }

      if (docChanged && liveAnchors.size > 0) {
        for (const [threadId, existingAnchor] of liveAnchors) {
          const located = receipt.after.doc.locate(existingAnchor);
          const firstPiece = located.pieces[0];
          const lastPiece = located.pieces.at(-1);
          if (located.pieces.length >= 2 && firstPiece && lastPiece) {
            const f = ends(firstPiece);
            const l = ends(lastPiece);
            if (f.root === l.root && l.to > f.from) {
              try {
                liveAnchors.set(
                  threadId,
                  receipt.after.doc.anchor(span(f.from, l.to, f.root))
                );
              } catch {
                // Keep previous anchor if re-anchoring fails.
              }
            }
          }
        }
      }
      if (
        !isCrdt() &&
        (receipt.change.origin === 'undo' || receipt.change.origin === 'redo')
      ) {
        for (const id of new Set(touched.threads)) {
          const beforeRec = receipt.before.doc.record(
            COMMENT_THREADS_COLLECTION,
            id
          );
          const afterRec = receipt.after.doc.record(
            COMMENT_THREADS_COLLECTION,
            id
          );
          const beforeVal = isPlainRecord(beforeRec)
            ? beforeRec.resolved
            : undefined;
          const afterVal = isPlainRecord(afterRec)
            ? afterRec.resolved
            : undefined;
          if (beforeVal === afterVal || typeof afterVal !== 'boolean') continue;
          const existing = getThread(id);
          if (!existing) continue;
          if (afterVal && existing.resolution === null) {
            void runtime.resolve(id, { history: 'skip' });
          } else if (!afterVal && existing.resolution !== null) {
            void runtime.reopen(id, { history: 'skip' });
          }
        }
      }

      const hasListeners =
        threadListeners.size > 0 ||
        anchorListeners.size > 0 ||
        attachmentListeners.size > 0 ||
        snapshotListeners.size > 0 ||
        singleThreadListeners.size > 0;
      if (!hasListeners && !pendingInvalidated) return;

      const threadIds = hasListeners ? getKnownThreadIdList() : [];
      notify(threadIds, {
        reason: 'editor',
        receipt,
        anchors: hasListeners,
        attachments: true,
        snapshot: true,
        threads: hasListeners,
      });
    },

    pendingRange: () => pendingRangeState,

    removeMessage: async (threadId, messageId, opts) => {
      const existing = getThread(threadId);
      if (!existing) return invalid('thread-not-found');
      if (!existing.messages.some((m) => m.id === messageId)) {
        return invalid('message-not-found');
      }
      const remaining = existing.messages.filter((m) => m.id !== messageId);
      const proposed =
        remaining.length === 0
          ? null
          : snapshotThread({ ...existing, messages: remaining });
      return runMutation(
        'removeMessage',
        threadId,
        existing,
        proposed,
        undefined,
        { ...opts, deletedMessageId: messageId }
      );
    },

    removeThread: async (threadId, opts) => {
      const existing = getThread(threadId);
      if (!existing) return invalid('thread-not-found');
      return runMutation(
        'removeThread',
        threadId,
        existing,
        null,
        undefined,
        opts
      );
    },

    reopen: async (threadId, opts) => {
      const existing = getThread(threadId);
      if (!existing) return invalid('thread-not-found');
      if (existing.resolution === null) return invalid('not-resolved');
      const proposed = snapshotThread({
        ...existing,
        resolution: null,
        resolved: false,
      });
      return runMutation(
        'reopen',
        threadId,
        existing,
        proposed,
        undefined,
        opts
      );
    },

    reply: async (threadId, body, opts) => {
      const existing = getThread(threadId);
      if (!existing) return invalid('thread-not-found');
      if (existing.resolution !== null) return invalid('thread-resolved');
      if (
        opts?.data !== undefined &&
        (!isPlainRecord(opts.data) || !isPlainJsonValue(opts.data))
      ) {
        return invalid('invalid-data');
      }
      const normalizedBody = normalizeCommentBody(body);
      if (!hasCommentBodyText(normalizedBody)) return invalid('empty-body');
      const actorId =
        typeof opts?.userId === 'string' && opts.userId.length > 0
          ? opts.userId
          : readActorId(editor);
      const message: CommentMessage = {
        id: nextId('msg'),
        userId: actorId,
        createdAt: nextMonotonicCreatedAt(existing.messages),
        body: normalizedBody,
        ...(opts?.data ? { data: opts.data } : {}),
      };
      const proposed = snapshotThread({
        ...existing,
        messages: [...existing.messages, message],
      });
      return runMutation('reply', threadId, existing, proposed, undefined, {
        ...opts,
        actorId,
        touchedMessage: proposed.messages.at(-1),
      });
    },

    resolve: async (threadId, opts) => {
      const existing = getThread(threadId);
      if (!existing) return invalid('thread-not-found');
      const proposed = snapshotThread({
        ...existing,
        resolution: {
          resolvedAt: new Date().toISOString(),
          userId: readActorId(editor),
        },
        resolved: true,
      });
      return runMutation(
        'resolve',
        threadId,
        existing,
        proposed,
        undefined,
        opts
      );
    },

    setActive: (ids) => {
      const next = normalizeIdList(ids);
      if (sameStringList(activeIdsState, next)) return;
      activeIdsState = next;
      for (const listener of activeListeners) listener();
    },

    setData: async (threadId, data, opts) => {
      const existing = getThread(threadId);
      if (!existing) return invalid('thread-not-found');
      if (
        data !== null &&
        data !== undefined &&
        (!isPlainRecord(data) || !isPlainJsonValue(data))
      ) {
        return invalid('invalid-data');
      }
      if (opts?.messageId) {
        const idx = existing.messages.findIndex((m) => m.id === opts.messageId);
        if (idx === -1) return invalid('message-not-found');
        const nextMessages = existing.messages.map((m, i) => {
          if (i !== idx) return m;
          if (data == null) {
            const { data: _old, ...rest } = m;
            return rest;
          }
          return { ...m, data };
        });
        const proposed = snapshotThread({
          ...existing,
          messages: nextMessages,
        });
        if (sameJsonValue(existing, proposed)) {
          return { status: 'applied', value: undefined };
        }
        return runMutation('setData', threadId, existing, proposed, undefined, {
          ...opts,
          touchedMessage: proposed.messages[idx],
        });
      }
      const nextThread: CommentThread =
        data == null
          ? (() => {
              const { data: _old, ...rest } = existing;
              return rest;
            })()
          : { ...existing, data };
      const proposed = snapshotThread(nextThread);
      return runMutation(
        'setData',
        threadId,
        existing,
        proposed,
        undefined,
        opts
      );
    },

    subscribeActive: (listener) => {
      activeListeners.add(listener);
      return () => {
        activeListeners.delete(listener);
      };
    },
    subscribeAnchors: (listener) => {
      crdt.ensureIndexed();
      anchorListeners.add(listener);
      return () => {
        anchorListeners.delete(listener);
      };
    },
    subscribeAttachments: (listener) => {
      crdt.ensureIndexed();
      attachmentListeners.add(listener);
      return () => {
        attachmentListeners.delete(listener);
      };
    },
    subscribeSnapshot: (listener) => {
      crdt.ensureIndexed();
      snapshotListeners.add(listener);
      return () => {
        snapshotListeners.delete(listener);
      };
    },
    subscribeThread: (id, listener) => {
      crdt.ensureIndexed();
      let set = singleThreadListeners.get(id);
      if (!set) {
        set = new Set();
        singleThreadListeners.set(id, set);
      }
      set.add(listener);
      return () => {
        set?.delete(listener);
        if (set?.size === 0) singleThreadListeners.delete(id);
      };
    },
    subscribeThreads: (listener) => {
      crdt.ensureIndexed();
      threadListeners.add(listener);
      return () => {
        threadListeners.delete(listener);
      };
    },
  };

  return runtime;
}

export const getCommentsEditorRuntime = (
  editor: Editor
): CommentsEditorRuntime => {
  const key = runtimeKeyOf(editor);
  let rt = runtimes.get(key);
  if (!rt) {
    rt = createCommentsEditorRuntime(editor);
    runtimes.set(key, rt);
  }
  return rt;
};

export const addCommentOnEditor = (
  editor: Editor,
  target: Span | Point | NodeKey,
  id: string,
  body: string
): void => {
  addSimpleCommentRecord(editor, target, id, body);
  getCommentsEditorRuntime(editor);
};

export const removeCommentOnEditor = (
  editor: Editor,
  _target: Span | Point | NodeKey | null,
  id: string
): void => {
  const existing = getCommentsEditorRuntime(editor).getThread(id);
  removeSimpleCommentRecord(
    editor,
    id,
    existing?.messages.map((m) => m.id) ?? []
  );
};

export const resolveCommentOnEditor = (editor: Editor, id: string): void => {
  const existing = getCommentsEditorRuntime(editor).getThread(id);
  if (!existing) return;
  const raw = recordGet(editor.state, COMMENT_THREADS_COLLECTION, id);
  const keepInline = isValidCommentThread(raw) ? raw.messages : [];
  const resolved = snapshotThread(
    stripInlineMessagesForCrdt(
      {
        ...existing,
        resolution: {
          resolvedAt: new Date().toISOString(),
          userId: readActorId(editor),
        },
        resolved: true,
      },
      keepInline
    )
  );
  editor.update(
    (tx) => {
      recordSet(tx, COMMENT_THREADS_COLLECTION, id, cloneJsonValue(resolved));
    },
    { tags: ['comments'] }
  );
};
