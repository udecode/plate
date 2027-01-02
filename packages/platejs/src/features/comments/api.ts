import {
  type Editor,
  ends,
  type NodeKey,
  type Point,
  type Selection,
  type Span,
} from '../../core';
import { selectionRoot } from '../../core/tree-selection';
import {
  hasCommentBodyText,
  isCommentData,
  normalizeCommentBody,
  sameJsonValue,
} from './admission';
import { type CommentEdit, getCommentsEditorRuntime } from './runtime';
import type { CommentStore } from './store';
import { isSpanLike, resolveCreateTargetRange, spanAt } from './targets';
import type {
  AttachmentChange,
  CommentAnchors,
  CommentAttachment,
  CommentBodyValue,
  CommentData,
  CommentInvalidReason,
  CommentMutationOptions,
  CommentMutationResult,
  CommentsChange,
  CommentsSnapshot,
  CommentThread,
  CreateCommentThreadInput,
} from './types';

const invalid = (reason: CommentInvalidReason) =>
  ({ reason, status: 'invalid' }) as const;
const DONE = { status: 'applied', value: undefined } as const;

/** Changes a thread. `read` says what is wrong instead, or returns null when there is nothing to do. */
const change = async (
  editor: Editor,
  threadId: string,
  opts: CommentMutationOptions | undefined,
  read: (thread: CommentThread) => CommentEdit | CommentInvalidReason | null
): Promise<CommentMutationResult> => {
  const { getThread, send } = getCommentsEditorRuntime(editor);
  const thread = getThread(threadId);
  if (!thread) return invalid('thread-not-found');
  const edit = read(thread);
  if (!edit) return DONE;
  if (typeof edit === 'string') return invalid(edit);
  const result = await send(threadId, edit, opts);
  return result.status === 'applied' ? DONE : result;
};
const messageIn = ({ messages }: CommentThread, id: string) =>
  messages.find((message) => message.id === id);
/** Signs a message with somebody else than the user who sends it. */
const signed = (editor: Editor, userId: string | undefined) =>
  userId && userId !== editor.userId ? { author: userId } : {};

/** Returns the currently active comment thread IDs on `editor`. */
export const commentsActiveIds = (editor: Editor): readonly string[] =>
  getCommentsEditorRuntime(editor).activeIds();

/** Returns where the text of each comment is now. Save it with the document when the app keeps both itself. */
export const commentsAnchors = (editor: Editor): CommentAnchors =>
  getCommentsEditorRuntime(editor).anchors();

/** Reads the live document attachment status and range for comment thread `id`. */
export const commentsAttachment = (
  editor: Editor,
  id: string
): CommentAttachment | null =>
  getCommentsEditorRuntime(editor).attachment(id, editor);

/** Begins a pending comment draft anchored to `opts` or the active selection on `editor`. */
export const commentsBegin = (
  editor: Editor,
  opts?: Span | Readonly<{ range?: Span }>
): boolean => getCommentsEditorRuntime(editor).begin(opts, editor);

/** Cancels any active pending comment draft on `editor`. */
export const commentsCancel = (editor: Editor): void => {
  getCommentsEditorRuntime(editor).cancel();
};

/** Commits the active pending comment draft on `editor` with `body`. */
export const commentsCreate = async (
  editor: Editor,
  body: CommentBodyValue | string,
  opts?: CommentMutationOptions
): Promise<CommentMutationResult<string>> => {
  const { cancel, getSnapshot, pendingAnchor, send } =
    getCommentsEditorRuntime(editor);
  const { pending } = getSnapshot();
  const anchor = pendingAnchor();
  if (!pending || !anchor) return invalid('no-pending-comment');
  const own = normalizeCommentBody(body);
  if (!hasCommentBodyText(own)) return invalid('empty-body');
  const result = await send(
    null,
    {
      ...signed(editor, opts?.userId),
      body: own,
      excerpt: pending.excerpt,
      kind: 'create',
      target: { anchor, type: 'range' },
    },
    opts
  );
  if (result.status === 'applied' && getSnapshot().pending?.id === pending.id) {
    cancel(result.value);
  }
  return result;
};

/** Creates a new comment thread directly from `input` on `editor`. */
export const commentsCreateThread = async (
  editor: Editor,
  { body, data, excerpt, signal, target, userId }: CreateCommentThreadInput
): Promise<CommentMutationResult<string>> => {
  const { start } = getCommentsEditorRuntime(editor);
  if (data !== undefined && !isCommentData(data)) {
    return invalid('invalid-data');
  }
  const own = normalizeCommentBody(body);
  if (!hasCommentBodyText(own)) return invalid('empty-body');
  const range = resolveCreateTargetRange(editor, target);
  if (typeof range === 'string') return invalid(range);
  const isValid =
    !range ||
    (ends(range).from >= 0 &&
      ends(range).to <= editor.state.doc.size(selectionRoot(range)));
  if (!isValid) return invalid('invalid-range');
  const about = range ?? target;
  if (!isSpanLike(about) && about.type !== 'change') {
    return invalid('invalid-target');
  }
  return start(
    about,
    {
      ...signed(editor, userId),
      body: own,
      ...(data && { data }),
      ...(excerpt !== undefined && { excerpt }),
    },
    editor,
    { signal }
  );
};

/** Edits the body of `messageId` in `threadId` on `editor`. */
export const commentsEdit = (
  editor: Editor,
  threadId: string,
  messageId: string,
  body: CommentBodyValue | string,
  opts?: CommentMutationOptions
): Promise<CommentMutationResult> =>
  change(editor, threadId, opts, (thread) => {
    if (!messageIn(thread, messageId)) return 'message-not-found';
    const next = normalizeCommentBody(body);
    return hasCommentBodyText(next)
      ? { body: next, kind: 'edit', message: messageId }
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
): readonly string[] => {
  const range = spanAt(editor, location);
  return range ? getCommentsEditorRuntime(editor).idsAt(range, editor) : [];
};

/** Returns the document range of the active pending comment draft, or `null` if none. */
export const commentsPendingRange = (editor: Editor): Span | null =>
  getCommentsEditorRuntime(editor).pendingRange(editor);

const react = (
  editor: Editor,
  threadId: string,
  messageId: string,
  emoji: string,
  opts: CommentMutationOptions | undefined,
  isOn: boolean
) =>
  change(editor, threadId, opts, (thread) => {
    const message = messageIn(thread, messageId);
    if (!message) return 'message-not-found';
    const own = message.reactions?.find((each) => each.emoji === emoji);
    return !!own?.userIds.includes(editor.userId) === isOn
      ? null
      : { emoji, kind: isOn ? 'react' : 'unreact', message: messageId };
  });
/** Puts an emoji of this user on `messageId` in `threadId`. */
export const commentsReact = (
  editor: Editor,
  threadId: string,
  messageId: string,
  emoji: string,
  opts?: CommentMutationOptions
): Promise<CommentMutationResult> =>
  react(editor, threadId, messageId, emoji, opts, true);
/** Takes an emoji of this user off `messageId` in `threadId`. */
export const commentsUnreact = (
  editor: Editor,
  threadId: string,
  messageId: string,
  emoji: string,
  opts?: CommentMutationOptions
): Promise<CommentMutationResult> =>
  react(editor, threadId, messageId, emoji, opts, false);

/** Removes `messageId` from `threadId` on `editor`. The thread goes with its last message. */
export const commentsRemoveMessage = (
  editor: Editor,
  threadId: string,
  messageId: string,
  opts?: CommentMutationOptions
): Promise<CommentMutationResult> =>
  change(editor, threadId, opts, (thread) =>
    messageIn(thread, messageId)
      ? { kind: 'delete', message: messageId }
      : 'message-not-found'
  );

/** Deletes `threadId` with everything that was said in it. */
export const commentsRemoveThread = (
  editor: Editor,
  threadId: string,
  opts?: CommentMutationOptions
): Promise<CommentMutationResult> =>
  change(editor, threadId, opts, () => ({ kind: 'remove' }));

/** Reopens a resolved comment thread on `editor`. */
export const commentsReopen = (
  editor: Editor,
  threadId: string,
  opts?: CommentMutationOptions
): Promise<CommentMutationResult> =>
  change(editor, threadId, opts, ({ resolution }) =>
    resolution ? { kind: 'reopen' } : 'not-resolved'
  );

/** Appends a reply message with `body` to `threadId` on `editor`. */
export const commentsReply = (
  editor: Editor,
  threadId: string,
  body: CommentBodyValue | string,
  opts?: CommentMutationOptions & { data?: CommentData }
): Promise<CommentMutationResult> =>
  change(editor, threadId, opts, ({ resolution }) => {
    if (resolution) return 'thread-resolved';
    const { data, userId } = opts ?? {};
    if (data !== undefined && !isCommentData(data)) return 'invalid-data';
    const own = normalizeCommentBody(body);
    return hasCommentBodyText(own)
      ? {
          ...signed(editor, userId),
          body: own,
          kind: 'reply',
          ...(data && { data }),
        }
      : 'empty-body';
  });

/** Marks `threadId` as resolved on `editor`. */
export const commentsResolve = (
  editor: Editor,
  threadId: string,
  opts?: CommentMutationOptions
): Promise<CommentMutationResult> =>
  change(editor, threadId, opts, ({ resolution }) =>
    resolution ? null : { kind: 'resolve' }
  );

/** Puts `threadId` on other text. */
export const commentsRetarget = (
  editor: Editor,
  threadId: string,
  range: Span,
  opts?: CommentMutationOptions
): Promise<CommentMutationResult> =>
  change(editor, threadId, opts, ({ target }) => {
    if (target.type !== 'range') return 'invalid-target';
    const found = resolveCreateTargetRange(editor, { range, type: 'range' });
    if (!found || typeof found === 'string') return found ?? 'invalid-range';
    const { anchorTo } = getCommentsEditorRuntime(editor);
    const anchor = anchorTo(editor.state.doc.anchor(found), editor);
    return anchor ? { anchor, kind: 'retarget' } : 'anchor-unavailable';
  });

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
  change(editor, threadId, opts, (thread) => {
    if (data != null && !isCommentData(data)) return 'invalid-data';
    const { messageId } = opts ?? {};
    const own = messageId === undefined ? thread : messageIn(thread, messageId);
    if (!own) return 'message-not-found';
    return sameJsonValue(own.data ?? null, data ?? null)
      ? null
      : {
          data: data ?? null,
          kind: 'data',
          ...(messageId !== undefined && { message: messageId }),
        };
  });

/** Returns the store that keeps the comments of `editor`. */
export const commentsStore = (editor: Editor): CommentStore =>
  getCommentsEditorRuntime(editor).store;

/** Subscribes to active comment ID changes on `editor`. */
export const commentsSubscribeActive = (
  editor: Editor,
  listener: () => void
): (() => void) =>
  getCommentsEditorRuntime(editor).subscribe('active', listener);

/** Subscribes to hovered comment ID changes on `editor`. */
export const commentsSubscribeHovered = (
  editor: Editor,
  listener: () => void
): (() => void) =>
  getCommentsEditorRuntime(editor).subscribe('hovered', listener);

/** Subscribes to changes of `commentsAnchors` on `editor`, as when somebody edits commented text. */
export const commentsSubscribeAnchors = (
  editor: Editor,
  listener: () => void
): (() => void) =>
  getCommentsEditorRuntime(editor).subscribe('anchors', listener);

/**
 * Subscribes to comment attachment changes on `editor`: when the text of a comment changes, comes or goes, or when blocks
 * do. An edit elsewhere only shifts positions and makes no call, so read `commentsAttachment` when you need a range.
 */
export const commentsSubscribeAttachments = (
  editor: Editor,
  listener: (change: AttachmentChange) => void
): (() => void) =>
  getCommentsEditorRuntime(editor).subscribe('attachments', listener);

/** Subscribes to comment snapshot changes on `editor`. */
export const commentsSubscribeSnapshot = (
  editor: Editor,
  listener: () => void
): (() => void) =>
  getCommentsEditorRuntime(editor).subscribe('snapshot', listener);

/** Subscribes to changes affecting a single comment thread `id` on `editor`. */
export const commentsSubscribeThread = (
  editor: Editor,
  id: string,
  listener: () => void
): (() => void) =>
  getCommentsEditorRuntime(editor).subscribe(`thread ${id}`, listener);

/** Subscribes to comment thread collection changes on `editor`. */
export const commentsSubscribeThreads = (
  editor: Editor,
  listener: (change: CommentsChange) => void
): (() => void) =>
  getCommentsEditorRuntime(editor).subscribe('threads', listener);
