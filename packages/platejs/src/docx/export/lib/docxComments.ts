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

/** Options for exporting editor comments into DOCX comment payloads. */
export type ToDocxCommentsOptions = Readonly<{
  getAuthor?: (userId: string) => DocxCommentAuthor | null | undefined;
  originals?: ReadonlyMap<string, DocxComment> | null;
  projection: DocxExportOptions['projection'];
}>;

/** Exported DOCX comments and count of comments omitted for the target projection. */
export type ExportedDocxComments = Readonly<{
  comments: readonly DocxComment[];
  omittedCount: number;
}>;

const deriveInitials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .map((p) => p[0])
    .join('')
    .slice(0, 4);

const compareRanges = (left: Range, right: Range) => {
  const [ls, le] = rangeEdges(left);
  const [rs, re] = rangeEdges(right);
  const lr = ls.root ?? '';
  const rr = rs.root ?? '';
  if (lr !== rr) return lr === '' ? -1 : rr === '' ? 1 : lr.localeCompare(rr);
  const s = pointCompare(ls, rs);
  return s !== 0 ? s : pointCompare(le, re);
};

const isValidStoredRange = (
  stored: EditorDocumentValue,
  range: Range
): boolean => {
  for (const pt of [range.anchor, range.focus]) {
    let nodes: readonly Descendant[] | undefined =
      pt.root === undefined
        ? stored.children
        : stored.roots && Object.hasOwn(stored.roots, pt.root)
          ? stored.roots[pt.root]
          : undefined;
    if (!nodes || pt.path.length === 0) return false;
    let cur: Descendant | undefined;
    for (let i = 0; i < pt.path.length; i += 1) {
      const idx = pt.path[i];
      if (!Number.isSafeInteger(idx) || idx < 0 || idx >= nodes.length) {
        return false;
      }
      cur = nodes[idx];
      if (i + 1 < pt.path.length) {
        if (!isElementNode(cur)) return false;
        nodes = cur.children;
      }
    }
    if (
      !cur ||
      !isTextNode(cur) ||
      !Number.isSafeInteger(pt.offset) ||
      pt.offset < 0 ||
      pt.offset > cur.text.length
    ) {
      return false;
    }
  }
  return true;
};

const trimNonEmpty = (v: unknown) =>
  typeof v === 'string' && v.trim().length > 0 ? v.trim() : null;

const readMessageReactions = (
  data: Readonly<Record<string, unknown>> | undefined,
  getAuthor?: (userId: string) => DocxCommentAuthor | null | undefined
): readonly DocxCommentReaction[] | undefined => {
  const raw = data?.reactions;
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const reactions: DocxCommentReaction[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const e = item as Record<string, unknown>;
    const emoji = trimNonEmpty(e.emoji);
    if (!emoji) continue;
    const userId = trimNonEmpty(e.userId);
    const createdAt = trimNonEmpty(e.createdAt);
    const rawAuthor =
      e.author && typeof e.author === 'object' && !Array.isArray(e.author)
        ? (e.author as Record<string, unknown>)
        : null;
    const expName = trimNonEmpty(rawAuthor?.name);
    const expInit = trimNonEmpty(rawAuthor?.initials) ?? undefined;
    const profile = !expName && userId ? getAuthor?.(userId) : undefined;
    const profName = profile?.name.trim();
    const author = expName
      ? Object.freeze({
          ...(expInit ? { initials: expInit } : {}),
          name: expName,
        })
      : profName
        ? Object.freeze({
            ...(profile?.initials?.trim()
              ? { initials: profile.initials.trim() }
              : {}),
            name: profName,
          })
        : null;
    reactions.push(
      Object.freeze({
        ...(author ? { author } : {}),
        ...(createdAt ? { createdAt } : {}),
        emoji,
        ...(userId ? { userId } : {}),
      })
    );
  }
  return reactions.length > 0 ? Object.freeze(reactions) : undefined;
};

/** Collects editor comment threads for DOCX export under the requested projection. */
export const toDocxComments = (
  editor: Editor,
  options: ToDocxCommentsOptions
): ExportedDocxComments => {
  const storedEditor = getStoredDocxCommentEditor(editor);
  const commentsPort = storedEditor.getPort(CommentsPort);
  if (!commentsPort) {
    return Object.freeze({ comments: Object.freeze([]), omittedCount: 0 });
  }

  const storedDocument = valueGet(storedEditor);
  const { getAuthor, originals, projection } = options;
  const originalOrder = new Map<string, number>();
  if (originals) {
    let i = 0;
    originals.forEach((_c, key) => {
      originalOrder.set(key, i);
      i += 1;
    });
  }

  const emitted: Array<
    Readonly<{ comment: DocxComment; emitIndex: number; originalIndex: number }>
  > = [];
  let omittedCount = 0;

  for (const thread of commentsPort.getThreads(
    storedEditor
  ) as readonly CommentThread[]) {
    const att = commentsPort.attachment(
      storedEditor,
      thread.id
    ) as CommentAttachment | null;
    const targetRange: Range | null =
      att?.type === 'range' && att.status === 'attached'
        ? att.range
        : att?.type === 'change' &&
            projection === 'review' &&
            att.status === 'pending' &&
            att.ranges.length > 0
          ? ([...att.ranges]
              .sort(compareRanges)
              .find((c) => !rangeIsCollapsed(c)) ?? null)
          : null;

    if (!targetRange || thread.messages.length === 0) {
      omittedCount += 1;
      continue;
    }

    const rootMsg = thread.messages[0];
    const rootOrig = rootMsg
      ? originals?.get(`${thread.id}:${rootMsg.id}`)
      : undefined;
    const parentId = rootMsg
      ? (rootOrig?.id ?? `${thread.id}:${rootMsg.id}`)
      : null;
    const rootRangeUnchanged = Boolean(
      rootOrig?.target?.range && rangeEquals(rootOrig.target.range, targetRange)
    );

    thread.messages.forEach((msg, idx) => {
      const key = `${thread.id}:${msg.id}`;
      const orig = originals?.get(key);
      const profile = getAuthor?.(msg.userId);
      const name = profile?.name.trim() || 'Unknown';
      const initials = profile?.initials?.trim() || deriveInitials(name);
      const author =
        orig && isWordCommentUserId(msg.userId)
          ? orig.author
          : Object.freeze({ ...(initials ? { initials } : {}), name });
      const resolved =
        idx === 0
          ? thread.resolution !== null
            ? true
            : orig?.resolved === null
              ? null
              : false
          : null;
      const reactions = readMessageReactions(msg.data, getAuthor);

      emitted.push({
        comment: Object.freeze({
          author,
          body: msg.body,
          createdAt: orig ? orig.createdAt : msg.createdAt,
          durableId: orig?.durableId ?? null,
          id: orig?.id ?? key,
          parentId: idx === 0 ? null : parentId,
          ...(reactions ? { reactions } : {}),
          resolved,
          target:
            idx > 0 &&
            orig?.target &&
            rootRangeUnchanged &&
            isValidStoredRange(storedDocument, orig.target.range)
              ? orig.target
              : Object.freeze({ range: targetRange }),
        }),
        emitIndex: emitted.length,
        originalIndex: originalOrder.get(key) ?? Number.MAX_SAFE_INTEGER,
      });
    });
  }

  if (originalOrder.size > 0) {
    emitted.sort((a, b) =>
      a.originalIndex !== b.originalIndex
        ? a.originalIndex - b.originalIndex
        : a.emitIndex - b.emitIndex
    );
  }
  return Object.freeze({
    comments: Object.freeze(emitted.map(({ comment }) => comment)),
    omittedCount,
  });
};
