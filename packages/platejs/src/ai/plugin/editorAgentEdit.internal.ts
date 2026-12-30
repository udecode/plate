import {
  authoredChange,
  authoredChanges,
  authoredWithdraw,
  projectAuthoredDocument,
} from '../../authored';
import { blocksIn, createBranch, elementOf, hasPlugin } from '../../core';
import { createCoreBranch } from './aiDraftRuntime.internal';
import { normalizeRoot, pathOfBlock } from './aiTree.internal';
import {
  DEFAULT_LIST_LIMIT,
  findBlockById,
  isChangeVisible,
  listAuthoredChangesAtPath,
  resolveBlockId,
  summarizeAuthoredChange,
} from './editorAgentBlocks.internal';
import { commitEditorBranch } from './editorAgentBranchCommit.internal';
import {
  createEditorAgentContext,
  type EditorAgentRuntimeContext,
} from './editorAgentContext.internal';
import type { EditDelivery } from './editorAgentDispatcher.internal';
import { commitPreparedEdits } from './editorAgentEditApply.internal';
import { prepareEdits } from './editorAgentEditPrepare.internal';
import type {
  EditorSuggestionsListResult,
  EditorToolErrorCode,
  EditorWriteReceipt,
} from './editorAgentTypes.internal';
import { parseCursorIndex } from './editorToolSchema.internal';
import { isAIPathNonWritable } from './lockedContext.internal';

export { commitEditorBranch };

export const runEdit = (
  ctx: EditorAgentRuntimeContext,
  input: Readonly<Record<string, unknown>>,
  preRevision: string,
  effectiveDelivery: EditDelivery
): EditorWriteReceipt => {
  const {
    allowRemoteMediaUrl,
    authorId,
    blockAdapters,
    budget,
    confinedEditor,
    editor,
    makeError,
  } = ctx;

  if (budget !== undefined && confinedEditor) {
    if (effectiveDelivery === 'suggest' && !hasPlugin(editor, 'authored')) {
      return makeError(
        'denied',
        'AuthoredPlugin is required to suggest edits.',
        preRevision
      );
    }
    if (editor.readOnly) {
      return makeError('locked', 'Editor is read-only.', preRevision);
    }

    const branch = createCoreBranch(confinedEditor);
    try {
      const branchCtx = createEditorAgentContext(
        branch,
        {
          access: 'edit',
          ...(allowRemoteMediaUrl ? { allowRemoteMediaUrl } : {}),
          authorId,
          ...(blockAdapters !== undefined ? { blocks: blockAdapters } : {}),
          lens: 'allow-all',
        },
        { ephemeral: true, pinnedRoot: ctx.pinnedRoot }
      );
      const prepared = prepareEdits(
        branchCtx,
        input,
        branchCtx.readCurrentRevision(),
        'direct',
        {
          delivery: effectiveDelivery,
          editor,
          lensOption: ctx.lensOption,
          pinnedRoot: ctx.pinnedRoot,
        }
      );
      if (!prepared.ok) {
        return makeError(
          prepared.code,
          prepared.reason,
          preRevision,
          prepared.policyCode
        );
      }

      const staged = commitPreparedEdits(
        branchCtx,
        prepared,
        branchCtx.readCurrentRevision(),
        'direct'
      );
      if (!staged.ok) {
        return makeError(
          staged.code,
          staged.reason,
          preRevision,
          staged.policyCode
        );
      }

      const reason =
        typeof input.reason === 'string' && input.reason.trim().length > 0
          ? input.reason
          : undefined;
      return commitEditorBranch(ctx, branch, {
        delivery: effectiveDelivery,
        ...(reason ? { reason } : {}),
      });
    } finally {
      branch.destroy();
    }
  }

  const requestedBlockIds = (() => {
    const ids: string[] = [];
    if (typeof input.blockId === 'string' && input.blockId.length > 0) {
      ids.push(input.blockId);
    }
    if (Array.isArray(input.edits)) {
      for (const item of input.edits) {
        if (
          item &&
          typeof item === 'object' &&
          typeof (item as { blockId?: unknown }).blockId === 'string' &&
          (item as { blockId: string }).blockId.length > 0
        ) {
          ids.push((item as { blockId: string }).blockId);
        }
      }
    }
    return ids;
  })();

  if (
    hasPlugin(editor, 'authored') &&
    requestedBlockIds.length > 0 &&
    authoredChanges(editor, { state: 'pending' }).length > 0 &&
    requestedBlockIds.some(
      (id) => findBlockById(editor, id, ctx.pinnedRoot, ctx.lensOption) === null
    )
  ) {
    const projectedBranch = createBranch(editor, {
      history: false,
      initialValue: projectAuthoredDocument(editor, 'accepted'),
      without: ['sync'],
    });
    try {
      const projectedCtx = createEditorAgentContext(
        projectedBranch,
        {
          access: effectiveDelivery === 'direct' ? 'edit' : 'suggest',
          ...(allowRemoteMediaUrl ? { allowRemoteMediaUrl } : {}),
          authorId,
          ...(blockAdapters !== undefined ? { blocks: blockAdapters } : {}),
          ...(ctx.lensOption !== undefined ? { lens: ctx.lensOption } : {}),
        },
        { ephemeral: true, pinnedRoot: ctx.pinnedRoot }
      );
      const prepared = prepareEdits(
        projectedCtx,
        input,
        preRevision,
        effectiveDelivery,
        {
          delivery: effectiveDelivery,
          editor,
          lensOption: ctx.lensOption,
          pinnedRoot: ctx.pinnedRoot,
        }
      );
      if (!prepared.ok) return prepared;
      if (effectiveDelivery === 'direct') {
        const staged = commitPreparedEdits(
          projectedCtx,
          prepared,
          projectedCtx.readCurrentRevision(),
          'direct'
        );
        if (!staged.ok) return staged;
        return commitEditorBranch(ctx, projectedBranch, {
          delivery: 'direct',
        });
      }
      return commitPreparedEdits(
        ctx,
        prepared,
        preRevision,
        effectiveDelivery,
        { kind: 'proposed' }
      );
    } finally {
      projectedBranch.destroy();
    }
  }

  const prepared = prepareEdits(ctx, input, preRevision, effectiveDelivery);
  if (!prepared.ok) return prepared;
  return commitPreparedEdits(ctx, prepared, preRevision, effectiveDelivery);
};

export const runListSuggestions = (
  ctx: EditorAgentRuntimeContext,
  input: Readonly<Record<string, unknown>>,
  preRevision: string
): EditorSuggestionsListResult => {
  const { editor, isRootHidden, lensOption, pinnedRoot, readCurrentRevision } =
    ctx;
  if (isRootHidden || !hasPlugin(editor, 'authored')) {
    return Object.freeze({
      code: 'ok',
      kind: 'suggestions',
      more: 0,
      nextCursor: null,
      ok: true,
      postRevision: readCurrentRevision(),
      preRevision,
      suggestions: Object.freeze([]),
    });
  }

  const filterAuthorId = input.authorId as string | undefined;
  const startIndex = parseCursorIndex(input.cursor) ?? 0;
  const limit = (input.limit as number | undefined) ?? DEFAULT_LIST_LIMIT;
  const rawChanges = authoredChanges(editor, { state: 'pending' });
  const allVisible = rawChanges.filter((change) => {
    const owner =
      typeof change.data.authorId === 'string'
        ? change.data.authorId
        : change.author;
    if (
      filterAuthorId !== undefined &&
      owner !== filterAuthorId &&
      change.author !== filterAuthorId
    ) {
      return false;
    }
    return isChangeVisible(change, pinnedRoot, editor, lensOption);
  });

  const slice = allVisible.slice(startIndex, startIndex + limit);
  const suggestions = slice.map((change) => {
    const reason =
      typeof change.data.reason === 'string' ? change.data.reason : undefined;
    const owner =
      typeof change.data.authorId === 'string'
        ? change.data.authorId
        : change.author;
    return Object.freeze({
      authorId: owner,
      changeId: change.id,
      ...(reason !== undefined ? { reason } : {}),
      revision: String(change.edits.length),
      summary: summarizeAuthoredChange(editor, change),
    });
  });
  const more = Math.max(0, allVisible.length - (startIndex + slice.length));

  return Object.freeze({
    code: 'ok',
    kind: 'suggestions',
    more,
    nextCursor: more > 0 ? String(startIndex + slice.length) : null,
    ok: true,
    postRevision: readCurrentRevision(),
    preRevision,
    suggestions: Object.freeze(suggestions),
  });
};

export const runWithdrawSuggestion = (
  ctx: EditorAgentRuntimeContext,
  input: Readonly<Record<string, unknown>>,
  preRevision: string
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

  if (!hasPlugin(editor, 'authored')) {
    return makeError(
      'denied',
      'AuthoredPlugin is required to withdraw suggestions.',
      preRevision
    );
  }
  if (editor.readOnly) {
    return makeError('locked', 'Editor is read-only.', preRevision);
  }

  const changeId = input.changeId as string;
  const expectedRevision = input.expectedRevision as string;
  if (isRootHidden) {
    return makeError(
      'not_found',
      `Suggestion "${changeId}" was not found.`,
      preRevision
    );
  }

  const change = authoredChange(editor, changeId);
  if (
    !change ||
    change.state !== 'pending' ||
    !isChangeVisible(change, pinnedRoot, editor, lensOption)
  ) {
    return makeError(
      'not_found',
      `Suggestion "${changeId}" was not found.`,
      preRevision
    );
  }
  const changeOwner =
    typeof change.data.authorId === 'string'
      ? change.data.authorId
      : change.author;
  if (changeOwner !== authorId && change.author !== authorId) {
    return makeError(
      'denied',
      `Cannot withdraw suggestion "${changeId}" owned by "${changeOwner}".`,
      preRevision
    );
  }
  if (
    expectedRevision !== preRevision &&
    expectedRevision !== String(change.edits.length)
  ) {
    return makeError(
      'stale',
      `Suggestion "${changeId}" changed since it was read.`,
      preRevision
    );
  }

  const normalizedRoot = normalizeRoot(pinnedRoot);
  const affectedBlockIds: string[] = [];
  for (const part of change.parts) {
    const touched = part.node
      ? [elementOf(editor, part.node)].filter(
          (b): b is NonNullable<typeof b> => b !== null
        )
      : blocksIn(editor, part.base);
    for (const blk of touched) {
      const path = pathOfBlock(editor, blk);
      if (isAIPathNonWritable(editor, path, normalizedRoot)) {
        return makeError(
          'locked',
          `Block containing suggestion "${changeId}" is locked.`,
          preRevision
        );
      }
      const touching = listAuthoredChangesAtPath(editor, path, pinnedRoot);
      const foreign = touching.find((other) => {
        const otherOwner =
          typeof other.data.authorId === 'string'
            ? other.data.authorId
            : other.author;
        return otherOwner !== authorId && other.author !== authorId;
      });
      if (foreign) {
        return makeError(
          'conflict',
          `Suggestion "${changeId}" overlaps another author's pending change.`,
          preRevision
        );
      }
      const id = resolveBlockId(editor, blk.node, path, normalizedRoot);
      if (id && !affectedBlockIds.includes(id)) affectedBlockIds.push(id);
    }
  }

  const withdrawRes = authoredWithdraw(editor, change.id);
  if (!withdrawRes.ok) {
    const mappedCode: EditorToolErrorCode =
      withdrawRes.reason === 'blocked' ? 'conflict' : 'denied';
    return makeError(
      mappedCode,
      `Could not withdraw suggestion "${changeId}" (${withdrawRes.reason ?? 'refused'}).`,
      preRevision
    );
  }

  return Object.freeze({
    affectedBlockIds: Object.freeze(affectedBlockIds),
    changeId,
    code: 'applied',
    kind: 'write',
    ok: true,
    postRevision: readCurrentRevision(),
    preRevision,
  });
};
