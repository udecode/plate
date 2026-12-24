import type {
  Editor,
  NodeKey,
  Path,
  Point,
  Range,
  Selection,
} from '../../core';
import {
  addCommentOnEditor,
  getCommentsEditorRuntime,
  removeCommentOnEditor,
  resolveCommentOnEditor,
} from './plugin';
import type {
  AttachmentChange,
  CommentAttachment,
  CommentAnchors,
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

/** Returns the currently active (focused or hovered) comment thread IDs on `editor`. */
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
): CommentAttachment | null => {
  const entry = editor.kit?.pluginsByKey?.get('comments');
  if (entry) {
    const access = editor._resolvePlugin('comments', entry.handle);
    const fn = (
      access.api as
        | {
            readonly attachment?: (
              targetId: string
            ) => CommentAttachment | null;
          }
        | undefined
    )?.attachment;
    if (typeof fn === 'function') return fn(id);
  }
  return getCommentsEditorRuntime(editor).attachment(id);
};

/** Begins a pending comment draft anchored to `opts` or the active selection on `editor`. */
export const commentsBegin = (
  editor: Editor,
  opts?: Range | Readonly<{ range?: Range }>
): boolean => getCommentsEditorRuntime(editor).begin(opts);

/** Cancels any active pending comment draft on `editor`. */
export const commentsCancel = (editor: Editor): void => {
  getCommentsEditorRuntime(editor).cancel();
};

/** Commits the active pending comment draft on `editor` with `body`. */
export const commentsCreate = (
  editor: Editor,
  body: CommentBodyValue | string,
  opts?: CommentCreateOptions
): Promise<CommentMutationResult<string>> =>
  getCommentsEditorRuntime(editor).create(body, opts);

/** Creates a new comment thread directly from `input` on `editor`. */
export const commentsCreateThread = (
  editor: Editor,
  input: CreateCommentThreadInput
): Promise<CommentMutationResult<string>> =>
  getCommentsEditorRuntime(editor).createThread(input);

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
  getCommentsEditorRuntime(editor).edit(threadId, messageId, body, opts);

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

/** Returns comment thread IDs anchored at `location` on `editor`. */
export const commentsIdsAt = (
  editor: Editor,
  location: Path | Point | Range | Selection | NodeKey | string | null
): readonly string[] => getCommentsEditorRuntime(editor).idsAt(location);

/** Returns the document range of the active pending comment draft, or `null` if none. */
export const commentsPendingRange = (editor: Editor): Range | null =>
  getCommentsEditorRuntime(editor).pendingRange();

/** Removes `messageId` from `threadId` on `editor`. */
export const commentsRemoveMessage = (
  editor: Editor,
  threadId: string,
  messageId: string,
  opts?: CommentMutationOptions
): Promise<CommentMutationResult> =>
  getCommentsEditorRuntime(editor).removeMessage(threadId, messageId, opts);

/** Deletes `threadId` and clears its comment marks and anchors on `editor`. */
export const commentsRemoveThread = (
  editor: Editor,
  threadId: string,
  opts?: CommentMutationOptions
): Promise<CommentMutationResult> =>
  getCommentsEditorRuntime(editor).removeThread(threadId, opts);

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
  getCommentsEditorRuntime(editor).reply(threadId, body, opts);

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

/** Attaches or clears structured `data` on `threadId` (or one message when `opts.messageId` is set). */
export const commentsSetData = (
  editor: Editor,
  threadId: string,
  data: CommentData | null | undefined,
  opts?: CommentMutationOptions & Readonly<{ messageId?: string }>
): Promise<CommentMutationResult> =>
  getCommentsEditorRuntime(editor).setData(threadId, data, opts);

/** Subscribes to active comment ID changes on `editor`. */
export const commentsSubscribeActive = (
  editor: Editor,
  listener: () => void
): (() => void) => getCommentsEditorRuntime(editor).subscribeActive(listener);

/** Subscribes to comment anchor changes on `editor`. */
export const commentsSubscribeAnchors = (
  editor: Editor,
  listener: () => void
): (() => void) => getCommentsEditorRuntime(editor).subscribeAnchors(listener);

/** Subscribes to comment attachment changes on `editor`. */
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

/** Adds a simple mark-backed comment thread at `leafPath` on `editor`. */
export const commentsAddComment = (
  editor: Editor,
  leafPath: Path,
  id: string,
  body: string
): void => {
  addCommentOnEditor(editor, leafPath, id, body);
};

/** Removes a comment thread record and its marks for `id` on `editor`. */
export const commentsRemoveComment = (
  editor: Editor,
  leafPath: Path,
  id: string
): void => {
  removeCommentOnEditor(editor, leafPath, id);
};

/** Resolves the stored comment thread record for `id` on `editor`. */
export const commentsResolveComment = (editor: Editor, id: string): void => {
  resolveCommentOnEditor(editor, id);
};
