import {
  cloneValue,
  type Descendant,
  type ElementNode,
  getPlainText,
  isElementNode,
  isTextNode,
} from '../../core';
import type {
  CommentAnchor,
  CommentBodyValue,
  CommentData,
  CommentsLoadIssue,
  CommentTarget,
  CommentThread,
} from './types';

export function isPlainRecord(
  value: unknown
): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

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
  if (typeof value !== 'object') return false;
  if (seen.has(value)) return false;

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
    for (const desc of Object.values(Object.getOwnPropertyDescriptors(value))) {
      if (!('value' in desc) || !isPlainJsonValue(desc.value, seen)) {
        return false;
      }
    }
    return true;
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
  const result = cloneValue(value);
  freeze(result);
  return result;
}

export function snapshotThread(thread: CommentThread) {
  const clean = <T extends { readonly data?: CommentData }>(record: T) => {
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

export function normalizeCommentBody(
  body: CommentBodyValue | string
): CommentBodyValue {
  if (typeof body === 'string') {
    return [{ children: [{ text: body }], type: 'paragraph' }];
  }
  return cloneValue(body);
}

/** Extracts plain newline-joined text from a comment body string or node array. */
export function getCommentBodyText(body: string | readonly unknown[]): string {
  if (typeof body === 'string') return body;
  return body
    .map((node) => {
      if (!node || typeof node !== 'object') return '';
      if ('children' in node && Array.isArray((node as ElementNode).children)) {
        return getPlainText([node as Descendant]);
      }
      if (typeof (node as { text?: unknown }).text === 'string') {
        return (node as { text: string }).text;
      }
      return '';
    })
    .join('\n');
}

/** Type guard checking whether a comment body consists of non-empty plain paragraphs. */
export function isPlainCommentBody(body: unknown): body is CommentBodyValue {
  if (!Array.isArray(body) || body.length === 0) return false;
  return (
    body.every(
      (node) =>
        isElementNode(node) &&
        node.type === 'paragraph' &&
        node.children.length > 0 &&
        node.children.every((child) => isTextNode(child))
    ) && getCommentBodyText(body).trim().length > 0
  );
}

function isValidCommentTarget(value: unknown): value is CommentTarget {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const rec = value as Record<string, unknown>;
  if (rec.type === 'range') return true;
  return (
    rec.type === 'change' && typeof rec.id === 'string' && rec.id.length > 0
  );
}

const isIsoTimestamp = (value: unknown): value is string =>
  typeof value === 'string' &&
  /^\d{4}-\d{2}-\d{2}T/.test(value) &&
  Number.isFinite(Date.parse(value));

const isValidVersion = (value: unknown): value is number =>
  typeof value === 'number' &&
  Number.isSafeInteger(value) &&
  value >= 0 &&
  value < Number.MAX_SAFE_INTEGER;

const isValidCommentNodeList = (nodes: unknown): boolean => {
  if (!Array.isArray(nodes) || nodes.length === 0) return false;
  for (const node of nodes) {
    if (!isPlainRecord(node)) return false;
    if (typeof node.text === 'string') continue;
    if (typeof node.type === 'string' && Array.isArray(node.children)) {
      if (!isValidCommentNodeList(node.children)) return false;
      continue;
    }
    return false;
  }
  return true;
};

export const hasCommentBodyText = (nodes: readonly unknown[]): boolean => {
  for (const node of nodes) {
    if (!isPlainRecord(node)) continue;
    if (typeof node.text === 'string' && node.text.trim().length > 0) {
      return true;
    }
    if (typeof node.ref === 'string' && node.ref.trim().length > 0) {
      return true;
    }
    if (Array.isArray(node.children) && hasCommentBodyText(node.children)) {
      return true;
    }
  }
  return false;
};

export const isValidStrictCommentTarget = (
  value: unknown
): value is CommentTarget => {
  if (!isPlainRecord(value)) return false;
  if (value.type === 'range') {
    return Object.keys(value).length === 1;
  }
  if (value.type !== 'change') return false;
  if (typeof value.id !== 'string' || value.id.length === 0) return false;
  for (const key of Object.keys(value)) {
    if (
      key !== 'type' &&
      key !== 'id' &&
      key !== 'incarnation' &&
      key !== 'members'
    ) {
      return false;
    }
  }
  if (
    value.incarnation !== undefined &&
    (typeof value.incarnation !== 'string' || value.incarnation.length === 0)
  ) {
    return false;
  }
  if (value.members !== undefined) {
    if (!Array.isArray(value.members)) return false;
    for (const member of value.members) {
      if (
        !isPlainRecord(member) ||
        typeof member.id !== 'string' ||
        member.id.length === 0
      ) {
        return false;
      }
      for (const key of Object.keys(member)) {
        if (key !== 'id' && key !== 'incarnations') return false;
      }
      if (
        member.incarnations !== undefined &&
        (!Array.isArray(member.incarnations) ||
          !member.incarnations.every(
            (inc) => typeof inc === 'string' && inc.length > 0
          ))
      ) {
        return false;
      }
    }
  }
  return true;
};

export const isAdmissibleInitialThread = (
  value: unknown
): value is CommentThread => {
  if (!isPlainRecord(value)) return false;
  if (
    typeof value.id !== 'string' ||
    value.id.length === 0 ||
    typeof value.userId !== 'string' ||
    value.userId.length === 0 ||
    !isIsoTimestamp(value.createdAt) ||
    typeof value.excerpt !== 'string' ||
    (value.version !== undefined && !isValidVersion(value.version)) ||
    !isValidStrictCommentTarget(value.target) ||
    (value.data !== undefined &&
      value.data !== null &&
      !isPlainRecord(value.data)) ||
    (value.resolution !== null &&
      (!isPlainRecord(value.resolution) ||
        (value.resolution.resolvedAt !== null &&
          !isIsoTimestamp(value.resolution.resolvedAt)) ||
        (value.resolution.userId !== null &&
          (typeof value.resolution.userId !== 'string' ||
            value.resolution.userId.length === 0)))) ||
    !Array.isArray(value.messages) ||
    value.messages.length === 0
  ) {
    return false;
  }
  const seenMsgIds = new Set<string>();
  for (const msg of value.messages) {
    if (
      !isPlainRecord(msg) ||
      typeof msg.id !== 'string' ||
      msg.id.length === 0 ||
      seenMsgIds.has(msg.id) ||
      typeof msg.userId !== 'string' ||
      msg.userId.length === 0 ||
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
  typeof ep.elementId === 'string' &&
  ep.elementId.length > 0 &&
  typeof ep.offset === 'number' &&
  Number.isSafeInteger(ep.offset) &&
  ep.offset >= 0;

export const isValidCommentAnchor = (
  value: unknown
): value is CommentAnchor => {
  if (!isPlainRecord(value)) return false;
  return (
    isValidCommentAnchorEndpoint(value.start) &&
    isValidCommentAnchorEndpoint(value.end) &&
    isPlainRecord(value.quote) &&
    typeof value.quote.exact === 'string' &&
    (value.quote.prefix === undefined ||
      typeof value.quote.prefix === 'string') &&
    (value.quote.suffix === undefined ||
      typeof value.quote.suffix === 'string') &&
    (value.revision === undefined ||
      (typeof value.revision === 'string' && value.revision.length > 0)) &&
    (value.root === undefined ||
      (typeof value.root === 'string' && value.root.length > 0))
  );
};

/** Type guard validating the required shape of a CommentThread object. */
export function isValidCommentThread(value: unknown): value is CommentThread {
  if (!value || typeof value !== 'object') return false;
  const rec = value as Record<string, unknown>;
  return (
    typeof rec.id === 'string' &&
    rec.id.length > 0 &&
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
