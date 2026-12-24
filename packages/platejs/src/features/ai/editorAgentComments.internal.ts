import {
  CommentsPort,
  type ElementNode,
  type Path,
  nodeText,
  nodesBlocks,
} from '../../core';
import {
  getParagraphType,
  isLensPathPrunedContainer,
} from './aiDraftRuntime.internal';
import {
  COMMENTS_PLUGIN_HANDLE,
  DEFAULT_LIST_LIMIT,
  DEFAULT_MAX_CHARS,
  doesCommentTouchPath,
  findBlockById,
  inspectCommentThreadVisibility,
  isChangeVisible,
  MAX_COMMENT_MESSAGES_PER_THREAD,
  resolveBlockId,
  resolveChangeGroup,
  serializeCommentMessageBody,
} from './editorAgentBlocks.internal';
import type { EditorAgentRuntimeContext } from './editorAgentContext.internal';
import type {
  CommentAttachment,
  CommentChangeTargetStatus,
  CommentMutationResult,
  CommentThread,
  EditorAgentAccess,
  EditorCommentAction,
  EditorCommentEntry,
  EditorCommentsListResult,
  EditorCommentThreadItem,
  EditorToolErrorCode,
  EditorToolErrorResult,
  EditorWriteReceipt,
} from './editorAgentTypes.internal';
import { parseCursorIndex } from './editorToolSchema.internal';

type Value = readonly ElementNode[];

let agentCommentThreadSeq = 0;

const createAgentCommentThreadId = (): string => {
  agentCommentThreadSeq += 1;
  return `ai-comment-${Date.now()}-${agentCommentThreadSeq}-${Math.random().toString(36).slice(2, 7)}`;
};

export const runListComments = (
  ctx: EditorAgentRuntimeContext,
  input: Readonly<Record<string, unknown>>,
  preRevision: string
): EditorCommentsListResult => {
  const { editor, hasLens, isRootHidden, pinnedRoot, readCurrentRevision } =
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

  const commentsPlugin = editor.plugin(COMMENTS_PLUGIN_HANDLE);
  const commentsPort = editor.getPort(CommentsPort);

  if (isRootHidden || !commentsPlugin.installed || !commentsPort) {
    return emptyCommentsResult();
  }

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
    const targetEntry = findBlockById(editor, blockIdFilter);

    if (!targetEntry) return emptyCommentsResult();

    blockFilterPath = targetEntry[1];
  }

  const threads = commentsPort.getThreads(editor) as readonly CommentThread[];
  const visibleThreads: Array<
    Readonly<{
      attached: boolean;
      changeId?: string;
      changeStatus?: CommentChangeTargetStatus;
      elementId?: string;
      quote?: string;
      thread: CommentThread;
    }>
  > = [];

  for (const thread of threads) {
    if (threadIdFilter !== undefined && thread.id !== threadIdFilter) {
      continue;
    }

    const resolved = thread.resolution !== null;

    if (statusFilter === 'open' && resolved) continue;
    if (statusFilter === 'resolved' && !resolved) continue;

    if (
      authorIdFilter !== undefined &&
      thread.userId !== authorIdFilter &&
      !thread.messages.some((message) => message.userId === authorIdFilter)
    ) {
      continue;
    }

    const rawKind = thread.data?.kind;
    const threadKind =
      rawKind === 'answer' || rawKind === 'note' || rawKind === 'question'
        ? rawKind
        : undefined;

    if (kindFilter !== undefined && threadKind !== kindFilter) {
      continue;
    }

    const attachment = commentsPort.attachment(editor, thread.id) as
      | CommentAttachment
      | null
      | undefined;
    const visibility = inspectCommentThreadVisibility(
      editor,
      thread,
      attachment,
      hasLens,
      pinnedRoot
    );

    if (!visibility.visible) continue;

    if (
      blockFilterPath !== null &&
      !doesCommentTouchPath(attachment, blockFilterPath, pinnedRoot)
    ) {
      continue;
    }

    if (changeIdFilter !== undefined) {
      const matchesChange =
        visibility.changeId === changeIdFilter ||
        (thread.target.type === 'change' &&
          (thread.target.id === changeIdFilter ||
            thread.target.members?.some((m) => m.id === changeIdFilter)));

      if (!matchesChange) continue;
    }

    const attached =
      attachment?.type === 'range'
        ? attachment.status === 'attached'
        : attachment?.type === 'change'
          ? attachment.status === 'pending'
          : false;

    visibleThreads.push({
      attached,
      ...(visibility.changeId !== undefined
        ? { changeId: visibility.changeId }
        : {}),
      ...(attachment?.type === 'change'
        ? { changeStatus: attachment.status }
        : {}),
      ...(visibility.elementId !== undefined
        ? { elementId: visibility.elementId }
        : {}),
      ...(visibility.quote !== undefined ? { quote: visibility.quote } : {}),
      thread,
    });
  }

  const paged = visibleThreads.slice(startIndex, startIndex + limit);
  const comments: EditorCommentThreadItem[] = [];
  let totalChars = 0;
  let truncated = false;

  for (const item of paged) {
    const { thread } = item;
    const rawQuestion = thread.data?.question;
    const question =
      typeof rawQuestion === 'string' && rawQuestion.trim().length > 0
        ? rawQuestion.trim()
        : undefined;
    const rawKind = thread.data?.kind;
    const kind =
      rawKind === 'answer' || rawKind === 'note' || rawKind === 'question'
        ? rawKind
        : undefined;
    const resolvedAt =
      typeof thread.resolution?.resolvedAt === 'string'
        ? thread.resolution.resolvedAt
        : undefined;
    const sourceMessages =
      thread.messages.length > MAX_COMMENT_MESSAGES_PER_THREAD
        ? thread.messages.slice(-MAX_COMMENT_MESSAGES_PER_THREAD)
        : thread.messages;

    if (sourceMessages.length < thread.messages.length) {
      truncated = true;
    }

    const serializedMessages: EditorCommentEntry[] = [];
    let threadChars = (item.quote?.length ?? 0) + (question?.length ?? 0);
    let fits = true;

    for (const message of sourceMessages) {
      const rawBody = serializeCommentMessageBody(message.body);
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
          authorId: message.userId,
          body,
          createdAt: message.createdAt,
          ...(message.editedAt !== undefined
            ? { editedAt: message.editedAt }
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
        ...(kind !== undefined ? { kind } : {}),
        messages: Object.freeze(serializedMessages),
        ...(question !== undefined ? { question } : {}),
        ...(item.quote !== undefined ? { quote: item.quote } : {}),
        resolved: thread.resolution !== null,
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

export const runComment = async (
  ctx: EditorAgentRuntimeContext,
  input: Readonly<Record<string, unknown>>,
  preRevision: string,
  effectiveAccess: EditorAgentAccess,
  signal?: AbortSignal
): Promise<EditorWriteReceipt> => {
  const {
    authorId,
    editor,
    getAuthorView,
    hasLens,
    isRootHidden,
    makeError,
    pinnedRoot,
    readCurrentRevision,
  } = ctx;

  const commentsPlugin = editor.plugin(COMMENTS_PLUGIN_HANDLE);
  const commentsPort = editor.getPort(CommentsPort);

  if (!commentsPlugin.installed || !commentsPort) {
    return makeError(
      'denied',
      'BaseCommentsPlugin is required to manage comments.',
      preRevision
    );
  }

  if (editor.state.readOnly) {
    return makeError('locked', 'Editor is read-only.', preRevision);
  }

  const action: EditorCommentAction =
    input.action !== undefined
      ? (input.action as EditorCommentAction)
      : input.threadId !== undefined
        ? 'reply'
        : 'create';
  const formatCommentFailureDetail = (
    result: Readonly<{ reason?: unknown; status: string }>
  ) =>
    result.status === 'invalid' &&
    typeof result.reason === 'string' &&
    result.reason.length > 0
      ? `${result.status}: ${result.reason}`
      : result.status;
  const makeCommentMutationError = <T>(
    result: CommentMutationResult<T>,
    reasonPrefix: string
  ): EditorToolErrorResult => {
    const code: EditorToolErrorCode =
      result.status === 'aborted'
        ? 'aborted'
        : result.status === 'stale'
          ? 'stale'
          : result.status === 'rejected'
            ? 'denied'
            : 'invalid';
    const policyCode =
      result.status === 'invalid'
        ? result.reason
        : result.status === 'rejected'
          ? result.code
          : undefined;

    return makeError(
      code,
      `${reasonPrefix} (${formatCommentFailureDetail(result)}).`,
      preRevision,
      policyCode
    );
  };
  const paragraphType = getParagraphType(editor);
  const makeBodyValue = (text: string): Value => [
    { children: [{ text }], type: paragraphType },
  ];
  const authorView = getAuthorView();
  const signalOption = signal ? { signal } : {};
  const execCommentMutation = async <T>(
    run: () => Promise<CommentMutationResult<T>>,
    reasonPrefix: string,
    buildReceipt: (
      value: T
    ) => Omit<
      EditorWriteReceipt & { ok: true },
      'code' | 'kind' | 'ok' | 'postRevision' | 'preRevision'
    >
  ): Promise<EditorWriteReceipt> => {
    let result: CommentMutationResult<T>;

    try {
      result = await run();
    } catch {
      return makeError('denied', 'Comment mutation failed.', preRevision);
    }

    if (result.status !== 'applied') {
      return makeCommentMutationError(result, reasonPrefix);
    }

    return Object.freeze({
      ...buildReceipt(result.value),
      code: 'applied',
      kind: 'write',
      ok: true,
      postRevision: readCurrentRevision(),
      preRevision,
    });
  };

  if (action !== 'create') {
    const threadId = input.threadId as string;

    if (isRootHidden) {
      return makeError(
        'not_found',
        `Comment thread "${threadId}" was not found.`,
        preRevision
      );
    }

    const thread = commentsPort.getThread(editor, threadId) as
      | CommentThread
      | undefined;
    const attachment = thread
      ? (commentsPort.attachment(editor, thread.id) as
          | CommentAttachment
          | null
          | undefined)
      : undefined;
    const visibility = thread
      ? inspectCommentThreadVisibility(
          editor,
          thread,
          attachment,
          hasLens,
          pinnedRoot
        )
      : ({ visible: false } as const);

    if (!thread || !visibility.visible) {
      return makeError(
        'not_found',
        `Comment thread "${threadId}" was not found.`,
        preRevision
      );
    }

    const affectedBlockIds = Object.freeze(
      visibility.elementId ? [visibility.elementId] : []
    );
    const changeIdField =
      visibility.changeId !== undefined
        ? { changeId: visibility.changeId }
        : {};

    if (action === 'reply') {
      if (thread.resolution !== null) {
        return makeError(
          'invalid',
          `Comment thread "${threadId}" is resolved and cannot accept replies.`,
          preRevision,
          'thread-resolved'
        );
      }

      const beforeMessageIds = new Set(thread.messages.map((item) => item.id));

      return execCommentMutation(
        () =>
          commentsPort.reply(
            authorView,
            thread.id,
            makeBodyValue(input.body as string),
            signalOption
          ) as Promise<CommentMutationResult<void>>,
        `Failed to reply to comment thread "${threadId}"`,
        () => {
          const updatedThread = commentsPort.getThread(editor, thread.id) as
            | CommentThread
            | undefined;
          const appendedMessage =
            updatedThread?.messages.find(
              (item) => !beforeMessageIds.has(item.id)
            ) ?? updatedThread?.messages.at(-1);

          return {
            affectedBlockIds,
            ...changeIdField,
            ...(appendedMessage ? { commentId: appendedMessage.id } : {}),
            threadId: thread.id,
          };
        }
      );
    }

    if (action === 'edit' || action === 'delete') {
      const messageId = input.messageId as string;
      const targetMessage = thread.messages.find(
        (item) => item.id === messageId
      );

      if (!targetMessage) {
        return makeError(
          'not_found',
          `Comment message "${messageId}" was not found.`,
          preRevision,
          'message-not-found'
        );
      }

      if (targetMessage.userId !== authorId) {
        return makeError(
          'denied',
          `Only the message author can ${action} this comment message.`,
          preRevision
        );
      }

      return execCommentMutation(
        () =>
          (action === 'edit'
            ? commentsPort.edit(
                authorView,
                thread.id,
                messageId,
                makeBodyValue(input.body as string),
                signalOption
              )
            : commentsPort.removeMessage(
                authorView,
                thread.id,
                messageId,
                signalOption
              )) as Promise<CommentMutationResult<void>>,
        `Failed to ${action} comment message "${messageId}"`,
        () => ({
          affectedBlockIds,
          ...changeIdField,
          commentId: messageId,
          threadId: thread.id,
        })
      );
    }

    if (effectiveAccess === 'suggest' && thread.userId !== authorId) {
      return makeError(
        'denied',
        `Only the thread author can ${action} this comment thread under suggest access.`,
        preRevision
      );
    }

    const currentlyResolved = Boolean(thread.resolution ?? thread.resolved);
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

    return execCommentMutation(
      () =>
        (action === 'resolve'
          ? commentsPort.resolve(authorView, thread.id, {
              ...signalOption,
              history: 'skip',
            })
          : commentsPort.reopen(authorView, thread.id, {
              ...signalOption,
              history: 'skip',
            })) as Promise<CommentMutationResult<void>>,
      `Failed to ${action} comment thread "${threadId}"`,
      () => ({
        affectedBlockIds,
        ...changeIdField,
        resolved: action === 'resolve',
        threadId: thread.id,
      })
    );
  }

  const body = input.body as string;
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
  const threadData =
    resolvedKind !== undefined || question !== undefined
      ? {
          ...(resolvedKind !== undefined ? { kind: resolvedKind } : {}),
          ...(question !== undefined ? { question } : {}),
        }
      : undefined;
  const bodyValue = makeBodyValue(body);

  if (typeof input.changeId === 'string') {
    const { changeId } = input;

    if (isRootHidden || !editor.kit.pluginsByKey.has('authored')) {
      return makeError(
        'not_found',
        `Pending change "${changeId}" was not found.`,
        preRevision
      );
    }

    const group = resolveChangeGroup(editor, changeId);

    if (
      !group ||
      !group.changes.every((change) =>
        isChangeVisible(change, pinnedRoot, editor)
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

    for (const change of group.changes) {
      for (const range of change.ranges) {
        for (const [node] of nodesBlocks(editor, { at: range })) {
          const blockId = resolveBlockId(editor, node);

          if (blockId && !seenBlockIds.has(blockId)) {
            seenBlockIds.add(blockId);
            affectedBlockIds.push(blockId);
          }
        }
      }
    }

    return execCommentMutation(
      () =>
        commentsPort.createThread(authorView, {
          body: bodyValue,
          ...(threadData ? { data: threadData } : {}),
          history: 'skip',
          id: createAgentCommentThreadId(),
          ...signalOption,
          target: {
            id: group.groupId,
            ...(group.members.length > 0 ? { members: group.members } : {}),
            type: 'change',
          },
        }) as Promise<CommentMutationResult<string>>,
      `Failed to create comment on change "${changeId}"`,
      (createdThreadId) => {
        const createdMessage = (
          commentsPort.getThread(editor, createdThreadId) as
            | CommentThread
            | undefined
        )?.messages[0];

        return {
          affectedBlockIds: Object.freeze(affectedBlockIds),
          changeId: group.groupId,
          ...(createdMessage ? { commentId: createdMessage.id } : {}),
          threadId: createdThreadId,
        };
      }
    );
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

  const entry = findBlockById(editor, blockId);

  if (!entry) {
    return makeError(
      'not_found',
      `Block "${blockId}" was not found.`,
      preRevision
    );
  }

  const [node, path] = entry;

  if (isLensPathPrunedContainer(editor, path, pinnedRoot)) {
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

  if (
    quote !== undefined &&
    (editor.state.schema.isVoid(node) || nodeText(node).length === 0)
  ) {
    return makeError(
      'invalid',
      `Cannot quote text inside void or empty block "${blockId}".`,
      preRevision
    );
  }

  const hasAuthored = editor.kit.pluginsByKey.has('authored');

  return execCommentMutation(
    () =>
      commentsPort.createThread(authorView, {
        body: bodyValue,
        ...(threadData ? { data: threadData } : {}),
        history: 'skip',
        id: createAgentCommentThreadId(),
        ...signalOption,
        target: {
          id: nodeId,
          ...(occurrence !== undefined ? { occurrence } : {}),
          ...(hasAuthored ? { projection: 'proposed' as const } : {}),
          ...(quote !== undefined ? { quote } : {}),
          ...(pinnedRoot !== undefined && pinnedRoot !== 'main'
            ? { root: pinnedRoot }
            : {}),
          type: 'element',
        },
      }) as Promise<CommentMutationResult<string>>,
    `Failed to create comment on block "${blockId}"`,
    (createdThreadId) => {
      const createdMessage = (
        commentsPort.getThread(editor, createdThreadId) as
          | CommentThread
          | undefined
      )?.messages[0];

      return {
        affectedBlockIds: Object.freeze([nodeId]),
        ...(createdMessage ? { commentId: createdMessage.id } : {}),
        threadId: createdThreadId,
      };
    }
  );
};
