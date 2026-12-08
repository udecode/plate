import {
  type Descendant,
  ElementApi,
  type NamedRootKey,
  NodeApi,
  type Value,
} from '../../core';
import { cloneEditorJsonValue, MAIN_ROOT_KEY } from '../../facade';
import type {
  CommentData,
  CommentsLoadIssue,
  CommentThread,
} from './BaseCommentsPlugin';

export const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

export const isCommentId = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0;

export const isVersion = (value: unknown): value is number =>
  typeof value === 'number' &&
  Number.isSafeInteger(value) &&
  value >= 0 &&
  value < Number.MAX_SAFE_INTEGER;

const timestamp = (value: unknown) =>
  typeof value === 'string' &&
  /^\d{4}-\d{2}-\d{2}T/.test(value) &&
  Number.isFinite(Date.parse(value));

const isAbortError = (error: unknown): boolean =>
  (error instanceof Error && error.name === 'AbortError') ||
  (typeof DOMException !== 'undefined' &&
    error instanceof DOMException &&
    error.name === 'AbortError');

export const isCallerAbort = (
  signal: AbortSignal | undefined,
  error: unknown
): boolean =>
  Boolean(signal?.aborted && (error === signal.reason || isAbortError(error)));

const snapshotCommentData = (
  value: unknown,
  ancestors = new Set<object>()
): unknown => {
  if (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'boolean' ||
    (typeof value === 'number' && Number.isFinite(value))
  ) {
    return value;
  }
  if (
    !value ||
    typeof value !== 'object' ||
    ancestors.has(value) ||
    (!Array.isArray(value) &&
      Object.getPrototypeOf(value) !== Object.prototype &&
      Object.getPrototypeOf(value) !== null)
  ) {
    throw new Error('Comments must contain JSON data');
  }
  ancestors.add(value);
  if (
    Array.isArray(value) &&
    Reflect.ownKeys(value).length !== value.length + 1
  ) {
    throw new Error('Comments must contain dense JSON arrays');
  }
  const copy: unknown[] | Record<string, unknown> = Array.isArray(value)
    ? []
    : {};
  for (const key of Reflect.ownKeys(value)) {
    if (Array.isArray(value) && key === 'length') continue;
    if (
      Array.isArray(value) &&
      (typeof key !== 'string' ||
        !/^(0|[1-9]\d*)$/.test(key) ||
        Number(key) >= value.length)
    ) {
      throw new Error('Comments must contain dense JSON arrays');
    }
    const property = Object.getOwnPropertyDescriptor(value, key);
    if (
      typeof key !== 'string' ||
      !property ||
      !Object.hasOwn(property, 'value') ||
      !property.enumerable
    ) {
      throw new Error('Comments must contain JSON data');
    }
    Object.defineProperty(copy, key, {
      enumerable: true,
      value: snapshotCommentData(property.value, ancestors),
    });
  }
  ancestors.delete(value);
  return Object.freeze(copy);
};

export const isValidChangeTarget = (
  target: Record<string, unknown>
): boolean => {
  if (target.type !== 'change' || !isCommentId(target.id)) return false;

  for (const key of Object.keys(target)) {
    if (
      key !== 'type' &&
      key !== 'id' &&
      key !== 'incarnation' &&
      key !== 'members'
    ) {
      return false;
    }
  }
  if (target.incarnation !== undefined && !isCommentId(target.incarnation)) {
    return false;
  }
  if (target.members !== undefined) {
    if (!Array.isArray(target.members)) return false;

    for (const member of target.members) {
      if (!record(member) || !isCommentId(member.id)) return false;
      for (const key of Object.keys(member)) {
        if (key !== 'id' && key !== 'incarnations') return false;
      }
      if (
        member.incarnations !== undefined &&
        (!Array.isArray(member.incarnations) ||
          !member.incarnations.every(isCommentId))
      ) {
        return false;
      }
    }
  }

  return true;
};

/** Validate the external canonical record before it becomes live state. */
const hasCommentInlineContent = (nodes: readonly Descendant[]): boolean =>
  nodes.some((node) => {
    if (!ElementApi.isElement(node)) return false;
    const { ref } = node as Record<string, unknown>;

    if (typeof ref === 'string' && ref.trim().length > 0) return true;

    return hasCommentInlineContent(node.children);
  });

const hasCommentBodyContent = (body: Value): boolean =>
  body
    .map((node) => NodeApi.string(node))
    .join('\n')
    .trim().length > 0 || hasCommentInlineContent(body);

const validateThread = (input: unknown): CommentThread => {
  if (
    !record(input) ||
    !isCommentId(input.id) ||
    !isCommentId(input.userId) ||
    !timestamp(input.createdAt) ||
    typeof input.excerpt !== 'string' ||
    (input.version !== undefined && !isVersion(input.version)) ||
    !record(input.target) ||
    (input.target.type === 'range'
      ? Object.keys(input.target).length !== 1
      : !isValidChangeTarget(input.target)) ||
    (input.data !== undefined && !record(input.data)) ||
    (input.resolution !== null &&
      (!record(input.resolution) ||
        (input.resolution.resolvedAt !== null &&
          !timestamp(input.resolution.resolvedAt)) ||
        (input.resolution.userId !== null &&
          !isCommentId(input.resolution.userId)))) ||
    !Array.isArray(input.messages) ||
    input.messages.length === 0
  ) {
    throw new Error('Invalid comment thread');
  }
  const messageIds = new Set<string>();
  for (const message of input.messages) {
    if (
      !record(message) ||
      !isCommentId(message.id) ||
      messageIds.has(message.id) ||
      !isCommentId(message.userId) ||
      !timestamp(message.createdAt) ||
      (message.editedAt !== undefined && !timestamp(message.editedAt)) ||
      (message.data !== undefined && !record(message.data)) ||
      !NodeApi.isNodeList(message.body, { deep: true }) ||
      !hasCommentBodyContent(message.body as Value)
    ) {
      throw new Error('Invalid comment message');
    }
    messageIds.add(message.id);
  }
  return input as CommentThread;
};

const withoutNullData = (value: unknown) => {
  if (!record(value) || value.data !== null) return value;
  const { data: _data, ...rest } = value;
  return Object.freeze(rest);
};

export const prepareCommentThread = (input: unknown): CommentThread => {
  const thread = withoutNullData(snapshotCommentData(input));
  return validateThread(
    record(thread) && Array.isArray(thread.messages)
      ? Object.freeze({
          ...thread,
          messages: Object.freeze(thread.messages.map(withoutNullData)),
        })
      : thread
  );
};

export const prepareCommentData = (
  input: unknown
): CommentData | null | undefined => {
  if (input === undefined || input === null) return null;
  try {
    const data = snapshotCommentData(input);
    return record(data) ? (data as CommentData) : undefined;
  } catch {
    return undefined;
  }
};

export const replaceCommentData = <T extends Readonly<{ data?: CommentData }>>(
  { data: _previous, ...rest }: T,
  data: CommentData | null
) => (data === null ? rest : { ...rest, data });

export const ownValue = (value: object, key: PropertyKey) => {
  const property = Object.getOwnPropertyDescriptor(value, key);
  return property && Object.hasOwn(property, 'value')
    ? property.value
    : undefined;
};

export const admitThreads = (value: unknown) => {
  const rows = record(value) ? ownValue(value, 'threads') : undefined;
  const anchorsObj = record(value) ? ownValue(value, 'anchors') : undefined;
  if (!Array.isArray(rows) || !record(anchorsObj)) {
    throw new Error(
      'Saved comments need a threads array and an anchors record'
    );
  }
  const threads = new Map<string, CommentThread>();
  const issues: CommentsLoadIssue[] = [];
  for (let index = 0; index < rows.length; index++) {
    const row = ownValue(rows, index);
    const rowId = record(row) ? ownValue(row, 'id') : undefined;
    let thread: CommentThread;
    try {
      thread = prepareCommentThread(row);
    } catch {
      issues.push({
        code: 'invalid-thread',
        id: isCommentId(rowId) ? rowId : null,
      });
      continue;
    }
    if (threads.has(thread.id)) {
      issues.push({ code: 'duplicate-thread', id: thread.id });
    } else threads.set(thread.id, thread);
  }
  return { anchors: anchorsObj, issues, threads };
};

export const freezeComment = <T>(value: T): T => {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    Object.values(value).forEach(freezeComment);
  }
  return value;
};

export const sameIds = (left: readonly string[], right: readonly string[]) =>
  left.length === right.length &&
  left.every((id, index) => id === right[index]);

export const retainIds = (previous: readonly string[], next: string[]) =>
  sameIds(previous, next) ? previous : Object.freeze(next);

export const normalizeBody = (body: Value) => {
  if (!NodeApi.isNodeList(body, { deep: true })) return null;
  const next = cloneEditorJsonValue(body);
  return next
    .map((node) => NodeApi.string(node))
    .join('\n')
    .trim()
    ? freezeComment(next)
    : null;
};

export const rootKeyOf = (root: NamedRootKey | undefined): string =>
  root ?? MAIN_ROOT_KEY;
