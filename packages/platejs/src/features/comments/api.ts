import type { Editor, NodeKey, Point, Selection, Span } from '../../core';
import {
  addCommentOnEditor,
  anchorsOnEditor,
  applyRemoteOnEditor,
  cancelOnEditor,
  createOnEditor,
  createThreadOnEditor,
  discardOrphanOnEditor,
  editOnEditor,
  getCommentsEditorRuntime,
  idsAtOnEditor,
  removeCommentOnEditor,
  removeMessageOnEditor,
  removeThreadOnEditor,
  replyOnEditor,
  resolveCommentOnEditor,
  setDataOnEditor,
} from './runtime';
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
  anchorsOnEditor(editor);

/** Applies an incoming remote comment upsert or deletion update to `editor`. */
export const commentsApplyRemote = (
  editor: Editor,
  input: CommentRemoteUpdate
): boolean => applyRemoteOnEditor(editor, input);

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
  cancelOnEditor(editor);
};

/** Commits the active pending comment draft on `editor` with `body`. */
export const commentsCreate = (
  editor: Editor,
  body: CommentBodyValue | string,
  opts?: CommentCreateOptions
): Promise<CommentMutationResult<string>> => createOnEditor(editor, body, opts);

/** Creates a new comment thread directly from `input` on `editor`. */
export const commentsCreateThread = (
  editor: Editor,
  input: CreateCommentThreadInput
): Promise<CommentMutationResult<string>> =>
  createThreadOnEditor(editor, input);

/** Discards an orphaned comment anchor for thread `id` on `editor`. */
export const commentsDiscardOrphan = (editor: Editor, id: string): string =>
  discardOrphanOnEditor(editor, id);

/** Edits the body of `messageId` in `threadId` on `editor`. */
export const commentsEdit = (
  editor: Editor,
  threadId: string,
  messageId: string,
  body: CommentBodyValue | string,
  opts?: CommentMutationOptions
): Promise<CommentMutationResult> =>
  editOnEditor(editor, threadId, messageId, body, opts);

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
): readonly string[] => idsAtOnEditor(editor, location);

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
  removeMessageOnEditor(editor, threadId, messageId, opts);

/** Deletes `threadId` and clears its comment marks and anchors on `editor`. */
export const commentsRemoveThread = (
  editor: Editor,
  threadId: string,
  opts?: CommentMutationOptions
): Promise<CommentMutationResult> =>
  removeThreadOnEditor(editor, threadId, opts);

/** Reopens a resolved comment thread on `editor`. */
export const commentsReopen = (
  editor: Editor,
  threadId: string,
  opts?: CommentMutationOptions
): Promise<CommentMutationResult> =>
  getCommentsEditorRuntime(editor).reopen(threadId, opts);

/** Appends a reply message with `body` to `threadId` on `editor`. */
export const commentsReply = (
  editor: Editor,
  threadId: string,
  body: CommentBodyValue | string,
  opts?: CommentMutationOptions & { data?: CommentData }
): Promise<CommentMutationResult> =>
  replyOnEditor(editor, threadId, body, opts);

/** Marks `threadId` as resolved on `editor`. */
export const commentsResolve = (
  editor: Editor,
  threadId: string,
  opts?: CommentMutationOptions
): Promise<CommentMutationResult> =>
  getCommentsEditorRuntime(editor).resolve(threadId, opts);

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
  setDataOnEditor(editor, threadId, data, opts);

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
  addCommentOnEditor(editor, target, id, body);
};

/** Removes a comment thread record and its marks for `id` on `editor`. */
export const commentsRemoveComment = (
  editor: Editor,
  target: Span | Point | NodeKey | null,
  id: string
): void => {
  removeCommentOnEditor(editor, target, id);
};

/** Resolves the stored comment thread record for `id` on `editor`. */
export const commentsResolveComment = (editor: Editor, id: string): void => {
  resolveCommentOnEditor(editor, id);
};
