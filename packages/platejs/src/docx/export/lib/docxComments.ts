import {
  type Descendant,
  type Editor,
  type EditorDocumentValue,
  ElementApi,
  PointApi,
  type Range,
  RangeApi,
  TextApi,
} from '../../../core';
import { BaseCommentsPlugin } from '../../../features/comments';
import {
  getStoredDocxCommentEditor,
  isWordCommentUserId,
} from '../../internal/docxComments';
import type { DocxComment } from '../../internal/types';
import type { DocxExportOptions } from './exportDocx';

/** Author name and optional initials supplied when exporting Plate comments to DOCX. */
export type DocxCommentAuthor = Readonly<{
  initials?: string;
  name: string;
}>;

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
  const [leftStart, leftEnd] = RangeApi.edges(left);
  const [rightStart, rightEnd] = RangeApi.edges(right);
  const leftRoot = leftStart.root ?? '';
  const rightRoot = rightStart.root ?? '';

  if (leftRoot !== rightRoot) {
    if (leftRoot === '') return -1;
    if (rightRoot === '') return 1;

    return leftRoot.localeCompare(rightRoot);
  }

  const startOrder = PointApi.compare(leftStart, rightStart);

  return startOrder !== 0 ? startOrder : PointApi.compare(leftEnd, rightEnd);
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
        if (!ElementApi.isElement(current)) return false;
        nodes = current.children;
      }
    }
    if (
      !current ||
      !TextApi.isText(current) ||
      !Number.isSafeInteger(point.offset) ||
      point.offset < 0 ||
      point.offset > current.text.length
    ) {
      return false;
    }
  }

  return true;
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
  const commentsPortal = storedEditor.plugin(BaseCommentsPlugin);

  if (!commentsPortal.installed) {
    return Object.freeze({
      comments: Object.freeze([]),
      omittedCount: 0,
    });
  }

  const storedDocument = storedEditor.read.value();

  const { getAuthor, originals, projection } = options;
  const commentsApi = commentsPortal.api;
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

  commentsApi.getThreads().forEach((thread) => {
    const attachment = commentsApi.attachment(thread.id);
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
        sorted.find(
          (candidate) => !storedEditor.read.ranges.isEmpty(candidate)
        ) ?? null;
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
      RangeApi.equals(rootOriginal.target.range, targetRange)
    );

    thread.messages.forEach((message, index) => {
      const key = `${thread.id}:${message.id}`;
      const original = originals?.get(key);
      const authorProfile = getAuthor?.(message.userId);
      const name = authorProfile?.name.trim() || 'Unknown';
      const initials = authorProfile?.initials?.trim() || deriveInitials(name);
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
      const comment: DocxComment = Object.freeze({
        author,
        body: message.body,
        createdAt: original ? original.createdAt : message.createdAt,
        durableId: original?.durableId ?? null,
        id: original?.id ?? key,
        parentId: index === 0 ? null : parentId,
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
  });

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
