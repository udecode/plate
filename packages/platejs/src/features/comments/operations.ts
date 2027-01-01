// What the functions of the API do to a thread. An app that never calls one does not load it.
import type { Anchor, Editor } from '../../core';
import {
  hasCommentBodyText,
  isCommentData,
  isCommentId,
  normalizeCommentBody,
  snapshotThread,
} from './admission';
import { encodeCommentAnchor, textInSpan } from './anchors';
import { getCommentsEditorRuntime } from './runtime';
import {
  changeTarget,
  readActorId,
  resolveCreateTargetRange,
} from './runtime-helpers';
import type {
  CommentInvalidReason,
  CommentMessage,
  CommentMutationOptions,
  CommentMutationResult,
  CommentOperation,
  CommentThread,
  CreateCommentThreadInput,
} from './types';

interface ThreadEdit {
  readonly actorId?: string;
  readonly deletedMessageId?: string;
  readonly thread: CommentThread | null;
  /** The index of the one message that it writes. */
  readonly touched?: number;
}

export const invalid = <T = undefined>(
  reason: CommentInvalidReason
): CommentMutationResult<T> => ({ status: 'invalid', reason });

/** Changes a thread. `edit` says what is wrong instead, or returns null when there is nothing to do. */
export const changeThread = async (
  editor: Editor,
  operation: CommentOperation,
  threadId: string,
  opts: CommentMutationOptions | undefined,
  edit: (thread: CommentThread) => CommentInvalidReason | ThreadEdit | null
): Promise<CommentMutationResult> => {
  const { getThread, mutate } = getCommentsEditorRuntime(editor);
  const existing = getThread(threadId);
  if (!existing) return invalid('thread-not-found');
  const next = edit(existing);
  if (!next) return { status: 'applied', value: undefined };
  if (typeof next === 'string') return invalid(next);
  const { thread, touched, ...rest } = next;
  const proposed = thread && snapshotThread(thread);
  return mutate(operation, threadId, existing, proposed, {
    ...opts,
    ...rest,
    ...(touched !== undefined && {
      touchedMessage: proposed?.messages.at(touched),
    }),
  });
};
/** The same for one message of it. */
export const changeMessage = (
  thread: CommentThread,
  messageId: string,
  to: Partial<CommentMessage>
): CommentInvalidReason | (ThreadEdit & { readonly thread: CommentThread }) => {
  const touched = thread.messages.findIndex(({ id }) => id === messageId);
  if (touched === -1) return 'message-not-found';
  const messages = thread.messages.with(touched, {
    ...thread.messages[touched],
    ...to,
  });
  return { thread: { ...thread, messages }, touched };
};

/** Creates a thread. `from` names the text of a draft, which can have moved apart since. */
export const createThread = async (
  editor: Editor,
  input: CreateCommentThreadInput,
  from?: Anchor
): Promise<CommentMutationResult<string>> => {
  const { getThread, mutate, nextId, ranges } =
    getCommentsEditorRuntime(editor);
  const { data, history, signal, target } = input;
  if (input.id !== undefined) {
    if (!isCommentId(input.id)) return invalid('invalid-id');
    if (getThread(input.id)) return invalid('duplicate-id');
  }
  if (data !== undefined && !isCommentData(data)) {
    return invalid('invalid-data');
  }
  const body = normalizeCommentBody(input.body);
  if (!hasCommentBodyText(body)) return invalid('empty-body');
  const range = resolveCreateTargetRange(editor, target);
  if (typeof range === 'string') return invalid(range);
  const anchor = range ? encodeCommentAnchor(editor, range) : undefined;
  if (anchor === null) return invalid('anchor-unavailable');

  const userId = isCommentId(input.userId) ? input.userId : readActorId(editor);
  const createdAt = new Date().toISOString();
  const id = input.id ?? nextId('comment');
  const thread = snapshotThread({
    id,
    userId,
    createdAt,
    excerpt: input.excerpt ?? (range ? textInSpan(editor, range) : ''),
    target: target.type === 'change' ? changeTarget(target) : { type: 'range' },
    resolution: null,
    messages: [{ id: nextId('msg'), userId, createdAt, body }],
    ...(data && { data }),
  });
  if (range && !ranges.hold(id, from ?? range)) return invalid('invalid-range');
  try {
    return await mutate('createThread', id, null, thread, {
      actorId: userId,
      anchor,
      history,
      signal,
    });
  } finally {
    if (!getThread(id)) ranges.drop(id);
  }
};
