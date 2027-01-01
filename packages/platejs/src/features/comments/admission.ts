import {
  type ElementNode,
  isElementNode,
  isTextNode,
  type NodeJSON,
} from '../../core';
import { sameJson } from '../../core/json';
import { getLinkHref } from '../../interchange/link-url';
import type {
  CommentAnchor,
  CommentBodyValue,
  CommentData,
  CommentThread,
} from './types';

export const isPlainRecord = (
  value: unknown
): value is Record<string, unknown> => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
};

export const cloneJsonValue = <T>(value: T, freeze = false): T => {
  if (value === null || typeof value !== 'object') return value;
  const out = Array.isArray(value)
    ? value.map((item) => cloneJsonValue(item, freeze))
    : Object.fromEntries(
        Object.entries(value)
          .filter(([, v]) => v !== undefined)
          .map(([k, v]) => [k, cloneJsonValue(v, freeze)])
      );
  return (freeze ? Object.freeze(out) : out) as T;
};

/** Whether two values hold the same. A field without a value counts as none. */
export const sameJsonValue = (a: unknown, b: unknown): boolean =>
  sameJson(cloneJsonValue(a), cloneJsonValue(b));

export const isPlainJsonValue = (
  value: unknown,
  seen = new WeakSet<object>()
): boolean => {
  if (
    value === null ||
    typeof value === 'boolean' ||
    typeof value === 'string'
  ) {
    return true;
  }
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value !== 'object' || seen.has(value)) return false;
  seen.add(value);
  try {
    // A list has one more of these, its length, and fewer when it has gaps.
    const own = Object.values(Object.getOwnPropertyDescriptors(value));
    return (
      (Array.isArray(value)
        ? own.length > value.length
        : isPlainRecord(value)) &&
      own.every((desc) => 'value' in desc && isPlainJsonValue(desc.value, seen))
    );
  } finally {
    seen.delete(value);
  }
};

export const isCommentData = (value: unknown): value is CommentData =>
  isPlainRecord(value) && isPlainJsonValue(value);

export function snapshotComment<T>(value: T): T {
  if (!isPlainJsonValue(value)) {
    throw new Error('Comments must contain JSON data');
  }
  return cloneJsonValue(value, true);
}

export function snapshotThread(thread: CommentThread): CommentThread {
  const clean = <T extends { readonly data?: CommentData }>(record: T): T => {
    if (record.data != null || !Object.hasOwn(record, 'data')) return record;
    const { data: _, ...rest } = record;
    return rest as T;
  };
  return snapshotComment({
    ...clean(thread),
    messages: thread.messages.map(clean),
  });
}

export const normalizeCommentBody = (
  body: CommentBodyValue | string
): CommentBodyValue =>
  typeof body === 'string'
    ? [{ children: [{ text: body }], type: 'paragraph' }]
    : cloneJsonValue(body);

const nodePlainText = (node: unknown): string => {
  if (!node || typeof node !== 'object') return '';
  if (typeof (node as { text?: unknown }).text === 'string') {
    return (node as { text: string }).text;
  }
  return 'children' in node && Array.isArray((node as ElementNode).children)
    ? (node as ElementNode).children.map(nodePlainText).join('')
    : '';
};

/** Extracts plain newline-joined text from a comment body string or node array. */
export const getCommentBodyText = (
  body: string | readonly unknown[]
): string =>
  typeof body === 'string' ? body : body.map(nodePlainText).join('\n');

const isCommentInlineNode = (node: unknown): boolean =>
  isTextNode(node) ||
  (isElementNode(node) &&
    node.type === 'link' &&
    typeof (node as Record<string, unknown>).url === 'string' &&
    Boolean(getLinkHref((node as Record<string, unknown>).url as string)) &&
    node.children.length > 0 &&
    node.children.every((child) => isTextNode(child)));

/** Type guard checking whether a comment body consists of non-empty paragraphs with text or safe inline links. */
export function isPlainCommentBody(body: unknown): body is CommentBodyValue {
  if (!Array.isArray(body) || body.length === 0) return false;
  return (
    body.every(
      (node) =>
        isElementNode(node as NodeJSON) &&
        (node as ElementNode).type === 'paragraph' &&
        (node as ElementNode).children.length > 0 &&
        (node as ElementNode).children.every(isCommentInlineNode)
    ) && getCommentBodyText(body).trim().length > 0
  );
}

export const isCommentId = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0;

type Check = (value: unknown) => boolean;
/** Whether a record has the right kind of value in each of these fields. */
const hasShape = (
  value: unknown,
  shape: Readonly<Record<string, Check>>
): value is Record<string, unknown> =>
  isPlainRecord(value) &&
  Object.entries(shape).every(([name, check]) => check(value[name]));
/** The same for a record that must have no other fields. */
const isExactly = (value: unknown, shape: Readonly<Record<string, Check>>) =>
  hasShape(value, shape) &&
  Object.keys(value).every((name) => Object.hasOwn(shape, name));
const or =
  (none: string | null | undefined, check: Check): Check =>
  (value) =>
    value === none || check(value);
const isListOf =
  (check: Check): Check =>
  (value) =>
    Array.isArray(value) && value.every((item) => check(item));
const isStr: Check = (value) => typeof value === 'string';
const isFull: Check = (value) =>
  typeof value === 'string' && value.trim().length > 0;
const isIsoTimestamp: Check = (value) =>
  typeof value === 'string' &&
  /^\d{4}-\d{2}-\d{2}T/.test(value) &&
  !Number.isNaN(Date.parse(value));

const isOffset = (value: unknown): value is number =>
  Number.isSafeInteger(value) && Number(value) >= 0;
export const isValidCommentVersion = (value: unknown): value is number =>
  isOffset(value) && value !== Number.MAX_SAFE_INTEGER;

const isValidCommentNodeList: Check = (nodes) =>
  Array.isArray(nodes) &&
  nodes.length > 0 &&
  nodes.every(
    (node) =>
      hasShape(node, { text: isStr }) ||
      hasShape(node, { children: isValidCommentNodeList, type: isStr })
  );

export const hasCommentBodyText = (nodes: readonly unknown[]): boolean =>
  nodes.some(
    (node) =>
      isPlainRecord(node) &&
      (isFull(node.text) ||
        isFull(node.ref) ||
        (Array.isArray(node.children) && hasCommentBodyText(node.children)))
  );

const isStrictTarget: Check = (value) =>
  isExactly(value, { type: (type) => type === 'range' }) ||
  isExactly(value, {
    id: isCommentId,
    incarnation: or(undefined, isCommentId),
    members: or(
      undefined,
      isListOf((member) =>
        isExactly(member, {
          id: isCommentId,
          incarnations: or(undefined, isListOf(isCommentId)),
        })
      )
    ),
    type: (type) => type === 'change',
  });
const isOptData: Check = (value) => value == null || isPlainRecord(value);

export const isAdmissibleInitialThread = (
  value: unknown
): value is CommentThread =>
  hasShape(value, {
    createdAt: isIsoTimestamp,
    data: isOptData,
    excerpt: isStr,
    id: isCommentId,
    messages: (all) =>
      Array.isArray(all) &&
      all.length > 0 &&
      all.every((message) =>
        hasShape(message, {
          body: (body) =>
            isValidCommentNodeList(body) &&
            hasCommentBodyText(body as readonly unknown[]),
          createdAt: isIsoTimestamp,
          data: isOptData,
          editedAt: or(undefined, isIsoTimestamp),
          id: isCommentId,
          userId: isCommentId,
        })
      ) &&
      new Set(all.map(({ id }) => id)).size === all.length,
    resolution: or(null, (resolution) =>
      hasShape(resolution, {
        resolvedAt: or(null, isIsoTimestamp),
        userId: or(null, isCommentId),
      })
    ),
    target: isStrictTarget,
    userId: isCommentId,
    version: or(undefined, isValidCommentVersion),
  });

const isAnchorEnd: Check = (value) =>
  hasShape(value, { elementId: isCommentId, offset: isOffset });

export const isValidCommentAnchor = (value: unknown): value is CommentAnchor =>
  hasShape(value, {
    end: isAnchorEnd,
    quote: (quote) =>
      hasShape(quote, {
        exact: isStr,
        prefix: or(undefined, isStr),
        suffix: or(undefined, isStr),
      }),
    revision: or(undefined, isCommentId),
    root: or(undefined, isCommentId),
    start: isAnchorEnd,
  });

/** Type guard validating the required shape of a CommentThread object. */
export const isValidCommentThread = (value: unknown): value is CommentThread =>
  hasShape(value, {
    id: isCommentId,
    messages: Array.isArray,
    target: (target) =>
      isPlainRecord(target) &&
      (target.type === 'range' ||
        (target.type === 'change' && isCommentId(target.id))),
  });
