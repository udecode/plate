import {
  cloneValue,
  CommentsPort,
  type Descendant,
  type Editor,
  isElementNode,
  isTextNode,
  nodeGet,
  nodeText,
  type Point,
  type Range,
} from '../../../core';
import type {
  CommentAnchor,
  CommentData,
  CommentRemoteUpsert,
  CommentThread,
} from '../../../features/comments/types';
import {
  type DocxCommentUser,
  formatWordCommentUser,
  getStoredDocxCommentEditor,
} from '../../internal/docxComments';
import { readCommentExcerpt } from '../../internal/listAndTableHelpers.internal';
import type { DocxComment, DocxCommentReaction } from '../../internal/types';

export type { DocxCommentReaction, DocxCommentUser };

/** Result of converting imported DOCX comments into editor comment upserts. */
export type ImportedDocxComments = Readonly<{
  imported: number;
  originals: ReadonlyMap<string, DocxComment>;
  skipped: number;
  upserts: readonly CommentRemoteUpsert[];
  users: Readonly<Record<string, DocxCommentUser>>;
}>;

const hasInlineVoidContent = (nodes: readonly Descendant[]): boolean =>
  nodes.some(
    (node) =>
      isElementNode(node) &&
      (typeof (node as Record<string, unknown>).ref === 'string' ||
        hasInlineVoidContent(node.children))
  );

const docxCommentHasContent = (comment: DocxComment) =>
  comment.body.map(nodeText).join('\n').trim().length > 0 ||
  hasInlineVoidContent(comment.body);

const toCommentReactionData = (
  reactions: readonly DocxCommentReaction[] | undefined
): CommentData | undefined => {
  if (!reactions?.length) return undefined;

  return Object.freeze({
    reactions: Object.freeze(
      reactions.map((r) =>
        Object.freeze({
          ...(r.author
            ? {
                author: Object.freeze({
                  ...(r.author.initials ? { initials: r.author.initials } : {}),
                  name: r.author.name,
                }),
              }
            : {}),
          ...(r.createdAt ? { createdAt: r.createdAt } : {}),
          emoji: r.emoji,
          ...(r.userId ? { userId: r.userId } : {}),
        })
      )
    ),
  });
};

/** Converts imported DOCX comments into editor comment upserts and user records. */
export const fromDocxComments = (
  editor: Editor,
  source: readonly DocxComment[]
): ImportedDocxComments => {
  const storedEditor = getStoredDocxCommentEditor(editor);
  const commentsPort = storedEditor.getPort(CommentsPort);

  if (!commentsPort?.encodeAnchor || source.length === 0) {
    return Object.freeze({
      imported: 0,
      originals: new Map(),
      skipped: source.length,
      upserts: Object.freeze([]),
      users: Object.freeze({}),
    });
  }

  const importedAt = new Date().toISOString();
  const timestamp = (value: string | null) =>
    value &&
    /^\d{4}-\d{2}-\d{2}T/.test(value) &&
    Number.isFinite(Date.parse(value))
      ? value
      : importedAt;

  const byId = new Map<string, DocxComment>();
  const sourceIndexById = new Map<string, number>();

  source.forEach((comment, index) => {
    if (!byId.has(comment.id)) {
      byId.set(comment.id, comment);
      sourceIndexById.set(comment.id, index);
    }
  });

  const groups = new Map<string, DocxComment[]>();

  for (const comment of byId.values()) {
    let cur = comment;
    const seen = new Set([comment.id]);

    while (cur.parentId) {
      const parent = byId.get(cur.parentId);

      if (!parent || seen.has(parent.id)) break;
      seen.add(parent.id);
      cur = parent;
    }
    const group = groups.get(cur.id) ?? [];

    group.push(comment);
    groups.set(cur.id, group);
  }

  const users: Record<string, DocxCommentUser> = {};
  const upserts: CommentRemoteUpsert[] = [];
  const originalEntries: Array<
    Readonly<{ comment: DocxComment; key: string; order: number }>
  > = [];
  let imported = 0;

  const isPointInBounds = (pt: Point): boolean => {
    const leaf = nodeGet(storedEditor, pt.path, pt.root);

    return Boolean(
      leaf &&
      isTextNode(leaf) &&
      Number.isInteger(pt.offset) &&
      pt.offset >= 0 &&
      pt.offset <= leaf.text.length
    );
  };

  for (const [rootId, group] of groups) {
    const root = byId.get(rootId) ?? group[0];
    const target = root.target ?? group.find((c) => c.target)?.target;
    const seenIds = new Set<string>();
    const kept = [root, ...group.filter((c) => c !== root)].filter((c) => {
      if (seenIds.has(c.id) || !docxCommentHasContent(c)) return false;
      seenIds.add(c.id);

      return true;
    });

    if (!target || kept.length === 0) continue;
    if (
      !isPointInBounds(target.range.anchor) ||
      !isPointInBounds(target.range.focus)
    ) {
      continue;
    }

    let range: Range | null;

    try {
      const anchor = storedEditor.anchor(target.range, {
        association: 'inward',
        deletion: 'nearest',
      });

      try {
        range = anchor.resolve();
      } finally {
        anchor.release();
      }
    } catch {
      continue;
    }
    if (!range) continue;

    const encodedAnchor = commentsPort.encodeAnchor?.(storedEditor, range) as
      | CommentAnchor
      | null
      | undefined;

    if (!encodedAnchor) continue;

    const messages = kept.map((c) => {
      const user = formatWordCommentUser(c);

      users[user.id] ??= user;
      const data = toCommentReactionData(c.reactions);

      return {
        body: cloneValue(c.body),
        createdAt: timestamp(c.createdAt),
        ...(data ? { data } : {}),
        id: `word:${c.id}`,
        userId: user.id,
      };
    });
    const id = `word:${root.id}`;
    const thread: CommentThread = Object.freeze({
      createdAt: messages[0].createdAt,
      excerpt: readCommentExcerpt(storedEditor, range),
      id,
      messages: Object.freeze(messages),
      resolution:
        root.resolved === true || kept[0].resolved === true
          ? Object.freeze({ resolvedAt: null, userId: null })
          : null,
      target: Object.freeze({ type: 'range' }),
      userId: messages[0].userId,
    });

    kept.forEach((comment, index) => {
      originalEntries.push({
        comment,
        key: `${id}:${messages[index].id}`,
        order: sourceIndexById.get(comment.id) ?? Number.MAX_SAFE_INTEGER,
      });
    });
    upserts.push(Object.freeze({ anchor: encodedAnchor, thread }));
    imported += messages.length;
  }

  originalEntries.sort((a, b) => a.order - b.order);

  return Object.freeze({
    imported,
    originals: new Map(
      originalEntries.map(({ comment, key }) => [key, comment])
    ),
    skipped: source.length - imported,
    upserts: Object.freeze(upserts),
    users: Object.freeze(users),
  });
};
