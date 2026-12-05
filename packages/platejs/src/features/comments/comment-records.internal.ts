import {
  defineIndex,
  defineRecordSet,
  defineUpdateAnnotation,
  fractionalKeyBetween,
  property,
  type Editor,
  type EditorJsonValue,
  type Value,
} from '../../core';
import {
  type CommentAnchor,
  prepareCommentAnchor,
} from '../../internal/comments/comment-anchor.internal';
import type {
  CommentData,
  CommentMessage,
  CommentResolution,
  CommentTarget,
  CommentThread,
} from './BaseCommentsPlugin';
import { prepareCommentThread, record } from './comment-validation.internal';

export const COMMENT_THREADS_RECORD_SET = 'comment-threads';
export const COMMENT_MESSAGES_RECORD_SET = 'comment-messages';

export const LOCAL_COMMENT_RECORD_WRITE = defineUpdateAnnotation<symbol>({
  key: 'comments.local-record-write',
});

export const commentThreadsRecordSet = defineRecordSet(
  COMMENT_THREADS_RECORD_SET,
  {
    fields: {
      anchor: property.json(),
      createdAt: property.string({ required: true }),
      data: property.json(),
      excerpt: property.string({ default: '' }),
      generation: property.string({ required: true }),
      order: property.string({ required: true }),
      resolution: property.json(),
      target: property.json({ required: true }),
      userId: property.string({ required: true }),
    },
    history: 'retain',
    mutable: true,
    orderField: 'order',
    scope: 'document',
    scopeTags: ['comments'],
    suggestWritable: true,
    unknownFields: 'reject',
  }
);

export const commentMessagesRecordSet = defineRecordSet(
  COMMENT_MESSAGES_RECORD_SET,
  {
    fields: {
      body: property.json({ required: true }),
      createdAt: property.string({ required: true }),
      data: property.json(),
      editedAt: property.string(),
      generation: property.string({ required: true }),
      messageId: property.string({ required: true }),
      order: property.string({ required: true }),
      threadId: property.string({ required: true }),
      userId: property.string({ required: true }),
    },
    history: 'retain',
    mutable: true,
    orderField: 'order',
    scope: 'document',
    scopeTags: ['comments'],
    suggestWritable: true,
    unknownFields: 'reject',
  }
);

export const encodeThreadGenerationKey = (
  threadId: string,
  generation: string
): string => JSON.stringify([threadId, generation]);

export const encodeMessageRecordKey = (
  threadId: string,
  generation: string,
  messageId: string
): string => JSON.stringify([threadId, generation, messageId]);

export const commentMessagesByThreadIndex = defineIndex(
  'comments.messagesByThread',
  {
    from: commentMessagesRecordSet,
    keys: (entry) =>
      typeof entry.threadId === 'string' &&
      entry.threadId.length > 0 &&
      typeof entry.generation === 'string' &&
      entry.generation.length > 0
        ? [encodeThreadGenerationKey(entry.threadId, entry.generation)]
        : [],
    order: 'record-order',
  }
);

export type CommentThreadRecordPayload = Readonly<{
  anchor?: EditorJsonValue;
  createdAt: string;
  data?: EditorJsonValue;
  excerpt: string;
  generation: string;
  order: string;
  resolution?: EditorJsonValue;
  target: EditorJsonValue;
  userId: string;
}>;

export type CommentMessageRecordPayload = Readonly<{
  body: EditorJsonValue;
  createdAt: string;
  data?: EditorJsonValue;
  editedAt?: string;
  generation: string;
  messageId: string;
  order: string;
  threadId: string;
  userId: string;
}>;

export const buildThreadRecord = (
  thread: CommentThread,
  anchor: CommentAnchor | null | undefined,
  order: string,
  generation: string
): CommentThreadRecordPayload => ({
  ...(anchor ? { anchor } : {}),
  createdAt: thread.createdAt,
  ...(thread.data !== undefined ? { data: thread.data } : {}),
  excerpt: thread.excerpt,
  generation,
  order,
  ...(thread.resolution !== null ? { resolution: thread.resolution } : {}),
  target: thread.target,
  userId: thread.userId,
});

export const buildMessageRecord = (
  threadId: string,
  generation: string,
  message: CommentMessage,
  order: string
): CommentMessageRecordPayload => ({
  body: message.body as unknown as EditorJsonValue,
  createdAt: message.createdAt,
  ...(message.data !== undefined ? { data: message.data } : {}),
  ...(message.editedAt !== undefined ? { editedAt: message.editedAt } : {}),
  generation,
  messageId: message.id,
  order,
  threadId,
  userId: message.userId,
});

export const nextThreadOrder = (editor: Editor): string => {
  const ordered = editor.read.records.ordered(commentThreadsRecordSet);
  const last = ordered.at(-1)?.[1].order;
  return fractionalKeyBetween(typeof last === 'string' ? last : null, null);
};

export const nextMessageOrder = (
  editor: Editor,
  threadId: string,
  generation: string
): string => {
  const keys = editor.read.index(
    commentMessagesByThreadIndex,
    encodeThreadGenerationKey(threadId, generation)
  );
  const lastKey = keys.at(-1);
  const lastOrder = lastKey
    ? editor.read.records.get(commentMessagesRecordSet, lastKey)?.order
    : undefined;
  return fractionalKeyBetween(
    typeof lastOrder === 'string' ? lastOrder : null,
    null
  );
};

export type MaterializedCommentRecord = Readonly<{
  anchor: CommentAnchor | null;
  generation: string;
  messageRecordKeys: readonly string[];
  thread: CommentThread;
}>;

export const materializeThreadFromRecords = (
  editor: Editor,
  threadId: string
): MaterializedCommentRecord | null => {
  const threadRec = editor.read.records.get(commentThreadsRecordSet, threadId);
  if (!threadRec || typeof threadRec.generation !== 'string') return null;

  const { generation } = threadRec;
  const messageRecordKeys = editor.read.index(
    commentMessagesByThreadIndex,
    encodeThreadGenerationKey(threadId, generation)
  );
  if (messageRecordKeys.length === 0) return null;

  const messages: CommentMessage[] = [];
  for (const key of messageRecordKeys) {
    const msgRec = editor.read.records.get(commentMessagesRecordSet, key);
    if (!msgRec) continue;
    messages.push({
      body: msgRec.body as unknown as Value,
      createdAt: msgRec.createdAt,
      ...(msgRec.data !== undefined
        ? { data: msgRec.data as unknown as CommentData }
        : {}),
      ...(msgRec.editedAt !== undefined ? { editedAt: msgRec.editedAt } : {}),
      id: msgRec.messageId,
      userId: msgRec.userId,
    });
  }
  if (messages.length === 0) return null;

  const rawThread = {
    createdAt: threadRec.createdAt,
    ...(threadRec.data !== undefined
      ? { data: threadRec.data as unknown as CommentData }
      : {}),
    excerpt: threadRec.excerpt ?? '',
    id: threadId,
    messages,
    resolution: (threadRec.resolution ?? null) as CommentResolution,
    target: threadRec.target as unknown as CommentTarget,
    userId: threadRec.userId,
  };

  let thread: CommentThread;
  try {
    thread = prepareCommentThread(rawThread);
  } catch {
    return null;
  }

  let anchor: CommentAnchor | null = null;
  if (thread.target.type === 'range' && threadRec.anchor !== undefined) {
    try {
      anchor = prepareCommentAnchor(threadRec.anchor);
    } catch {
      anchor = null;
    }
  }

  return Object.freeze({
    anchor,
    generation,
    messageRecordKeys,
    thread,
  });
};

const canonicalJsonOf = (value: unknown): string => {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value) ?? 'null';
  }
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJsonOf).join(',')}]`;
  }
  const keys = Object.keys(value).sort();
  const entries: string[] = [];
  for (const key of keys) {
    const item = (value as Record<string, unknown>)[key];
    if (item === undefined) continue;
    entries.push(`${JSON.stringify(key)}:${canonicalJsonOf(item)}`);
  }
  return `{${entries.join(',')}}`;
};

const hashPair = (input: string): string => {
  let h1 = 0x81_1c_9d_c5;
  let h2 = 0x9e_37_79_b9;
  for (let i = 0; i < input.length; i += 1) {
    const c = input.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01_00_01_93);
    h2 ^= c + i;
    h2 = Math.imul(h2, 0x85_eb_ca_6b);
  }
  return `crev_${(h1 >>> 0).toString(36).padStart(7, '0')}${(h2 >>> 0).toString(36).padStart(7, '0')}`;
};

/**
 * Deterministic fingerprint of stored document content (children + named roots),
 * independent of `doc.records`, so CRDT comment writes never invalidate their
 * own `fill.*` anchor revisions.
 */
export const computeContentRevision = (editor: Editor): string => {
  const children = editor.read.children();
  const rootEntries = editor.read.roots();
  let roots: Record<string, unknown> | undefined;
  if (rootEntries.length > 0) {
    roots = {};
    for (const entry of rootEntries) {
      roots[entry.root] = editor.read.root(entry.root);
    }
  }
  return hashPair(canonicalJsonOf(roots ? { children, roots } : { children }));
};

export const readRefusalCode = (refusal: unknown): string => {
  if (record(refusal)) {
    if (typeof refusal.reason === 'string' && refusal.reason.length > 0) {
      return refusal.reason;
    }
    if (typeof refusal.code === 'string' && refusal.code.length > 0) {
      return refusal.code;
    }
  }
  if (refusal instanceof Error && refusal.name === 'EditorReadOnlyError') {
    return 'read-only';
  }
  return 'record-write-refused';
};
