import {
  type Editor,
  recordEntries,
  recordGet,
  recordHas,
  recordsGet,
  sameValue,
  type Transaction,
} from '../../core';
import {
  getCommentBodyText,
  isAdmissibleInitialThread,
  isPlainRecord,
  isValidCommentThread,
  snapshotThread,
} from './admission';
import type { CommentAnchor, CommentThread } from './types';

// A message is a separate record so concurrent replies never overwrite the conversation.
export function deleteSharedThread(tx: Transaction, id: string) {
  const prior = recordGet(tx, 'comments', id);
  if (typeof prior?.generation === 'string') {
    for (const [key, row] of recordEntries(tx, 'commentMessages')) {
      if (row?.threadId !== id || row.generation !== prior.generation) continue;
      tx.deleteRecord('commentMessages', key);
      if (recordHas(tx, 'commentMessageData', key)) {
        tx.deleteRecord('commentMessageData', key);
      }
    }
  }
  tx.deleteRecord('comments', id);
}

export function storeSharedThread(
  tx: Transaction,
  thread: CommentThread,
  anchor?: CommentAnchor
) {
  const { id, messages, resolution, ...properties } = thread;
  const prior = recordGet(tx, 'comments', id);
  const generation =
    typeof prior?.generation === 'string'
      ? prior.generation
      : crypto.randomUUID();
  Reflect.deleteProperty(properties, 'body');
  const next = {
    ...properties,
    id,
    generation,
    ...(anchor ? { anchor } : {}),
    ...(resolution ? { resolution } : {}),
  };
  if (!sameValue(prior, next)) tx.setRecord('comments', id, next);
  const retained = new Set<string>();
  let nextOrder = 0;
  for (const message of messages) {
    const key = JSON.stringify([generation, message.id]);
    retained.add(key);
    const { data, ...content } = message;
    const previous = recordGet(tx, 'commentMessages', key);
    const order =
      typeof previous?.order === 'number' ? previous.order : nextOrder;
    nextOrder = Math.max(nextOrder, order + 1);
    const row = { threadId: id, generation, order, message: content };
    if (!sameValue(previous, row)) {
      tx.setRecord('commentMessages', key, row);
    }
    const previousData = recordGet(tx, 'commentMessageData', key);
    if (data && !sameValue(previousData, data)) {
      tx.setRecord('commentMessageData', key, data);
    }
    if (!data && previousData) tx.deleteRecord('commentMessageData', key);
  }
  for (const [key, row] of recordEntries(tx, 'commentMessages')) {
    if (
      row?.generation === generation &&
      row?.threadId === id &&
      !retained.has(key)
    ) {
      tx.deleteRecord('commentMessages', key);
      if (recordHas(tx, 'commentMessageData', key)) {
        tx.deleteRecord('commentMessageData', key);
      }
    }
  }
}

type MessageRow = {
  key: string;
  order: number;
  message: Record<string, unknown>;
};

const sharedComments = new WeakMap<
  object,
  {
    messages: Map<string, MessageRow[]>;
    threads: WeakMap<object, CommentThread>;
  }
>();

export function readSharedThread(
  editor: Editor,
  raw: unknown
): CommentThread | undefined {
  if (isValidCommentThread(raw)) return raw;
  if (
    !isPlainRecord(raw) ||
    typeof raw.generation !== 'string' ||
    typeof raw.id !== 'string'
  ) {
    return undefined;
  }
  const records = recordsGet(editor);
  let index = sharedComments.get(records);
  if (!index) {
    const messages = new Map<string, MessageRow[]>();
    for (const [key, row] of Object.entries(records.commentMessages ?? {})) {
      if (
        !isPlainRecord(row) ||
        typeof row.threadId !== 'string' ||
        typeof row.generation !== 'string' ||
        !isPlainRecord(row.message) ||
        typeof row.order !== 'number'
      ) {
        continue;
      }
      const data = records.commentMessageData?.[key];
      const group = JSON.stringify([row.threadId, row.generation]);
      const rows = messages.get(group) ?? [];
      rows.push({
        key,
        order: row.order,
        message: { ...row.message, ...(data ? { data } : {}) },
      });
      messages.set(group, rows);
    }
    index = { messages, threads: new WeakMap() };
    sharedComments.set(records, index);
  }
  const cached = index.threads.get(raw);
  if (cached) return cached;
  const { generation, ...thread } = raw;
  const rows = index.messages.get(JSON.stringify([thread.id, generation]));
  if (!rows) return undefined;
  rows.sort(
    (a, b) => a.order - b.order || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)
  );
  const result = {
    ...thread,
    resolution: thread.resolution ?? null,
    messages: rows.map((row) => row.message),
  };
  if (!isAdmissibleInitialThread(result)) return undefined;
  const snapshot = snapshotThread({
    ...result,
    body: getCommentBodyText(result.messages[0].body),
  });
  index.threads.set(raw, snapshot);
  return snapshot;
}
