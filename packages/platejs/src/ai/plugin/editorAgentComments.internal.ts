import {
  authoredChange,
  authoredComment,
  authoredDeleteComment,
  authoredEditComment,
  authoredReply,
  authoredResolve,
  type AuthoredThread,
  authoredThread,
  authoredThreadRange,
  authoredThreads,
} from '../../authored';
import {
  blocksIn,
  type Editor,
  elementOf,
  hasPlugin,
  type Json,
  span,
  valueOf,
} from '../../core';
import { selectionRoot } from '../../core/tree-selection';
import {
  isLensPathPrunedContainer,
  isSpanHiddenByLens,
} from './aiDraftRuntime.internal';
import {
  type AIVisibilityLens,
  getEditorEffectiveLens,
} from './aiPolicy.internal';
import {
  blockAtPath,
  type IndexPath as Path,
  isVoidElement,
  normalizeRoot,
  plainTextOfNode,
} from './aiTree.internal';
import {
  DEFAULT_LIST_LIMIT,
  DEFAULT_MAX_CHARS,
  findBlockById,
  findTextOccurrence,
  isChangeVisible,
  isRangeTouchingPath,
  MAX_COMMENT_MESSAGES_PER_THREAD,
  resolveBlockId,
  resolveChangeGroup,
  resolveOffsetToDocPos,
} from './editorAgentBlocks.internal';
import type { EditorAgentRuntimeContext } from './editorAgentContext.internal';
import type {
  CommentChangeTargetStatus,
  EditorAgentAccess,
  EditorCommentAction,
  EditorCommentEntry,
  EditorCommentsListResult,
  EditorCommentThreadItem,
  EditorWriteReceipt,
} from './editorAgentTypes.internal';
import { parseCursorIndex } from './editorToolSchema.internal';

type ThreadMeta = Readonly<{
  authorId?: string;
  kind?: 'answer' | 'note' | 'question';
  question?: string;
}>;

const threadMetaByEditor = new WeakMap<Editor, Map<string, ThreadMeta>>();

const recordThreadMeta = (
  editor: Editor,
  threadId: string,
  meta: ThreadMeta
): void => {
  let map = threadMetaByEditor.get(editor);
  if (!map) {
    map = new Map();
    threadMetaByEditor.set(editor, map);
  }
  map.set(threadId, meta);
};

const readThreadMeta = (
  editor: Editor,
  threadId: string
): ThreadMeta | undefined => threadMetaByEditor.get(editor)?.get(threadId);

const readCommentBodyText = (body: Json): string => {
  if (typeof body === 'string') return body;
  if (body && typeof body === 'object' && !Array.isArray(body)) {
    const rec = body as Record<string, unknown>;
    if (typeof rec.text === 'string') return rec.text;
  }
  return JSON.stringify(body);
};

const readCommentBodyAuthor = (body: Json): string | undefined => {
  if (body && typeof body === 'object' && !Array.isArray(body)) {
    const rec = body as Record<string, unknown>;
    if (typeof rec.authorId === 'string' && rec.authorId.length > 0) {
      return rec.authorId;
    }
  }
  return undefined;
};

const effectiveMessageAuthor = (msg: {
  readonly author: string;
  readonly body: Json;
}): string => readCommentBodyAuthor(msg.body) ?? msg.author;

const effectiveThreadAuthor = (
  editor: Editor,
  thread: AuthoredThread
): string =>
  readThreadMeta(editor, thread.id)?.authorId ??
  (thread.comments[0]
    ? readCommentBodyAuthor(thread.comments[0].body)
    : undefined) ??
  thread.author;

const readCommentBodyMeta = (
  body: Json
): Readonly<{
  kind?: 'answer' | 'note' | 'question';
  question?: string;
}> => {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return {};
  const rec = body as Record<string, unknown>;
  const kind =
    rec.kind === 'answer' || rec.kind === 'note' || rec.kind === 'question'
      ? rec.kind
      : undefined;
  const question =
    typeof rec.question === 'string' && rec.question.trim().length > 0
      ? rec.question.trim()
      : undefined;
  return {
    ...(kind !== undefined ? { kind } : {}),
    ...(question !== undefined ? { question } : {}),
  };
};

const isThreadVisible = (
  editor: Editor,
  thread: AuthoredThread,
  pinnedRoot: string | undefined,
  lensOption: AIVisibilityLens | undefined
): boolean => {
  const normalizedPinned = normalizeRoot(pinnedRoot);
  const liveRange = authoredThreadRange(editor, thread.id);
  const valueRoots = valueOf(editor).roots;
  const hasNamedRoots = Boolean(
    valueRoots && Object.keys(valueRoots).length > 0
  );
  const hasLens = getEditorEffectiveLens(editor, lensOption) !== null;

  if (thread.changeId) {
    const ch = authoredChange(editor, thread.changeId);
    if (ch) {
      if (!isChangeVisible(ch, pinnedRoot, editor, lensOption)) return false;
    } else if (hasNamedRoots || hasLens || normalizedPinned !== undefined) {
      return false;
    }
  }

  if (liveRange) {
    if (normalizeRoot(selectionRoot(liveRange)) !== normalizedPinned) {
      return false;
    }
    if (isSpanHiddenByLens(editor, liveRange, pinnedRoot, lensOption)) {
      return false;
    }
  } else if (
    !thread.changeId &&
    (hasNamedRoots || hasLens || normalizedPinned !== undefined)
  ) {
    return false;
  }

  return true;
};

export const runListComments = (
  ctx: EditorAgentRuntimeContext,
  input: Readonly<Record<string, unknown>>,
  preRevision: string
): EditorCommentsListResult => {
  const { editor, isRootHidden, lensOption, pinnedRoot, readCurrentRevision } =
    ctx;

  const emptyCommentsResult = (): EditorCommentsListResult =>
    Object.freeze({
      code: 'ok',
      comments: Object.freeze([]),
      kind: 'comments',
      more: 0,
      nextCursor: null,
      ok: true,
      postRevision: readCurrentRevision(),
      preRevision,
      truncated: false,
    });

  if (isRootHidden || !hasPlugin(editor, 'authored')) {
    return emptyCommentsResult();
  }

  const normalizedPinned = normalizeRoot(pinnedRoot);
  const startIndex = parseCursorIndex(input.cursor) ?? 0;
  const limit = (input.limit as number | undefined) ?? DEFAULT_LIST_LIMIT;
  const maxChars = (input.maxChars as number | undefined) ?? DEFAULT_MAX_CHARS;
  const statusFilter =
    (input.status as 'all' | 'open' | 'resolved' | undefined) ?? 'all';
  const blockIdFilter = input.blockId as string | undefined;
  const changeIdFilter = input.changeId as string | undefined;
  const authorIdFilter = input.authorId as string | undefined;
  const kindFilter = input.kind as 'answer' | 'note' | 'question' | undefined;
  const threadIdFilter = input.threadId as string | undefined;

  let blockFilterPath: Path | null = null;
  if (blockIdFilter !== undefined) {
    const targetEntry = findBlockById(
      editor,
      blockIdFilter,
      pinnedRoot,
      lensOption
    );
    if (!targetEntry) return emptyCommentsResult();
    blockFilterPath = targetEntry[1];
  }

  const threads = authoredThreads(editor, {
    ...(changeIdFilter !== undefined ? { changeId: changeIdFilter } : {}),
    ...(statusFilter === 'open'
      ? { resolved: false }
      : statusFilter === 'resolved'
        ? { resolved: true }
        : {}),
  });

  const visibleThreads: Array<
    Readonly<{
      attached: boolean;
      changeId?: string;
      changeStatus?: CommentChangeTargetStatus;
      elementId?: string;
      kind?: 'answer' | 'note' | 'question';
      question?: string;
      quote?: string;
      thread: (typeof threads)[number];
    }>
  > = [];

  for (const thread of threads) {
    if (threadIdFilter !== undefined && thread.id !== threadIdFilter) {
      continue;
    }

    if (!isThreadVisible(editor, thread, pinnedRoot, lensOption)) {
      continue;
    }

    const threadCreator = effectiveThreadAuthor(editor, thread);
    if (
      authorIdFilter !== undefined &&
      threadCreator !== authorIdFilter &&
      !thread.comments.some((c) => effectiveMessageAuthor(c) === authorIdFilter)
    ) {
      continue;
    }

    const storedMeta = readThreadMeta(editor, thread.id);
    const firstMeta = thread.comments[0]
      ? readCommentBodyMeta(thread.comments[0].body)
      : {};
    const resolvedKind = storedMeta?.kind ?? firstMeta.kind;
    const resolvedQuestion = storedMeta?.question ?? firstMeta.question;
    if (kindFilter !== undefined && resolvedKind !== kindFilter) {
      continue;
    }

    const liveRange = authoredThreadRange(editor, thread.id);
    if (
      liveRange &&
      normalizeRoot(selectionRoot(liveRange)) !== normalizedPinned
    ) {
      continue;
    }

    let changeStatus: CommentChangeTargetStatus | undefined;
    let attached = liveRange !== null;
    let elementId: string | undefined;

    if (thread.changeId) {
      const ch = authoredChange(editor, thread.changeId);
      if (ch) {
        changeStatus =
          ch.state === 'withdrawn'
            ? 'deleted'
            : (ch.state as CommentChangeTargetStatus);
        attached = ch.state === 'pending';
      } else {
        changeStatus = 'unavailable';
        attached = false;
      }
    }

    if (liveRange) {
      const firstBlock = blocksIn(editor, liveRange)[0];
      if (firstBlock) {
        elementId = resolveBlockId(editor, firstBlock.node);
      }
    }

    if (blockFilterPath !== null) {
      let touches =
        liveRange !== null &&
        isRangeTouchingPath(editor, liveRange, blockFilterPath, pinnedRoot);
      if (!touches && thread.changeId) {
        const ch = authoredChange(editor, thread.changeId);
        touches = Boolean(
          ch?.parts.some((p) =>
            isRangeTouchingPath(editor, p.base, blockFilterPath, pinnedRoot)
          )
        );
      }
      if (!touches) continue;
    }

    visibleThreads.push({
      attached,
      ...(thread.changeId ? { changeId: thread.changeId } : {}),
      ...(changeStatus !== undefined ? { changeStatus } : {}),
      ...(elementId !== undefined ? { elementId } : {}),
      ...(resolvedKind !== undefined ? { kind: resolvedKind } : {}),
      ...(resolvedQuestion !== undefined ? { question: resolvedQuestion } : {}),
      ...(thread.quote ? { quote: thread.quote } : {}),
      thread,
    });
  }

  const paged = visibleThreads.slice(startIndex, startIndex + limit);
  const comments: EditorCommentThreadItem[] = [];
  let totalChars = 0;
  let truncated = false;

  for (const item of paged) {
    const { thread } = item;
    const resolvedAt = thread.resolved
      ? new Date(thread.resolved.at).toISOString()
      : undefined;
    const sourceMessages =
      thread.comments.length > MAX_COMMENT_MESSAGES_PER_THREAD
        ? thread.comments.slice(-MAX_COMMENT_MESSAGES_PER_THREAD)
        : thread.comments;

    if (sourceMessages.length < thread.comments.length) {
      truncated = true;
    }

    const serializedMessages: EditorCommentEntry[] = [];
    let threadChars = (item.quote?.length ?? 0) + (item.question?.length ?? 0);
    let fits = true;

    for (const message of sourceMessages) {
      const rawBody = readCommentBodyText(message.body);
      const remaining = Math.max(0, maxChars - (totalChars + threadChars));

      if (
        remaining === 0 &&
        (comments.length > 0 || serializedMessages.length > 0)
      ) {
        truncated = true;
        if (comments.length > 0 && serializedMessages.length === 0) {
          fits = false;
        }
        break;
      }

      let body = rawBody;
      if (body.length > remaining) {
        body = body.slice(0, remaining);
        truncated = true;
      }

      threadChars += body.length;
      serializedMessages.push(
        Object.freeze({
          authorId: effectiveMessageAuthor(message),
          body,
          createdAt: new Date(message.createdAt).toISOString(),
          ...(message.editedAt !== null
            ? { editedAt: new Date(message.editedAt).toISOString() }
            : {}),
          id: message.id,
        })
      );
    }

    if (!fits) break;

    totalChars += threadChars;
    comments.push(
      Object.freeze({
        attached: item.attached,
        ...(item.changeId !== undefined ? { changeId: item.changeId } : {}),
        ...(item.changeStatus !== undefined
          ? { changeStatus: item.changeStatus }
          : {}),
        ...(item.elementId !== undefined ? { elementId: item.elementId } : {}),
        ...(item.kind !== undefined ? { kind: item.kind } : {}),
        messages: Object.freeze(serializedMessages),
        ...(item.question !== undefined ? { question: item.question } : {}),
        ...(item.quote !== undefined ? { quote: item.quote } : {}),
        resolved: thread.resolved !== null,
        ...(resolvedAt !== undefined ? { resolvedAt } : {}),
        threadId: thread.id,
      })
    );
  }

  const more = Math.max(
    0,
    visibleThreads.length - (startIndex + comments.length)
  );

  return Object.freeze({
    code: 'ok',
    comments: Object.freeze(comments),
    kind: 'comments',
    more,
    nextCursor: more > 0 ? String(startIndex + comments.length) : null,
    ok: true,
    postRevision: readCurrentRevision(),
    preRevision,
    truncated,
  });
};

export const runComment = (
  ctx: EditorAgentRuntimeContext,
  input: Readonly<Record<string, unknown>>,
  preRevision: string,
  effectiveAccess: EditorAgentAccess,
  signal?: AbortSignal
): EditorWriteReceipt => {
  const {
    authorId,
    editor,
    isRootHidden,
    lensOption,
    makeError,
    pinnedRoot,
    readCurrentRevision,
  } = ctx;

  if (signal?.aborted) {
    return makeError('aborted', 'Tool execution was aborted.', preRevision);
  }

  if (!hasPlugin(editor, 'authored')) {
    return makeError(
      'denied',
      'AuthoredPlugin is required to manage comments.',
      preRevision
    );
  }

  if (editor.readOnly) {
    return makeError('locked', 'Editor is read-only.', preRevision);
  }

  const action: EditorCommentAction =
    input.action !== undefined
      ? (input.action as EditorCommentAction)
      : input.threadId !== undefined
        ? 'reply'
        : 'create';

  if (action !== 'create') {
    const threadId = input.threadId as string;
    if (isRootHidden) {
      return makeError(
        'not_found',
        `Comment thread "${threadId}" was not found.`,
        preRevision
      );
    }

    const thread = authoredThread(editor, threadId);
    if (!thread || !isThreadVisible(editor, thread, pinnedRoot, lensOption)) {
      return makeError(
        'not_found',
        `Comment thread "${threadId}" was not found.`,
        preRevision
      );
    }

    const liveRange = authoredThreadRange(editor, thread.id);
    const firstBlock = liveRange ? blocksIn(editor, liveRange)[0] : null;
    const elementId = firstBlock
      ? resolveBlockId(editor, firstBlock.node)
      : undefined;
    const affectedBlockIds = Object.freeze(elementId ? [elementId] : []);
    const changeIdField = thread.changeId ? { changeId: thread.changeId } : {};

    if (action === 'reply') {
      if (thread.resolved !== null) {
        return makeError(
          'invalid',
          `Comment thread "${threadId}" is resolved and cannot accept replies.`,
          preRevision,
          'thread-resolved'
        );
      }
      const replyPayload: Json = {
        authorId,
        text: input.body as string,
      };
      const res = authoredReply(editor, thread.id, replyPayload);
      if (res.status !== 'committed') {
        return makeError(
          'denied',
          `Failed to reply to comment thread "${threadId}".`,
          preRevision
        );
      }
      return Object.freeze({
        affectedBlockIds,
        ...changeIdField,
        code: 'applied',
        commentId: res.value,
        kind: 'write',
        ok: true,
        postRevision: readCurrentRevision(),
        preRevision,
        threadId: thread.id,
      });
    }

    if (action === 'edit' || action === 'delete') {
      const messageId = input.messageId as string;
      const targetMessage = thread.comments.find((c) => c.id === messageId);
      if (!targetMessage) {
        return makeError(
          'not_found',
          `Comment message "${messageId}" was not found.`,
          preRevision,
          'message-not-found'
        );
      }
      if (effectiveMessageAuthor(targetMessage) !== authorId) {
        return makeError(
          'denied',
          `Only the message author can ${action} this comment message.`,
          preRevision
        );
      }
      const existingMeta = readCommentBodyMeta(targetMessage.body);
      const editedPayload: Json = {
        authorId,
        ...(existingMeta.kind !== undefined ? { kind: existingMeta.kind } : {}),
        ...(existingMeta.question !== undefined
          ? { question: existingMeta.question }
          : {}),
        text: input.body as string,
      };
      const res =
        action === 'edit'
          ? authoredEditComment(editor, thread.id, messageId, editedPayload)
          : authoredDeleteComment(editor, thread.id, messageId);
      if (res.status !== 'committed') {
        return makeError(
          'denied',
          `Failed to ${action} comment message "${messageId}".`,
          preRevision
        );
      }
      return Object.freeze({
        affectedBlockIds,
        ...changeIdField,
        code: 'applied',
        commentId: messageId,
        kind: 'write',
        ok: true,
        postRevision: readCurrentRevision(),
        preRevision,
        threadId: thread.id,
      });
    }

    if (
      effectiveAccess === 'suggest' &&
      effectiveThreadAuthor(editor, thread) !== authorId
    ) {
      return makeError(
        'denied',
        `Only the thread author can ${action} this comment thread under suggest access.`,
        preRevision
      );
    }

    const currentlyResolved = thread.resolved !== null;
    if (action === 'reopen' && !currentlyResolved) {
      return makeError(
        'invalid',
        `Comment thread "${thread.id}" is not resolved.`,
        preRevision,
        'not-resolved'
      );
    }
    if (action === 'resolve' && currentlyResolved) {
      return makeError(
        'invalid',
        `Comment thread "${thread.id}" is already resolved.`,
        preRevision,
        'already-resolved'
      );
    }

    const res = authoredResolve(editor, thread.id, action === 'resolve');
    if (res.status !== 'committed') {
      return makeError(
        'denied',
        `Failed to ${action} comment thread "${threadId}".`,
        preRevision
      );
    }
    return Object.freeze({
      affectedBlockIds,
      ...changeIdField,
      code: 'applied',
      kind: 'write',
      ok: true,
      postRevision: readCurrentRevision(),
      preRevision,
      resolved: action === 'resolve',
      threadId: thread.id,
    });
  }

  const bodyText = input.body as string;
  const question =
    typeof input.question === 'string' && input.question.trim().length > 0
      ? input.question.trim()
      : undefined;
  const explicitKind =
    input.kind === 'answer' ||
    input.kind === 'note' ||
    input.kind === 'question'
      ? input.kind
      : undefined;
  const resolvedKind = explicitKind ?? (question ? 'answer' : undefined);
  const bodyPayload: Json = {
    authorId,
    ...(resolvedKind !== undefined ? { kind: resolvedKind } : {}),
    ...(question !== undefined ? { question } : {}),
    text: bodyText,
  };
  const threadMeta: ThreadMeta = {
    authorId,
    ...(resolvedKind !== undefined ? { kind: resolvedKind } : {}),
    ...(question !== undefined ? { question } : {}),
  };

  if (typeof input.changeId === 'string') {
    const { changeId } = input;
    if (isRootHidden) {
      return makeError(
        'not_found',
        `Pending change "${changeId}" was not found.`,
        preRevision
      );
    }
    const group = resolveChangeGroup(editor, changeId);
    if (
      !group ||
      !group.changes.every((ch) =>
        isChangeVisible(ch, pinnedRoot, editor, lensOption)
      )
    ) {
      return makeError(
        'not_found',
        `Pending change "${changeId}" was not found.`,
        preRevision
      );
    }

    const affectedBlockIds: string[] = [];
    const seenBlockIds = new Set<string>();
    for (const ch of group.changes) {
      for (const part of ch.parts) {
        const touched = part.node
          ? [elementOf(editor, part.node)].filter(
              (b): b is NonNullable<typeof b> => b !== null
            )
          : blocksIn(editor, part.base);
        for (const blk of touched) {
          const bid = resolveBlockId(editor, blk.node);
          if (bid && !seenBlockIds.has(bid)) {
            seenBlockIds.add(bid);
            affectedBlockIds.push(bid);
          }
        }
      }
    }

    const res = authoredComment(editor, bodyPayload, {
      changeId: group.groupId,
    });
    if (res.status !== 'committed') {
      return makeError(
        'denied',
        `Failed to create comment on change "${changeId}".`,
        preRevision
      );
    }
    recordThreadMeta(editor, res.value, threadMeta);
    const created = authoredThread(editor, res.value);
    return Object.freeze({
      affectedBlockIds: Object.freeze(affectedBlockIds),
      changeId: group.groupId,
      code: 'applied',
      ...(created?.comments[0] ? { commentId: created.comments[0].id } : {}),
      kind: 'write',
      ok: true,
      postRevision: readCurrentRevision(),
      preRevision,
      threadId: res.value,
    });
  }

  const blockId = input.blockId as string;
  const quote = input.quote as string | undefined;
  const occurrence = input.occurrence as number | undefined;

  if (isRootHidden) {
    return makeError(
      'not_found',
      `Block "${blockId}" was not found.`,
      preRevision
    );
  }

  const entry = findBlockById(editor, blockId, pinnedRoot, lensOption);
  if (!entry) {
    return makeError(
      'not_found',
      `Block "${blockId}" was not found.`,
      preRevision
    );
  }

  const [node, path] = entry;
  if (isLensPathPrunedContainer(editor, path, pinnedRoot, lensOption)) {
    return makeError(
      'denied',
      `Block "${blockId}" contains hidden content and cannot be commented on.`,
      preRevision
    );
  }

  if (typeof node.id !== 'string' || node.id.length === 0) {
    return makeError(
      'invalid',
      `Block "${blockId}" does not have a persisted element id for commenting.`,
      preRevision
    );
  }

  const nodeId = node.id;
  const normalizedRoot = normalizeRoot(pinnedRoot);
  const blk = blockAtPath(editor, path, normalizedRoot);
  if (!blk) {
    return makeError(
      'not_found',
      `Block "${blockId}" was not found.`,
      preRevision
    );
  }

  const fullText = plainTextOfNode(node);
  if (
    quote !== undefined &&
    (isVoidElement(editor.state, node) || fullText.length === 0)
  ) {
    return makeError(
      'invalid',
      `Cannot quote text inside void or empty block "${blockId}".`,
      preRevision
    );
  }

  let targetRange = span(blk.start, blk.end, blk.root);
  if (quote !== undefined) {
    const found = findTextOccurrence(fullText, quote, occurrence);
    if (!found.ok) {
      return makeError('invalid', found.reason, preRevision);
    }
    const fromPos = resolveOffsetToDocPos(editor, blk.key, found.start);
    const toPos = resolveOffsetToDocPos(editor, blk.key, found.end);
    if (fromPos !== null && toPos !== null && toPos >= fromPos) {
      targetRange = span(fromPos, toPos, blk.root);
    }
  }

  const res = authoredComment(editor, bodyPayload, { range: targetRange });
  if (res.status !== 'committed') {
    return makeError(
      'denied',
      `Failed to create comment on block "${blockId}".`,
      preRevision
    );
  }
  recordThreadMeta(editor, res.value, threadMeta);
  const created = authoredThread(editor, res.value);
  return Object.freeze({
    affectedBlockIds: Object.freeze([nodeId]),
    code: 'applied',
    ...(created?.comments[0] ? { commentId: created.comments[0].id } : {}),
    kind: 'write',
    ok: true,
    postRevision: readCurrentRevision(),
    preRevision,
    threadId: res.value,
  });
};
