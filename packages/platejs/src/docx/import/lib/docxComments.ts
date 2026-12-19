import {
  type Descendant,
  type Editor,
  ElementApi,
  type Point,
  type Range,
  TextApi,
} from '../../../core';
import {
  BaseCommentsPlugin,
  type CommentData,
  type CommentRemoteUpsert,
  type CommentThread,
  encodeCommentAnchor,
} from '../../../features/comments';
import {
  type DocxCommentUser,
  formatWordCommentUser,
  getStoredDocxCommentEditor,
} from '../../internal/docxComments';
import { readCommentExcerpt } from '../../internal/listAndTableHelpers.internal';
import {
  NodeApi,
  cloneEditorJsonValue,
} from '../../internal/plateAdapter.internal';
import type { DocxComment, DocxCommentReaction } from '../../internal/types';

export type { DocxCommentReaction, DocxCommentUser };

/** Result of adapting imported `DocxComment[]` into `BaseCommentsPlugin` remote upserts. */
export type ImportedDocxComments = Readonly<{
  /** Number of imported comment messages across all adopted threads. */
  imported: number;
  /** Original `DocxComment` records keyed by `${threadId}:${messageId}` in Word order for round-trip reuse. */
  originals: ReadonlyMap<string, DocxComment>;
  /** Number of input Word comments omitted because of missing anchors, empty bodies, or duplicates. */
  skipped: number;
  /** Ready-to-apply upserts for `comments.api.applyRemote({ upserts })`. */
  upserts: readonly CommentRemoteUpsert[];
  /** Synthetic `word:` author profiles referenced by `upserts`. */
  users: Readonly<Record<string, DocxCommentUser>>;
}>;

const hasInlineVoidContent = (nodes: readonly Descendant[]): boolean =>
  nodes.some((node) => {
    if (!ElementApi.isElement(node)) return false;
    if (typeof (node as Record<string, unknown>).ref === 'string') return true;

    return hasInlineVoidContent(node.children);
  });

const docxCommentHasContent = (comment: DocxComment) =>
  comment.body
    .map((node) => NodeApi.string(node))
    .join('\n')
    .trim().length > 0 || hasInlineVoidContent(comment.body);

const toCommentReactionData = (
  reactions: readonly DocxCommentReaction[] | undefined
): CommentData | undefined => {
  if (!reactions || reactions.length === 0) return undefined;

  return Object.freeze({
    reactions: Object.freeze(
      reactions.map((reaction) =>
        Object.freeze({
          ...(reaction.author
            ? {
                author: Object.freeze({
                  ...(reaction.author.initials
                    ? { initials: reaction.author.initials }
                    : {}),
                  name: reaction.author.name,
                }),
              }
            : {}),
          ...(reaction.createdAt ? { createdAt: reaction.createdAt } : {}),
          emoji: reaction.emoji,
          ...(reaction.userId ? { userId: reaction.userId } : {}),
        })
      )
    ),
  });
};

/**
 * Convert imported `DocxComment[]` records into anchor-resolved
 * `BaseCommentsPlugin` remote upserts, synthetic `word:` author profiles, and
 * original-record mappings for lossless DOCX round-trips.
 */
export const fromDocxComments = (
  editor: Editor,
  source: readonly DocxComment[]
): ImportedDocxComments => {
  const storedEditor = getStoredDocxCommentEditor(editor);
  const commentsPortal = storedEditor.plugin(BaseCommentsPlugin);

  if (!commentsPortal.installed || source.length === 0) {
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
  const rootOf = (comment: DocxComment) => {
    let current = comment;
    const seen = new Set([comment.id]);

    while (current.parentId) {
      const parent = byId.get(current.parentId);

      if (!parent || seen.has(parent.id)) break;
      seen.add(parent.id);
      current = parent;
    }

    return current;
  };

  byId.forEach((comment) => {
    const root = rootOf(comment);
    const group = groups.get(root.id) ?? [];

    group.push(comment);
    groups.set(root.id, group);
  });

  const users: Record<string, DocxCommentUser> = {};
  const upserts: CommentRemoteUpsert[] = [];
  const originalEntries: Array<
    Readonly<{ comment: DocxComment; key: string; order: number }>
  > = [];
  let imported = 0;

  const registerUser = (comment: DocxComment) => {
    const user = formatWordCommentUser(comment);

    users[user.id] ??= user;

    return user.id;
  };

  groups.forEach((group, rootId) => {
    const root = byId.get(rootId) ?? group[0];
    const target =
      root.target ?? group.find((comment) => comment.target)?.target;
    const seenMessageIds = new Set<string>();
    const kept = [root, ...group.filter((comment) => comment !== root)].filter(
      (comment) => {
        if (seenMessageIds.has(comment.id) || !docxCommentHasContent(comment)) {
          return false;
        }
        seenMessageIds.add(comment.id);

        return true;
      }
    );

    if (!target || kept.length === 0) return;

    const isPointInBounds = (pt: Point): boolean => {
      const leaf = storedEditor.read.node(pt.path, pt.root);
      return Boolean(
        leaf &&
        TextApi.isText(leaf) &&
        Number.isInteger(pt.offset) &&
        pt.offset >= 0 &&
        pt.offset <= leaf.text.length
      );
    };

    if (
      !isPointInBounds(target.range.anchor) ||
      !isPointInBounds(target.range.focus)
    ) {
      return;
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
      return;
    }
    if (!range) return;

    const encodedAnchor = encodeCommentAnchor(storedEditor, range);
    if (!encodedAnchor) return;

    const messages = kept.map((comment) => {
      const data = toCommentReactionData(comment.reactions);

      return {
        body: cloneEditorJsonValue(comment.body),
        createdAt: timestamp(comment.createdAt),
        ...(data ? { data } : {}),
        id: `word:${comment.id}`,
        userId: registerUser(comment),
      };
    });
    const primary = kept[0];
    const { userId } = messages[0];
    const { createdAt } = messages[0];
    const id = `word:${root.id}`;
    const thread: CommentThread = Object.freeze({
      createdAt,
      excerpt: readCommentExcerpt(storedEditor, range),
      id,
      messages: Object.freeze(messages),
      resolution:
        root.resolved === true || primary.resolved === true
          ? Object.freeze({ resolvedAt: null, userId: null })
          : null,
      target: Object.freeze({ type: 'range' }),
      userId,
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
  });

  originalEntries.sort((left, right) => left.order - right.order);

  const originals = new Map<string, DocxComment>(
    originalEntries.map(({ comment, key }) => [key, comment])
  );

  return Object.freeze({
    imported,
    originals,
    skipped: source.length - imported,
    upserts: Object.freeze(upserts),
    users: Object.freeze(users),
  });
};
