// A thread as a store keeps it, and as people read it.
import { recall } from '../../core/recall';
import { cloneJsonValue } from './admission';
import { isResolved } from './rules';
import type { CommentRow, CommentRowMessage } from './store';
import type {
  CommentAnchor,
  CommentMessage,
  CommentReaction,
  CommentThread,
} from './types';

const iso = (time = 0) => new Date(time).toISOString();

/**
 * Makes a row of a thread that an app saved. Everybody has seen what it says, so each change that anybody makes later comes
 * after it.
 */
export function commentRowOf(
  thread: CommentThread,
  anchor?: CommentAnchor,
  scope = 'document'
): CommentRow {
  const { data, excerpt, id, messages, resolution, target, version } = thread;
  const known = { actor: '', clock: 0, scope, seen: {}, thread: id };
  return cloneJsonValue<CommentRow>({
    data,
    excerpt,
    id,
    messages: messages.map((message, i): CommentRowMessage => {
      const { body, createdAt, editedAt, userId } = message;
      const own = { ...known, userId };
      const edit = {
        ...own,
        body,
        createdAt: Date.parse(editedAt ?? createdAt),
        kind: 'edit' as const,
        message: message.id,
        mutationId: `${message.id}:edit`,
      };
      return {
        ...own,
        body,
        createdAt: Date.parse(createdAt),
        data: message.data,
        edits: editedAt === undefined ? undefined : [edit],
        kind: i ? 'reply' : 'create',
        mutationId: message.id,
        // Before the first one that a store numbers.
        seq: i - messages.length,
      };
    }),
    reactions: messages.flatMap((message) =>
      (message.reactions ?? []).flatMap(({ emoji, userIds }) =>
        userIds.map((userId) => ({
          ...known,
          emoji,
          kind: 'react' as const,
          message: message.id,
          mutationId: `${message.id}:${emoji}:${userId}`,
          seq: 0,
          userId,
        }))
      )
    ),
    scope,
    status: resolution
      ? [
          {
            ...known,
            createdAt: resolution.resolvedAt
              ? Date.parse(resolution.resolvedAt)
              : undefined,
            kind: 'resolve',
            mutationId: `${id}:resolve`,
            userId: resolution.userId ?? '',
          },
        ]
      : [],
    target:
      target.type === 'range'
        ? { type: 'range', ...(anchor && { anchor }) }
        : target,
    version,
  });
}

/** The first emoji stays first, whoever comes after it. */
const reactionsTo = (
  { reactions }: CommentRow,
  id: string
): readonly CommentReaction[] => {
  const all = new Map<string, Set<string>>();
  for (const { emoji, kind, message, userId } of [...reactions].sort(
    (a, b) => (a.seq ?? 1 / 0) - (b.seq ?? 1 / 0)
  )) {
    if (kind !== 'react' || message !== id) continue;
    recall(all, emoji, () => new Set()).add(userId);
  }
  return [...all].map(([emoji, users]) => ({ emoji, userIds: [...users] }));
};
/** The thread in a row as people read it. Null when nothing is left of it. */
export function commentThreadOf(row: CommentRow): CommentThread | null {
  const { data, excerpt, id, isRemoved, status, target, version } = row;
  const messages = row.messages.flatMap((message): CommentMessage[] => {
    const { author, body, createdAt, edits, isDeleted, userId } = message;
    if (isDeleted) return [];
    const editedAt = edits?.at(-1)?.createdAt;
    const reactions = reactionsTo(row, message.mutationId);
    return [
      {
        body,
        createdAt: iso(createdAt),
        id: message.mutationId,
        userId: author ?? userId,
        ...(message.data && { data: message.data }),
        ...(editedAt !== undefined && { editedAt: iso(editedAt) }),
        ...(reactions.length && { reactions }),
      },
    ];
  });
  const [first] = row.messages;
  if (isRemoved || !messages.length || !first) return null;
  const done = isResolved(row) && status.at(-1);
  return {
    createdAt: iso(first.createdAt),
    excerpt,
    id,
    messages,
    resolution: done
      ? {
          resolvedAt: done.createdAt === undefined ? null : iso(done.createdAt),
          userId: done.userId || null,
        }
      : null,
    target: target.type === 'range' ? { type: 'range' } : target,
    userId: first.author ?? first.userId,
    ...(data && { data }),
    ...(version !== undefined && { version }),
  };
}
