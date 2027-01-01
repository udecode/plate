import {
  commentFacet,
  type CommentedThread,
  type Doc,
  type Editor,
  facet,
  isElementNode,
  type NodeJSON,
  type Span,
  textOf,
} from '../../core';
import { type SavedPlace, savePlace } from '../../core/places';
import { recall } from '../../core/recall';
import { firstNot } from '../../core/search';
import { selectionRoot } from '../../core/tree-selection';
import { reviewOf } from './review';
import type { DocxComment } from './types';
import { cloneJson } from './units';

const WORD_COMMENT_USER_PREFIX = 'word:';

/** Word comment author identity mapped into Plate comment threads. */
export type DocxCommentUser = Readonly<{
  id: string;
  name: string;
}>;

type DocxReaction = NonNullable<DocxComment['reactions']>[number];
/** A comment thread with the text that it is about. */
type DocxCommentThreadRecord = Omit<CommentedThread, 'target'> &
  Readonly<{ range: Span }>;
/** The same from a Word file, as `initialComments` of `CommentsPlugin` takes it. */
type ImportedDocxThread = Omit<DocxCommentThreadRecord, 'data'> &
  Readonly<{
    createdAt: string;
    resolution: Readonly<{ resolvedAt: null; userId: null }> | null;
    target: Readonly<{ type: 'range' }>;
  }>;

/** Comment threads, author records, and original DOCX comments extracted on import. */
export type ImportedDocxComments = Readonly<{
  /** The place of each thread that is about some text. */
  anchors: Readonly<Record<string, SavedPlace>>;
  imported: number;
  originals: ReadonlyMap<string, DocxComment>;
  skipped: number;
  threads: readonly ImportedDocxThread[];
  users: Readonly<Record<string, DocxCommentUser>>;
}>;

/** Options controlling how Plate comment threads serialize into DOCX comment parts. */
export type ToDocxCommentsOptions = Readonly<{
  getAuthor?: (
    userId: string
  ) => Readonly<{ initials?: string; name: string }> | null | undefined;
  originals?: ReadonlyMap<string, DocxComment> | null;
  projection: 'accepted' | 'proposed' | 'review';
  threads?: readonly DocxCommentThreadRecord[];
}>;

/** Serialized DOCX comments paired with the count of omitted unanchored threads. */
export type ExportedDocxComments = Readonly<{
  comments: readonly DocxComment[];
  omittedCount: number;
}>;

/** The file says who it is, so this can never be the id of somebody here. */
const wordUser = (
  author: DocxComment['author'] | undefined,
  name = author?.name.trim() || 'Unknown',
  key: unknown = [name, author?.initials ?? '']
): DocxCommentUser => ({
  id: `${WORD_COMMENT_USER_PREFIX}${JSON.stringify(key)}`,
  name,
});
/** Two people can have one name, so the account counts when the file has it. */
const reactionUser = ({
  author,
  userId,
  userProvider,
}: DocxReaction): DocxCommentUser =>
  userId
    ? wordUser(author, author?.name.trim() || userId, { userId, userProvider })
    : wordUser(author);

const hasContent = (nodes: readonly NodeJSON[]): boolean =>
  nodes.some((node) =>
    isElementNode(node)
      ? typeof node.ref === 'string' || hasContent(node.children)
      : node.text.trim()
  );
const initialsOf = (name: string): string =>
  name
    .split(/\s+/)
    .map((part) => part.slice(0, 1))
    .join('')
    .slice(0, 4);
const isInside = (doc: Doc, range: Span): boolean => {
  const size = doc.size(selectionRoot(range));
  const ends = [range.anchor.pos, range.focus.pos];
  return ends.every((pos) => pos >= 0 && pos <= size);
};

/** One reaction for each user and emoji. One that the file had keeps what the file said about it. */
const writeReactions = (
  getAuthor: ToDocxCommentsOptions['getAuthor'],
  reactions: CommentedThread['messages'][number]['reactions'] = [],
  original: readonly DocxReaction[] = []
): readonly DocxReaction[] =>
  reactions
    .flatMap(({ emoji, userIds }) =>
      userIds.map((userId) => {
        const at = original.findIndex(
          (each) => each.emoji === emoji && reactionUser(each).id === userId
        );
        const known = original[at];
        if (known) return { at, reaction: known };
        const name = getAuthor?.(userId)?.name.trim();
        const reaction = { ...(name && { author: { name } }), emoji, userId };
        return { at: original.length, reaction };
      })
    )
    .sort((a, b) => a.at - b.at)
    .map(({ reaction }) => reaction);

/** Converts imported DOCX comments into editor-anchored comment threads and user profiles. */
export const fromDocxComments = (
  editor: Editor,
  source: readonly DocxComment[]
): ImportedDocxComments => {
  const importedAt = new Date().toISOString();
  const timeOf = (value: string | null) =>
    value &&
    /^\d{4}-\d{2}-\d{2}T/.test(value) &&
    Number.isFinite(Date.parse(value))
      ? value
      : importedAt;
  const byId = new Map<string, DocxComment>();
  for (const each of source) recall(byId, each.id, () => each);
  const rootOf = (comment: DocxComment): DocxComment => {
    const above = new Set<DocxComment>();
    let at: DocxComment | undefined = comment;
    while (at && !above.has(at)) {
      above.add(at);
      at = at.parentId ? byId.get(at.parentId) : undefined;
    }
    return [...above].at(-1) ?? comment;
  };

  const users: Record<string, DocxCommentUser> = {};
  const userIdOf = (user: DocxCommentUser) => (users[user.id] ??= user).id;
  const anchors: Record<string, SavedPlace> = {};
  /** The comments that came in, by the thread and the message that they are now. */
  const keys = new Map<DocxComment, string>();
  const threads: ImportedDocxThread[] = [];
  for (const [root, group] of Map.groupBy(byId.values(), rootOf)) {
    const range = [root, ...group].find(({ target }) => target)?.target?.range;
    const kept = [...new Set([root, ...group])].filter(
      (each) => !keys.has(each) && hasContent(each.body)
    );
    const [first] = kept;
    if (!range || !first || !isInside(editor.doc, range)) continue;
    const id = `word:${root.id}`;
    const messages = kept.map((comment) => {
      const { author, body, createdAt, reactions = [] } = comment;
      const message = {
        body: cloneJson(body),
        createdAt: timeOf(createdAt),
        id: `word:${comment.id}`,
        userId: userIdOf(wordUser(author)),
      };
      keys.set(comment, `${id}:${message.id}`);
      if (!reactions.length) return message;
      const byEmoji = Map.groupBy(reactions, ({ emoji }) => emoji);
      return {
        ...message,
        reactions: [...byEmoji].map(([emoji, all]) => ({
          emoji,
          userIds: [
            ...new Set(all.map((each) => userIdOf(reactionUser(each)))),
          ],
        })),
      };
    });
    const place = savePlace(editor, [range]);
    if (place) anchors[id] = place;
    threads.push({
      createdAt: messages[0].createdAt,
      excerpt: textOf(editor, range),
      id,
      messages,
      range,
      resolution:
        root.resolved || first.resolved
          ? { resolvedAt: null, userId: null }
          : null,
      target: { type: 'range' },
      userId: messages[0].userId,
    });
  }
  return {
    anchors,
    imported: keys.size,
    originals: new Map(
      [...byId.values()].flatMap((comment) => {
        const key = keys.get(comment);
        return key ? [[key, comment] as const] : [];
      })
    ),
    skipped: source.length - keys.size,
    threads,
    users,
  };
};

/**
 * The threads of an editor that a file can show. Word has one range for each, so it gets all in between too. A thread about
 * a suggestion needs the suggestion, which only a review has.
 */
const readThreads = (
  editor: Editor,
  projection: ToDocxCommentsOptions['projection']
) => {
  const port = facet(editor, commentFacet).at(-1)?.(editor);
  const all = port?.getThreads() ?? [];
  const threads = all.flatMap((thread): DocxCommentThreadRecord[] => {
    const isChange = thread.target.type === 'change';
    if (isChange && projection !== 'review') return [];
    const ranges = port?.attachment(thread.id, editor)?.ranges ?? [];
    const [first] = ranges;
    const last = isChange ? first : ranges.at(-1);
    return first && last
      ? [{ ...thread, range: { anchor: first.anchor, focus: last.focus } }]
      : [];
  });
  return { all, threads };
};

/** Collects editor comment threads into DOCX comment payloads for export. */
export const toDocxComments = (
  editor: Editor,
  { getAuthor, originals, projection, threads: given }: ToDocxCommentsOptions
): ExportedDocxComments => {
  const { all, threads } = given
    ? { all: given, threads: given }
    : readThreads(editor, projection);
  const review = reviewOf(editor);
  const doc = review?.ledger.project(review.lens).doc ?? editor.doc;
  const shown = threads.filter(
    ({ messages, range }) => messages.length && isInside(doc, range)
  );
  const order = new Map(
    [...(originals?.keys() ?? [])].map((key, i) => [key, i])
  );
  const comments = shown.flatMap(
    ({ id: thread, messages, range, resolution }) => {
      const first = `${thread}:${messages[0].id}`;
      return messages.map((message, i) => {
        const { body, createdAt, reactions, userId } = message;
        const key = `${thread}:${message.id}`;
        const original = originals?.get(key);
        const profile = getAuthor?.(userId);
        const name = profile?.name.trim() || 'Unknown';
        const initials = profile?.initials?.trim() || initialsOf(name);
        const own = writeReactions(getAuthor, reactions, original?.reactions);
        const isOpen = original?.resolved === null ? null : false;
        const comment: DocxComment = {
          author:
            original && userId.startsWith(WORD_COMMENT_USER_PREFIX)
              ? original.author
              : { ...(initials && { initials }), name },
          body,
          createdAt: original ? original.createdAt : createdAt,
          durableId: original?.durableId ?? null,
          id: original?.id ?? key,
          ...(original?.paraId && { paraId: original.paraId }),
          parentId: i ? (originals?.get(first)?.id ?? first) : null,
          ...(own.length && { reactions: own }),
          resolved: i ? null : resolution ? true : isOpen,
          target: { range },
        };
        return { at: order.get(key) ?? order.size, comment };
      });
    }
  );
  return {
    comments: comments
      .sort((a, b) => a.at - b.at)
      .map(({ comment }) => comment),
    omittedCount: all.length - shown.length,
  };
};

/** Where a comment starts or ends in one root, or where it is when it has no text. */
export type CommentEdge = Readonly<{
  id: number;
  kind: 'empty' | 'end' | 'start';
  pos: number;
}>;
/** The edges from one place to another, both included. They are in order, so this looks at no others. */
export const edgesIn = (
  edges: readonly CommentEdge[],
  from: number,
  to = from
): readonly CommentEdge[] =>
  edges.slice(
    firstNot(edges.length, (i) => edges[i].pos < from),
    firstNot(edges.length, (i) => edges[i].pos <= to)
  );

/** Names the last paragraph of each comment. Replies go by it, so one that two comments have is for neither. */
export const paraIdsOf = (comments: readonly DocxComment[]) => {
  const given = Map.groupBy(comments, ({ paraId }) => paraId?.toUpperCase());
  let free = 0;
  return ({ paraId }: DocxComment): string => {
    const isOwn =
      paraId !== undefined &&
      /^(?!0{8})[0-7][\dA-F]{7}$/i.test(paraId) &&
      given.get(paraId.toUpperCase())?.length === 1;
    if (isOwn) return paraId;
    let id: string;
    do {
      free += 1;
      id = free.toString(16).padStart(8, '0').toUpperCase();
    } while (given.has(id));
    return id;
  };
};
