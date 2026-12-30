import type { Editor } from '../../core';
import { canonicalJson } from '../../internal/engine-kit';
import { EditorLensError } from '../../lens';
import type { EditorBranch } from './aiDraftRuntime.internal';
import {
  findBlockById,
  getEditorInstanceId,
} from './editorAgentBlocks.internal';
import { runComment, runListComments } from './editorAgentComments.internal';
import {
  createEditorAgentContext,
  type EditorAgentRuntimeConfig,
  type EditorAgentRuntimeContext,
} from './editorAgentContext.internal';
import {
  bindConfinedSuggestAgent,
  createAgentDispatcher,
  type EditDelivery,
  hashString,
  resolveEditDelivery,
  type ShortToolName,
} from './editorAgentDispatcher.internal';
import {
  commitEditorBranch,
  runEdit,
  runListSuggestions,
  runWithdrawSuggestion,
} from './editorAgentEdit.internal';
import {
  runReadInk,
  runReadInkSync,
  runSetInkDigitized,
  validateInkMarkTargets,
} from './editorAgentInk.internal';
import { resolveToolResultPresenceTarget } from './editorAgentPresence.internal';
import { runFind, runRead } from './editorAgentRead.internal';
import type {
  EditorAgentAccess,
  EditorAgentOptions,
  EditorCommitBranchOptions,
  EditorToolErrorResult,
  EditorToolResult,
  EditorWriteReceipt,
  LocalEditorAgent,
} from './editorAgentTypes.internal';
import { validateToolInput } from './editorToolSchema.internal';

type SyncShortToolName = Exclude<ShortToolName, 'comment'>;

export type EditorAgentRuntime = Readonly<{
  agent: LocalEditorAgent;
  checkReplayWrite: (
    shortName: ShortToolName,
    input: Readonly<Record<string, unknown>>
  ) => EditorToolErrorResult | null;
  executeSync: (
    shortName: SyncShortToolName,
    input: Readonly<Record<string, unknown>>,
    forcedAccess?: EditorAgentAccess
  ) => EditorToolResult;
}>;

const mapToolExecutionError = (
  ctx: EditorAgentRuntimeContext,
  error: unknown,
  dispatchRevision: string
): EditorToolResult => {
  if (error instanceof EditorLensError) {
    return ctx.makeError('denied', error.message, dispatchRevision);
  }

  throw error;
};

/**
 * Single synchronous tool execution core shared by `dispatcher.execute` (all
 * non-async tools), `agent.executeSync`, and `runtime.executeSync`
 * (`SyncServerAgent`).
 */
const executeToolSyncCore = (
  ctx: EditorAgentRuntimeContext,
  shortName: SyncShortToolName,
  input: Readonly<Record<string, unknown>>,
  dispatchRevision: string,
  effectiveAccess: EditorAgentAccess,
  precomputedDelivery?: EditDelivery
): EditorToolResult => {
  try {
    switch (shortName) {
      case 'read': {
        return runRead(ctx, input, dispatchRevision);
      }
      case 'find': {
        return runFind(ctx, input, dispatchRevision);
      }
      case 'edit': {
        let delivery = precomputedDelivery;

        if (delivery === undefined) {
          const resolved = resolveEditDelivery(effectiveAccess, input.delivery);

          if (!resolved.ok) {
            return ctx.makeError('denied', resolved.reason, dispatchRevision);
          }

          ({ delivery } = resolved);
        }

        return runEdit(ctx, input, dispatchRevision, delivery);
      }
      case 'list_suggestions': {
        return runListSuggestions(ctx, input, dispatchRevision);
      }
      case 'withdraw_suggestion': {
        return runWithdrawSuggestion(ctx, input, dispatchRevision);
      }
      case 'list_comments': {
        return runListComments(ctx, input, dispatchRevision);
      }
      case 'read_ink': {
        return runReadInkSync(ctx, input, dispatchRevision);
      }
      case 'set_ink_digitized': {
        return runSetInkDigitized(ctx, input, dispatchRevision);
      }
      default: {
        return ctx.makeError(
          'invalid',
          `Unsupported tool "${String(shortName)}".`,
          dispatchRevision
        );
      }
    }
  } catch (error) {
    return mapToolExecutionError(ctx, error, dispatchRevision);
  }
};

export const createEditorAgentRuntime = (
  rawEditor: Editor,
  options: EditorAgentOptions,
  runtimeConfig?: EditorAgentRuntimeConfig
): EditorAgentRuntime => {
  const ctx = createEditorAgentContext(rawEditor, options, runtimeConfig);

  const checkReplayWrite = (
    shortName: ShortToolName,
    input: Readonly<Record<string, unknown>>
  ): EditorToolErrorResult | null => {
    if (ctx.editor.readOnly) {
      return ctx.makeError(
        'locked',
        'Editor is read-only.',
        ctx.readCurrentRevision()
      );
    }
    if (shortName === 'set_ink_digitized') {
      const replayMarkIds = Array.isArray(input.markIds)
        ? [...new Set(input.markIds as string[])]
        : [];
      const replayCheck = validateInkMarkTargets(
        ctx,
        replayMarkIds,
        ctx.readCurrentRevision()
      );

      if (!replayCheck.ok) {
        return replayCheck;
      }
    }

    return null;
  };

  const dispatcher = createAgentDispatcher({
    access: ctx.access,
    ...(ctx.allow ? { allow: ctx.allow } : {}),
    authorId: ctx.authorId,
    buildIdempotencyKey: ({
      effectiveAccess,
      effectiveDelivery,
      idempotencyKey,
      input,
      name,
      shortName,
    }) => {
      const editorScope =
        ctx.editorId ?? `editor#${getEditorInstanceId(ctx.editor)}`;
      const rootScope = ctx.pinnedRoot ?? 'main';
      const modeScope =
        shortName === 'edit'
          ? `${effectiveAccess}:${effectiveDelivery}`
          : effectiveAccess;

      return {
        cacheKey: `${editorScope}:${rootScope}:${ctx.authorId}:${name}:${modeScope}:${idempotencyKey}`,
        payloadHash: hashString(
          canonicalJson({
            editorScope,
            effectiveAccess,
            ...(shortName === 'edit' ? { effectiveDelivery } : {}),
            input,
            name,
            rootScope,
          })
        ),
      };
    },
    checkReplay: ({ input, shortName, tool }) =>
      tool.writes ? checkReplayWrite(shortName, input) : null,
    disposedMessage: 'Editor agent has been disposed.',
    ...(ctx.editorId !== undefined ? { editorId: ctx.editorId } : {}),
    execute: async ({
      effectiveAccess,
      effectiveDelivery,
      input,
      shortName,
      signal,
    }) => {
      const dispatchRevision = ctx.readCurrentRevision();
      let result: EditorToolResult;

      if (shortName === 'comment') {
        try {
          result = runComment(
            ctx,
            input,
            dispatchRevision,
            effectiveAccess,
            signal
          );
        } catch (error) {
          result = mapToolExecutionError(ctx, error, dispatchRevision);
        }
      } else if (shortName === 'read_ink') {
        try {
          result = await runReadInk(ctx, input, dispatchRevision, signal);
        } catch (error) {
          result = mapToolExecutionError(ctx, error, dispatchRevision);
        }
      } else {
        result = executeToolSyncCore(
          ctx,
          shortName,
          input,
          dispatchRevision,
          effectiveAccess,
          shortName === 'edit' ? effectiveDelivery : undefined
        );
      }

      const presenceTarget = resolveToolResultPresenceTarget(
        result,
        (candidate) =>
          findBlockById(
            ctx.editor,
            candidate,
            ctx.pinnedRoot,
            ctx.lensOption
          ) !== null
      );

      if (presenceTarget) {
        ctx.publishToolPresence(
          presenceTarget.state,
          presenceTarget.blockId,
          presenceTarget.placement,
          presenceTarget.tool
        );
      }

      return { cacheable: true, result };
    },
    idempotencyStore: ctx.idempotencyStore,
    isDisposed: ctx.isDisposed,
    makeError: (code, reason, preRevision) =>
      ctx.makeError(code, reason, preRevision ?? ctx.readCurrentRevision()),
    ...(ctx.onTrace ? { onTrace: ctx.onTrace } : {}),
    prefix: ctx.prefix,
    readRevision: ctx.readCurrentRevision,
    tools: ctx.tools,
    validateInput: (shortName, input, editorId) =>
      validateToolInput(shortName, input, editorId, ctx.blockAdapters),
  });

  const { execute, executeSuggest } = dispatcher;

  const toolByName = new Map<string, (typeof ctx.tools)[number]>();
  const shortNameByTool = new Map<string, ShortToolName>();

  for (const tool of ctx.tools) {
    toolByName.set(tool.name, tool);
    shortNameByTool.set(
      tool.name,
      tool.name.slice(ctx.prefix.length + 1) as ShortToolName
    );
  }

  const executeSync = (
    shortName: SyncShortToolName,
    input: Readonly<Record<string, unknown>>,
    forcedAccess?: EditorAgentAccess
  ): EditorToolResult =>
    executeToolSyncCore(
      ctx,
      shortName,
      input,
      ctx.readCurrentRevision(),
      forcedAccess ?? ctx.access
    );

  const executePublicSync = (
    name: string,
    input: Readonly<Record<string, unknown>> = {}
  ): EditorToolResult => {
    const dispatchRevision = ctx.readCurrentRevision();

    if (ctx.isDisposed()) {
      return ctx.makeError(
        'aborted',
        'Editor agent has been disposed.',
        dispatchRevision
      );
    }

    const tool = toolByName.get(name);
    const shortName = shortNameByTool.get(name);

    if (!tool || !shortName) {
      return ctx.makeError(
        'invalid',
        `No step ran: unknown tool "${name}".`,
        dispatchRevision
      );
    }

    if (shortName === 'comment') {
      return ctx.makeError(
        'invalid',
        `Tool "${name}" is asynchronous; use execute().`,
        dispatchRevision
      );
    }

    if (ctx.allow) {
      return ctx.makeError(
        'denied',
        'executeSync cannot run when an allow hook is configured; use execute().',
        dispatchRevision
      );
    }

    const validationError = validateToolInput(
      shortName,
      input,
      ctx.editorId,
      ctx.blockAdapters
    );

    if (validationError) {
      return ctx.makeError('invalid', validationError, dispatchRevision);
    }

    let precomputedDelivery: EditDelivery | undefined;

    if (shortName === 'edit') {
      const resolvedDelivery = resolveEditDelivery(ctx.access, input.delivery);

      if (!resolvedDelivery.ok) {
        return ctx.makeError(
          'denied',
          resolvedDelivery.reason,
          dispatchRevision
        );
      }

      precomputedDelivery = resolvedDelivery.delivery;
    }

    const result = executeToolSyncCore(
      ctx,
      shortName,
      input,
      dispatchRevision,
      ctx.access,
      precomputedDelivery
    );

    const presenceTarget = resolveToolResultPresenceTarget(
      result,
      (candidate) => findBlockById(ctx.editor, candidate) !== null
    );

    if (presenceTarget) {
      ctx.publishToolPresence(
        presenceTarget.state,
        presenceTarget.blockId,
        presenceTarget.placement,
        presenceTarget.tool
      );
    }

    return result;
  };

  const commitBranch = (
    branch: EditorBranch,
    commitOptions?: EditorCommitBranchOptions
  ): EditorWriteReceipt => {
    const dispatchRevision = ctx.readCurrentRevision();

    if (ctx.isDisposed()) {
      return ctx.makeError(
        'aborted',
        'Editor agent has been disposed.',
        dispatchRevision
      );
    }

    if (ctx.allow) {
      return ctx.makeError(
        'denied',
        'commitBranch cannot run when an allow hook is configured; use execute().',
        dispatchRevision
      );
    }

    return commitEditorBranch(ctx, branch, commitOptions);
  };

  const agent: LocalEditorAgent = Object.freeze({
    access: ctx.access,
    authorId: ctx.authorId,
    comments: ctx.commentsEnabled,
    commitBranch,
    dispose: ctx.dispose,
    ...(ctx.editorId !== undefined ? { editorId: ctx.editorId } : {}),
    execute,
    executeSync: executePublicSync,
    ink: ctx.inkEnabled,
    prefix: ctx.prefix,
    presence: ctx.presence,
    setPresence: ctx.setPresence,
    subscribePresence: ctx.subscribePresence,
    tools: ctx.tools,
  });

  bindConfinedSuggestAgent(agent, {
    executeSuggest,
    tools: ctx.suggestTools,
  });

  return Object.freeze({
    agent,
    checkReplayWrite,
    executeSync,
  });
};
