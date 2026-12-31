import type { Confine } from '../core/ai-ports';
import {
  captureTextQuoteAnchor,
  relocateTextQuoteAnchor,
  type TextQuoteAnchor,
} from '../core/anchors';
import { type Editor, historyOf } from '../core/editor';
import { nanoid } from '../core/nanoid';
import { ends, span, textOf } from '../core/read';
import { hostOf } from '../core/reader';
import type {
  Anchor,
  Doc,
  DocumentJSON,
  DocumentSession,
  EditorState,
  Json,
  Mapping,
  Props,
  Receipt,
  Result,
  Span,
  Transaction,
} from '../core/types';
import { COMMENT, THREADS } from '../sync/access';
import { userOf } from '../sync/writer';
import {
  type Desk,
  deskOf,
  isResumedSession,
  openDeskOf,
  originalOf,
  proposalsOf,
  refused,
  visitOf,
} from './ledger';
import type { Projection } from './parts';
import { readerOf } from './reading';
import type { AuthoredComment, AuthoredThread } from './types';

type Fields = Readonly<Record<string, Json | undefined>>;
interface Shelf {
  /** Names of all records there ever were here. A deleted one can come back with undo. */
  readonly ids: Set<string>;
  on: EditorState | null;
  threads: ReadonlyMap<string, AuthoredThread>;
  /** Where quotes were found. Looking for one reads all of the text, so an edit only moves what was found. */
  readonly places: Map<string, Span | null>;
}
const shelves =
  /*#__PURE__*/
  new WeakMap<Desk, Shelf>();
function idsIn({ change, changes }: Receipt): readonly string[] {
  const found: string[] = [];
  for (const { steps, inverse } of [change, ...changes]) {
    for (const step of [...steps, ...inverse]) {
      if (step.kind === 'record' && step.collection === THREADS) {
        found.push(step.id);
      }
    }
  }
  return found;
}
/** Reads the whole document once to find the threads, and hears of new ones after that. */
function shelfOf(desk: Desk): Shelf {
  const known = shelves.get(desk);
  if (known) return known;
  const list = () => {
    const { records } = desk.session.state.doc.toJSON();
    return Object.keys(records?.[THREADS] ?? {});
  };
  const shelf: Shelf = {
    ids: new Set(list()),
    on: null,
    threads: new Map(),
    places: new Map(),
  };
  desk.onCommit.add((receipt) => {
    // A checkpoint of the room replaced the document.
    const found = receipt.changes.length ? idsIn(receipt) : list();
    for (const id of found) shelf.ids.add(id);
    movePlaces(shelf.places, receipt);
    if (!found.length && shelf.on === receipt.before) shelf.on = receipt.after;
  });
  shelves.set(desk, shelf);
  return shelf;
}
function movePlaces(places: Shelf['places'], receipt: Receipt): void {
  const { before, after, changes, change } = receipt;
  if (before.doc === after.doc) return;
  const isTyping = changes.length > 0 && change.origin === 'user';
  for (const [id, place] of places) {
    const pieces = place && changes.length ? receipt.map(place).pieces : [];
    const [first] = pieces;
    const last = pieces.at(-1);
    if (first && last) {
      places.set(id, { anchor: first.anchor, focus: last.focus });
    } else if (place || !isTyping) places.delete(id);
  }
}
const isObject = (value: Json | undefined): value is Fields =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: Json | undefined): string | null =>
  typeof value === 'string' ? value : null;
const time = (value: Json | undefined): number =>
  typeof value === 'number' ? value : 0;

const nameOf = (threadId: string, commentId: string): string =>
  `${threadId}${COMMENT}${commentId}`;
const readComment = (
  id: string,
  { by, at, editedAt, body = null }: Fields
): AuthoredComment => ({
  id,
  author: text(by) ?? '',
  createdAt: time(at),
  editedAt: typeof editedAt === 'number' ? editedAt : null,
  body,
});
const byAge = (
  a: Readonly<{ id: string; createdAt: number }>,
  b: Readonly<{ id: string; createdAt: number }>
): number => a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1);
/** Null without a comment. The record of a thread stays when its last comment goes. */
function readThread(
  id: string,
  { by, at, changeId, quote, resolved }: Fields,
  found: readonly AuthoredComment[]
): AuthoredThread | null {
  const comments = found.toSorted(byAge);
  const [first] = comments;
  const last = comments.at(-1);
  if (!first || !last) return null;
  const end = isObject(resolved) ? time(resolved.at) : 0;
  return {
    id,
    author: text(by) ?? first.author,
    createdAt: time(at) || first.createdAt,
    changeId: text(changeId),
    quote: isObject(quote) ? text(quote.exact) : null,
    // An answer that came later opens the thread again.
    resolved:
      isObject(resolved) && last.createdAt <= end
        ? { by: text(resolved.by) ?? '', at: end }
        : null,
    comments,
  };
}
const recordOf = (desk: Desk, id: string): Fields | undefined => {
  const value = desk.session.state.doc.record(THREADS, id);
  return isObject(value) ? value : undefined;
};
function threadsIn(desk: Desk): ReadonlyMap<string, AuthoredThread> {
  const shelf = shelfOf(desk);
  const { state } = desk.session;
  if (shelf.on === state) return shelf.threads;
  const comments = new Map<string, AuthoredComment[]>();
  for (const name of shelf.ids) {
    const [id = '', comment] = name.split(COMMENT);
    const record = comment === undefined ? undefined : recordOf(desk, name);
    if (comment === undefined || !record) continue;
    const others = comments.get(id) ?? [];
    others.push(readComment(comment, record));
    comments.set(id, others);
  }
  const threads = new Map<string, AuthoredThread>();
  for (const [id, found] of comments) {
    const thread = readThread(id, recordOf(desk, id) ?? {}, found);
    if (thread) threads.set(id, thread);
  }
  shelf.on = state;
  shelf.threads = threads;
  return threads;
}

/** Filter options for querying authored comment threads. */
export interface ThreadQuery {
  /** Only those about this suggestion. */
  readonly changeId?: string;
  /** Only open or only resolved ones. All when omitted. */
  readonly resolved?: boolean;
}
/** The comment threads of a document, the oldest one first. */
export const authoredThreads = (
  editor: Editor,
  { changeId, resolved }: ThreadQuery = {}
): readonly AuthoredThread[] =>
  [...threadsIn(deskOf(editor)).values()]
    .filter(
      (thread) =>
        (changeId === undefined || thread.changeId === changeId) &&
        (resolved === undefined || (thread.resolved !== null) === resolved)
    )
    .sort(byAge);
/** Looks up one authored comment thread by id, or `null` when absent. */
export const authoredThread = (
  editor: Editor,
  id: string
): AuthoredThread | null => threadsIn(deskOf(editor)).get(id) ?? null;

/**
 * Comments are no part of a suggestion and no step of undo: they go into the document as they are. An agent tool gives its
 * `confine`, so that its lens counts for them.
 */
function write<T>(
  editor: Editor,
  run: (tx: Transaction) => T,
  confine: Confine | undefined
): Result<T> {
  const base = originalOf(editor);
  historyOf(base)?.boundary();
  return base.updateResult(confine ? confine(run) : run, { save: false });
}
const put = (tx: Transaction, id: string, value: Props | null) =>
  tx.step({ kind: 'record', collection: THREADS, id, value });

/**
 * Starts a thread about a suggestion, about a range of text as this editor shows it, or without a place about the whole
 * document. Its value is the id of the thread.
 */
export function authoredComment(
  editor: Editor,
  body: Json,
  about: Readonly<{ changeId?: string; range?: Span }> = {},
  confine?: Confine
): Result<string> {
  const { changeId, range } = about;
  const id = nanoid(12);
  const by = userOf(editor.userId);
  const at = Date.now();
  const place = range && placeIn(editor, range, Boolean(confine));
  if (range && !place) return refused('no-text');
  const run = (tx: Transaction): string => {
    put(tx, id, {
      by,
      at,
      ...(changeId !== undefined && { changeId }),
      ...place,
    });
    put(tx, nameOf(id, nanoid(12)), { by, at, body });
    return id;
  };
  return write(editor, run, confine);
}
/** An anchor that anybody in the room can use, or one that is good only here. */
function anchorIn({ doc }: Editor, session: DocumentSession, place: Span) {
  const anchor = doc.anchor(place);
  const { room } = JSON.parse(anchor.encoded) as Readonly<{ room: string }>;
  const isAlone = room === session.id || isResumedSession(session);
  return { anchor: { ...anchor }, ...(isAlone && { visit: visitOf(session) }) };
}
const sizeOf = (range: Span): number => {
  const { from, to } = ends(range);
  return to - from;
};
function proposalLinkIn(projection: Projection, range: Span): Props | null {
  const target = ends(range);
  for (const [id, mapping] of projection.ranges) {
    let pieceOffset = 0;
    for (const piece of mapping.pieces) {
      const p = ends(piece);
      if (
        p.root === target.root &&
        target.from >= p.from &&
        target.to <= p.to
      ) {
        return {
          id,
          from: pieceOffset + (target.from - p.from),
          to: pieceOffset + (target.to - p.from),
          ...(target.root !== undefined ? { root: target.root } : {}),
        };
      }
      if (p.root === target.root && p.to > p.from) {
        pieceOffset += p.to - p.from;
      }
    }
  }
  return null;
}
function locateProposalLink(
  desk: Desk,
  projection: Projection | null | undefined,
  record: Fields
): Span | null {
  const link = isObject(record.proposal) ? record.proposal : null;
  if (!link || typeof link.id !== 'string') return null;
  const proposal = proposalsOf(desk).get(link.id);
  if (!proposal) return null;
  if (proposal.status === 'pending') {
    if (!projection) return null;
    const from = typeof link.from === 'number' ? link.from : -1;
    const to = typeof link.to === 'number' ? link.to : -1;
    const root = typeof link.root === 'string' ? link.root : undefined;
    if (from < 0 || to <= from) return null;
    for (const [id, mapping] of projection.ranges) {
      if (id !== link.id) continue;
      let pieceOffset = 0;
      for (const piece of mapping.pieces) {
        const p = ends(piece);
        if (p.root !== root || p.to <= p.from) continue;
        const len = p.to - p.from;
        if (from >= pieceOffset && to <= pieceOffset + len) {
          return span(
            p.from + (from - pieceOffset),
            p.from + (to - pieceOffset),
            root
          );
        }
        pieceOffset += len;
      }
    }
    return null;
  }
  if (proposal.status === 'accepted') {
    const place = lookForState(desk.session.state, {
      ...record,
      suggested: false,
    });
    return place && projection ? whole(projection.fromBase(place)) : place;
  }
  return null;
}
/** What a thread keeps of a range, to find its text again. Null when there is no text in it. */
function placeIn(
  editor: Editor,
  range: Span,
  isConfined = false
): Props | null {
  const projection = readerOf(editor)?.read().projection;
  const [kept] = projection?.toBase(range).pieces ?? [range];
  // Text of a suggestion keeps its name when it goes into the document, so an anchor in the view finds it there too.
  const suggested = !kept || sizeOf(kept) !== sizeOf(range);
  const place = suggested ? range : kept;
  const from = suggested ? editor : originalOf(editor);
  const rawQuote = captureTextQuoteAnchor(
    from,
    place,
    isConfined ? { contextLength: 0 } : undefined
  );
  const quote =
    rawQuote && isConfined
      ? {
          exact: rawQuote.exact,
          prefix: '',
          suffix: '',
          ...(rawQuote.root !== undefined && { root: rawQuote.root }),
        }
      : rawQuote;
  const proposal =
    suggested && projection ? proposalLinkIn(projection, range) : null;
  return (
    quote && {
      ...anchorIn(from, deskOf(editor).session, place),
      quote: { ...quote },
      ...(suggested && { suggested }),
      ...(proposal && { proposal }),
    }
  );
}
/** Adds a comment to a thread and opens the thread again. Its value is the id of the comment. */
export function authoredReply(
  editor: Editor,
  threadId: string,
  body: Json,
  confine?: Confine
): Result<string> {
  const desk = deskOf(editor);
  const thread = threadsIn(desk).get(threadId);
  if (!thread) return refused('missing', [threadId]);
  const id = nanoid(12);
  const by = userOf(editor.userId);
  // An answer comes after what it answers, also when the clocks of two people differ.
  const before = Math.max(
    thread.comments.at(-1)?.createdAt ?? 0,
    thread.resolved?.at ?? 0
  );
  const at = Math.max(Date.now(), before + 1);
  const run = (tx: Transaction): string => {
    put(tx, nameOf(threadId, id), { by, at, body });
    return id;
  };
  return write(editor, run, confine);
}
/** Closes a thread, or opens it again with `false`. */
export function authoredResolve(
  editor: Editor,
  threadId: string,
  isResolved = true,
  confine?: Confine
): Result<void> {
  const desk = deskOf(editor);
  const last = threadsIn(desk).get(threadId)?.comments.at(-1);
  const record = recordOf(desk, threadId);
  if (!last || !record) return refused('missing', [threadId]);
  const { resolved: _, ...about } = record as Props;
  const at = Math.max(Date.now(), last.createdAt);
  const resolved = { by: userOf(editor.userId), at };
  const next = isResolved ? { ...about, resolved } : about;
  return write(editor, (tx) => put(tx, threadId, next), confine);
}
/** Writes another text for a comment of this user. */
export function authoredEditComment(
  editor: Editor,
  threadId: string,
  commentId: string,
  body: Json,
  confine?: Confine
): Result<void> {
  const name = nameOf(threadId, commentId);
  const known = ownComment(editor, name);
  if (typeof known === 'string') return refused(known, [commentId]);
  const next = { ...known, body, editedAt: Date.now() };
  return write(editor, (tx) => put(tx, name, next), confine);
}
/** Deletes a comment of this user. A thread without comments is in no list, unless somebody answers at the same time. */
export function authoredDeleteComment(
  editor: Editor,
  threadId: string,
  commentId: string,
  confine?: Confine
): Result<void> {
  const name = nameOf(threadId, commentId);
  const known = ownComment(editor, name);
  if (typeof known === 'string') return refused(known, [commentId]);
  // The record of the thread stays: somebody can answer at the same time, and the answer needs its quote.
  return write(editor, (tx) => put(tx, name, null), confine);
}
function ownComment(
  editor: Editor,
  name: string
): Props | 'missing' | 'foreign-comment' {
  const known = recordOf(deskOf(editor), name) as Props | undefined;
  if (!known) return 'missing';
  return known.by === userOf(editor.userId) ? known : 'foreign-comment';
}

/**
 * Where the text of a thread is now in the document as an editor shows it. Text that came from a saved file or another
 * room is found by its saved quote. Null when it is gone, or when it is in a suggestion that the editor does not show.
 */
export function authoredThreadRange(editor: Editor, id: string): Span | null {
  const desk = deskOf(editor);
  const record = recordOf(desk, id);
  if (!record) return null;
  const projection = readerOf(editor)?.read().projection;
  const shown =
    projection && locateAnchor(desk.session, projection.doc, record);
  if (shown && shown !== 'stale') return shown;
  const base = locateAnchor(desk.session, desk.session.state.doc, record);
  if (base !== 'stale') {
    return base && projection ? whole(projection.fromBase(base)) : base;
  }
  if (record.suggested) {
    return record.gone ? null : locateProposalLink(desk, projection, record);
  }
  if (record.gone) return null;
  const place = quoted(desk, id, record);
  return place && projection ? whole(projection.fromBase(place)) : place;
}
const exportedThreads =
  /*#__PURE__*/
  new WeakMap<EditorState, Record<string, Props> | null>();
/** Refreshes thread quotes for `valueOf` exports so reloads and fresh rooms keep exact positions and accepted state. */
export function exportThreads(
  state: EditorState,
  value: DocumentJSON
): DocumentJSON {
  const threads = value.records?.[THREADS];
  if (!threads) return value;
  const cached = exportedThreads.get(state);
  if (cached !== undefined) {
    return cached
      ? { ...value, records: { ...value.records, [THREADS]: cached } }
      : value;
  }
  const host = hostOf(state);
  const desk = host.editor ? openDeskOf(host.editor) : undefined;
  const session = desk?.session ?? host.session;
  let changed = false;
  const next: Record<string, Props> = {};
  for (const [id, raw] of Object.entries(threads)) {
    if (id.includes(COMMENT) || !isObject(raw)) {
      next[id] = raw;
      continue;
    }
    const base = locateAnchor(session, state.doc, raw);
    if (base && base !== 'stale') {
      const fresh = captureTextQuoteAnchor(state, base);
      const { suggested: _, gone: __, proposal: ___, ...kept } = raw;
      next[id] = {
        ...kept,
        ...(fresh && { place: { ...fresh } }),
      };
      changed = true;
    } else if (base === null) {
      const { place: _, ...kept } = raw;
      next[id] = raw.suggested ? kept : { ...kept, gone: true };
      changed = true;
    } else if (raw.suggested && !raw.gone && desk) {
      const found = locateProposalLink(desk, null, raw);
      const fresh = found && captureTextQuoteAnchor(state, found);
      if (fresh) {
        const { suggested: _, gone: __, proposal: ___, ...kept } = raw;
        next[id] = { ...kept, place: { ...fresh } };
        changed = true;
      } else {
        next[id] = raw;
      }
    } else if (!raw.suggested && !raw.gone) {
      const found = desk ? quoted(desk, id, raw) : lookForState(state, raw);
      const fresh = found && captureTextQuoteAnchor(state, found);
      if (fresh) {
        next[id] = { ...raw, place: { ...fresh } };
        changed = true;
      } else {
        next[id] = raw;
      }
    } else {
      next[id] = raw;
    }
  }
  exportedThreads.set(state, changed ? next : null);
  return changed
    ? { ...value, records: { ...value.records, [THREADS]: next } }
    : value;
}
/** From the start of the first piece to the end of the last one. */
function whole({ pieces }: Mapping): Span | null {
  const [first] = pieces;
  const last = pieces.at(-1);
  return first && last ? { anchor: first.anchor, focus: last.focus } : null;
}
function locateAnchor(
  session: DocumentSession | null,
  doc: Doc,
  { anchor, visit }: Fields
): Span | null | 'stale' {
  if (!isObject(anchor)) return 'stale';
  if (visit !== undefined && (!session || visit !== visitOf(session))) {
    return 'stale';
  }
  const mapped = doc.locate(anchor as unknown as Anchor);
  if (mapped.conflicts.includes('wrong-session')) return 'stale';
  return whole(mapped);
}
function quoted(desk: Desk, id: string, record: Fields): Span | null {
  const { places } = shelfOf(desk);
  const known = places.get(id);
  if (known !== undefined) return known;
  const place = lookForState(desk.session.state, record);
  places.set(id, place);
  return place;
}
function lookForState(
  state: EditorState,
  { quote, place, suggested, gone }: Fields
): Span | null {
  if (suggested || gone) return null;
  const target = isObject(place) ? place : quote;
  if (!isObject(target)) return null;
  const found = relocateTextQuoteAnchor(
    state,
    target as unknown as TextQuoteAnchor
  );
  return 'range' in found && textOf(state, found.range) ? found.range : null;
}
