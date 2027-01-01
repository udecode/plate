import {
  type Anchor,
  type Doc,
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
  type SelectionLook,
  type Span,
  type Transaction,
} from '../../core';
import { nanoid } from '../../core/nanoid';
import { recall } from '../../core/recall';
import {
  hasCommentBodyText,
  isCommentData,
  isCommentId,
  isPlainRecord,
  isValidCommentAnchor,
  isValidCommentThread,
  isValidCommentVersion,
  normalizeCommentBody,
  sameJsonValue,
  snapshotComment,
  snapshotThread,
} from './admission';
import { elementIdAtSpan, encodeCommentAnchor, textInSpan } from './anchors';
import {
  changedRecords,
  type CrdtWriteHint,
  readThread,
  writeRecords,
} from './crdt-store';
import { createCommentRanges } from './ranges';
import {
  addSimpleCommentRecord,
  changeTarget,
  COMMENT_ANCHORS_COLLECTION,
  COMMENT_MARK,
  COMMENT_MESSAGES_COLLECTION,
  COMMENT_THREADS_COLLECTION,
  commentIdsAtLocation,
  decodeCommentMessageKey,
  isSpanLike,
  markComment,
  nextMonotonicCreatedAt,
  normalizeExternalDecision,
  normalizeIdList,
  readActorId,
  readPluginConfig,
  removeCommentIdFromDoc,
  resolveChangeAttachment,
  resolveCreateTargetRange,
  seedInitialComments,
  selectionSpan,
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
  readonly activeIds: () => readonly string[];
  readonly attachment: (id: string) => CommentAttachment | null;
  readonly begin: (opts?: Span | Readonly<{ range?: Span }>) => boolean;
  readonly change: (
    operation: CommentOperation,
    threadId: string,
    opts: CommentMutationOptions | undefined,
    edit: (thread: CommentThread) =>
      | CommentInvalidReason
      | Readonly<{
          actorId?: string;
          deletedMessageId?: string;
          thread: CommentThread | null;
          touched?: number;
        }>
      | null
  ) => Promise<CommentMutationResult>;
  readonly editor: Editor;
  readonly getAnchor: (id: string) => CommentAnchor | undefined;
  readonly getSnapshot: () => CommentsSnapshot;
  readonly getThread: (id: string) => CommentThread | undefined;
  readonly getThreads: () => readonly CommentThread[];
  readonly hoveredIds: () => readonly string[];
  readonly isCrdt: boolean;
  readonly localAnchors: Map<string, CommentAnchor>;
  readonly looks: () => readonly SelectionLook[];
  readonly nextId: (prefix: string) => string;
  readonly notify: (ids: readonly string[], scope?: NotifyScope) => void;
  readonly onCommit: (receipt: Receipt) => void;
  readonly pend: (
    next: PendingComment | null,
    anchor: CommentAnchor | null
  ) => void;
  readonly pending: () => PendingComment | null;
  readonly pendingRange: () => Span | null;
  readonly ranges: ReturnType<typeof createCommentRanges>;
  readonly readAll: <T>(
    local: ReadonlyMap<string, T>,
    collection: string,
    read: (id: string) => T | undefined
  ) => ReadonlyMap<string, T>;
  readonly reopen: (
    threadId: string,
    opts?: CommentMutationOptions
  ) => Promise<CommentMutationResult>;
  readonly resolve: (
    threadId: string,
    opts?: CommentMutationOptions
  ) => Promise<CommentMutationResult>;
  readonly runMutation: <T>(
    operation: CommentOperation,
    threadId: string,
    previous: CommentThread | null,
    proposed: CommentThread | null,
    value: T,
    opts: Readonly<{
      actorId?: string;
      anchor?: CommentAnchor;
      deletedMessageId?: string;
      history?: CommentHistoryMode;
      signal?: AbortSignal;
      touchedMessage?: CommentMessage;
    }>
  ) => Promise<CommentMutationResult<T>>;
  readonly setActive: (ids: readonly string[] | string | null) => void;
  readonly setHovered: (ids: readonly string[]) => void;
  readonly subscribeActive: (listener: () => void) => () => void;
  readonly subscribeAnchors: (listener: () => void) => () => void;
  readonly subscribeAttachments: (
    listener: (change: AttachmentChange) => void
  ) => () => void;
  readonly subscribeHovered: (listener: () => void) => () => void;
  readonly subscribeSnapshot: (listener: () => void) => () => void;
  readonly subscribeThread: (id: string, listener: () => void) => () => void;
  readonly subscribeThreads: (
    listener: (change: CommentsChange) => void
  ) => () => void;
  readonly tombstones: Map<string, number>;
  readonly writeThreadAndAnchor: (
    thread: CommentThread | null,
    threadId: string,
    anchor: CommentAnchor | undefined,
    spans: readonly Span[],
    historyMode: CommentHistoryMode,
    hint: CrdtWriteHint
  ) => void;
}

/** Adds a listener to those of one kind. */
const hearing =
  <T>(listeners: Set<T>) =>
  (listener: T) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };
/** Some threads that stand out from the others. `show` runs before listeners hear of it, with the ones from before too. */
function picksOf(show?: (ids: readonly string[]) => void) {
  const listeners = new Set<() => void>();
  let ids: readonly string[] = [];
  const set = (next: readonly string[]) => {
    if (sameJsonValue(ids, next)) return;
    const changed = [...ids, ...next];
    ids = next;
    show?.(changed);
    for (const listener of listeners) listener();
  };
  return {
    get: () => ids,
    set,
    drop: (gone: readonly string[]) => {
      set(ids.filter((id) => !gone.includes(id)));
    },
    subscribe: hearing(listeners),
  };
}

const runtimes = new WeakMap<object, CommentsEditorRuntime>();

/** What stands for an editor, also in a wrapper around it. */
export const runtimeKeyOf = (editor: Editor): object => {
  try {
    return getPluginStore(editor, COMMENT_MARK);
  } catch {
    return editor;
  }
};

const invalid = <T = undefined>(
  reason: CommentInvalidReason
): Promise<CommentMutationResult<T>> =>
  Promise.resolve({ status: 'invalid', reason });

function createCommentsEditorRuntime(editor: Editor): CommentsEditorRuntime {
  const cfg = readPluginConfig(editor);
  const localThreads = new Map<string, CommentThread>();
  const localAnchors = new Map<string, CommentAnchor>();
  const loadIssues: CommentsLoadIssue[] = [];
  const tombstones = new Map<string, number>();

  const anchorListeners = new Set<() => void>();
  const attachmentListeners = new Set<(change: AttachmentChange) => void>();
  const snapshotListeners = new Set<() => void>();
  const threadListeners = new Set<(change: CommentsChange) => void>();
  const singleThreadListeners = new Map<string, Set<() => void>>();

  const active = picksOf((ids) => {
    ranges.show(ids);
  });
  const hovered = picksOf();
  let pendingComment: PendingComment | null = null;
  /** What is left of the text when the document joins a room, which has other names for it. */
  let pendingAnchor: CommentAnchor | null = null;
  let lastSnapshot: CommentsSnapshot | null = null;
  /** The threads about a suggestion, which can change its state in any commit. */
  let changeIds: string[] = [];

  const isCrdt = cfg.storage === 'crdt';
  let seq = 0;
  /** The number keeps the ids of this session in order, and the letters keep them apart from all others. */
  const nextId = (prefix: string): string => {
    seq += 1;
    return `${prefix}-${String(seq).padStart(6, '0')}-${nanoid(8)}`;
  };
  if (cfg.initialComments) {
    seedInitialComments(
      editor,
      cfg.initialComments,
      isCrdt,
      localThreads,
      localAnchors,
      loadIssues
    );
  }

  const getThread = (id: string): CommentThread | undefined =>
    (isCrdt && readThread(editor.state.doc, id)) || localThreads.get(id);
  const getAnchor = (id: string): CommentAnchor | undefined => {
    const own = isCrdt && recordGet(editor, COMMENT_ANCHORS_COLLECTION, id);
    if (isValidCommentAnchor(own)) return own;
    return (
      localAnchors.get(id) ??
      (id === pendingComment?.id ? (pendingAnchor ?? undefined) : undefined)
    );
  };
  /** Everything of one kind, here and in the document. */
  const readAll = <T>(
    local: ReadonlyMap<string, T>,
    collection: string,
    read: (id: string) => T | undefined
  ): ReadonlyMap<string, T> => {
    const all = new Map(local);
    if (isCrdt) {
      for (const id of Object.keys(editor.state.doc.records(collection))) {
        const own = read(id);
        if (own) all.set(id, own);
      }
    }
    return all;
  };
  const getThreads = () =>
    readAll(localThreads, COMMENT_THREADS_COLLECTION, getThread);

  const ranges = createCommentRanges(editor, {
    activeIds: active.get,
    getAnchor,
    getThread,
    threadIds: () => getThreads().keys(),
  });

  const pendingRange = () =>
    (pendingComment && ranges.spansOf(pendingComment.id)[0]) ?? null;
  const pend = (next: PendingComment | null, anchor: CommentAnchor | null) => {
    if (pendingComment) ranges.drop(pendingComment.id);
    pendingComment = next;
    pendingAnchor = anchor;
  };

  const attachment = (id: string): CommentAttachment | null => {
    const thread = getThread(id);
    if (!thread) return null;
    if (thread.target.type === 'change') {
      return resolveChangeAttachment(editor, thread.target);
    }

    const spans = ranges.spansOf(id);
    const [range] = spans;
    return range
      ? {
          type: 'range',
          status: 'attached',
          range,
          ranges: spans,
          quote: spans
            .flatMap((each) => textInSpan(editor, each) || [])
            .join('\n'),
          elementId: elementIdAtSpan(editor, range),
        }
      : { type: 'range', status: 'unavailable' };
  };

  const computeSnapshot = (): CommentsSnapshot => {
    const threads = getThreads();
    const threadIds = [...threads.keys()];
    changeIds = [];
    const visibleThreadIds = [...threads]
      .filter(([id, { target }]) => {
        if (target.type !== 'change') return ranges.partsOf(id);
        changeIds.push(id);
        return resolveChangeAttachment(editor, target).status !== 'unavailable';
      })
      .map(([id]) => id);
    const next: CommentsSnapshot = Object.freeze({
      issues: Object.freeze([...loadIssues]),
      pending: pendingComment,
      threadIds: Object.freeze(threadIds),
      visibleThreadIds: Object.freeze(visibleThreadIds),
    });
    if (!sameJsonValue(lastSnapshot, next)) lastSnapshot = next;
    return lastSnapshot ?? next;
  };

  const notify = (ids: readonly string[], scope: NotifyScope = {}): void => {
    const uniqueIds = [...new Set(ids)];
    if (scope.reason !== 'editor') ranges.show(uniqueIds);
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
    spans: readonly Span[],
    historyMode: CommentHistoryMode,
    hint: CrdtWriteHint
  ): void => {
    if (thread === null) ranges.drop(threadId);
    const write = (run: (tx: Transaction) => void) => {
      const isSkipped = historyMode === 'skip';
      editor.update(run, {
        ...(isSkipped && { save: false }),
        tags: ['comments'],
      });
    };
    if (isCrdt) {
      write((tx) => {
        writeRecords(tx, thread, threadId, anchor, spans, hint);
      });
      return;
    }
    if (thread === null) {
      localThreads.delete(threadId);
      localAnchors.delete(threadId);
    } else {
      localThreads.set(threadId, snapshotThread(thread));
      if (anchor) {
        localAnchors.set(threadId, snapshotComment(anchor));
        ranges.reread(threadId);
      }
    }
    if (thread && !spans.length) return;
    write((tx) => {
      if (thread) markComment(tx, spans, threadId);
      else removeCommentIdFromDoc(tx, threadId);
    });
  };

  /** A card that goes with its thread tells nobody that the pointer left it. */
  const unpick = (ids: readonly string[]): void => {
    active.drop(ids);
    hovered.drop(ids);
  };

  const runMutation = async <T>(
    operation: CommentOperation,
    threadId: string,
    previous: CommentThread | null,
    proposed: CommentThread | null,
    value: T,
    opts: Readonly<{
      actorId?: string;
      anchor?: CommentAnchor;
      deletedMessageId?: string;
      history?: CommentHistoryMode;
      signal?: AbortSignal;
      touchedMessage?: CommentMessage;
    }>
  ): Promise<CommentMutationResult<T>> => {
    const { anchor, deletedMessageId, signal, touchedMessage } = opts;
    if (signal?.aborted) return { status: 'aborted' };
    const historyMode = opts.history ?? cfg.history;
    let committed = proposed;
    if (!isCrdt) {
      const mutationId = nextId('mut');
      const raw = await cfg.mutate({
        actorId: opts.actorId ?? readActorId(editor),
        ...(anchor && { anchor }),
        mutationId,
        operation,
        previous,
        proposed,
        ...(signal && { signal }),
      });
      if (signal?.aborted) return { status: 'aborted' };
      const decision = normalizeExternalDecision(raw, proposed);
      if (decision.status === 'reject') {
        const { code } = decision;
        return { status: 'rejected', ...(code && { code }) };
      }
      const { thread, version } = decision;
      committed =
        thread && version !== undefined ? { ...thread, version } : thread;
    }
    const effectiveId = committed?.id ?? threadId;
    // The text of a new thread as it is now. All of it can be gone by the time that an app answers.
    const live = anchor ? ranges.spansOf(threadId) : [];
    const held = anchor && ranges.anchorOf(threadId);
    if (held && effectiveId !== threadId) ranges.hold(effectiveId, held);
    writeThreadAndAnchor(
      committed,
      effectiveId,
      (live.length ? encodeCommentAnchor(editor, live[0]) : null) ?? anchor,
      live,
      historyMode,
      { deletedMessageId, operation, touchedMessage }
    );
    if (
      !isCrdt &&
      (operation === 'resolve' || operation === 'reopen') &&
      historyMode !== 'skip' &&
      committed
    ) {
      const resolved = committed.resolution !== null;
      const history = historyOf(editor);
      history?.boundary();
      editor.update(
        (tx) => {
          recordSet(tx, COMMENT_THREADS_COLLECTION, effectiveId, { resolved });
        },
        { tags: ['comments'] }
      );
      history?.boundary();
    }
    const ids = [threadId, effectiveId];
    if (operation === 'resolve' || operation === 'removeThread' || !committed) {
      unpick(ids);
    }
    notify(ids, {
      threads: true,
      anchors: Boolean(anchor) || !committed,
      attachments: true,
      snapshot: true,
    });
    return {
      status: 'applied',
      value:
        operation === 'createThread' ? (effectiveId as unknown as T) : value,
    };
  };

  /** Changes a thread. `edit` says what is wrong instead, or returns null when there is nothing to do. */
  const change = async (
    operation: CommentOperation,
    threadId: string,
    opts: CommentMutationOptions | undefined,
    edit: (thread: CommentThread) =>
      | CommentInvalidReason
      | Readonly<{
          actorId?: string;
          deletedMessageId?: string;
          thread: CommentThread | null;
          /** The index of the one message that it writes. */
          touched?: number;
        }>
      | null
  ): Promise<CommentMutationResult> => {
    const existing = getThread(threadId);
    if (!existing) return invalid('thread-not-found');
    const next = edit(existing);
    if (!next) return { status: 'applied', value: undefined };
    if (typeof next === 'string') return invalid(next);
    const { thread, touched, ...rest } = next;
    const proposed = thread && snapshotThread(thread);
    return runMutation(operation, threadId, existing, proposed, undefined, {
      ...opts,
      ...rest,
      ...(touched !== undefined && {
        touchedMessage: proposed?.messages.at(touched),
      }),
    });
  };
  const reopen = (threadId: string, opts?: CommentMutationOptions) =>
    change('reopen', threadId, opts, (thread) =>
      thread.resolution === null
        ? 'not-resolved'
        : { thread: { ...thread, resolution: null, resolved: false } }
    );
  const resolve = (threadId: string, opts?: CommentMutationOptions) =>
    change('resolve', threadId, opts, (thread) => ({
      thread: asResolved(editor, thread),
    }));

  const runtime: CommentsEditorRuntime = {
    activeIds: active.get,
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
      const id = nextId('pending');
      if (!anchor || !ranges.hold(id, candidate)) return false;
      pend(
        Object.freeze({ id, excerpt: textInSpan(editor, candidate) }),
        anchor
      );
      notify([], { snapshot: true, attachments: true });
      return true;
    },

    change,
    editor,
    getAnchor,
    getSnapshot: computeSnapshot,
    getThread,
    getThreads: () => [...getThreads().values()],
    hoveredIds: hovered.get,
    isCrdt,
    localAnchors,

    looks: () => {
      const shown = hovered
        .get()
        .filter((id) => getThread(id)?.target.type === 'range')
        .flatMap(ranges.spansOf);
      const draft = pendingComment ? ranges.spansOf(pendingComment.id) : [];
      const look = (
        channel: SelectionLook['channel'],
        spans: readonly Span[]
      ): SelectionLook[] =>
        spans.map((range) => ({ channel, print: false, range }));
      return [
        ...look('comment-hover', shown),
        ...look('comment-active', draft),
      ];
    },

    nextId,
    notify,

    onCommit: (receipt) => {
      const threads = changedRecords(receipt, COMMENT_THREADS_COLLECTION);
      const anchors = changedRecords(receipt, COMMENT_ANCHORS_COLLECTION);
      const ids = new Set([
        ...ranges.follow(receipt, { anchors, threads }),
        ...changedRecords(receipt, COMMENT_MESSAGES_COLLECTION).flatMap(
          (key) => decodeCommentMessageKey(key)?.[0] ?? []
        ),
      ]);
      for (const id of threads) if (!getThread(id)) ranges.drop(id);
      unpick([...ids].filter((id) => !getThread(id)));
      const pendingInvalidated = pendingComment !== null && !pendingRange();
      if (pendingInvalidated) pend(null, null);

      if (
        !isCrdt &&
        (receipt.change.origin === 'undo' || receipt.change.origin === 'redo')
      ) {
        const readResolved = (doc: Doc, id: string) => {
          const rec = doc.record(COMMENT_THREADS_COLLECTION, id);
          return isPlainRecord(rec) ? rec.resolved : undefined;
        };
        for (const id of threads) {
          const afterVal = readResolved(receipt.after.doc, id);
          if (
            readResolved(receipt.before.doc, id) === afterVal ||
            typeof afterVal !== 'boolean'
          ) {
            continue;
          }
          const existing = getThread(id);
          if (existing && afterVal === (existing.resolution === null)) {
            void (afterVal ? resolve : reopen)(id, { history: 'skip' });
          }
        }
      }

      const hasListeners = [
        threadListeners,
        anchorListeners,
        attachmentListeners,
        snapshotListeners,
        singleThreadListeners,
      ].some(({ size }) => size);
      if (!hasListeners) {
        if (ids.size) lastSnapshot = null;
        return;
      }
      if (!lastSnapshot) computeSnapshot();
      for (const id of changeIds) ids.add(id);
      const isAbout = pendingInvalidated || ids.size > 0;
      // Blocks that moved can put threads in another order.
      if (!isAbout && !receipt.reshaped) return;
      notify([...ids], {
        reason: 'editor',
        anchors: isAbout,
        attachments: true,
        snapshot: isAbout,
        threads: isAbout,
      });
    },

    pend,
    pending: () => pendingComment,
    pendingRange,
    ranges,
    readAll,
    reopen,
    resolve,
    runMutation,

    setActive: (ids) => {
      active.set(normalizeIdList(ids));
    },

    setHovered: (ids) => {
      hovered.set(normalizeIdList(ids));
    },

    subscribeActive: active.subscribe,
    subscribeAnchors: hearing(anchorListeners),
    subscribeAttachments: hearing(attachmentListeners),
    subscribeHovered: hovered.subscribe,
    subscribeSnapshot: hearing(snapshotListeners),
    subscribeThreads: hearing(threadListeners),
    subscribeThread: (id, listener) => {
      const set = recall(singleThreadListeners, id, () => new Set());
      set.add(listener);
      return () => {
        set.delete(listener);
        if (!set.size) singleThreadListeners.delete(id);
      };
    },
    tombstones,
    writeThreadAndAnchor,
  };

  return runtime;
}

export const anchorsOnEditor = (editor: Editor): CommentAnchors => {
  const rt = getCommentsEditorRuntime(editor);
  return Object.fromEntries(
    rt.readAll(rt.localAnchors, COMMENT_ANCHORS_COLLECTION, rt.getAnchor)
  );
};

export const applyRemoteOnEditor = (
  editor: Editor,
  input: CommentRemoteUpdate
): boolean => {
  const rt = getCommentsEditorRuntime(editor);
  const ids: string[] = [];
  const isStale = (id: string, version: number) =>
    version <=
    Math.max(rt.getThread(id)?.version ?? -1, rt.tombstones.get(id) ?? -1);
  const isNews = (id: string, version: number | undefined) =>
    version === undefined ||
    (isValidCommentVersion(version) && !isStale(id, version));
  for (const { anchor, thread } of input.upserts ?? []) {
    if (!isValidCommentThread(thread)) continue;
    const { id, version } = thread;
    if (!isNews(id, version)) continue;
    rt.writeThreadAndAnchor(
      snapshotThread(thread),
      id,
      anchor && isValidCommentAnchor(anchor)
        ? snapshotComment(anchor)
        : undefined,
      [],
      'skip',
      { operation: 'remoteUpsert' }
    );
    ids.push(id);
  }
  for (const { id, version } of input.deletes ?? []) {
    if (!isNews(id, version)) continue;
    if (version !== undefined) rt.tombstones.set(id, version);
    if (!rt.getThread(id)) continue;
    rt.writeThreadAndAnchor(null, id, undefined, [], 'skip', {
      operation: 'removeThread',
    });
    ids.push(id);
  }
  if (ids.length) {
    rt.notify(ids, {
      threads: true,
      anchors: true,
      attachments: true,
      snapshot: true,
    });
  }
  return ids.length > 0;
};

export const cancelOnEditor = (editor: Editor): void => {
  const rt = getCommentsEditorRuntime(editor);
  if (!rt.pending()) return;
  rt.pend(null, null);
  rt.notify([], { snapshot: true, attachments: true });
};

/** Creates a thread. `from` names the text of a draft, which can have moved apart since. */
export const createThreadOnEditor = async (
  editor: Editor,
  input: CreateCommentThreadInput,
  from?: Anchor
): Promise<CommentMutationResult<string>> => {
  const rt = getCommentsEditorRuntime(editor);
  if (input.id !== undefined) {
    if (!isCommentId(input.id)) return invalid('invalid-id');
    if (rt.getThread(input.id)) return invalid('duplicate-id');
  }
  if (input.data !== undefined && !isCommentData(input.data)) {
    return invalid('invalid-data');
  }
  const normalizedBody = normalizeCommentBody(input.body);
  if (!hasCommentBodyText(normalizedBody)) return invalid('empty-body');

  const { target } = input;
  const range = resolveCreateTargetRange(editor, target);
  if (typeof range === 'string') return invalid(range);

  const anchor = range ? encodeCommentAnchor(editor, range) : undefined;
  if (range && !anchor) return invalid('anchor-unavailable');

  const actorId = isCommentId(input.userId)
    ? input.userId
    : readActorId(editor);
  const now = new Date().toISOString();
  const id = input.id ?? rt.nextId('comment');
  const message: CommentMessage = {
    id: rt.nextId('msg'),
    userId: actorId,
    createdAt: now,
    body: normalizedBody,
  };
  const excerpt = input.excerpt ?? (range ? textInSpan(editor, range) : '');
  const thread: CommentThread = snapshotThread({
    id,
    userId: actorId,
    createdAt: now,
    excerpt,
    target: target.type === 'change' ? changeTarget(target) : { type: 'range' },
    resolution: null,
    messages: [message],
    ...(input.data ? { data: input.data } : {}),
  });

  if (range && !rt.ranges.hold(id, from ?? range)) {
    return invalid('invalid-range');
  }
  try {
    return await rt.runMutation('createThread', id, null, thread, id, {
      actorId,
      anchor: anchor ?? undefined,
      history: input.history,
      signal: input.signal,
    });
  } finally {
    if (!rt.getThread(id)) rt.ranges.drop(id);
  }
};

export const createOnEditor = async (
  editor: Editor,
  body: CommentBodyValue | string,
  opts?: CommentCreateOptions
): Promise<CommentMutationResult<string>> => {
  const rt = getCommentsEditorRuntime(editor);
  const pendingComment = rt.pending();
  const range = rt.pendingRange();
  if (!pendingComment || !range) return invalid('no-pending-comment');
  const { excerpt, id: pendingId } = pendingComment;
  const result = await createThreadOnEditor(
    editor,
    {
      body,
      excerpt,
      history: opts?.history,
      signal: opts?.signal,
      target: { type: 'range', range },
    },
    rt.ranges.anchorOf(pendingId)
  );
  if (result.status === 'applied' && rt.pending()?.id === pendingId) {
    rt.pend(null, null);
    rt.setActive([result.value]);
    rt.notify([result.value], { snapshot: true });
  }
  return result;
};

export const discardOrphanOnEditor = (editor: Editor, id: string): string => {
  const rt = getCommentsEditorRuntime(editor);
  if (rt.isCrdt) {
    editor.update(
      (tx) => {
        recordDelete(tx, COMMENT_ANCHORS_COLLECTION, id);
      },
      { save: false, tags: ['comments'] }
    );
  } else {
    rt.localAnchors.delete(id);
    rt.ranges.reread(id);
  }
  rt.notify([id], { anchors: true, attachments: true, snapshot: true });
  return id;
};

export const editOnEditor = (
  editor: Editor,
  threadId: string,
  messageId: string,
  body: CommentBodyValue | string,
  opts?: CommentMutationOptions
): Promise<CommentMutationResult> =>
  getCommentsEditorRuntime(editor).change('edit', threadId, opts, (thread) => {
    const touched = thread.messages.findIndex((m) => m.id === messageId);
    if (touched === -1) return 'message-not-found';
    const next = normalizeCommentBody(body);
    if (!hasCommentBodyText(next)) return 'empty-body';
    const editedAt = new Date().toISOString();
    const messages = thread.messages.with(touched, {
      ...thread.messages[touched],
      body: next,
      editedAt,
    });
    return { thread: { ...thread, messages }, touched };
  });

export const idsAtOnEditor = (
  editor: Editor,
  location: Point | Span | Selection | NodeKey | string | null
): readonly string[] => {
  getCommentsEditorRuntime(editor);
  return commentIdsAtLocation(editor, location);
};

export const removeMessageOnEditor = (
  editor: Editor,
  threadId: string,
  messageId: string,
  opts?: CommentMutationOptions
): Promise<CommentMutationResult> =>
  getCommentsEditorRuntime(editor).change(
    'removeMessage',
    threadId,
    opts,
    (thread) => {
      const messages = thread.messages.filter((m) => m.id !== messageId);
      if (messages.length === thread.messages.length) {
        return 'message-not-found';
      }
      return {
        deletedMessageId: messageId,
        thread: messages.length ? { ...thread, messages } : null,
      };
    }
  );

export const removeThreadOnEditor = (
  editor: Editor,
  threadId: string,
  opts?: CommentMutationOptions
): Promise<CommentMutationResult> =>
  getCommentsEditorRuntime(editor).change(
    'removeThread',
    threadId,
    opts,
    () => ({
      thread: null,
    })
  );

export const replyOnEditor = (
  editor: Editor,
  threadId: string,
  body: CommentBodyValue | string,
  opts?: CommentMutationOptions & { data?: CommentData }
): Promise<CommentMutationResult> => {
  const rt = getCommentsEditorRuntime(editor);
  return rt.change('reply', threadId, opts, (thread) => {
    if (thread.resolution !== null) return 'thread-resolved';
    const { data, userId } = opts ?? {};
    if (data !== undefined && !isCommentData(data)) return 'invalid-data';
    const normalizedBody = normalizeCommentBody(body);
    if (!hasCommentBodyText(normalizedBody)) return 'empty-body';
    const actorId = userId || readActorId(editor);
    const message: CommentMessage = {
      id: rt.nextId('msg'),
      userId: actorId,
      createdAt: nextMonotonicCreatedAt(thread.messages),
      body: normalizedBody,
      ...(data ? { data } : {}),
    };
    const messages = [...thread.messages, message];
    return { actorId, thread: { ...thread, messages }, touched: -1 };
  });
};

export const setDataOnEditor = (
  editor: Editor,
  threadId: string,
  data: CommentData | null | undefined,
  opts?: CommentMutationOptions & Readonly<{ messageId?: string }>
): Promise<CommentMutationResult> =>
  getCommentsEditorRuntime(editor).change(
    'setData',
    threadId,
    opts,
    (thread) => {
      if (data != null && !isCommentData(data)) return 'invalid-data';
      // A record without data has no such field.
      const own = { data: data ?? undefined };
      if (!opts?.messageId) return { thread: { ...thread, ...own } };
      const touched = thread.messages.findIndex((m) => m.id === opts.messageId);
      if (touched === -1) return 'message-not-found';
      const messages = thread.messages.with(touched, {
        ...thread.messages[touched],
        ...own,
      });
      const next = { ...thread, messages };
      return sameJsonValue(thread, next) ? null : { thread: next, touched };
    }
  );

export const getCommentsEditorRuntime = (
  editor: Editor
): CommentsEditorRuntime => {
  const key = runtimeKeyOf(editor);
  return recall(runtimes, key, () => createCommentsEditorRuntime(editor));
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
  editor.update(
    (tx) => {
      writeRecords(tx, null, id, undefined, [], { operation: 'removeThread' });
    },
    { tags: ['comments'] }
  );
};

/** A thread as its author at the editor resolves it. */
const asResolved = (editor: Editor, thread: CommentThread): CommentThread => ({
  ...thread,
  resolution: {
    resolvedAt: new Date().toISOString(),
    userId: readActorId(editor),
  },
  resolved: true,
});
export const resolveCommentOnEditor = (editor: Editor, id: string): void => {
  const thread = getCommentsEditorRuntime(editor).getThread(id);
  if (!thread) return;
  editor.update(
    (tx) => {
      const next = asResolved(editor, thread);
      writeRecords(tx, next, id, undefined, [], { operation: 'resolve' });
    },
    { tags: ['comments'] }
  );
};
