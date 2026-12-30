import { isPlainCommentBody, isPlainRecord, sameJsonValue } from './admission';
import type {
  CommentCommand,
  CommentCommandContext,
  CommentCommandDecision,
  CommentData,
  CommentMessage,
  CommentMutationRequest,
  CommentThread,
} from './types';

/** Parses a low-level CommentMutationRequest into a typed CommentCommand. */
export function parseCommentCommand(
  request: CommentMutationRequest
): CommentCommand | null {
  const { operation, previous, proposed } = request;
  switch (operation) {
    case 'createThread': {
      if (!proposed || previous) return null;
      if (proposed.target.type === 'range' && !request.anchor) return null;
      return { anchor: request.anchor, kind: 'create', thread: proposed };
    }
    case 'reply': {
      if (!previous || !proposed) return null;
      const beforeIds = new Set(previous.messages.map((m) => m.id));
      const added = proposed.messages.filter((m) => !beforeIds.has(m.id));
      return added.length === 1 ? { kind: 'reply', message: added[0] } : null;
    }
    case 'edit': {
      if (!previous || !proposed) return null;
      const prevById = new Map(previous.messages.map((m) => [m.id, m]));
      for (const nextMsg of proposed.messages) {
        const prevMsg = prevById.get(nextMsg.id);
        if (prevMsg && JSON.stringify(prevMsg) !== JSON.stringify(nextMsg)) {
          return { kind: 'edit', message: nextMsg, previous: prevMsg };
        }
      }
      return null;
    }
    case 'resolve':
    case 'reopen': {
      return previous && proposed ? { kind: operation, previous } : null;
    }
    case 'removeMessage': {
      if (!previous) return null;
      if (!proposed) return { kind: 'removeThread', previous };
      const afterIds = new Set(proposed.messages.map((m) => m.id));
      const removed = previous.messages.filter((m) => !afterIds.has(m.id));
      return removed.length === 1
        ? { kind: 'removeMessage', previous: removed[0] }
        : null;
    }
    case 'removeThread': {
      return previous && !proposed ? { kind: 'removeThread', previous } : null;
    }
    case 'setData': {
      if (!previous || !proposed || !isSameCommentThread(previous, proposed)) {
        return null;
      }
      let change: CommentCommand | null = sameJsonValue(
        previous.data,
        proposed.data
      )
        ? null
        : { data: proposed.data, kind: 'setThreadData', previous };
      for (const [index, message] of previous.messages.entries()) {
        const { data } = proposed.messages[index];
        if (sameJsonValue(message.data, data)) continue;
        if (change) return null;
        change = { data, kind: 'setMessageData', previous: message };
      }
      return change;
    }
    default: {
      return null;
    }
  }
}

function rejectComment(code: string, reason?: string): CommentCommandDecision {
  return reason !== undefined
    ? { code, ok: false, reason }
    : { code, ok: false };
}

/** Compares message content and identity independently of reaction metadata. */
export function isSameCommentMessage(
  a: CommentMessage,
  b: CommentMessage
): boolean {
  return (
    a.id === b.id &&
    a.userId === b.userId &&
    a.createdAt === b.createdAt &&
    a.editedAt === b.editedAt &&
    sameJsonValue(a.body, b.body)
  );
}

/** Compares thread identity, resolution and message content independently of metadata. */
export function isSameCommentThread(
  a: CommentThread,
  b: CommentThread
): boolean {
  return (
    a.id === b.id &&
    a.userId === b.userId &&
    a.createdAt === b.createdAt &&
    sameJsonValue(a.resolution, b.resolution) &&
    sameJsonValue(a.target, b.target) &&
    a.messages.length === b.messages.length &&
    a.messages.every((msg, idx) => isSameCommentMessage(msg, b.messages[idx]))
  );
}

function isSelfReactionOnlyDiff(
  prevData: CommentData | undefined,
  nextData: CommentData | undefined,
  actorId: string
): boolean {
  const prevObj = isPlainRecord(prevData) ? prevData : {};
  const nextObj = isPlainRecord(nextData) ? nextData : {};
  for (const key of new Set([
    ...Object.keys(prevObj),
    ...Object.keys(nextObj),
  ])) {
    if (key !== 'reactions' && !sameJsonValue(prevObj[key], nextObj[key])) {
      return false;
    }
  }
  const prevReactions = isPlainRecord(prevObj.reactions)
    ? prevObj.reactions
    : {};
  const nextReactions = isPlainRecord(nextObj.reactions)
    ? nextObj.reactions
    : {};
  for (const emoji of new Set([
    ...Object.keys(prevReactions),
    ...Object.keys(nextReactions),
  ])) {
    const prevList = Array.isArray(prevReactions[emoji])
      ? (prevReactions[emoji] as unknown[])
      : [];
    const nextList = Array.isArray(nextReactions[emoji])
      ? (nextReactions[emoji] as unknown[])
      : [];
    if (
      !prevList.every((v) => typeof v === 'string') ||
      !nextList.every((v) => typeof v === 'string') ||
      !sameJsonValue(
        prevList.filter((u) => u !== actorId),
        nextList.filter((u) => u !== actorId)
      )
    ) {
      return false;
    }
  }
  return true;
}

/** Evaluates actor permissions and validity rules for a parsed comment command. */
export function decideCommentCommand(
  command: CommentCommand,
  context?: CommentCommandContext
): CommentCommandDecision {
  if (!context) {
    return rejectComment(
      'missing-context',
      'Command authorization context is required'
    );
  }
  const {
    actorId,
    canCreateMessage,
    canSpeakFor,
    canWrite,
    current,
    isOwner,
    isValidBody = isPlainCommentBody,
  } = context;
  if (!actorId || typeof actorId !== 'string' || !canWrite) {
    return rejectComment('forbidden');
  }

  const speaksFor = (thread: CommentThread, message: CommentMessage): boolean =>
    message.userId === actorId ||
    Boolean(canSpeakFor?.(thread, message, actorId));

  const getStored = (id: string) => current?.messages.find((m) => m.id === id);
  const canAuthor = (
    msg: CommentMessage,
    info: { kind: 'create' | 'reply'; thread?: CommentThread }
  ) =>
    msg.userId === actorId || Boolean(canCreateMessage?.(msg, actorId, info));

  switch (command.kind) {
    case 'create': {
      const { thread } = command;
      if (current) return rejectComment('thread-exists');
      const first = thread.messages[0];
      return !first ||
        thread.messages.length !== 1 ||
        first.userId !== thread.userId ||
        !canAuthor(first, { kind: 'create', thread }) ||
        !isValidBody(first.body)
        ? rejectComment('invalid')
        : { ok: true };
    }
    case 'reply': {
      if (!current) return rejectComment('thread-missing');
      if (current.resolution) return rejectComment('thread-resolved');
      if (current.messages.some((m) => m.id === command.message.id)) {
        return rejectComment('message-exists');
      }
      return !canAuthor(command.message, { kind: 'reply', thread: current }) ||
        !isValidBody(command.message.body)
        ? rejectComment('invalid')
        : { ok: true };
    }
    case 'edit': {
      const stored = getStored(command.previous.id);
      if (!current || !stored) return rejectComment('message-missing');
      if (!speaksFor(current, stored)) return rejectComment('forbidden');
      if (!isSameCommentMessage(stored, command.previous)) {
        return rejectComment('stale');
      }
      return isValidBody(command.message.body)
        ? { ok: true }
        : rejectComment('invalid');
    }
    case 'resolve':
    case 'reopen': {
      if (!current) return rejectComment('thread-missing');
      return (current.resolution === null) !==
        (command.previous.resolution === null)
        ? rejectComment('stale')
        : { ok: true };
    }
    case 'removeMessage': {
      const stored = getStored(command.previous.id);
      if (!current || !stored) return rejectComment('message-missing');
      if (!(speaksFor(current, stored) || isOwner)) {
        return rejectComment('forbidden');
      }
      return !isSameCommentMessage(stored, command.previous) ||
        current.messages.length < 2
        ? rejectComment('stale')
        : { ok: true };
    }
    case 'removeThread': {
      if (!current) return rejectComment('thread-missing');
      const first = current.messages[0];
      const isLastAuthor =
        current.messages.length === 1 && first?.userId === actorId;
      if (
        current.userId !== actorId &&
        !(first && canSpeakFor?.(current, first, actorId)) &&
        !isLastAuthor &&
        !isOwner
      ) {
        return rejectComment('forbidden');
      }
      return isSameCommentThread(current, command.previous)
        ? { ok: true }
        : rejectComment('stale');
    }
    case 'setMessageData': {
      const stored = getStored(command.previous.id);
      if (!current || !stored) return rejectComment('message-missing');
      if (command.data !== undefined && !isPlainRecord(command.data)) {
        return rejectComment('invalid');
      }
      if (
        !speaksFor(current, stored) &&
        !isSelfReactionOnlyDiff(command.previous.data, command.data, actorId)
      ) {
        return rejectComment('forbidden');
      }
      if (
        !isSameCommentMessage(stored, command.previous) ||
        !sameJsonValue(stored.data ?? null, command.previous.data ?? null)
      ) {
        return rejectComment('stale');
      }
      return { ok: true };
    }
    case 'setThreadData': {
      if (!current) return rejectComment('thread-missing');
      if (command.data !== undefined && !isPlainRecord(command.data)) {
        return rejectComment('invalid');
      }
      const first = current.messages[0];
      if (
        current.userId !== actorId &&
        !(first && canSpeakFor?.(current, first, actorId))
      ) {
        return rejectComment('forbidden');
      }
      if (!sameJsonValue(current.data ?? null, command.previous.data ?? null)) {
        return rejectComment('stale');
      }
      return { ok: true };
    }
    default: {
      return rejectComment('invalid');
    }
  }
}
