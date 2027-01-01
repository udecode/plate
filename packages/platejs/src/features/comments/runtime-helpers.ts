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
import type { StillStep } from '../../core/types';
import { putAll } from '../../core/verbs';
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
  CommentsLoadIssue,
  CommentsPluginOptions,
  CommentStorageMode,
  CommentTarget,
  CommentThread,
  CreateCommentThreadInput,
  ExternalCommentMutator,
  SavedComments,
} from './types';

export const COMMENT_MARK = 'comment';
export const COMMENT_THREADS_COLLECTION = 'comment-threads';
export const COMMENT_ANCHORS_COLLECTION = 'comment-anchors';
export const COMMENT_MESSAGES_COLLECTION = 'comment-messages';

const DEFAULT_ACTOR_ID = 'anonymous';
const DEFAULT_MUTATE: ExternalCommentMutator = () => true;

type ChangeTarget = Extract<CommentTarget, { type: 'change' }>;
export type CommentMessageRecord = CommentMessage &
  Readonly<{ threadId?: string }>;

export const encodeCommentMessageKey = (
  threadId: string,
  messageId: string
): string => `${encodeURIComponent(threadId)}:${encodeURIComponent(messageId)}`;

/** The thread that a message key is for. */
export const threadIdOfMessageKey = (key: string): string | undefined => {
  const [id, message] = key.split(':');
  try {
    return message && decodeURIComponent(id);
  } catch {
    return undefined;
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

const order = (a: string, b: string) => (a < b ? -1 : Number(a > b));
/** The oldest first. A time that is none counts as text. */
const compareCommentMessages = (a: CommentMessage, b: CommentMessage) =>
  Date.parse(a.createdAt) - Date.parse(b.createdAt) ||
  order(a.createdAt, b.createdAt) ||
  order(a.id, b.id);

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
  const times = messages.map(({ createdAt }) => Date.parse(createdAt) + 1 || 0);
  return new Date(Math.max(Date.now(), ...times)).toISOString();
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
    putAll(
      tx,
      [...runsIn(tx.state.doc, range)].flatMap(
        ({ from, marks, to }): StillStep[] => {
          const was = marks[COMMENT_MARK];
          const ids = commentIdsFromMarkValue(was);
          if (ids.includes(id) === isOn) return [];
          const next = isOn
            ? [...ids, id].sort()
            : ids.filter((entry) => entry !== id);
          return [
            {
              kind: 'mark',
              range: span(from, to, root),
              rem: was === undefined ? {} : { [COMMENT_MARK]: was },
              add: next.length > 0 ? { [COMMENT_MARK]: next } : {},
            },
          ];
        }
      )
    );
  }
};

export const removeCommentIdFromDoc = (tx: Transaction, id: string): void => {
  const { doc } = tx.state;
  const all = docRoots(doc).map((root) => span(0, doc.size(root), root));
  markComment(tx, all, id, false);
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

/** What a place names: some text, a caret, or all text of a block, which has a key or an id. */
const spanAt = (
  editor: Editor,
  at: Point | Span | Selection | NodeKey | string | null
): Span | null => {
  if (typeof at === 'string') {
    const block = textblockOf(
      editor,
      byId(editor.state, at) ?? (at as NodeKey)
    );
    return block && span(block.start, block.end, block.root);
  }
  if (isPointLike(at)) return span(at.pos, at.pos, at.root);
  return isSpanLike(at) ? at : null;
};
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
  spans: readonly Span[] = []
): void => {
  const { id, messages } = thread;
  const own = cloneJsonValue({ ...thread, messages: [] });
  recordSet(tx, COMMENT_THREADS_COLLECTION, id, own);
  for (const message of messages) writeMessage(tx, id, message);
  if (anchor) writeAnchor(tx, id, anchor);
  markComment(tx, spans, id);
};

/** A thread of one message, in the short form that has its text itself. */
export const simpleThread = (
  editor: Editor,
  target: Span | Point | NodeKey,
  id: string,
  body: string
) => {
  const range = spanAt(editor, target);
  const now = new Date().toISOString();
  const actorId = readActorId(editor);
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
    messages: [
      {
        body: normalizeCommentBody(body),
        createdAt: now,
        id: `${id}-m1`,
        userId: actorId,
      },
    ],
  });
  const anchor = range ? encodeCommentAnchor(editor, range) : null;
  return { anchor: anchor ?? undefined, range, thread };
};

/** Takes the comments that an app gives at first. The document gets them when it stores them, and no room has others. */
export const seedInitialComments = (
  editor: Editor,
  initial: SavedComments | null,
  isCrdt: boolean
) => {
  const anchors = new Map<string, CommentAnchor>();
  const issues: CommentsLoadIssue[] = [];
  const threads = new Map<string, CommentThread>();
  for (const thread of initial?.threads ?? []) {
    const raw: unknown = thread;
    if (!isAdmissibleInitialThread(raw)) {
      const id = (raw as { id?: unknown } | null)?.id;
      issues.push({
        code: 'invalid-thread',
        id: typeof id === 'string' ? id : null,
      });
    } else if (threads.has(raw.id)) {
      issues.push({ code: 'duplicate-thread', id: raw.id });
    } else threads.set(raw.id, snapshotThread(raw));
  }
  for (const [id, anchor] of Object.entries(initial?.anchors ?? {})) {
    if (!isValidCommentAnchor(anchor)) {
      issues.push({ code: 'invalid-anchor', id });
    } else if (!threads.has(id)) issues.push({ code: 'orphan-anchor', id });
    else anchors.set(id, snapshotComment(anchor));
  }
  if (isCrdt && threads.size && !editor.plugins.keys.has('sync')) {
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
    threads.clear();
    anchors.clear();
  }
  return { anchors, issues, threads };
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
  const range =
    spanAt(editor, location) ?? spanOfSelection(location as Selection | null);
  if (!range) return [];
  const { from, to, root } = ends(range);
  return from < to
    ? markIdsInSpan(state.doc, range)
    : commentIdsFromMarkValue(marksAt(state, point(from, root))[COMMENT_MARK]);
};
