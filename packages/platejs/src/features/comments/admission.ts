import {
  type ElementNode,
  isElementNode,
  isTextNode,
  type NodeJSON,
} from '../../core';
import { stableJson } from '../../core/json';
import { MAX_PARTS } from '../../core/places';
import { getLinkHref } from '../../interchange/link-url';
import type { CommentReceipt, CommentStore } from './store';
import type {
  CommentAnchor,
  CommentBodyValue,
  CommentData,
  CommentTarget,
  CommentThread,
} from './types';

export const remoteWaiters =
  /*#__PURE__*/
  new WeakMap<
    CommentStore,
    (id: string, signal?: AbortSignal) => Promise<CommentReceipt>
  >();

export const isPlainRecord = (
  value: unknown
): value is Record<string, unknown> =>
  typeof value === 'object' &&
  value !== null &&
  !Array.isArray(value) &&
  [Object.prototype, null].includes(Object.getPrototypeOf(value));

export const cloneJsonValue = <T>(value: T): T =>
  JSON.parse(JSON.stringify(value)) as T;

export const sameJsonValue = (a: unknown, b: unknown): boolean =>
  stableJson(a) === stableJson(b);

export const isPlainJsonValue = (
  value: unknown,
  seen = new WeakSet<object>()
): boolean => {
  if (
    value === null ||
    typeof value === 'boolean' ||
    typeof value === 'string' ||
    Number.isFinite(value)
  ) {
    return true;
  }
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

/** How many earlier places of its text an anchor knows. */
export const MAX_BEFORE = 16;

// ---- the shape of a record that can come from anywhere

type Check = (value: unknown) => boolean;
export type Shape = Readonly<Record<string, Check>>;
/** Whether a record has the right kind of value in each of these fields. */
export const hasShape = (
  value: unknown,
  shape: Shape
): value is Record<string, unknown> =>
  isPlainRecord(value) &&
  Object.entries(shape).every(([name, check]) => check(value[name]));
/** The same for a record that must have no other fields. */
export const isExactly = (
  value: unknown,
  shape: Shape
): value is Record<string, unknown> =>
  hasShape(value, shape) &&
  Object.keys(value).every((name) => Object.hasOwn(shape, name));
export const orNull =
  (check: Check): Check =>
  (value) =>
    value === null || check(value);
export const maybe =
  (check: Check): Check =>
  (value) =>
    value === undefined || check(value);
export const isListOf =
  <T>(check: (value: unknown) => value is T, most = 1 / 0) =>
  (value: unknown): value is readonly T[] =>
    Array.isArray(value) && value.length <= most && value.every(check);
export const isText =
  (most = 1 / 0, least = 0) =>
  (value: unknown): value is string =>
    typeof value === 'string' && value.length >= least && value.length <= most;
/** A whole number that is not below zero. */
export const isOffset = (value: unknown): value is number =>
  Number.isSafeInteger(value) && Number(value) >= 0;
export const isCommentId =
  /*#__PURE__*/
  isText(256, 1);

const isFull: Check = (value) => isText()(value) && value.trim().length > 0;
const isIsoTimestamp: Check = (value) =>
  isText()(value) &&
  /^\d{4}-\d{2}-\d{2}T/.test(value) &&
  Number.isFinite(Date.parse(value));

const isValidCommentNode = (node: unknown): node is object =>
  hasShape(node, { text: isText() }) ||
  hasShape(node, { children: isValidCommentNodeList, type: isText() });
const isValidCommentNodeList = (nodes: unknown): nodes is CommentBodyValue =>
  isListOf(isValidCommentNode)(nodes) && nodes.length > 0;
/** All nodes of a body, also those that are in others. */
export const nodesOf = (
  nodes: readonly unknown[]
): ReadonlyArray<Record<string, unknown>> =>
  nodes.flatMap((node) =>
    isPlainRecord(node)
      ? [node, ...nodesOf(Array.isArray(node.children) ? node.children : [])]
      : []
  );
export const hasCommentBodyText = (nodes: readonly unknown[]): boolean =>
  nodesOf(nodes).some(({ ref, text }) => isFull(text) || isFull(ref));
export const isSaid = (body: unknown): body is CommentBodyValue =>
  isValidCommentNodeList(body) && hasCommentBodyText(body);

const isMember = (value: unknown): value is object =>
  isExactly(value, {
    id: isCommentId,
    incarnations: maybe(isListOf(isCommentId, 256)),
  });
export const isCommentTarget = (value: unknown): value is CommentTarget =>
  isExactly(value, { type: (type) => type === 'range' }) ||
  isExactly(value, {
    id: isCommentId,
    incarnation: maybe(isCommentId),
    members: maybe(isListOf(isMember, 256)),
    type: (type) => type === 'change',
  });

const isAnchorEnd: Check = (value) =>
  isExactly(value, { elementId: isCommentId, offset: isOffset });
const isNames = (value: unknown): value is object =>
  isExactly(value, {
    encoded: isText(65_536, 1),
    epoch: isText(256),
    root: maybe(isCommentId),
    version: isOffset,
  });
const anchorPart: Shape = {
  end: isAnchorEnd,
  quote: (quote) =>
    isExactly(quote, {
      exact: isText(65_536),
      prefix: maybe(isText(64)),
      suffix: maybe(isText(64)),
    }),
  start: isAnchorEnd,
};
const isPart = (value: unknown): value is object =>
  isExactly(value, anchorPart);
const isOptTrue =
  /*#__PURE__*/
  maybe((value) => value === true);
const isOptId =
  /*#__PURE__*/
  maybe(isCommentId);
export const isCommentAnchor = (value: unknown): value is CommentAnchor =>
  isExactly(value, {
    ...anchorPart,
    before: maybe(isListOf(isNames, MAX_BEFORE)),
    docAnchor: maybe(isNames),
    erased: isOptTrue,
    more: maybe(isListOf(isPart, MAX_PARTS)),
    order: maybe(isOffset),
    revision: isOptId,
    root: isOptId,
    suggested: isOptTrue,
    visit: isOptId,
  });

const isOptData: Check = (value) => value == null || isPlainRecord(value);
const isReaction = (value: unknown): value is object =>
  hasShape(value, { emoji: isCommentId, userIds: isListOf(isCommentId) });
export const isAdmissibleInitialThread = (
  value: unknown
): value is CommentThread =>
  hasShape(value, {
    createdAt: isIsoTimestamp,
    data: isOptData,
    excerpt: isText(),
    id: isCommentId,
    messages: (all) =>
      Array.isArray(all) &&
      all.length > 0 &&
      all.every((message) =>
        hasShape(message, {
          body: isSaid,
          createdAt: isIsoTimestamp,
          data: isOptData,
          editedAt: maybe(isIsoTimestamp),
          id: isCommentId,
          reactions: maybe(isListOf(isReaction)),
          userId: isCommentId,
        })
      ) &&
      new Set(all.map(({ id }) => id)).size === all.length,
    resolution: orNull((resolution) =>
      hasShape(resolution, {
        resolvedAt: orNull(isIsoTimestamp),
        userId: orNull(isCommentId),
      })
    ),
    target: isCommentTarget,
    userId: isCommentId,
    version: maybe(isOffset),
  }) && isPlainJsonValue(value);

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
