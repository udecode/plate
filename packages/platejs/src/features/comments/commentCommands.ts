import type { Value } from '../../core';
import { valueEqual as isEqual } from '../../internal/utils/valueEqual';
import type {
  CommentAnchor,
  CommentMessage,
  CommentMutationRequest,
  CommentThread,
} from './BaseCommentsPlugin';

const PLAIN_BOOLEAN_MARKS = new Set([
  'bold',
  'code',
  'italic',
  'strikethrough',
  'underline',
]);
const PLAIN_SCRIPT_VALUES = new Set(['sub', 'sup']);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isSafeRecordKey = (key: string): boolean =>
  key.length > 0 &&
  key !== '__proto__' &&
  key !== 'constructor' &&
  key !== 'prototype';

const isSelfReactionOnlyDiff = (
  previousData: CommentMessage['data'],
  nextData: CommentMessage['data'],
  actorId: string
): boolean => {
  if (nextData !== undefined && !isRecord(nextData)) return false;

  const prevObj = isRecord(previousData) ? previousData : {};
  const nextObj = isRecord(nextData) ? nextData : {};
  const allKeys = new Set([...Object.keys(prevObj), ...Object.keys(nextObj)]);

  for (const key of allKeys) {
    if (key === 'reactions') continue;
    const prevVal = Object.hasOwn(prevObj, key) ? prevObj[key] : undefined;
    const nextVal = Object.hasOwn(nextObj, key) ? nextObj[key] : undefined;
    if (!isEqual(prevVal, nextVal)) return false;
  }

  const rawNextReactionsObj = Object.hasOwn(nextObj, 'reactions')
    ? nextObj.reactions
    : undefined;
  if (rawNextReactionsObj !== undefined && !isRecord(rawNextReactionsObj)) {
    return false;
  }

  const rawPrevReactionsObj = Object.hasOwn(prevObj, 'reactions')
    ? prevObj.reactions
    : undefined;
  const prevReactions = isRecord(rawPrevReactionsObj)
    ? rawPrevReactionsObj
    : {};
  const nextReactions = isRecord(rawNextReactionsObj)
    ? rawNextReactionsObj
    : {};
  const emojis = new Set([
    ...Object.keys(prevReactions),
    ...Object.keys(nextReactions),
  ]);

  for (const emoji of emojis) {
    if (!isSafeRecordKey(emoji)) return false;
    const rawPrev = Object.hasOwn(prevReactions, emoji)
      ? prevReactions[emoji]
      : undefined;
    const rawNext = Object.hasOwn(nextReactions, emoji)
      ? nextReactions[emoji]
      : undefined;

    if (rawNext !== undefined) {
      if (!Array.isArray(rawNext) || rawNext.length === 0) return false;
      const seen = new Set<string>();
      for (const item of rawNext) {
        if (typeof item !== 'string' || item.length === 0 || seen.has(item)) {
          return false;
        }
        seen.add(item);
      }
    }

    const prevUsers = Array.isArray(rawPrev)
      ? rawPrev.filter((user): user is string => typeof user === 'string')
      : [];
    const nextUsers = Array.isArray(rawNext) ? (rawNext as string[]) : [];
    const prevWithoutActor = prevUsers
      .filter((user) => user !== actorId)
      .sort();
    const nextWithoutActor = nextUsers
      .filter((user) => user !== actorId)
      .sort();

    if (!isEqual(prevWithoutActor, nextWithoutActor)) return false;
  }

  return true;
};

const hasSameImmutableThreadHeader = (
  previous: CommentThread,
  proposed: CommentThread
): boolean =>
  previous.id === proposed.id &&
  previous.userId === proposed.userId &&
  previous.createdAt === proposed.createdAt &&
  previous.excerpt === proposed.excerpt &&
  (previous.version ?? null) === (proposed.version ?? null) &&
  isEqual(previous.resolution, proposed.resolution) &&
  isEqual(previous.target, proposed.target);

const isPlainCommentText = (node: unknown) =>
  isRecord(node) &&
  typeof node.text === 'string' &&
  Object.entries(node).every(
    ([key, value]) =>
      key === 'text' ||
      (PLAIN_BOOLEAN_MARKS.has(key) && value === true) ||
      (key === 'script' &&
        typeof value === 'string' &&
        PLAIN_SCRIPT_VALUES.has(value))
  );

const isPlainCommentParagraph = (node: unknown) =>
  isRecord(node) &&
  node.type === 'paragraph' &&
  Array.isArray(node.children) &&
  node.children.length > 0 &&
  node.children.every(isPlainCommentText) &&
  Object.keys(node).every(
    (key) =>
      key === 'type' ||
      key === 'children' ||
      (key === 'id' && typeof node.id === 'string')
  );

/** Extracts newline-joined plain text from a comment body node array. */
export const getCommentBodyText = (body: readonly unknown[]): string =>
  body
    .map((node) =>
      isRecord(node) && Array.isArray(node.children)
        ? node.children
            .map((leaf) =>
              isRecord(leaf) && typeof leaf.text === 'string' ? leaf.text : ''
            )
            .join('')
        : ''
    )
    .join('\n');

/** Validates that a comment body consists of non-empty paragraphs with basic inline marks only. */
export const isPlainCommentBody = (body: unknown): body is Value =>
  Array.isArray(body) &&
  body.length > 0 &&
  body.every(isPlainCommentParagraph) &&
  getCommentBodyText(body).trim().length > 0;

/** Normalized mutation command parsed from a `CommentMutationRequest`. */
export type CommentCommand =
  | {
      anchor?: CommentAnchor;
      kind: 'create';
      thread: CommentThread;
    }
  | { kind: 'edit'; message: CommentMessage; previous: CommentMessage }
  | { kind: 'removeMessage'; previous: CommentMessage }
  | { kind: 'removeThread'; previous: CommentThread }
  | { kind: 'reopen' | 'resolve'; previous: CommentThread }
  | { kind: 'reply'; message: CommentMessage }
  | {
      data: CommentMessage['data'];
      kind: 'setMessageData';
      previous: CommentMessage;
    }
  | {
      data: CommentThread['data'];
      kind: 'setThreadData';
      previous: CommentThread;
    };

const changedMessages = (previous: CommentThread, proposed: CommentThread) => {
  const before = new Map(
    previous.messages.map((message) => [message.id, message])
  );
  const after = new Map(
    proposed.messages.map((message) => [message.id, message])
  );

  return {
    added: proposed.messages.filter((message) => !before.has(message.id)),
    edited: proposed.messages.filter(
      (message) =>
        before.has(message.id) && !isEqual(before.get(message.id), message)
    ),
    removed: previous.messages.filter((message) => !after.has(message.id)),
  };
};

/** Parses a client `CommentMutationRequest` into a single discrete server command, or `null` if malformed. */
export const parseCommentCommand = (
  request: CommentMutationRequest
): CommentCommand | null => {
  const { operation, previous, proposed } = request;

  switch (operation) {
    case 'createThread': {
      if (!proposed || previous) return null;
      if (proposed.target.type === 'range' && !request.anchor) return null;

      return { anchor: request.anchor, kind: 'create', thread: proposed };
    }
    case 'reply': {
      if (!previous || !proposed) return null;
      const { added, edited, removed } = changedMessages(previous, proposed);

      return added.length === 1 && edited.length === 0 && removed.length === 0
        ? { kind: 'reply', message: added[0] }
        : null;
    }
    case 'edit': {
      if (!previous || !proposed) return null;
      const { added, edited, removed } = changedMessages(previous, proposed);
      const before = previous.messages.find(
        (message) => message.id === edited[0]?.id
      );

      return edited.length === 1 &&
        added.length === 0 &&
        removed.length === 0 &&
        before
        ? { kind: 'edit', message: edited[0], previous: before }
        : null;
    }
    case 'resolve':
    case 'reopen': {
      return previous && proposed ? { kind: operation, previous } : null;
    }
    case 'removeMessage': {
      if (!previous) return null;
      if (!proposed) return { kind: 'removeThread', previous };
      const { added, edited, removed } = changedMessages(previous, proposed);

      return removed.length === 1 && added.length === 0 && edited.length === 0
        ? { kind: 'removeMessage', previous: removed[0] }
        : null;
    }
    case 'removeThread': {
      return previous && !proposed ? { kind: 'removeThread', previous } : null;
    }
    case 'setData': {
      if (!previous || !proposed) return null;
      if (
        !hasSameImmutableThreadHeader(previous, proposed) ||
        previous.messages.length !== proposed.messages.length ||
        (proposed.data !== undefined && !isRecord(proposed.data))
      ) {
        return null;
      }

      const changedDataMessages: Array<[CommentMessage, CommentMessage]> = [];

      for (let i = 0; i < previous.messages.length; i++) {
        const prevMessage = previous.messages[i];
        const nextMessage = proposed.messages[i];

        if (
          !isSameCommentMessage(prevMessage, nextMessage) ||
          prevMessage.createdAt !== nextMessage.createdAt ||
          (nextMessage.data !== undefined && !isRecord(nextMessage.data))
        ) {
          return null;
        }

        if (!isEqual(prevMessage.data ?? null, nextMessage.data ?? null)) {
          changedDataMessages.push([prevMessage, nextMessage]);
        }
      }

      const threadDataChanged = !isEqual(
        previous.data ?? null,
        proposed.data ?? null
      );

      if (threadDataChanged && changedDataMessages.length === 0) {
        return {
          data: proposed.data,
          kind: 'setThreadData',
          previous,
        };
      }

      if (!threadDataChanged && changedDataMessages.length === 1) {
        const [prevMessage, nextMessage] = changedDataMessages[0];

        return {
          data: nextMessage.data,
          kind: 'setMessageData',
          previous: prevMessage,
        };
      }

      return null;
    }
    default: {
      const _exhaustive: never = operation;
      void _exhaustive;
      return null;
    }
  }
};

/** Checks whether two comment messages share the same id, author, body, and edit timestamp. */
export const isSameCommentMessage = (
  left: CommentMessage,
  right: CommentMessage
): boolean =>
  left.id === right.id &&
  left.userId === right.userId &&
  isEqual(left.body, right.body) &&
  (left.editedAt ?? null) === (right.editedAt ?? null);

/** Checks whether two comment threads match in id, ordered messages, and resolution state. */
export const isSameCommentThread = (
  left: CommentThread,
  right: CommentThread
): boolean =>
  left.id === right.id &&
  left.messages.length === right.messages.length &&
  left.messages.every((message, index) =>
    isSameCommentMessage(message, right.messages[index])
  ) &&
  isEqual(left.resolution, right.resolution);

/** Authorization and concurrency verdict for a parsed `CommentCommand`. */
export type CommentCommandDecision = { code: string; ok: false } | { ok: true };

/** Context and optional delegation predicates for evaluating a `CommentCommand`. */
export type CommentCommandContext = {
  actorId: string;
  /** Optional check allowing `actorId` to author a newly created thread or reply under another `userId`. */
  canCreateMessage?: (
    message: CommentMessage,
    actorId: string,
    info: { kind: 'create' | 'reply'; thread?: CommentThread }
  ) => boolean;
  /** Optional check allowing `actorId` to edit or remove an existing stored message authored under another `userId`. */
  canSpeakFor?: (
    thread: CommentThread,
    message: CommentMessage,
    actorId: string
  ) => boolean;
  canWrite: boolean;
  current: CommentThread | null;
  isOwner: boolean;
  /** Custom body validator; defaults to `isPlainCommentBody`. */
  isValidBody?: (body: unknown) => boolean;
};

const reject = (code: string): CommentCommandDecision => ({ code, ok: false });

/** Evaluates write permission, authorship, body validity, and optimistic concurrency for a `CommentCommand`. */
export const decideCommentCommand = (
  command: CommentCommand,
  context: CommentCommandContext
): CommentCommandDecision => {
  const {
    actorId,
    canCreateMessage,
    canSpeakFor,
    canWrite,
    current,
    isOwner,
    isValidBody = isPlainCommentBody,
  } = context;

  if (!canWrite) return reject('forbidden');

  const speaksFor = (thread: CommentThread, message: CommentMessage) =>
    message.userId === actorId ||
    Boolean(canSpeakFor?.(thread, message, actorId));

  switch (command.kind) {
    case 'create': {
      const { thread } = command;

      if (current) return reject('thread-exists');

      const first = thread.messages[0];

      if (
        thread.messages.length !== 1 ||
        first.userId !== thread.userId ||
        !(
          first.userId === actorId ||
          canCreateMessage?.(first, actorId, { kind: 'create', thread })
        ) ||
        !isValidBody(first.body)
      ) {
        return reject('invalid');
      }

      return { ok: true };
    }
    case 'reply': {
      if (!current) return reject('thread-missing');
      if (current.resolution) return reject('thread-resolved');
      if (
        current.messages.some((message) => message.id === command.message.id)
      ) {
        return reject('message-exists');
      }
      if (
        !(
          command.message.userId === actorId ||
          canCreateMessage?.(command.message, actorId, {
            kind: 'reply',
            thread: current,
          })
        ) ||
        !isValidBody(command.message.body)
      ) {
        return reject('invalid');
      }

      return { ok: true };
    }
    case 'edit': {
      const stored = current?.messages.find(
        (message) => message.id === command.previous.id
      );

      if (!(current && stored)) return reject('message-missing');
      if (!speaksFor(current, stored)) return reject('forbidden');
      if (!isSameCommentMessage(stored, command.previous)) {
        return reject('stale');
      }
      if (!isValidBody(command.message.body)) return reject('invalid');

      return { ok: true };
    }
    case 'resolve':
    case 'reopen': {
      if (!current) return reject('thread-missing');
      if (
        (current.resolution === null) !==
        (command.previous.resolution === null)
      ) {
        return reject('stale');
      }

      return { ok: true };
    }
    case 'removeMessage': {
      const stored = current?.messages.find(
        (message) => message.id === command.previous.id
      );

      if (!current || !stored) return reject('message-missing');
      if (!(speaksFor(current, stored) || isOwner)) return reject('forbidden');
      if (!isSameCommentMessage(stored, command.previous)) {
        return reject('stale');
      }
      if (current.messages.length < 2) return reject('stale');

      return { ok: true };
    }
    case 'removeThread': {
      if (!current) return reject('thread-missing');

      const first = current.messages[0];
      const isLastMessageAuthor =
        current.messages.length === 1 && first?.userId === actorId;

      if (
        current.userId !== actorId &&
        !(first && canSpeakFor?.(current, first, actorId)) &&
        !isLastMessageAuthor &&
        !isOwner
      ) {
        return reject('forbidden');
      }
      if (!isSameCommentThread(current, command.previous)) {
        return reject('stale');
      }

      return { ok: true };
    }
    case 'setMessageData': {
      const stored = current?.messages.find(
        (message) => message.id === command.previous.id
      );

      if (!(current && stored)) return reject('message-missing');
      if (command.data !== undefined && !isRecord(command.data)) {
        return reject('invalid');
      }
      if (
        !speaksFor(current, stored) &&
        !isSelfReactionOnlyDiff(command.previous.data, command.data, actorId)
      ) {
        return reject('forbidden');
      }
      if (
        !isSameCommentMessage(stored, command.previous) ||
        !isEqual(stored.data ?? null, command.previous.data ?? null)
      ) {
        return reject('stale');
      }

      return { ok: true };
    }
    case 'setThreadData': {
      if (!current) return reject('thread-missing');
      if (command.data !== undefined && !isRecord(command.data)) {
        return reject('invalid');
      }

      const first = current.messages[0];

      if (
        current.userId !== actorId &&
        !(first && canSpeakFor?.(current, first, actorId))
      ) {
        return reject('forbidden');
      }
      if (!isEqual(current.data ?? null, command.previous.data ?? null)) {
        return reject('stale');
      }

      return { ok: true };
    }
    default: {
      const _exhaustive: never = command;
      void _exhaustive;
      return reject('invalid');
    }
  }
};
