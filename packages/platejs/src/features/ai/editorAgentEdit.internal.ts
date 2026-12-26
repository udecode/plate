import {
  type AuthoredChange,
  authoredChange,
  authoredChanges,
  authoredWithdraw,
} from '../../authored';
import {
  AuthoredPolicyPort,
  hasPlugin,
  nodesBlocks,
  updateResult as runUpdateResult,
} from '../../core';
import { createCoreBranch } from './aiDraftRuntime.internal';
import {
  DEFAULT_LIST_LIMIT,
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

  // Single-execution budgeted path: apply once onto an isolated branch, evaluate
  // MutationBudget on the branch diff, and merge through commitEditorBranch.
  if (budget !== undefined && confinedEditor) {
    if (effectiveDelivery === 'suggest' && !ctx.getProposeView()) {
      return makeError(
        'denied',
        'AuthoredPlugin is required to suggest edits.',
        preRevision
      );
    }
    if (editor.state.readOnly) {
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
        { ephemeral: true }
      );
      const prepared = prepareEdits(
        branchCtx,
        input,
        branchCtx.readCurrentRevision(),
        'direct',
        {
          delivery: effectiveDelivery,
          editor,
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

  const prepared = prepareEdits(ctx, input, preRevision, effectiveDelivery);
  if (!prepared.ok) return prepared;
  return commitPreparedEdits(ctx, prepared, preRevision, effectiveDelivery);
};

export const runListSuggestions = (
  ctx: EditorAgentRuntimeContext,
  input: Readonly<Record<string, unknown>>,
  preRevision: string
): EditorSuggestionsListResult => {
  const { editor, isRootHidden, pinnedRoot, readCurrentRevision } = ctx;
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
  const allVisible: AuthoredChange[] = [];
  let pageCursor: string | undefined;

  for (;;) {
    const page = authoredChanges(editor, {
      ...(filterAuthorId !== undefined ? { authorId: filterAuthorId } : {}),
      ...(pageCursor !== undefined ? { cursor: pageCursor } : {}),
      limit: 200,
    });
    for (const change of page.items) {
      if (isChangeVisible(change, pinnedRoot, editor)) allVisible.push(change);
    }
    if (!page.cursor) break;
    pageCursor = page.cursor;
  }

  const slice = allVisible.slice(startIndex, startIndex + limit);
  const suggestions = slice.map((change) => {
    const reason =
      typeof change.data?.reason === 'string' ? change.data.reason : undefined;
    return Object.freeze({
      authorId: change.authorId,
      changeId: change.id,
      ...(reason !== undefined ? { reason } : {}),
      revision: String(change.revision),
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
    getProposeView,
    isRootHidden,
    makeError,
    pinnedRoot,
    readCurrentRevision,
  } = ctx;

  const proposeView = getProposeView();
  if (!proposeView) {
    return makeError(
      'denied',
      'AuthoredPlugin is required to withdraw suggestions.',
      preRevision
    );
  }
  if (editor.state.readOnly) {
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
  if (!change || !isChangeVisible(change, pinnedRoot, editor)) {
    return makeError(
      'not_found',
      `Suggestion "${changeId}" was not found.`,
      preRevision
    );
  }
  if (change.authorId !== authorId) {
    return makeError(
      'denied',
      `Cannot withdraw suggestion "${changeId}" owned by "${change.authorId}".`,
      preRevision
    );
  }
  if (
    expectedRevision !== preRevision &&
    expectedRevision !== String(change.revision)
  ) {
    return makeError(
      'stale',
      `Suggestion "${changeId}" changed since it was read.`,
      preRevision
    );
  }

  const affectedBlockIds: string[] = [];
  for (const range of change.ranges) {
    for (const [node, path] of nodesBlocks(editor, { at: range })) {
      if (isAIPathNonWritable(editor, path)) {
        return makeError(
          'locked',
          `Block containing suggestion "${changeId}" is locked.`,
          preRevision
        );
      }
      const touching = listAuthoredChangesAtPath(editor, path, ctx.pinnedRoot);
      if (touching.some((other) => other.authorId !== authorId)) {
        return makeError(
          'conflict',
          `Suggestion "${changeId}" overlaps another author's pending change.`,
          preRevision
        );
      }
      const id = resolveBlockId(editor, node);
      if (id && !affectedBlockIds.includes(id)) affectedBlockIds.push(id);
    }
  }

  const authoredPort = editor.getPort(AuthoredPolicyPort) as
    | { readonly withAuthor?: <R>(id: string, cb: () => R) => R }
    | undefined;
  const runWithdraw = () =>
    runUpdateResult(proposeView, () => authoredWithdraw(proposeView, [change]));
  const updateResult =
    typeof authoredPort?.withAuthor === 'function'
      ? authoredPort.withAuthor(ctx.authorId, runWithdraw)
      : runWithdraw();
  if (updateResult.status === 'unchanged') {
    return makeError(
      'unchanged',
      `Suggestion "${changeId}" produced no changes when withdrawn.`,
      preRevision
    );
  }
  if (updateResult.status === 'refused' || !updateResult.value) {
    return makeError(
      'denied',
      `Withdrawal of suggestion "${changeId}" was refused.`,
      preRevision
    );
  }
  const authoredResult = updateResult.value;
  if (authoredResult.status !== 'applied') {
    const mappedCode: EditorToolErrorCode =
      authoredResult.status === 'stale'
        ? 'stale'
        : authoredResult.status === 'blocked'
          ? 'conflict'
          : authoredResult.status === 'unchanged'
            ? 'unchanged'
            : 'denied';
    return makeError(
      mappedCode,
      `Could not withdraw suggestion "${changeId}" (${authoredResult.status}).`,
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
