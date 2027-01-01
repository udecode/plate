import {
  byId,
  contributionFacet,
  type Doc,
  type Editor,
  ends,
  facet,
  innerText,
  isCollapsed,
  marksAt,
  type NodeKey,
  point,
  type Point,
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
  textInSpan,
} from './anchors';
import type {
  AuthoredChangeBridgeLike,
  CommentAnchor,
  CommentAttachment,
  CommentChangeTargetStatus,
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

type ChangeTarget = Extract<CommentTarget, { type: 'change' }>;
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

export const commentIdsFromMarkValue = (value: unknown): readonly string[] =>
  isCommentId(value)
    ? [value]
    : Array.isArray(value)
      ? value.filter(isCommentId)
      : [];

export const docRoots = (doc: Doc): ReadonlyArray<string | undefined> => [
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

/** Marks each part of the text of a thread, or takes the mark away. */
export const markComment = (
  tx: Transaction,
  spans: readonly Span[],
  id: string,
  isOn = true
): void => {
  for (const range of spans) {
    const { root } = ends(range);
    for (const { from, marks, to } of [...runsIn(tx.state.doc, range)]) {
      const was = marks[COMMENT_MARK];
      const ids = commentIdsFromMarkValue(was);
      if (ids.includes(id) === isOn) continue;
      const next = isOn
        ? [...ids, id].sort()
        : ids.filter((entry) => entry !== id);
      tx.step({
        kind: 'mark',
        range: span(from, to, root),
        rem: was === undefined ? {} : { [COMMENT_MARK]: was },
        add: next.length > 0 ? { [COMMENT_MARK]: next } : {},
      });
    }
  }
};

export const removeCommentIdFromDoc = (tx: Transaction, id: string): void => {
  const { doc } = tx.state;
  const all = docRoots(doc).map((root) => span(0, doc.size(root), root));
  markComment(tx, all, id, false);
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

const spanOfSelection = (sel: Selection | null): Span | null => {
  if (sel?.kind === 'text') return sel.range;
  if (sel?.kind === 'multi-range') return sel.ranges[sel.primary] ?? null;
  return null;
};
export const selectionSpan = (editor: Editor): Span | null =>
  spanOfSelection(selectionOf(editor.state));

export const normalizeIdList = (
  ids: readonly string[] | string | null
): readonly string[] => {
  if (!ids) return [];
  const raw = typeof ids === 'string' ? [ids] : ids;
  return [...new Set(raw.filter(isCommentId))];
};

/** The text that a new thread is about, null for one about a suggestion, or what is wrong with the target. */
export const resolveCreateTargetRange = (
  editor: Editor,
  target: CreateCommentThreadInput['target']
): Span | CommentInvalidReason | null => {
  if (target.type === 'change') {
    return isCommentId(target.id) ? null : 'invalid-target';
  }
  if (target.type === 'range') {
    const range = target.range ?? selectionSpan(editor);
    if (!range) return 'invalid-range';
    return isCollapsed(range) ? 'empty-range' : range;
  }
  if (target.type !== 'element') return 'invalid-target';
  const root = normalizeCommentRoot(target.root);
  if (root && !editor.state.doc.roots().includes(root)) {
    return 'root-not-found';
  }
  const key = byId(editor.state, target.id, root);
  const block = key && textblockOf(editor, key);
  if (!block) return 'element-not-found';
  const text = innerText(editor.state, block);
  const { occurrence, quote } = target;
  if (quote === undefined) {
    return text.length
      ? span(block.start, block.start + text.length, root)
      : 'empty-range';
  }
  const hits: number[] = [];
  let hit = quote ? text.indexOf(quote) : -1;
  while (hit !== -1) {
    hits.push(hit);
    hit = text.indexOf(quote, hit + 1);
  }
  if (!hits.length) return 'quote-not-found';
  if (occurrence === undefined && hits.length > 1) return 'ambiguous-quote';
  const index = (occurrence ?? 1) - 1;
  if (!Number.isSafeInteger(index) || index < 0) return 'invalid-occurrence';
  if (index >= hits.length) return 'occurrence-out-of-range';
  const start = block.start + hits[index];
  return span(start, start + quote.length, root);
};

/** What names a suggestion, without anything else that the target has. */
export const changeTarget = ({
  id,
  incarnation,
  members,
}: ChangeTarget): ChangeTarget => ({
  type: 'change',
  id,
  ...(incarnation && { incarnation }),
  ...(members && { members }),
});

export const writeMessage = (
  tx: Transaction,
  threadId: string,
  message: CommentMessage
): void =>
  recordSet(
    tx,
    COMMENT_MESSAGES_COLLECTION,
    encodeCommentMessageKey(threadId, message.id),
    cloneJsonValue({ ...message, threadId })
  );

const writeAnchor = (
  tx: Transaction,
  id: string,
  anchor: CommentAnchor
): void =>
  recordSet(tx, COMMENT_ANCHORS_COLLECTION, id, cloneJsonValue(anchor));

/** Writes the records of a thread, and the mark over its text. */
export const writeThread = (
  tx: Transaction,
  thread: CommentThread,
  anchor?: CommentAnchor | null,
  spans: readonly Span[] = [],
  messages: readonly CommentMessage[] = thread.messages
): void => {
  const { id } = thread;
  const own = cloneJsonValue({ ...thread, messages: [] });
  recordSet(tx, COMMENT_THREADS_COLLECTION, id, own);
  for (const message of messages) writeMessage(tx, id, message);
  if (anchor) writeAnchor(tx, id, anchor);
  markComment(tx, spans, id);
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
      writeThread(tx, thread, anchor, range ? [range] : [], [msg]);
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
  const threads = new Map<string, CommentThread>();
  for (const thread of initialComments.threads ?? []) {
    const raw: unknown = thread;
    if (!isAdmissibleInitialThread(raw)) {
      const id =
        isPlainRecord(raw) && typeof raw.id === 'string' ? raw.id : null;
      loadIssues.push({ code: 'invalid-thread', id });
    } else if (threads.has(raw.id)) {
      loadIssues.push({ code: 'duplicate-thread', id: raw.id });
    } else threads.set(raw.id, snapshotThread(raw));
  }
  const anchors = new Map<string, CommentAnchor>();
  for (const [id, anchor] of Object.entries(initialComments.anchors ?? {})) {
    if (!isValidCommentAnchor(anchor)) {
      loadIssues.push({ code: 'invalid-anchor', id });
    } else if (!threads.has(id)) {
      loadIssues.push({ code: 'orphan-anchor', id });
    } else anchors.set(id, snapshotComment(anchor));
  }
  if (!isCrdt || editor.plugins.keys.has('sync')) {
    for (const [id, thread] of threads) localThreads.set(id, thread);
    for (const [id, anchor] of anchors) localAnchors.set(id, anchor);
  } else if (threads.size) {
    editor.update(
      (tx) => {
        for (const [id, thread] of threads) {
          const anchor = anchors.get(id);
          if (!recordGet(tx, COMMENT_THREADS_COLLECTION, id)) {
            writeThread(tx, thread);
          }
          if (anchor && !recordGet(tx, COMMENT_ANCHORS_COLLECTION, id)) {
            writeAnchor(tx, id, anchor);
          }
        }
      },
      { save: false }
    );
  }
};

export const resolveChangeAttachment = (
  editor: Editor,
  target: ChangeTarget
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
  let activeChangeId: string | null = null;
  let status: CommentChangeTargetStatus = 'unavailable';
  for (const { id: changeId, incarnations } of members) {
    let found: readonly Span[] = [];
    let outcome: CommentChangeTargetStatus | null = null;
    for (const inc of incarnations?.length ? incarnations : [undefined]) {
      const ranges = bridge?.change?.(changeId, inc)?.ranges;
      if (ranges?.length) found = ranges;
      const next = bridge?.outcome?.(changeId, inc) ?? null;
      if (next === 'pending') {
        outcome = next;
        break;
      }
      outcome ??= next;
    }
    if (outcome === 'pending' || found.length > 0) {
      status = 'pending';
      activeChangeId ??= changeId;
      for (const range of found) locations.push({ changeId, range });
    } else if (
      status === 'unavailable' &&
      (outcome === 'accepted' ||
        outcome === 'rejected' ||
        outcome === 'withdrawn')
    ) {
      status = outcome;
    }
  }
  const groupOf = (id: string) => bridge?.groupOf?.(id)?.id;
  return {
    ...changeTarget(target),
    activeChangeId,
    groupId:
      (activeChangeId === null
        ? groupOf(target.id)
        : (groupOf(activeChangeId) ?? activeChangeId)) ?? null,
    locations,
    ranges: locations.map(({ range }) => range),
    status,
  };
};

export const commentIdsAtLocation = (
  editor: Editor,
  location: Point | Span | Selection | NodeKey | string | null
): readonly string[] => {
  const { state } = editor;
  let range: Span | null = null;
  if (typeof location === 'string') {
    const block = textblockOf(
      editor,
      byId(state, location) ?? (location as NodeKey)
    );
    range = block && span(block.start, block.end, block.root);
  } else if (isPointLike(location)) {
    range = span(location.pos, location.pos, location.root);
  } else if (isSpanLike(location)) range = location;
  else range = spanOfSelection(location);
  if (!range) return [];
  const { from, to, root } = ends(range);
  return from < to
    ? markIdsInSpan(state.doc, range)
    : commentIdsFromMarkValue(marksAt(state, point(from, root))[COMMENT_MARK]);
};
