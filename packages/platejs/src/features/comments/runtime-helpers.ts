import {
  byId,
  contributionFacet,
  type Doc,
  type Editor,
  ends,
  facet,
  innerText,
  marksAt,
  type NodeKey,
  point,
  type Point,
  type Receipt,
  recordDelete,
  recordGet,
  recordSet,
  runsIn,
  type Selection,
  selectionOf,
  span,
  type Span,
  type Transaction,
} from '../../core';
import { textblockOf } from '../../core/read';
import {
  cloneJsonValue,
  getCommentBodyText,
  isAdmissibleInitialThread,
  isCommentId,
  isPlainRecord,
  isValidCommentAnchor,
  normalizeCommentBody,
  snapshotComment,
  snapshotThread,
} from './admission';
import {
  encodeCommentAnchor,
  normalizeCommentRoot,
  resolveCommentAnchorSpan,
  textInSpan,
} from './anchors';
import type {
  AuthoredChangeBridgeLike,
  CommentAnchor,
  CommentAttachment,
  CommentHistoryMode,
  CommentInvalidReason,
  CommentMessage,
  CommentMutationDecision,
  CommentsLoadIssue,
  CommentsPluginOptions,
  CommentsPluginState,
  CommentStorageMode,
  CommentTarget,
  CommentThread,
  CreateCommentThreadInput,
  ExternalCommentMutateDecision,
  ExternalCommentMutator,
  SavedComments,
} from './types';

export const COMMENT_MARK = 'comment';
export const COMMENT_THREADS_COLLECTION = 'comment-threads';
export const COMMENT_ANCHORS_COLLECTION = 'comment-anchors';
export const COMMENT_MESSAGES_COLLECTION = 'comment-messages';

const DEFAULT_ACTOR_ID = 'anonymous';
const DEFAULT_MUTATE: CommentsPluginState['mutate'] = (request) => ({
  status: 'commit',
  thread: request.proposed,
});

export type CommentMessageRecord = CommentMessage &
  Readonly<{ threadId?: string }>;

export const encodeCommentMessageKey = (
  threadId: string,
  messageId: string
): string => `${encodeURIComponent(threadId)}:${encodeURIComponent(messageId)}`;

export const decodeCommentMessageKey = (
  key: string
): readonly [threadId: string, messageId: string] | null => {
  const idx = key.indexOf(':');
  if (idx <= 0 || idx === key.length - 1) return null;
  try {
    return [
      decodeURIComponent(key.slice(0, idx)),
      decodeURIComponent(key.slice(idx + 1)),
    ];
  } catch {
    return null;
  }
};

export const isValidCommentMessageRecord = (
  value: unknown
): value is CommentMessageRecord =>
  isPlainRecord(value) &&
  isCommentId(value.id) &&
  typeof value.userId === 'string' &&
  typeof value.createdAt === 'string' &&
  Array.isArray(value.body);

const compareCommentMessages = (
  a: CommentMessage,
  b: CommentMessage
): number => {
  const aMs = Date.parse(a.createdAt);
  const bMs = Date.parse(b.createdAt);
  if (Number.isFinite(aMs) && Number.isFinite(bMs) && aMs !== bMs) {
    return aMs - bMs;
  }
  if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
};

export const mergeThreadMessages = (
  inlineMessages: readonly CommentMessage[],
  perMessageRecords: readonly CommentMessageRecord[]
): readonly CommentMessage[] => {
  if (perMessageRecords.length === 0) return inlineMessages;
  const byMessageId = new Map<string, CommentMessage>(
    inlineMessages.map((msg) => [msg.id, msg])
  );
  for (const { threadId: _threadId, ...clean } of perMessageRecords) {
    byMessageId.set(clean.id, clean);
  }
  return [...byMessageId.values()].sort(compareCommentMessages);
};

export const stripInlineMessagesForCrdt = (
  thread: CommentThread,
  keepInline?: readonly CommentMessage[]
): CommentThread => ({ ...thread, messages: keepInline ?? [] });

export const nextMonotonicCreatedAt = (
  messages: readonly CommentMessage[]
): string => {
  let maxMs = 0;
  for (const msg of messages) {
    const ms = Date.parse(msg.createdAt);
    if (Number.isFinite(ms) && ms > maxMs) maxMs = ms;
  }
  return new Date(Math.max(Date.now(), maxMs + 1)).toISOString();
};

const SEQ_ID_RE = /^(?:comment|msg|pending|mut)-(\d+)(?:$|-)/;

export const extractMaxIdSeq = (ids: Iterable<string>): number => {
  let max = 0;
  for (const id of ids) {
    const n = Number.parseInt(SEQ_ID_RE.exec(id)?.[1] ?? '', 10);
    if (Number.isSafeInteger(n) && n > max) max = n;
  }
  return max;
};

export const collectCommentRecordIds = (
  receipt: Receipt
): Readonly<{
  anchors: readonly string[];
  messages: readonly string[];
  threads: readonly string[];
}> => {
  const out = {
    anchors: [] as string[],
    messages: [] as string[],
    threads: [] as string[],
  };
  const byCollection: Record<string, string[]> = {
    [COMMENT_ANCHORS_COLLECTION]: out.anchors,
    [COMMENT_MESSAGES_COLLECTION]: out.messages,
    [COMMENT_THREADS_COLLECTION]: out.threads,
  };
  const list = receipt.changes.length
    ? [receipt.change, ...receipt.changes]
    : [receipt.change];
  for (const entry of list) {
    for (const step of [...entry.steps, ...entry.inverse]) {
      if (step.kind === 'record') byCollection[step.collection]?.push(step.id);
    }
  }
  return out;
};

export const scanCommentRecordKeys = (
  doc: Doc
): Readonly<{
  anchors: readonly string[];
  messages: readonly string[];
  threads: readonly string[];
}> => ({
  anchors: Object.keys(doc.records(COMMENT_ANCHORS_COLLECTION)),
  messages: Object.keys(doc.records(COMMENT_MESSAGES_COLLECTION)),
  threads: Object.keys(doc.records(COMMENT_THREADS_COLLECTION)),
});

const commentIdsFromMarkValue = (value: unknown): readonly string[] =>
  isCommentId(value)
    ? [value]
    : Array.isArray(value)
      ? value.filter(isCommentId)
      : [];

const docRoots = (doc: Doc): ReadonlyArray<string | undefined> => [
  undefined,
  ...doc.roots().filter((r) => r !== 'main'),
];

const markIdsInSpan = (doc: Doc, range: Span): readonly string[] => {
  const ids = new Set<string>();
  for (const run of runsIn(doc, range)) {
    for (const id of commentIdsFromMarkValue(run.marks[COMMENT_MARK])) {
      ids.add(id);
    }
  }
  return [...ids];
};

export const addCommentIdToMarkRange = (
  tx: Transaction,
  range: Span,
  id: string
): void => {
  const { from, to, root } = ends(range);
  if (from >= to) return;
  for (const run of [...runsIn(tx.state.doc, span(from, to, root))]) {
    if (run.to <= run.from) continue;
    const prevRaw = run.marks[COMMENT_MARK];
    const existing = commentIdsFromMarkValue(prevRaw);
    if (existing.includes(id)) continue;
    tx.step({
      kind: 'mark',
      range: span(run.from, run.to, root),
      rem: prevRaw !== undefined ? { [COMMENT_MARK]: prevRaw } : {},
      add: { [COMMENT_MARK]: [...existing, id].sort() },
    });
  }
};

export const removeCommentIdFromDoc = (tx: Transaction, id: string): void => {
  for (const root of docRoots(tx.state.doc)) {
    const size = tx.state.doc.size(root);
    if (size <= 0) continue;
    for (const run of [...runsIn(tx.state.doc, span(0, size, root))]) {
      if (run.to <= run.from) continue;
      const prevRaw = run.marks[COMMENT_MARK];
      const existing = commentIdsFromMarkValue(prevRaw);
      if (!existing.includes(id)) continue;
      const next = existing.filter((entry) => entry !== id);
      tx.step({
        kind: 'mark',
        range: span(run.from, run.to, root),
        rem: prevRaw !== undefined ? { [COMMENT_MARK]: prevRaw } : {},
        add: next.length > 0 ? { [COMMENT_MARK]: next } : {},
      });
    }
  }
};

export const findMarkedSpanForComment = (
  editor: Editor,
  id: string
): Span | null => {
  for (const root of docRoots(editor.state.doc)) {
    const size = editor.state.doc.size(root);
    if (size <= 0) continue;
    let firstFrom: number | null = null;
    let lastTo: number | null = null;
    for (const run of runsIn(editor.state.doc, span(0, size, root))) {
      if (!commentIdsFromMarkValue(run.marks[COMMENT_MARK]).includes(id)) {
        continue;
      }
      firstFrom ??= run.from;
      lastTo = run.to;
    }
    if (firstFrom !== null && lastTo !== null && lastTo > firstFrom) {
      return span(firstFrom, lastTo, root);
    }
  }
  return null;
};

export const normalizeExternalDecision = (
  raw: ExternalCommentMutateDecision,
  proposed: CommentThread | null
): CommentMutationDecision => {
  if (raw === false) return { status: 'reject' };
  if (!raw || typeof raw !== 'object') {
    return { status: 'commit', thread: proposed };
  }
  const rec = raw as Readonly<Record<string, unknown>>;
  if (
    rec.status === 'reject' ||
    rec.status === 'rejected' ||
    rec.ok === false
  ) {
    return {
      status: 'reject',
      ...(typeof rec.code === 'string' ? { code: rec.code } : {}),
    };
  }
  return {
    status: 'commit',
    thread: 'thread' in rec ? (rec.thread as CommentThread | null) : proposed,
    ...(typeof rec.version === 'number' ? { version: rec.version } : {}),
  };
};

const readContribution = (editor: Editor, id: string): unknown =>
  facet(editor, contributionFacet).find((entry) => entry.id === id)?.value;

const readAuthoredBridge = (
  editor: Editor
): AuthoredChangeBridgeLike | null => {
  const contrib = readContribution(editor, 'authored.changes');
  if (typeof contrib === 'function') {
    return (
      (contrib as (e: Editor) => AuthoredChangeBridgeLike | null)(editor) ??
      null
    );
  }
  return contrib && typeof contrib === 'object' ? contrib : null;
};

export const readActorId = (editor: Editor): string => {
  const fromContrib = readContribution(editor, 'actor.id');
  if (typeof fromContrib === 'string' && fromContrib.length > 0) {
    return fromContrib;
  }
  return editor.userId || DEFAULT_ACTOR_ID;
};

export const readPluginConfig = (
  editor: Editor
): Readonly<{
  history: CommentHistoryMode;
  initialComments: SavedComments | null;
  mutate: ExternalCommentMutator;
  storage: CommentStorageMode;
}> => {
  const opts = (editor.plugins.options.get('comment') ??
    {}) as CommentsPluginOptions;
  const initState = opts.initialState;
  const explicitMutate = opts.mutate ?? opts.onMutate ?? initState?.mutate;
  return {
    history: opts.history ?? initState?.history ?? 'record',
    initialComments: opts.initialComments ?? initState?.initialComments ?? null,
    mutate: explicitMutate ?? DEFAULT_MUTATE,
    storage:
      opts.storage ??
      initState?.storage ??
      (explicitMutate ? 'external' : 'crdt'),
  };
};

export const isSpanLike = (value: unknown): value is Span =>
  isPlainRecord(value) &&
  isPlainRecord(value.anchor) &&
  isPlainRecord(value.focus) &&
  typeof value.anchor.pos === 'number' &&
  typeof value.focus.pos === 'number';

const isPointLike = (value: unknown): value is Point =>
  isPlainRecord(value) &&
  typeof value.pos === 'number' &&
  (value.assoc === -1 || value.assoc === 1);

export const selectionSpan = (editor: Editor): Span | null => {
  const sel = selectionOf(editor.state);
  if (!sel) return null;
  if (sel.kind === 'text') return sel.range;
  if (sel.kind === 'multi-range') return sel.ranges[sel.primary] ?? null;
  return null;
};

export const normalizeIdList = (
  ids: readonly string[] | string | null
): readonly string[] => {
  if (!ids) return [];
  const raw = typeof ids === 'string' ? [ids] : ids;
  return [...new Set(raw.filter(isCommentId))];
};

export const resolveCreateTargetRange = (
  editor: Editor,
  target: CreateCommentThreadInput['target']
):
  | Readonly<{ ok: true; range: Span | null; commentTarget: CommentTarget }>
  | Readonly<{ ok: false; reason: CommentInvalidReason }> => {
  if (target.type === 'change') {
    if (!isCommentId(target.id)) return { ok: false, reason: 'invalid-target' };
    return {
      ok: true,
      range: null,
      commentTarget: {
        type: 'change',
        id: target.id,
        ...(target.incarnation ? { incarnation: target.incarnation } : {}),
        ...(target.members ? { members: target.members } : {}),
      },
    };
  }
  if (target.type === 'range') {
    const range = target.range ?? selectionSpan(editor);
    if (!range) return { ok: false, reason: 'invalid-range' };
    const { from, to } = ends(range);
    return from >= to
      ? { ok: false, reason: 'empty-range' }
      : { ok: true, range, commentTarget: { type: 'range' } };
  }
  if (target.type !== 'element') return { ok: false, reason: 'invalid-target' };
  const root = normalizeCommentRoot(target.root);
  if (root && !editor.state.doc.roots().includes(root)) {
    return { ok: false, reason: 'root-not-found' };
  }
  const key = byId(editor.state, target.id, root);
  const block = key && textblockOf(editor, key);
  if (!block) return { ok: false, reason: 'element-not-found' };
  const text = innerText(editor.state, block);
  if (target.quote !== undefined) {
    if (!target.quote) return { ok: false, reason: 'quote-not-found' };
    const hits: number[] = [];
    for (let cursor = 0; cursor <= text.length;) {
      const idx = text.indexOf(target.quote, cursor);
      if (idx === -1) break;
      hits.push(idx);
      cursor = idx + 1;
    }
    if (hits.length === 0) return { ok: false, reason: 'quote-not-found' };
    let hitIndex = 0;
    if (target.occurrence !== undefined) {
      if (!Number.isSafeInteger(target.occurrence) || target.occurrence < 1) {
        return { ok: false, reason: 'invalid-occurrence' };
      }
      if (target.occurrence > hits.length) {
        return { ok: false, reason: 'occurrence-out-of-range' };
      }
      hitIndex = target.occurrence - 1;
    } else if (hits.length > 1) {
      return { ok: false, reason: 'ambiguous-quote' };
    }
    const start = block.start + hits[hitIndex];
    return {
      ok: true,
      range: span(start, start + target.quote.length, root),
      commentTarget: { type: 'range' },
    };
  }
  if (text.length === 0) return { ok: false, reason: 'empty-range' };
  return {
    ok: true,
    range: span(block.start, block.start + text.length, root),
    commentTarget: { type: 'range' },
  };
};

export const addSimpleCommentRecord = (
  editor: Editor,
  target: Span | Point | NodeKey,
  id: string,
  body: string
): void => {
  let range: Span | null = null;
  if (isSpanLike(target)) {
    range = target;
  } else if (isPointLike(target)) {
    range = span(target.pos, target.pos, target.root);
  } else if (typeof target === 'string') {
    const block = textblockOf(editor, target);
    if (block) range = span(block.start, block.end, block.root);
  }
  const now = new Date().toISOString();
  const actorId = readActorId(editor);
  const msg: CommentMessage = {
    body: normalizeCommentBody(body),
    createdAt: now,
    id: `${id}-m1`,
    userId: actorId,
  };
  const thread: CommentThread = snapshotThread({
    id,
    userId: actorId,
    authorId: actorId,
    body,
    createdAt: now,
    excerpt: range ? textInSpan(editor, range) : getCommentBodyText(body),
    target: { type: 'range' },
    resolution: null,
    resolved: false,
    messages: [],
  });
  const anchor = range ? encodeCommentAnchor(editor, range) : null;
  editor.update(
    (tx) => {
      recordSet(tx, COMMENT_THREADS_COLLECTION, id, cloneJsonValue(thread));
      recordSet(
        tx,
        COMMENT_MESSAGES_COLLECTION,
        encodeCommentMessageKey(id, msg.id),
        cloneJsonValue({ ...msg, threadId: id })
      );
      if (anchor) {
        recordSet(tx, COMMENT_ANCHORS_COLLECTION, id, cloneJsonValue(anchor));
      }
      if (range) addCommentIdToMarkRange(tx, range, id);
    },
    { tags: ['comments'] }
  );
};

export const removeSimpleCommentRecord = (
  editor: Editor,
  id: string,
  messageIds: readonly string[] = []
): void => {
  editor.update(
    (tx) => {
      recordDelete(tx, COMMENT_THREADS_COLLECTION, id);
      recordDelete(tx, COMMENT_ANCHORS_COLLECTION, id);
      const keys = new Set<string>([
        encodeCommentMessageKey(id, `${id}-m1`),
        ...messageIds.map((mid) => encodeCommentMessageKey(id, mid)),
      ]);
      for (const key of keys) {
        recordDelete(tx, COMMENT_MESSAGES_COLLECTION, key);
      }
      removeCommentIdFromDoc(tx, id);
    },
    { tags: ['comments'] }
  );
};

export const seedInitialComments = (
  editor: Editor,
  initialComments: SavedComments,
  isCrdt: boolean,
  localThreads: Map<string, CommentThread>,
  localAnchors: Map<string, CommentAnchor>,
  loadIssues: CommentsLoadIssue[]
): void => {
  const seen = new Set<string>();
  const seededThreads: Array<[string, CommentThread]> = [];
  const seededAnchors: Array<[string, CommentAnchor]> = [];
  for (const thread of initialComments.threads ?? []) {
    const rawThread: unknown = thread;
    if (!isAdmissibleInitialThread(rawThread)) {
      loadIssues.push({
        code: 'invalid-thread',
        id:
          isPlainRecord(rawThread) && typeof rawThread.id === 'string'
            ? rawThread.id
            : null,
      });
      continue;
    }
    if (seen.has(rawThread.id)) {
      loadIssues.push({ code: 'duplicate-thread', id: rawThread.id });
      continue;
    }
    seen.add(rawThread.id);
    const frozen = snapshotThread(rawThread);
    seededThreads.push([frozen.id, frozen]);
  }
  for (const [id, anchor] of Object.entries(initialComments.anchors ?? {})) {
    if (!isValidCommentAnchor(anchor)) {
      loadIssues.push({ code: 'invalid-anchor', id });
      continue;
    }
    if (!seen.has(id)) {
      loadIssues.push({ code: 'orphan-anchor', id });
      continue;
    }
    seededAnchors.push([id, snapshotComment(anchor)]);
  }
  if (isCrdt && !editor.plugins.keys.has('sync')) {
    if (seededThreads.length > 0 || seededAnchors.length > 0) {
      editor.update(
        (tx) => {
          for (const [id, thread] of seededThreads) {
            if (recordGet(tx, COMMENT_THREADS_COLLECTION, id)) continue;
            recordSet(
              tx,
              COMMENT_THREADS_COLLECTION,
              id,
              cloneJsonValue(stripInlineMessagesForCrdt(thread))
            );
            for (const msg of thread.messages) {
              recordSet(
                tx,
                COMMENT_MESSAGES_COLLECTION,
                encodeCommentMessageKey(id, msg.id),
                cloneJsonValue({ ...msg, threadId: id })
              );
            }
          }
          for (const [id, anchor] of seededAnchors) {
            if (!recordGet(tx, COMMENT_ANCHORS_COLLECTION, id)) {
              recordSet(
                tx,
                COMMENT_ANCHORS_COLLECTION,
                id,
                cloneJsonValue(anchor)
              );
            }
          }
        },
        { save: false }
      );
    }
  } else {
    for (const [id, thread] of seededThreads) localThreads.set(id, thread);
    for (const [id, anchor] of seededAnchors) localAnchors.set(id, anchor);
  }
};

export const resolveChangeAttachment = (
  editor: Editor,
  target: Extract<CommentTarget, { type: 'change' }>
): Extract<CommentAttachment, { type: 'change' }> => {
  const bridge = readAuthoredBridge(editor);
  const members = target.members?.length
    ? target.members
    : [
        {
          id: target.id,
          ...(target.incarnation !== undefined
            ? { incarnations: [target.incarnation] }
            : {}),
        },
      ];
  const locations: Array<{ readonly changeId: string; readonly range: Span }> =
    [];
  const ranges: Span[] = [];
  let activeChangeId: string | null = null;
  let groupId: string | null = null;
  let hasPendingMember = false;
  let fallbackStatus: 'accepted' | 'rejected' | 'withdrawn' | 'unavailable' =
    'unavailable';

  for (const member of members) {
    const incarnations = member.incarnations?.length
      ? member.incarnations
      : [undefined];
    let memberOutcome: ReturnType<
      NonNullable<NonNullable<typeof bridge>['outcome']>
    > = null;
    let memberRanges: readonly Span[] = [];
    for (const inc of incarnations) {
      const info = bridge?.change?.(member.id, inc);
      if (info?.ranges?.length) memberRanges = info.ranges;
      const out = bridge?.outcome?.(member.id, inc) ?? null;
      if (out === 'pending') {
        memberOutcome = 'pending';
        break;
      }
      if (out && !memberOutcome) memberOutcome = out;
    }
    if (memberOutcome === 'pending' || memberRanges.length > 0) {
      hasPendingMember = true;
      if (activeChangeId === null) {
        activeChangeId = member.id;
        groupId = bridge?.groupOf?.(member.id)?.id ?? member.id;
      }
      for (const range of memberRanges) {
        ranges.push(range);
        locations.push({ changeId: member.id, range });
      }
    } else if (
      (memberOutcome === 'accepted' ||
        memberOutcome === 'rejected' ||
        memberOutcome === 'withdrawn') &&
      fallbackStatus === 'unavailable'
    ) {
      fallbackStatus = memberOutcome;
    }
  }

  return {
    type: 'change',
    id: target.id,
    ...(target.incarnation ? { incarnation: target.incarnation } : {}),
    ...(target.members ? { members: target.members } : {}),
    activeChangeId,
    groupId: groupId ?? bridge?.groupOf?.(target.id)?.id ?? null,
    locations,
    ranges,
    status: hasPendingMember ? 'pending' : fallbackStatus,
  };
};

export const commentIdsAtLocation = (
  editor: Editor,
  location: Point | Span | Selection | NodeKey | string | null
): readonly string[] => {
  if (!location) return [];
  if (typeof location === 'string') {
    const block = textblockOf(
      editor,
      byId(editor.state, location) ?? (location as NodeKey)
    );
    return block
      ? markIdsInSpan(
          editor.state.doc,
          span(block.start, block.end, block.root)
        )
      : [];
  }
  if (isPointLike(location)) {
    return commentIdsFromMarkValue(
      marksAt(editor.state, location)[COMMENT_MARK]
    );
  }
  if (isSpanLike(location)) {
    const { from, to, root } = ends(location);
    return from === to
      ? commentIdsFromMarkValue(
          marksAt(editor.state, point(from, root))[COMMENT_MARK]
        )
      : markIdsInSpan(editor.state.doc, span(from, to, root));
  }
  if (isPlainRecord(location) && typeof location.kind === 'string') {
    if (location.kind === 'text') {
      return commentIdsAtLocation(editor, location.range);
    }
    if (location.kind === 'multi-range') {
      const primary = location.ranges[location.primary];
      return primary ? commentIdsAtLocation(editor, primary) : [];
    }
  }
  return [];
};

export const remapPendingSpan = (
  editor: Editor,
  receipt: Receipt,
  pendingRange: Span,
  pendingAnchor: CommentAnchor | null
): Span | null => {
  try {
    const mapped = receipt.map(pendingRange);
    const nonEmpty = mapped.pieces.filter((p) => {
      const b = ends(p);
      return b.to > b.from;
    });
    const [first, last] = [nonEmpty[0], nonEmpty.at(-1)];
    if (!first || !last || mapped.conflicts.includes('root-gone')) return null;
    const [f, l] = [ends(first), ends(last)];
    const maxPos = receipt.after.doc.size(f.root);
    const from = Math.max(0, Math.min(f.from, maxPos));
    const to = Math.max(from, Math.min(l.to, maxPos));
    return f.root === l.root && to > from ? span(from, to, f.root) : null;
  } catch {
    return pendingAnchor
      ? resolveCommentAnchorSpan(editor, pendingAnchor)
      : null;
  }
};
