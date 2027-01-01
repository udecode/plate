import {
  type Doc,
  type Receipt,
  recordDelete,
  recordGet,
  recordSet,
  type Span,
  type Transaction,
} from '../../core';
import { recall } from '../../core/recall';
import {
  cloneJsonValue,
  isValidCommentThread,
  snapshotThread,
} from './admission';
import {
  COMMENT_ANCHORS_COLLECTION,
  COMMENT_MESSAGES_COLLECTION,
  COMMENT_THREADS_COLLECTION,
  type CommentMessageRecord,
  decodeCommentMessageKey,
  encodeCommentMessageKey,
  isValidCommentMessageRecord,
  mergeThreadMessages,
  removeCommentIdFromDoc,
  writeMessage,
  writeThread,
} from './runtime-helpers';
import type {
  CommentAnchor,
  CommentMessage,
  CommentOperation,
  CommentThread,
} from './types';

export type CrdtWriteHint = Readonly<{
  deletedMessageId?: string;
  operation: CommentOperation | 'remoteUpsert';
  touchedMessage?: CommentMessage;
}>;

/** The ids of the records in a collection that an edit changed. Also a checkpoint, which does not name its steps. */
export const changedRecords = (
  { after, before }: Receipt,
  collection: string
): readonly string[] => {
  const was = before.doc.records(collection);
  const now = after.doc.records(collection);
  return was === now
    ? []
    : Object.keys({ ...was, ...now }).filter((id) => was[id] !== now[id]);
};

type MessageEntry = readonly [key: string, record: unknown];
const messages =
  /*#__PURE__*/
  new WeakMap<object, ReadonlyMap<string, readonly MessageEntry[]>>();
/** The message records of a thread. The document keeps one object for them until one changes, so that is when this reads them. */
const messagesOf = (doc: Doc, id: string): readonly MessageEntry[] => {
  const all = doc.records(COMMENT_MESSAGES_COLLECTION);
  const byThread = recall(messages, all, () => {
    const found = new Map<string, MessageEntry[]>();
    for (const entry of Object.entries(all)) {
      const [key, { threadId }] = entry;
      const own =
        typeof threadId === 'string'
          ? threadId
          : decodeCommentMessageKey(key)?.[0];
      if (own) recall(found, own, () => []).push(entry);
    }
    return found;
  });
  return byThread.get(id) ?? [];
};

const assembled =
  /*#__PURE__*/
  new WeakMap<
    object,
    Readonly<{ own: readonly CommentMessageRecord[]; thread: CommentThread }>
  >();
/** A thread with its messages. It stays the same object until one of its records changes. */
export const readThread = (doc: Doc, id: string): CommentThread | undefined => {
  const raw: unknown = doc.record(COMMENT_THREADS_COLLECTION, id);
  if (!isValidCommentThread(raw)) return undefined;
  const own = messagesOf(doc, id)
    .map(([, record]) => record)
    .filter(isValidCommentMessageRecord);
  const was = assembled.get(raw);
  if (
    was?.own.length === own.length &&
    was.own.every((record, i) => record === own[i])
  ) {
    return was.thread;
  }
  const all = mergeThreadMessages(raw.messages, own);
  if (!all.length) return undefined;
  const thread =
    own.length || !Object.isFrozen(raw)
      ? snapshotThread({ ...raw, messages: all })
      : raw;
  assembled.set(raw, { own, thread });
  return thread;
};

/** Writes what an operation changed of a thread, or deletes all of it without a thread. */
export const writeRecords = (
  tx: Transaction,
  thread: CommentThread | null,
  threadId: string,
  anchor: CommentAnchor | undefined,
  spans: readonly Span[],
  { deletedMessageId, operation, touchedMessage }: CrdtWriteHint
): void => {
  const keyOf = (id: string) => encodeCommentMessageKey(threadId, id);
  const keys = new Set(messagesOf(tx.state.doc, threadId).map(([key]) => key));
  const removeMessages = () => {
    for (const key of keys) recordDelete(tx, COMMENT_MESSAGES_COLLECTION, key);
  };
  if (!thread) {
    recordDelete(tx, COMMENT_THREADS_COLLECTION, threadId);
    recordDelete(tx, COMMENT_ANCHORS_COLLECTION, threadId);
    removeMessages();
    removeCommentIdFromDoc(tx, threadId);
  } else if (touchedMessage) {
    writeMessage(tx, threadId, touchedMessage);
  } else if (operation === 'createThread' || operation === 'remoteUpsert') {
    for (const { id } of thread.messages) keys.delete(keyOf(id));
    writeThread(tx, thread, anchor, spans);
    removeMessages();
  } else {
    const raw = recordGet(tx, COMMENT_THREADS_COLLECTION, threadId);
    const inline = isValidCommentThread(raw) ? raw.messages : [];
    const kept = inline.filter(({ id }) => id !== deletedMessageId);
    if (deletedMessageId !== undefined) {
      recordDelete(tx, COMMENT_MESSAGES_COLLECTION, keyOf(deletedMessageId));
      if (kept.length === inline.length) return;
    }
    recordSet(
      tx,
      COMMENT_THREADS_COLLECTION,
      threadId,
      cloneJsonValue({ ...thread, messages: kept })
    );
  }
};
