import {
  type ElementNode,
  isElementNode,
  isTextNode,
  type NodeJSON,
} from '../../core';
import type {
  CommentAnchor,
  CommentBodyValue,
  CommentData,
  CommentsLoadIssue,
  CommentTarget,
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

export const cloneJsonValue = <T>(value: T): T => {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(cloneJsonValue) as unknown as T;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    if (v !== undefined) out[k] = cloneJsonValue(v);
  }
  return out as T;
};

export const sameJsonValue = (a: unknown, b: unknown): boolean => {
  if (Object.is(a, b)) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((item, idx) => sameJsonValue(item, b[idx]))
    );
  }
  const recA = a as Record<string, unknown>;
  const recB = b as Record<string, unknown>;
  const keysA = Object.keys(recA).filter((k) => recA[k] !== undefined);
  const keysB = Object.keys(recB).filter((k) => recB[k] !== undefined);
  return (
    keysA.length === keysB.length &&
    keysA.every(
      (k) => Object.hasOwn(recB, k) && sameJsonValue(recA[k], recB[k])
    )
  );
};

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
    if (Array.isArray(value)) {
      for (let i = 0; i < value.length; i += 1) {
        const desc = Object.getOwnPropertyDescriptor(value, i);
        if (
          !desc ||
          !('value' in desc) ||
          !isPlainJsonValue(desc.value, seen)
        ) {
          return false;
        }
      }
      return true;
    }
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) return false;
    return Object.values(Object.getOwnPropertyDescriptors(value)).every(
      (desc) => 'value' in desc && isPlainJsonValue(desc.value, seen)
    );
  } finally {
    seen.delete(value);
  }
};

export function snapshotComment<T>(value: T): T {
  if (!isPlainJsonValue(value)) {
    throw new Error('Comments must contain JSON data');
  }
  const freeze = (item: unknown): void => {
    if (!item || typeof item !== 'object') return;
    for (const child of Object.values(item)) freeze(child);
    Object.freeze(item);
  };
  const result = cloneJsonValue(value);
  freeze(result);
  return result;
}

export function snapshotThread(thread: CommentThread): CommentThread {
  const clean = <T extends { readonly data?: CommentData }>(record: T): T => {
    if (record.data != null || !Object.hasOwn(record, 'data')) return record;
    const result = { ...record };
    Reflect.deleteProperty(result, 'data');
    return result;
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

/** Type guard checking whether a comment body consists of non-empty plain paragraphs. */
export function isPlainCommentBody(body: unknown): body is CommentBodyValue {
  if (!Array.isArray(body) || body.length === 0) return false;
  return (
    body.every(
      (node) =>
        isElementNode(node as NodeJSON) &&
        (node as ElementNode).type === 'paragraph' &&
        (node as ElementNode).children.length > 0 &&
        (node as ElementNode).children.every((child) => isTextNode(child))
    ) && getCommentBodyText(body).trim().length > 0
  );
}

export const isCommentId = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0;

function isValidCommentTarget(value: unknown): value is CommentTarget {
  if (!isPlainRecord(value)) return false;
  return (
    value.type === 'range' || (value.type === 'change' && isCommentId(value.id))
  );
}

const isIsoTimestamp = (value: unknown): value is string =>
  typeof value === 'string' &&
  /^\d{4}-\d{2}-\d{2}T/.test(value) &&
  Number.isFinite(Date.parse(value));

export const isValidCommentVersion = (value: unknown): value is number =>
  typeof value === 'number' &&
  Number.isSafeInteger(value) &&
  value >= 0 &&
  value < Number.MAX_SAFE_INTEGER;

const isValidCommentNodeList = (nodes: unknown): boolean =>
  Array.isArray(nodes) &&
  nodes.length > 0 &&
  nodes.every(
    (node) =>
      isPlainRecord(node) &&
      (typeof node.text === 'string' ||
        (typeof node.type === 'string' &&
          Array.isArray(node.children) &&
          isValidCommentNodeList(node.children)))
  );

export const hasCommentBodyText = (nodes: readonly unknown[]): boolean =>
  nodes.some(
    (node) =>
      isPlainRecord(node) &&
      ((typeof node.text === 'string' && node.text.trim().length > 0) ||
        (typeof node.ref === 'string' && node.ref.trim().length > 0) ||
        (Array.isArray(node.children) && hasCommentBodyText(node.children)))
  );

const isValidStrictCommentTarget = (value: unknown): value is CommentTarget => {
  if (!isPlainRecord(value)) return false;
  if (value.type === 'range') return Object.keys(value).length === 1;
  if (value.type !== 'change' || !isCommentId(value.id)) return false;
  if (
    Object.keys(value).some(
      (k) =>
        k !== 'type' && k !== 'id' && k !== 'incarnation' && k !== 'members'
    ) ||
    (value.incarnation !== undefined && !isCommentId(value.incarnation))
  ) {
    return false;
  }
  return (
    value.members === undefined ||
    (Array.isArray(value.members) &&
      value.members.every(
        (m) =>
          isPlainRecord(m) &&
          isCommentId(m.id) &&
          Object.keys(m).every((k) => k === 'id' || k === 'incarnations') &&
          (m.incarnations === undefined ||
            (Array.isArray(m.incarnations) &&
              m.incarnations.every(isCommentId)))
      ))
  );
};

export const isAdmissibleInitialThread = (
  value: unknown
): value is CommentThread => {
  if (
    !isPlainRecord(value) ||
    !isCommentId(value.id) ||
    !isCommentId(value.userId) ||
    !isIsoTimestamp(value.createdAt) ||
    typeof value.excerpt !== 'string' ||
    (value.version !== undefined && !isValidCommentVersion(value.version)) ||
    !isValidStrictCommentTarget(value.target) ||
    (value.data !== undefined &&
      value.data !== null &&
      !isPlainRecord(value.data)) ||
    (value.resolution !== null &&
      (!isPlainRecord(value.resolution) ||
        (value.resolution.resolvedAt !== null &&
          !isIsoTimestamp(value.resolution.resolvedAt)) ||
        (value.resolution.userId !== null &&
          !isCommentId(value.resolution.userId)))) ||
    !Array.isArray(value.messages) ||
    value.messages.length === 0
  ) {
    return false;
  }
  const seenMsgIds = new Set<string>();
  for (const msg of value.messages) {
    if (
      !isPlainRecord(msg) ||
      !isCommentId(msg.id) ||
      seenMsgIds.has(msg.id) ||
      !isCommentId(msg.userId) ||
      !isIsoTimestamp(msg.createdAt) ||
      (msg.editedAt !== undefined && !isIsoTimestamp(msg.editedAt)) ||
      (msg.data !== undefined &&
        msg.data !== null &&
        !isPlainRecord(msg.data)) ||
      !isValidCommentNodeList(msg.body) ||
      !hasCommentBodyText(msg.body as readonly unknown[])
    ) {
      return false;
    }
    seenMsgIds.add(msg.id);
  }
  return true;
};

const isValidCommentAnchorEndpoint = (ep: unknown): boolean =>
  isPlainRecord(ep) &&
  isCommentId(ep.elementId) &&
  typeof ep.offset === 'number' &&
  Number.isSafeInteger(ep.offset) &&
  ep.offset >= 0;

export const isValidCommentAnchor = (value: unknown): value is CommentAnchor =>
  isPlainRecord(value) &&
  isValidCommentAnchorEndpoint(value.start) &&
  isValidCommentAnchorEndpoint(value.end) &&
  isPlainRecord(value.quote) &&
  typeof value.quote.exact === 'string' &&
  (value.quote.prefix === undefined ||
    typeof value.quote.prefix === 'string') &&
  (value.quote.suffix === undefined ||
    typeof value.quote.suffix === 'string') &&
  (value.revision === undefined || isCommentId(value.revision)) &&
  (value.root === undefined || isCommentId(value.root));

/** Type guard validating the required shape of a CommentThread object. */
export function isValidCommentThread(value: unknown): value is CommentThread {
  if (!value || typeof value !== 'object') return false;
  const rec = value as Record<string, unknown>;
  return (
    isCommentId(rec.id) &&
    Array.isArray(rec.messages) &&
    isValidCommentTarget(rec.target)
  );
}

export const sameStringList = (
  a: readonly string[],
  b: readonly string[]
): boolean => a.length === b.length && a.every((item, idx) => item === b[idx]);

export const sameIssuesList = (
  a: readonly CommentsLoadIssue[],
  b: readonly CommentsLoadIssue[]
): boolean =>
  a.length === b.length &&
  a.every((item, idx) => item.code === b[idx].code && item.id === b[idx].id);
