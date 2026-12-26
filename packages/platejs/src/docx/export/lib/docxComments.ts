import {
  CommentsPort,
  type Descendant,
  type Editor,
  isElementNode,
  isTextNode,
  pointCompare,
  type Range,
  rangeEdges,
  rangeEquals,
  rangeIsCollapsed,
  valueGet,
} from '../../../core';
import type {
  CommentAttachment,
  CommentThread,
} from '../../../features/comments/types';
import {
  getStoredDocxCommentEditor,
  isWordCommentUserId,
} from '../../internal/docxComments';
import type { EditorDocumentValue } from '../../internal/plateAdapter.internal';
import type {
  DocxComment,
  DocxCommentAuthor,
  DocxCommentReaction,
} from '../../internal/types';
import type { DocxExportOptions } from './exportTypes';

export type { DocxCommentAuthor, DocxCommentReaction };

/** Options for converting `BaseCommentsPlugin` threads into `DocxComment[]` for `exportDocx`. */
export type ToDocxCommentsOptions = Readonly<{
  /** Resolve display name and optional initials for a Plate `userId`. */
  getAuthor?: (userId: string) => DocxCommentAuthor | null | undefined;
  /** Original `DocxComment` records from `fromDocxComments` for lossless ID, timestamp, author, and order reuse. */
  originals?: ReadonlyMap<string, DocxComment> | null;
  /** Target DOCX projection; must match the `projection` passed to `exportDocx`. */
  projection: DocxExportOptions['projection'];
}>;

/** Result of adapting `BaseCommentsPlugin` threads into `DocxComment[]`. */
export type ExportedDocxComments = Readonly<{
  /** Ready-to-export `DocxComment[]` in stored document coordinates. */
  comments: readonly DocxComment[];
  /** Number of threads omitted because they have no exportable stored range for `projection`. */
  omittedCount: number;
}>;

const deriveInitials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .map((part) => part[0])
    .join('')
    .slice(0, 4);

const compareRanges = (left: Range, right: Range) => {
  const [leftStart, leftEnd] = rangeEdges(left);
  const [rightStart, rightEnd] = rangeEdges(right);
  const leftRoot = leftStart.root ?? '';
  const rightRoot = rightStart.root ?? '';

  if (leftRoot !== rightRoot) {
    if (leftRoot === '') return -1;
    if (rightRoot === '') return 1;

    return leftRoot.localeCompare(rightRoot);
  }

  const startOrder = pointCompare(leftStart, rightStart);

  return startOrder !== 0 ? startOrder : pointCompare(leftEnd, rightEnd);
};

const isValidStoredRange = (
  stored: EditorDocumentValue,
  range: Range
): boolean => {
  for (const point of [range.anchor, range.focus]) {
    let nodes: readonly Descendant[] | undefined =
      point.root === undefined
        ? stored.children
        : stored.roots && Object.hasOwn(stored.roots, point.root)
          ? stored.roots[point.root]
          : undefined;

    if (!nodes || point.path.length === 0) return false;
    let current: Descendant | undefined;

    for (let i = 0; i < point.path.length; i += 1) {
      const idx = point.path[i];

      if (!Number.isSafeInteger(idx) || idx < 0 || idx >= nodes.length) {
        return false;
      }
      current = nodes[idx];
      if (i + 1 < point.path.length) {
        if (!isElementNode(current)) return false;
        nodes = current.children;
      }
    }
    if (
      !current ||
      !isTextNode(current) ||
      !Number.isSafeInteger(point.offset) ||
      point.offset < 0 ||
      point.offset > current.text.length
    ) {
      return false;
    }
  }

  return true;
};

const readMessageReactions = (
  data: Readonly<Record<string, unknown>> | undefined,
  getAuthor?: (userId: string) => DocxCommentAuthor | null | undefined
): readonly DocxCommentReaction[] | undefined => {
  const raw = data?.reactions;

  if (!Array.isArray(raw) || raw.length === 0) return undefined;

  const reactions: DocxCommentReaction[] = [];

  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const entry = item as Record<string, unknown>;
    const emoji =
      typeof entry.emoji === 'string' && entry.emoji.trim().length > 0
        ? entry.emoji.trim()
        : null;

    if (!emoji) continue;
    const userId =
      typeof entry.userId === 'string' && entry.userId.trim().length > 0
        ? entry.userId.trim()
        : null;
    const createdAt =
      typeof entry.createdAt === 'string' && entry.createdAt.trim().length > 0
        ? entry.createdAt.trim()
        : null;
    const rawAuthor =
      entry.author &&
      typeof entry.author === 'object' &&
      !Array.isArray(entry.author)
        ? (entry.author as Record<string, unknown>)
        : null;
    const explicitName =
      typeof rawAuthor?.name === 'string' && rawAuthor.name.trim().length > 0
        ? rawAuthor.name.trim()
        : null;
    const explicitInitials =
      typeof rawAuthor?.initials === 'string' &&
      rawAuthor.initials.trim().length > 0
        ? rawAuthor.initials.trim()
        : undefined;
    const resolvedAuthor = explicitName
      ? Object.freeze({
          ...(explicitInitials ? { initials: explicitInitials } : {}),
          name: explicitName,
        })
      : userId
        ? (() => {
            const profile = getAuthor?.(userId);
            const name = profile?.name.trim();

            if (!name) return null;
            const initials = profile?.initials?.trim();

            return Object.freeze({
              ...(initials ? { initials } : {}),
              name,
            });
          })()
        : null;

    reactions.push(
      Object.freeze({
        ...(resolvedAuthor ? { author: resolvedAuthor } : {}),
        ...(createdAt ? { createdAt } : {}),
        emoji,
        ...(userId ? { userId } : {}),
      })
    );
  }

  return reactions.length > 0 ? Object.freeze(reactions) : undefined;
};

/**
 * Convert live `BaseCommentsPlugin` threads on `editor` into stored-coordinate
 * `DocxComment[]` records for `exportDocx`, preserving unmodified Word metadata
 * for passive source reuse, honoring reopened thread status, and exporting
 * pending suggestion (`type: 'change'`) threads in `'review'` mode.
 */
export const toDocxComments = (
  editor: Editor,
  options: ToDocxCommentsOptions
): ExportedDocxComments => {
  const storedEditor = getStoredDocxCommentEditor(editor);
  const commentsPort = storedEditor.getPort(CommentsPort);

  if (!commentsPort) {
    return Object.freeze({
      comments: Object.freeze([]),
      omittedCount: 0,
    });
  }

  const storedDocument = valueGet(storedEditor);

  const { getAuthor, originals, projection } = options;
  const originalOrder = new Map<string, number>();

  if (originals) {
    let index = 0;

    originals.forEach((_comment, key) => {
      originalOrder.set(key, index);
      index += 1;
    });
  }

  const emitted: Array<
    Readonly<{ comment: DocxComment; emitIndex: number; originalIndex: number }>
  > = [];
  let omittedCount = 0;

  (commentsPort.getThreads(storedEditor) as readonly CommentThread[]).forEach(
    (thread) => {
      const attachment = commentsPort.attachment(
        storedEditor,
        thread.id
      ) as CommentAttachment | null;
      let targetRange: Range | null = null;

      if (attachment?.type === 'range' && attachment.status === 'attached') {
        targetRange = attachment.range;
      } else if (
        attachment?.type === 'change' &&
        projection === 'review' &&
        attachment.status === 'pending' &&
        attachment.ranges.length > 0
      ) {
        const sorted = [...attachment.ranges].sort(compareRanges);

        targetRange =
          sorted.find((candidate) => !rangeIsCollapsed(candidate)) ?? null;
      }

      if (!targetRange) {
        omittedCount += 1;

        return;
      }

      if (thread.messages.length === 0) {
        omittedCount += 1;

        return;
      }

      const rootMessage = thread.messages[0];
      const rootOriginal = rootMessage
        ? originals?.get(`${thread.id}:${rootMessage.id}`)
        : undefined;
      const parentId = rootMessage
        ? (rootOriginal?.id ?? `${thread.id}:${rootMessage.id}`)
        : null;
      const rootRangeUnchanged = Boolean(
        rootOriginal?.target?.range &&
        rangeEquals(rootOriginal.target.range, targetRange)
      );

      thread.messages.forEach((message, index) => {
        const key = `${thread.id}:${message.id}`;
        const original = originals?.get(key);
        const authorProfile = getAuthor?.(message.userId);
        const name = authorProfile?.name.trim() || 'Unknown';
        const initials =
          authorProfile?.initials?.trim() || deriveInitials(name);
        const author =
          original && isWordCommentUserId(message.userId)
            ? original.author
            : Object.freeze({
                ...(initials ? { initials } : {}),
                name,
              });
        const resolved =
          index === 0
            ? thread.resolution !== null
              ? true
              : original?.resolved === null
                ? null
                : false
            : null;
        const reactions = readMessageReactions(message.data, getAuthor);
        const comment: DocxComment = Object.freeze({
          author,
          body: message.body,
          createdAt: original ? original.createdAt : message.createdAt,
          durableId: original?.durableId ?? null,
          id: original?.id ?? key,
          parentId: index === 0 ? null : parentId,
          ...(reactions ? { reactions } : {}),
          resolved,
          target:
            index > 0 &&
            original?.target &&
            rootRangeUnchanged &&
            isValidStoredRange(storedDocument, original.target.range)
              ? original.target
              : Object.freeze({ range: targetRange }),
        });

        emitted.push({
          comment,
          emitIndex: emitted.length,
          originalIndex: originalOrder.get(key) ?? Number.MAX_SAFE_INTEGER,
        });
      });
    }
  );

  if (originalOrder.size > 0) {
    emitted.sort((left, right) =>
      left.originalIndex !== right.originalIndex
        ? left.originalIndex - right.originalIndex
        : left.emitIndex - right.emitIndex
    );
  }

  return Object.freeze({
    comments: Object.freeze(emitted.map(({ comment }) => comment)),
    omittedCount,
  });
};
