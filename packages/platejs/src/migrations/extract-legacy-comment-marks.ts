import {
  type Anchor,
  type CommentedThread,
  definePlugin,
  type Editor,
  firstBlock,
  markSchema,
  recordDelete,
  recordSetSchema,
  runsIn,
  sessionOf,
  span,
  type Span,
} from '../core';
import { anchorIdOf } from '../core/anchors';
import { type SavedPlace, savePlace } from '../core/places';
import { isPlainObject } from '../core/plugin';
import { recall } from '../core/recall';
import { COMMENT_MARK, COMMENT_RECORDS } from '../core/retired-comments';
import type { Json } from '../core/types';
import { markRanges } from '../core/verbs';
import { visitIn } from '../core/visits';

const MARK = COMMENT_MARK;
const {
  anchors: ANCHORS,
  /** A second kind of thread, with the comments in it as `thread/comment`. */
  authored: AUTHORED,
  messages: MESSAGES,
  threads: THREADS,
} = COMMENT_RECORDS;
const COLLECTIONS = [THREADS, MESSAGES, ANCHORS, AUTHORED];

type Data = Readonly<{ data?: Readonly<Record<string, Json>> }>;
type Message = CommentedThread['messages'][number] & Data;
type Thread = Omit<CommentedThread, 'data' | 'messages' | 'resolution'> &
  Data &
  Readonly<{
    createdAt: string;
    messages: readonly Message[];
    resolution: Readonly<Record<'resolvedAt' | 'userId', string | null>> | null;
  }>;
type Place = SavedPlace & Readonly<{ suggested?: true }>;
/** Comments for `initialComments`, or for the store of an app. */
export type LegacyComments = Readonly<{
  /** By thread. One without a thread here belongs to a thread that the app keeps somewhere else. */
  anchors: Readonly<Record<string, Place>>;
  threads: readonly Thread[];
}>;

/**
 * Lets a document have the comment marks and records of earlier versions, without showing them. Give it to the editor that
 * extracts them, and to everything that opens such a document before that.
 */
export const LegacyCommentsPlugin =
  /*#__PURE__*/
  definePlugin({
    key: 'legacyComments',
    build: () => [
      ...markSchema(MARK, { holds: 'set' }),
      ...recordSetSchema({ names: COLLECTIONS }),
    ],
  });

type Fields = Readonly<Record<string, Json | undefined>>;
const fieldsOf = (value: unknown): Fields =>
  isPlainObject(value) ? (value as Fields) : {};
const textOf = (value: unknown): string | null =>
  typeof value === 'string' && value ? value : null;
const timeOf = (value: unknown): string =>
  new Date(typeof value === 'number' ? value : 0).toISOString();
const byAge = (a: Message, b: Message): number =>
  Date.parse(a.createdAt) - Date.parse(b.createdAt) || (a.id < b.id ? -1 : 1);
const without = (fields: Fields, name: string) => {
  const { [name]: _, ...rest } = fields;
  return Object.keys(rest).length
    ? (rest as Readonly<Record<string, Json>>)
    : undefined;
};

/** A message as the earlier comments kept it. Their discussion UI had the reactions in `data`. */
function readMessage(value: unknown): Message[] {
  const { body, createdAt, data, editedAt, id, userId } = fieldsOf(value);
  const own = [textOf(id), textOf(userId), textOf(createdAt)] as const;
  if (!own[0] || !own[1] || !own[2] || !Array.isArray(body)) return [];
  const reactions = Object.entries(fieldsOf(fieldsOf(data).reactions)).flatMap(
    ([emoji, users]) => {
      const userIds = Array.isArray(users)
        ? users.filter((user) => typeof user === 'string')
        : [];
      return userIds.length ? [{ emoji, userIds }] : [];
    }
  );
  const rest = without(fieldsOf(data), 'reactions');
  const edited = textOf(editedAt);
  return [
    {
      body,
      createdAt: own[2],
      id: own[0],
      userId: own[1],
      ...(rest && { data: rest }),
      ...(edited && { editedAt: edited }),
      ...(reactions.length && { reactions }),
    },
  ];
}
function readThreads({ doc }: Editor): Thread[] {
  const replies = new Map<string, unknown[]>();
  for (const [key, record] of Object.entries(doc.records(MESSAGES))) {
    const [name = ''] = key.split(':');
    const thread = textOf(record.threadId) ?? decodeURIComponent(name);
    recall(replies, thread, () => []).push(record);
  }
  return Object.entries(doc.records(THREADS)).flatMap(([id, record]) => {
    const { createdAt, data, excerpt, messages, resolution, target, userId } =
      fieldsOf(record);
    // A record of its own is newer than the message in the thread.
    const all = new Map(
      [...(Array.isArray(messages) ? messages : []), ...(replies.get(id) ?? [])]
        .flatMap(readMessage)
        .map((message) => [message.id, message])
    );
    const own = [...all.values()].sort(byAge);
    const [first] = own;
    if (!first) return [];
    const change = textOf(fieldsOf(target).id);
    const end = fieldsOf(resolution);
    return [
      {
        createdAt: textOf(createdAt) ?? first.createdAt,
        excerpt: textOf(excerpt) ?? '',
        id,
        messages: own,
        resolution: isPlainObject(resolution)
          ? { resolvedAt: textOf(end.resolvedAt), userId: textOf(end.userId) }
          : null,
        target: change
          ? ({ ...fieldsOf(target), id: change, type: 'change' } as const)
          : ({ type: 'range' } as const),
        userId: textOf(userId) ?? first.userId,
        ...(isPlainObject(data) && { data: data as Record<string, Json> }),
      },
    ];
  });
}

/** A comment next to the suggestions. A tool wrote who it is by and what it is about into the body. */
function readAuthored(id: string, record: unknown): Message {
  const { at, body, by, editedAt } = fieldsOf(record);
  const said = fieldsOf(body);
  const text = textOf(body) ?? textOf(said.text);
  return {
    body: Array.isArray(body)
      ? body
      : [
          {
            children: [{ text: text ?? JSON.stringify(body ?? '') }],
            type: 'paragraph',
          },
        ],
    createdAt: timeOf(at),
    id,
    userId: textOf(said.authorId) ?? textOf(by) ?? 'anonymous',
    ...(typeof editedAt === 'number' && { editedAt: timeOf(editedAt) }),
  };
}
function readAuthoredThreads({ doc }: Editor): Thread[] {
  const records = doc.records(AUTHORED);
  const comments = new Map<string, Message[]>();
  for (const [name, record] of Object.entries(records)) {
    const [thread = '', id] = name.split('/');
    if (id) recall(comments, thread, () => []).push(readAuthored(id, record));
  }
  return [...comments].map(([id, found]) => {
    const { changeId, quote, resolved } = fieldsOf(records[id]);
    const messages = found.sort(byAge);
    const [first] = messages as [Message];
    const { at, by } = fieldsOf(resolved);
    const { kind, question } = fieldsOf(
      fieldsOf(records[`${id}/${first.id}`]).body
    );
    const change = textOf(changeId);
    // An answer that came later opened the thread again.
    const isOver =
      typeof at === 'number' &&
      messages.every(({ createdAt }) => Date.parse(createdAt) <= at);
    return {
      createdAt: first.createdAt,
      excerpt: textOf(fieldsOf(quote).exact) ?? '',
      id,
      messages,
      resolution: isOver
        ? { resolvedAt: timeOf(at), userId: textOf(by) }
        : null,
      target: change ? { id: change, type: 'change' } : { type: 'range' },
      userId: first.userId,
      ...((kind || question) && {
        data: { ...(kind && { kind }), ...(question && { question }) },
      }),
    };
  });
}
/** The place of a thread next to the suggestions. Its anchor is also good for text that the document does not have now. */
function authoredPlace(editor: Editor, record: unknown): Place | null {
  const { anchor, place, quote, suggested, visit } = fieldsOf(record);
  const { exact, ...around } = fieldsOf(place ?? quote);
  const [prefix, suffix] = [textOf(around.prefix), textOf(around.suffix)];
  const own = textOf(visit);
  const block = firstBlock(editor);
  if (!isPlainObject(anchor) || !block || typeof exact !== 'string') {
    return null;
  }
  const docAnchor = anchor as unknown as Anchor;
  const isHere =
    visit === undefined || visit === visitIn(sessionOf(editor), docAnchor);
  const pieces = isHere ? editor.doc.locate(docAnchor).pieces : [];
  const found = savePlace(editor, pieces, docAnchor);
  const start = { elementId: anchorIdOf(editor.state, block), offset: 0 };
  return {
    ...(found ?? {
      docAnchor,
      end: start,
      quote: {
        exact,
        ...(prefix && { prefix }),
        ...(suffix && { suffix }),
      },
      start,
      ...(docAnchor.root && { root: docAnchor.root }),
    }),
    ...(own && { visit: own }),
    ...(suggested === true && { suggested }),
  };
}

function* marksIn({ doc }: Editor) {
  for (const root of [undefined, ...doc.roots()]) {
    for (const run of runsIn(doc, span(0, doc.size(root), root))) {
      const { from, marks, to } = run;
      const value = marks[MARK];
      if (value === undefined) continue;
      const ids = (Array.isArray(value) ? value : [value]).filter(
        (id) => typeof id === 'string'
      );
      yield { ids, range: span(from, to, root) };
    }
  }
}
/** The place of each marked text. Text that somebody wrote into the middle without the mark is not in it. */
function markedPlaces(editor: Editor): Map<string, SavedPlace> {
  const pieces = new Map<string, Span[]>();
  for (const { ids, range } of marksIn(editor)) {
    for (const id of ids) recall(pieces, id, () => []).push(range);
  }
  return new Map(
    [...pieces].flatMap(([id, all]) => {
      const [first] = all as [Span];
      // A thread has one root. Marks in another one came with copied text.
      const own = all.filter(({ anchor }) => anchor.root === first.anchor.root);
      const place = savePlace(editor, own);
      return place ? [[id, place] as const] : [];
    })
  );
}

/**
 * Reads the comments that earlier versions kept inside of a document, as marks and as records. The editor needs
 * `LegacyCommentsPlugin`. Nothing changes in the document, so keep the result before `stripLegacyCommentMarks`.
 */
export function extractLegacyCommentMarks(editor: Editor): LegacyComments {
  const { doc } = editor;
  const anchors = Object.entries(doc.records(ANCHORS)) as unknown as Array<
    [string, SavedPlace]
  >;
  const authored = Object.entries(doc.records(AUTHORED)).flatMap(
    ([id, record]) => {
      const place = authoredPlace(editor, record);
      return place ? [[id, place] as const] : [];
    }
  );
  return {
    anchors: Object.fromEntries([
      ...anchors,
      ...authored,
      // The marks followed the text, so they know better than a saved anchor.
      ...markedPlaces(editor),
    ]),
    threads: [...readThreads(editor), ...readAuthoredThreads(editor)],
  };
}

/** Takes the comments of earlier versions out of a document, in one edit that undo does not take back. */
export function stripLegacyCommentMarks(editor: Editor): void {
  const marked = [...marksIn(editor)].map(({ range }) => range);
  editor.update(
    (tx) => {
      markRanges(tx, MARK, null, marked);
      for (const collection of COLLECTIONS) {
        for (const id of Object.keys(editor.doc.records(collection))) {
          recordDelete(tx, collection, id);
        }
      }
    },
    { save: false }
  );
}

/** The comments of earlier versions, for `cutOverRoom` of `platejs/sync/server`. */
export const legacyComments = {
  collections: COLLECTIONS,
  extract: extractLegacyCommentMarks,
  marks: [MARK],
  plugin: LegacyCommentsPlugin,
  strip: stripLegacyCommentMarks,
};
