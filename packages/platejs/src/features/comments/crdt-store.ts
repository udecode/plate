import {
  type Doc,
  type Editor,
  type EditorState,
  type Receipt,
  recordDelete,
  recordGet,
  recordSet,
  type Span,
} from '../../core';
import { nanoid } from '../../core/nanoid';
import {
  cloneJsonValue,
  isPlainRecord,
  isValidCommentAnchor,
  isValidCommentThread,
  snapshotThread,
} from './admission';
import {
  addCommentIdToMarkRange,
  collectCommentRecordIds,
  COMMENT_ANCHORS_COLLECTION,
  COMMENT_MESSAGES_COLLECTION,
  COMMENT_THREADS_COLLECTION,
  type CommentMessageRecord,
  decodeCommentMessageKey,
  encodeCommentMessageKey,
  extractMaxIdSeq,
  isValidCommentMessageRecord,
  mergeThreadMessages,
  removeCommentIdFromDoc,
  scanCommentRecordKeys,
  stripInlineMessagesForCrdt,
} from './runtime-helpers';
import type {
  CommentAnchor,
  CommentHistoryMode,
  CommentMessage,
  CommentOperation,
  CommentThread,
} from './types';

export type CrdtWriteHint = Readonly<{
  deletedMessageId?: string;
  operation?: CommentOperation | 'remoteUpsert';
  previousMessages?: readonly CommentMessage[];
  touchedMessage?: CommentMessage;
}>;

export interface CommentsCrdtStore {
  ensureIndexed(): void;
  getKnownThreadIds(): readonly string[];
  getThread(id: string): CommentThread | undefined;
  nextId(prefix: string, localThreadIds: ReadonlySet<string>): string;
  noteLocalThread(thread: CommentThread): void;
  readAnchorsMap(
    localAnchors: ReadonlyMap<string, CommentAnchor>
  ): Map<string, CommentAnchor>;
  readThreadsMap(
    localThreads: ReadonlyMap<string, CommentThread>
  ): Map<string, CommentThread>;
  syncCommit(receipt: Receipt): Readonly<{
    anchors: readonly string[];
    messages: readonly string[];
    threads: readonly string[];
  }>;
  write(
    thread: CommentThread | null,
    threadId: string,
    anchor: CommentAnchor | undefined,
    range: Span | null,
    historyMode: CommentHistoryMode,
    hint?: CrdtWriteHint
  ): void;
}

export function createCommentsCrdtStore(
  editor: Editor,
  isCrdt: () => boolean
): CommentsCrdtStore {
  let seq = 0;
  let indexed = false;
  let lastIndexedState: EditorState | null = null;
  const knownThreadIds = new Set<string>();
  const knownAnchorIds = new Set<string>();
  const knownMessageKeysByThread = new Map<string, Set<string>>();
  const knownMessageIds = new Set<string>();
  const assembledCache = new Map<
    string,
    Readonly<{
      rawMsgs: ReadonlyArray<readonly [string, unknown]>;
      rawThread: unknown;
      thread: CommentThread;
    }>
  >();

  const trackMessageKey = (doc: Doc, key: string): void => {
    const raw = doc.record(COMMENT_MESSAGES_COLLECTION, key);
    const decoded = decodeCommentMessageKey(key);
    const threadId =
      isPlainRecord(raw) && typeof raw.threadId === 'string'
        ? raw.threadId
        : decoded?.[0];
    const messageId =
      isPlainRecord(raw) && typeof raw.id === 'string' ? raw.id : decoded?.[1];
    if (!threadId) return;
    if (raw !== undefined) {
      let set = knownMessageKeysByThread.get(threadId);
      if (!set) {
        set = new Set();
        knownMessageKeysByThread.set(threadId, set);
      }
      set.add(key);
      if (messageId) {
        knownMessageIds.add(messageId);
        seq = Math.max(seq, extractMaxIdSeq([messageId]));
      }
    } else {
      const set = knownMessageKeysByThread.get(threadId);
      set?.delete(key);
      if (set?.size === 0) knownMessageKeysByThread.delete(threadId);
    }
  };

  const reindexFromDoc = (doc: Doc): void => {
    knownThreadIds.clear();
    knownAnchorIds.clear();
    knownMessageKeysByThread.clear();
    assembledCache.clear();
    const scanned = scanCommentRecordKeys(doc);
    for (const id of scanned.threads) {
      const raw = doc.record(COMMENT_THREADS_COLLECTION, id);
      if (raw !== undefined) {
        knownThreadIds.add(id);
        if (isValidCommentThread(raw)) {
          for (const msg of raw.messages) knownMessageIds.add(msg.id);
        }
      }
    }
    for (const id of scanned.anchors) {
      if (doc.record(COMMENT_ANCHORS_COLLECTION, id) !== undefined) {
        knownAnchorIds.add(id);
      }
    }
    for (const key of scanned.messages) trackMessageKey(doc, key);
    seq = Math.max(
      seq,
      extractMaxIdSeq(knownThreadIds),
      extractMaxIdSeq(knownMessageIds)
    );
  };

  const syncTrackedIds = (
    doc: Doc,
    touched: Readonly<{
      anchors: readonly string[];
      messages: readonly string[];
      threads: readonly string[];
    }>
  ): void => {
    for (const id of touched.threads) {
      const raw = doc.record(COMMENT_THREADS_COLLECTION, id);
      if (raw !== undefined) {
        knownThreadIds.add(id);
        seq = Math.max(seq, extractMaxIdSeq([id]));
        if (isValidCommentThread(raw)) {
          for (const msg of raw.messages) {
            knownMessageIds.add(msg.id);
            seq = Math.max(seq, extractMaxIdSeq([msg.id]));
          }
        }
      } else {
        knownThreadIds.delete(id);
        assembledCache.delete(id);
      }
    }
    for (const id of touched.anchors) {
      if (doc.record(COMMENT_ANCHORS_COLLECTION, id) !== undefined) {
        knownAnchorIds.add(id);
      } else {
        knownAnchorIds.delete(id);
      }
    }
    for (const key of touched.messages) trackMessageKey(doc, key);
  };

  const ensureIndexed = (): void => {
    if (!isCrdt()) return;
    if (!indexed || lastIndexedState !== editor.state) {
      reindexFromDoc(editor.state.doc);
      indexed = true;
      lastIndexedState = editor.state;
    }
  };

  const assembleThread = (id: string): CommentThread | undefined => {
    const raw = editor.state.doc.record(COMMENT_THREADS_COLLECTION, id);
    if (!isValidCommentThread(raw)) {
      assembledCache.delete(id);
      return undefined;
    }
    const keys = knownMessageKeysByThread.get(id);
    const rawMsgs: Array<readonly [string, unknown]> = [];
    const validMsgs: CommentMessageRecord[] = [];
    if (keys) {
      for (const key of keys) {
        const entry = editor.state.doc.record(COMMENT_MESSAGES_COLLECTION, key);
        if (isValidCommentMessageRecord(entry)) {
          rawMsgs.push([key, entry]);
          validMsgs.push(entry);
        }
      }
    }
    const cached = assembledCache.get(id);
    if (
      cached &&
      cached.rawThread === raw &&
      cached.rawMsgs.length === rawMsgs.length &&
      cached.rawMsgs.every(
        ([k, v], i) => k === rawMsgs[i][0] && v === rawMsgs[i][1]
      )
    ) {
      return cached.thread;
    }
    const merged = mergeThreadMessages(raw.messages, validMsgs);
    if (merged.length === 0) {
      assembledCache.delete(id);
      return undefined;
    }
    const thread =
      validMsgs.length === 0 && Object.isFrozen(raw)
        ? raw
        : snapshotThread({ ...raw, messages: merged });
    assembledCache.set(id, { rawMsgs, rawThread: raw, thread });
    return thread;
  };

  return {
    ensureIndexed,

    getKnownThreadIds: () => {
      ensureIndexed();
      return [...knownThreadIds];
    },

    getThread: (id) => {
      ensureIndexed();
      return assembleThread(id);
    },

    nextId: (prefix, localThreadIds) => {
      if (prefix === 'comment' || prefix === 'msg') ensureIndexed();
      const isTaken = (id: string): boolean => {
        if (prefix === 'comment') {
          return knownThreadIds.has(id) || localThreadIds.has(id);
        }
        if (prefix === 'msg') return knownMessageIds.has(id);
        return false;
      };
      let candidate = '';
      do {
        seq += 1;
        candidate = `${prefix}-${String(seq).padStart(6, '0')}-${nanoid(8)}`;
      } while (isTaken(candidate));
      if (prefix === 'msg') knownMessageIds.add(candidate);
      return candidate;
    },

    noteLocalThread: (thread) => {
      seq = Math.max(seq, extractMaxIdSeq([thread.id]));
      for (const msg of thread.messages) {
        knownMessageIds.add(msg.id);
        seq = Math.max(seq, extractMaxIdSeq([msg.id]));
      }
    },

    readAnchorsMap: (localAnchors) => {
      const out = new Map<string, CommentAnchor>(localAnchors);
      if (!isCrdt()) return out;
      ensureIndexed();
      for (const id of knownAnchorIds) {
        const rec = editor.state.doc.record(COMMENT_ANCHORS_COLLECTION, id);
        if (isValidCommentAnchor(rec)) out.set(id, rec);
      }
      return out;
    },

    readThreadsMap: (localThreads) => {
      const out = new Map<string, CommentThread>(localThreads);
      if (!isCrdt()) return out;
      ensureIndexed();
      for (const id of knownThreadIds) {
        const thread = assembleThread(id);
        if (thread) out.set(id, thread);
      }
      return out;
    },

    syncCommit: (receipt) => {
      const isCheckpoint =
        receipt.before.doc !== receipt.after.doc &&
        receipt.changes.length === 0 &&
        receipt.change.origin === 'remote';
      const touched = isCheckpoint
        ? { anchors: [], messages: [], threads: [] }
        : collectCommentRecordIds(receipt);
      if (indexed) {
        if (isCheckpoint) {
          reindexFromDoc(receipt.after.doc);
        } else if (
          touched.threads.length > 0 ||
          touched.anchors.length > 0 ||
          touched.messages.length > 0
        ) {
          syncTrackedIds(receipt.after.doc, touched);
        }
        lastIndexedState = receipt.after;
      }
      return touched;
    },

    write: (thread, threadId, anchor, range, historyMode, hint) => {
      const meta =
        historyMode === 'skip'
          ? { save: false, tags: ['comments'] }
          : { tags: ['comments'] };
      ensureIndexed();
      const existingMsgKeys = new Set(knownMessageKeysByThread.get(threadId));
      editor.update((tx) => {
        if (thread === null) {
          recordDelete(tx, COMMENT_THREADS_COLLECTION, threadId);
          recordDelete(tx, COMMENT_ANCHORS_COLLECTION, threadId);
          for (const msg of hint?.previousMessages ?? []) {
            existingMsgKeys.add(encodeCommentMessageKey(threadId, msg.id));
          }
          for (const key of existingMsgKeys) {
            recordDelete(tx, COMMENT_MESSAGES_COLLECTION, key);
          }
          removeCommentIdFromDoc(tx, threadId);
          return;
        }
        const op = hint?.operation;
        if (
          (op === 'reply' || op === 'edit' || op === 'setData') &&
          hint?.touchedMessage
        ) {
          const msg = hint.touchedMessage;
          recordSet(
            tx,
            COMMENT_MESSAGES_COLLECTION,
            encodeCommentMessageKey(threadId, msg.id),
            cloneJsonValue({ ...msg, threadId })
          );
          return;
        }
        if (op === 'removeMessage' && hint?.deletedMessageId) {
          const deletedId = hint.deletedMessageId;
          recordDelete(
            tx,
            COMMENT_MESSAGES_COLLECTION,
            encodeCommentMessageKey(threadId, deletedId)
          );
          const raw = recordGet(tx, COMMENT_THREADS_COLLECTION, threadId);
          if (
            isValidCommentThread(raw) &&
            raw.messages.some((m) => m.id === deletedId)
          ) {
            recordSet(
              tx,
              COMMENT_THREADS_COLLECTION,
              threadId,
              cloneJsonValue(
                stripInlineMessagesForCrdt(
                  thread,
                  raw.messages.filter((m) => m.id !== deletedId)
                )
              )
            );
          }
          return;
        }
        if (op === 'resolve' || op === 'reopen' || op === 'setData') {
          const raw = recordGet(tx, COMMENT_THREADS_COLLECTION, threadId);
          const keepInline = isValidCommentThread(raw) ? raw.messages : [];
          recordSet(
            tx,
            COMMENT_THREADS_COLLECTION,
            threadId,
            cloneJsonValue(stripInlineMessagesForCrdt(thread, keepInline))
          );
          return;
        }
        recordSet(
          tx,
          COMMENT_THREADS_COLLECTION,
          threadId,
          cloneJsonValue(stripInlineMessagesForCrdt(thread))
        );
        const nextKeys = new Set<string>();
        for (const msg of thread.messages) {
          const key = encodeCommentMessageKey(threadId, msg.id);
          nextKeys.add(key);
          recordSet(
            tx,
            COMMENT_MESSAGES_COLLECTION,
            key,
            cloneJsonValue({ ...msg, threadId })
          );
        }
        if (op === 'remoteUpsert') {
          for (const key of existingMsgKeys) {
            if (!nextKeys.has(key)) {
              recordDelete(tx, COMMENT_MESSAGES_COLLECTION, key);
            }
          }
        }
        if (anchor) {
          recordSet(
            tx,
            COMMENT_ANCHORS_COLLECTION,
            threadId,
            cloneJsonValue(anchor)
          );
        }
        if (range) addCommentIdToMarkRange(tx, range, threadId);
      }, meta);
    },
  };
}
