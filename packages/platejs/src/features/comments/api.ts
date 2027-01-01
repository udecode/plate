import type { Editor, NodeKey, Point, Selection, Span } from '../../core';
import {
  hasCommentBodyText,
  isCommentData,
  normalizeCommentBody,
  sameJsonValue,
} from './admission';
import {
  changeMessage,
  changeThread,
  createThread,
  invalid,
} from './operations';
import { getCommentsEditorRuntime } from './runtime';
import {
  commentIdsAtLocation,
  nextMonotonicCreatedAt,
  readActorId,
  simpleThread,
} from './runtime-helpers';
import type {
  AttachmentChange,
  CommentAnchors,
  CommentAttachment,
  CommentBodyValue,
  CommentCreateOptions,
  CommentData,
  CommentMutationOptions,
  CommentMutationResult,
  CommentRemoteUpdate,
  CommentsChange,
  CommentsSnapshot,
  CommentThread,
  CreateCommentThreadInput,
} from './types';

/** Returns the currently active comment thread IDs on `editor`. */
export const commentsActiveIds = (editor: Editor): readonly string[] =>
  getCommentsEditorRuntime(editor).activeIds();

/** Returns the persisted anchor map for all comment threads on `editor`. */
export const commentsAnchors = (editor: Editor): CommentAnchors =>
  getCommentsEditorRuntime(editor).anchors();

/** Applies an incoming remote comment upsert or deletion update to `editor`. */
export const commentsApplyRemote = (
  editor: Editor,
  input: CommentRemoteUpdate
): boolean => getCommentsEditorRuntime(editor).applyRemote(input);

/** Reads the live document attachment status and range for comment thread `id`. */
export const commentsAttachment = (
  editor: Editor,
  id: string
): CommentAttachment | null => getCommentsEditorRuntime(editor).attachment(id);

/** Begins a pending comment draft anchored to `opts` or the active selection on `editor`. */
export const commentsBegin = (
  editor: Editor,
  opts?: Span | Readonly<{ range?: Span }>
): boolean => getCommentsEditorRuntime(editor).begin(opts);

/** Cancels any active pending comment draft on `editor`. */
export const commentsCancel = (editor: Editor): void => {
  getCommentsEditorRuntime(editor).cancel();
};

/** Commits the active pending comment draft on `editor` with `body`. */
export const commentsCreate = async (
  editor: Editor,
  body: CommentBodyValue | string,
  opts?: CommentCreateOptions
): Promise<CommentMutationResult<string>> => {
  const { cancel, getSnapshot, pendingRange, ranges } =
    getCommentsEditorRuntime(editor);
  const range = pendingRange();
  const { pending } = getSnapshot();
  if (!pending || !range) return invalid('no-pending-comment');
  const { excerpt, id } = pending;
  const result = await createThread(
    editor,
    {
      body,
      excerpt,
      history: opts?.history,
      signal: opts?.signal,
      target: { type: 'range', range },
    },
    ranges.anchorOf(id)
  );
  if (result.status === 'applied' && getSnapshot().pending?.id === id) {
    cancel(result.value);
  }
  return result;
};

/** Creates a new comment thread directly from `input` on `editor`. */
export const commentsCreateThread = (
  editor: Editor,
  input: CreateCommentThreadInput
): Promise<CommentMutationResult<string>> => createThread(editor, input);

/** Discards an orphaned comment anchor for thread `id` on `editor`. */
export const commentsDiscardOrphan = (editor: Editor, id: string): string =>
  getCommentsEditorRuntime(editor).discardOrphan(id);

/** Edits the body of `messageId` in `threadId` on `editor`. */
export const commentsEdit = (
  editor: Editor,
  threadId: string,
  messageId: string,
  body: CommentBodyValue | string,
  opts?: CommentMutationOptions
): Promise<CommentMutationResult> =>
  changeThread(editor, 'edit', threadId, opts, (thread) => {
    const next = normalizeCommentBody(body);
    const edit = changeMessage(thread, messageId, {
      body: next,
      editedAt: new Date().toISOString(),
    });
    return typeof edit === 'string' || hasCommentBodyText(next)
      ? edit
      : 'empty-body';
  });

/** Returns a snapshot of visible comment thread IDs, pending draft, and load issues on `editor`. */
export const commentsGetSnapshot = (editor: Editor): CommentsSnapshot =>
  getCommentsEditorRuntime(editor).getSnapshot();

/** Looks up a single comment thread by `id` on `editor`. */
export const commentsGetThread = (
  editor: Editor,
  id: string
): CommentThread | undefined => getCommentsEditorRuntime(editor).getThread(id);

/** Lists all comment threads stored on `editor`. */
export const commentsGetThreads = (editor: Editor): readonly CommentThread[] =>
  getCommentsEditorRuntime(editor).getThreads();

/** Returns the comment thread IDs that `commentsSetHovered` set on `editor`. */
export const commentsHoveredIds = (editor: Editor): readonly string[] =>
  getCommentsEditorRuntime(editor).hoveredIds();

/** Returns comment thread IDs anchored at `location` on `editor`. */
export const commentsIdsAt = (
  editor: Editor,
  location: Point | Span | Selection | NodeKey | string | null
): readonly string[] => commentIdsAtLocation(editor, location);

/** Returns the document range of the active pending comment draft, or `null` if none. */
export const commentsPendingRange = (editor: Editor): Span | null =>
  getCommentsEditorRuntime(editor).pendingRange();

/** Removes `messageId` from `threadId` on `editor`. */
export const commentsRemoveMessage = (
  editor: Editor,
  threadId: string,
  messageId: string,
  opts?: CommentMutationOptions
): Promise<CommentMutationResult> =>
  changeThread(editor, 'removeMessage', threadId, opts, (thread) => {
    const messages = thread.messages.filter(({ id }) => id !== messageId);
    if (messages.length === thread.messages.length) return 'message-not-found';
    return {
      deletedMessageId: messageId,
      thread: messages.length ? { ...thread, messages } : null,
    };
  });

/** Deletes `threadId` and clears its comment marks and anchors on `editor`. */
export const commentsRemoveThread = (
  editor: Editor,
  threadId: string,
  opts?: CommentMutationOptions
): Promise<CommentMutationResult> =>
  changeThread(editor, 'removeThread', threadId, opts, () => ({
    thread: null,
  }));

/** Reopens a resolved comment thread on `editor`. */
export const commentsReopen = (
  editor: Editor,
  threadId: string,
  opts?: CommentMutationOptions
): Promise<CommentMutationResult> =>
  changeThread(editor, 'reopen', threadId, opts, (thread) =>
    thread.resolution === null
      ? 'not-resolved'
      : { thread: { ...thread, resolution: null, resolved: false } }
  );

/** Appends a reply message with `body` to `threadId` on `editor`. */
export const commentsReply = (
  editor: Editor,
  threadId: string,
  body: CommentBodyValue | string,
  opts?: CommentMutationOptions & { data?: CommentData }
): Promise<CommentMutationResult> =>
  changeThread(editor, 'reply', threadId, opts, (thread) => {
    if (thread.resolution !== null) return 'thread-resolved';
    const { data, userId } = opts ?? {};
    if (data !== undefined && !isCommentData(data)) return 'invalid-data';
    const next = normalizeCommentBody(body);
    if (!hasCommentBodyText(next)) return 'empty-body';
    const actorId = userId || readActorId(editor);
    const message = {
      id: getCommentsEditorRuntime(editor).nextId('msg'),
      userId: actorId,
      createdAt: nextMonotonicCreatedAt(thread.messages),
      body: next,
      ...(data && { data }),
    };
    const messages = [...thread.messages, message];
    return { actorId, thread: { ...thread, messages }, touched: -1 };
  });

/** Marks `threadId` as resolved on `editor`. */
export const commentsResolve = (
  editor: Editor,
  threadId: string,
  opts?: CommentMutationOptions
): Promise<CommentMutationResult> =>
  changeThread(editor, 'resolve', threadId, opts, (thread) => ({
    thread: {
      ...thread,
      resolution: {
        resolvedAt: new Date().toISOString(),
        userId: readActorId(editor),
      },
      resolved: true,
    },
  }));

/** Sets the currently active comment thread IDs for `editor`'s presentation. */
export const commentsSetActive = (
  editor: Editor,
  ids: readonly string[] | string | null
): void => {
  getCommentsEditorRuntime(editor).setActive(ids);
};

/**
 * Sets the comment threads under the pointer, in the text or on a card. Every view of `editor` paints their text, and no
 * ids clear it. It changes neither the document nor which threads are active.
 */
export const commentsSetHovered = (
  editor: Editor,
  ids: readonly string[]
): void => {
  getCommentsEditorRuntime(editor).setHovered(ids);
};

/** Attaches or clears structured `data` on `threadId` (or one message when `opts.messageId` is set). */
export const commentsSetData = (
  editor: Editor,
  threadId: string,
  data: CommentData | null | undefined,
  opts?: CommentMutationOptions & Readonly<{ messageId?: string }>
): Promise<CommentMutationResult> =>
  changeThread(editor, 'setData', threadId, opts, (thread) => {
    if (data != null && !isCommentData(data)) return 'invalid-data';
    // A record without data has no such field.
    const own = { data: data ?? undefined };
    if (!opts?.messageId) return { thread: { ...thread, ...own } };
    const edit = changeMessage(thread, opts.messageId, own);
    return typeof edit !== 'string' && sameJsonValue(thread, edit.thread)
      ? null
      : edit;
  });

/** Subscribes to active comment ID changes on `editor`. */
export const commentsSubscribeActive = (
  editor: Editor,
  listener: () => void
): (() => void) => getCommentsEditorRuntime(editor).subscribeActive(listener);

/** Subscribes to hovered comment ID changes on `editor`. */
export const commentsSubscribeHovered = (
  editor: Editor,
  listener: () => void
): (() => void) => getCommentsEditorRuntime(editor).subscribeHovered(listener);

/** Subscribes to comment anchor changes on `editor`. */
export const commentsSubscribeAnchors = (
  editor: Editor,
  listener: () => void
): (() => void) => getCommentsEditorRuntime(editor).subscribeAnchors(listener);

/**
 * Subscribes to comment attachment changes on `editor`: when the text of a comment changes, comes or goes, or when blocks
 * do. An edit elsewhere only shifts positions and makes no call, so read `commentsAttachment` when you need a range.
 */
export const commentsSubscribeAttachments = (
  editor: Editor,
  listener: (change: AttachmentChange) => void
): (() => void) =>
  getCommentsEditorRuntime(editor).subscribeAttachments(listener);

/** Subscribes to comment snapshot changes on `editor`. */
export const commentsSubscribeSnapshot = (
  editor: Editor,
  listener: () => void
): (() => void) => getCommentsEditorRuntime(editor).subscribeSnapshot(listener);

/** Subscribes to changes affecting a single comment thread `id` on `editor`. */
export const commentsSubscribeThread = (
  editor: Editor,
  id: string,
  listener: () => void
): (() => void) =>
  getCommentsEditorRuntime(editor).subscribeThread(id, listener);

/** Subscribes to comment thread collection changes on `editor`. */
export const commentsSubscribeThreads = (
  editor: Editor,
  listener: (change: CommentsChange) => void
): (() => void) => getCommentsEditorRuntime(editor).subscribeThreads(listener);

/** Adds a simple mark-backed comment thread at `target` on `editor`. */
export const commentsAddComment = (
  editor: Editor,
  target: Span | Point | NodeKey,
  id: string,
  body: string
): void => {
  const { anchor, range, thread } = simpleThread(editor, target, id, body);
  getCommentsEditorRuntime(editor).put(
    id,
    thread,
    { operation: 'createThread' },
    {
      anchor,
      spans: range ? [range] : [],
      step: { id, after: null, before: null },
    }
  );
};

/** Removes a comment thread record and its marks for `id` on `editor`. */
export const commentsRemoveComment = (
  editor: Editor,
  _target: Span | Point | NodeKey | null,
  id: string
): void => {
  void commentsRemoveThread(editor, id);
};

/** Resolves the stored comment thread record for `id` on `editor`. */
export const commentsResolveComment = (editor: Editor, id: string): void => {
  void commentsResolve(editor, id);
};
