import {
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useState,
  useSyncExternalStore,
} from 'react';

import type { Editor } from '../../react/core';
import type { AIVisibilityLens } from '../lib/aiPolicy.internal';
import type {
  AIContextRecordProvider,
  AIContextRecordRef,
} from '../lib/aiRecords.internal';
import {
  type EditorEditItem,
  type EditorReadBlock,
  parseEditorEdits,
} from '../lib/editorAgent';
import {
  annotatePendingAuthoredBlocks,
  readWorkspaceAiEditableBlocks,
  readWorkspaceAiRecordRefs,
} from '../lib/workspaceSnapshot';
import type {
  WorkspaceAiAttachmentFile,
  WorkspaceAiAttachmentPayload,
} from '../workspace/attachments';
import type {
  WorkspaceAiActor,
  WorkspaceAiChatMode,
  WorkspaceAiChatTurn,
  WorkspaceAiPageAgentAccessResponse,
  WorkspaceAiStreamedReply,
  WorkspaceAiToolResult,
} from '../workspace/client';
import type { WorkspaceAiPendingCitationJump } from '../workspace/preferences';
import {
  buildWorkspaceAiContextPages,
  classifyWorkspaceAiTurnError,
  createWorkspaceAiSessionRuntime,
  executeWorkspaceAiToolProposal,
  hasWorkspaceAiMutations,
  type ResolvedWorkspaceAiAccess,
  resolveWorkspaceAiAccess,
  scheduleWorkspaceAiCitationJump,
  testWorkspaceAiConnector,
  type WorkspaceAiSessionPageSummary,
  type WorkspaceAiThreadLike,
  type WorkspaceAiToolsBundle,
  type WorkspaceAiToolsField,
} from '../workspace/session';
import type {
  PageAgentAccessSettings,
  PageAgentGrant,
  WorkspaceAiApprovalMode,
  WorkspaceContextPage,
} from '../workspace/workspace-01';

/** Structural Workspace AI turn request accepted by `useWorkspaceAiSession().respond`. */
export type WorkspaceAiSessionTurnRequest<
  TStreamEvent = unknown,
  TTools extends WorkspaceAiToolsBundle = WorkspaceAiToolsBundle,
> = Readonly<{
  activeConnectorIds?: readonly string[];
  activeSkills?: TTools['skills'];
  approvalMode?: WorkspaceAiApprovalMode;
  attachments?: readonly WorkspaceAiAttachmentFile[];
  blocks?: readonly EditorReadBlock[];
  connectors?: TTools['connectors'];
  context: Readonly<{
    attachedPageIds: readonly string[];
    instructionPageIds?: readonly string[];
    skillPageIds?: readonly string[];
    systemInstructions?: string;
  }>;
  incognito?: boolean;
  memories?: TTools['memories'];
  messages?: ReadonlyArray<
    Readonly<{ role: 'assistant' | 'user'; text: string }>
  >;
  mode?: WorkspaceAiChatMode;
  model?: string;
  onStream?: (event: TStreamEvent) => void;
  page: WorkspaceContextPage | null;
  query: string;
  recordRefs?: readonly AIContextRecordRef[];
  revision?: string;
  signal?: AbortSignal;
  source?: 'chat' | 'task';
  threadId?: string;
  toolOverrides?: TTools['toolOverrides'];
  webSearch?: boolean;
}>;

/** Minimal client transport required by `useWorkspaceAiSession`. */
export type WorkspaceAiSessionClient<
  TThread extends WorkspaceAiThreadLike = WorkspaceAiThreadLike,
  TTools extends WorkspaceAiToolsBundle = WorkspaceAiToolsBundle,
  TReply extends Readonly<{ edits?: readonly EditorEditItem[]; text: string }> =
    Readonly<{ edits?: readonly EditorEditItem[]; text: string }>,
  TStreamEvent = unknown,
  TConnectorResult extends Readonly<{ detail: string; ok: boolean }> =
    Readonly<{
      detail: string;
      ok: boolean;
    }>,
> = Readonly<{
  deleteThread: (threadId: string) => Promise<unknown>;
  executeApprovedTool: (
    payload: Readonly<{
      args: Readonly<Record<string, unknown>>;
      toolName: string;
    }>
  ) => Promise<WorkspaceAiToolResult>;
  saveThread: (
    thread: TThread,
    pageId: string | null
  ) => Promise<Readonly<{ updatedAtMs: number }>>;
  saveTools: (tools: TTools) => Promise<Readonly<{ updatedAtMs: number }>>;
  streamChatTurn: (
    body: WorkspaceAiChatTurn,
    onEvent: (event: TStreamEvent) => void,
    signal?: AbortSignal
  ) => Promise<WorkspaceAiStreamedReply<TReply>>;
  testConnector: (
    connector: TTools['connectors'][number]
  ) => Promise<TConnectorResult>;
}>;

/** Stream event type inferred from a `WorkspaceAiSessionClient`'s `streamChatTurn`. */
export type WorkspaceAiSessionStreamEvent<
  TClient extends Readonly<{
    streamChatTurn: (
      body: WorkspaceAiChatTurn,
      onEvent: (event: unknown) => void,
      signal?: AbortSignal
    ) => unknown;
  }>,
> = TClient['streamChatTurn'] extends (
  body: WorkspaceAiChatTurn,
  onEvent: (event: infer TEvent) => void,
  signal?: AbortSignal
) => unknown
  ? TEvent
  : unknown;

/** Connector test result inferred from a `WorkspaceAiSessionClient`'s `testConnector`. */
export type WorkspaceAiSessionConnectorResult<
  TClient extends Readonly<{
    testConnector: (
      connector: never
    ) => Promise<Readonly<{ detail: string; ok: boolean }>>;
  }>,
> = Awaited<ReturnType<TClient['testConnector']>>;

/** Options configuring `useWorkspaceAiSession`. */
export type UseWorkspaceAiSessionOptions<
  TThread extends WorkspaceAiThreadLike,
  TTools extends WorkspaceAiToolsBundle,
  TReply extends Readonly<{ edits?: readonly EditorEditItem[]; text: string }>,
  TClient extends WorkspaceAiSessionClient<TThread, TTools, TReply> =
    WorkspaceAiSessionClient<TThread, TTools, TReply>,
> = Readonly<{
  activeEditor?: Readonly<{ documentId: string; editor: Editor }> | null;
  activePage: WorkspaceAiSessionPageSummary;
  actor: WorkspaceAiActor;
  agentId: string;
  approvalMode: WorkspaceAiApprovalMode;
  buildSystemInstructions?: (
    request: WorkspaceAiSessionTurnRequest<
      WorkspaceAiSessionStreamEvent<TClient>,
      TTools
    >
  ) => string | undefined;
  citationJumpMaxFrames?: number;
  client: TClient & WorkspaceAiSessionClient<TThread, TTools, TReply>;
  createInitialThread: () => TThread;
  defaultModelId: string;
  defaultSettingsForPage: (pageId: string) => PageAgentAccessSettings;
  demoGrant: PageAgentGrant;
  draftThread?: TThread | null;
  editLens: AIVisibilityLens;
  fallbackRespond: (
    request: WorkspaceAiSessionTurnRequest<
      WorkspaceAiSessionStreamEvent<TClient>,
      TTools
    >,
    context: Readonly<{
      getBlocks: () => readonly EditorReadBlock[];
      getPages: () => readonly WorkspaceContextPage[];
    }>
  ) => Promise<TReply> | TReply;
  initialTools: TTools;
  isAllowedModel?: (modelId: string) => boolean;
  isPage: boolean;
  jumpToBlockAnchor?: (
    editor: Editor,
    anchor: WorkspaceAiPendingCitationJump
  ) => boolean;
  live: boolean;
  liveAccess?: WorkspaceAiPageAgentAccessResponse | null;
  model: string;
  onAttachmentWarning?: (warning: string) => void;
  onCitationJumpSettled?: () => void;
  onThreadDeleted?: (threadId: string) => void;
  onThreadDeleteStarted?: (promise: Promise<void>) => void;
  onThreadSaved?: (
    thread: TThread,
    pageId: string | null,
    updatedAtMs: number
  ) => void;
  onThreadSaveError?: (thread: TThread, error: unknown) => void;
  onToolsSaved?: (tools: TTools, updatedAtMs: number) => void;
  onToolsSaveError?: (error: unknown) => void;
  onWorkspaceMutated?: () => void;
  ownerGrant: PageAgentGrant;
  pages: readonly WorkspaceAiSessionPageSummary[];
  pendingCitationJump?: WorkspaceAiPendingCitationJump | null;
  recordProviders?: readonly AIContextRecordProvider[];
  serializeAttachments?: (
    attachments: readonly WorkspaceAiAttachmentFile[] | undefined
  ) => Promise<
    Readonly<{
      payloads: readonly WorkspaceAiAttachmentPayload[];
      warnings: readonly string[];
    }>
  >;
  spaceId: string;
  storedThreads?: readonly TThread[];
  storedTools?: TTools | null;
  workspacePageId?: string;
}>;

/** Reactive Workspace AI session runtime state and callbacks returned by `useWorkspaceAiSession`. */
export type UseWorkspaceAiSessionResult<
  TThread extends WorkspaceAiThreadLike,
  TTools extends WorkspaceAiToolsBundle,
  TReply extends Readonly<{ edits?: readonly EditorEditItem[]; text: string }>,
  TClient extends WorkspaceAiSessionClient<TThread, TTools, TReply> =
    WorkspaceAiSessionClient<TThread, TTools, TReply>,
> = Readonly<{
  access: ResolvedWorkspaceAiAccess;
  defaultPages: readonly WorkspaceContextPage[];
  deleteThread: (threadId: string) => void;
  editor: Editor | null;
  readEditableBlocks: (target: Editor) => readonly EditorReadBlock[];
  resolveToolProposal: (
    proposal: Readonly<{
      args: Readonly<Record<string, unknown>>;
      toolName: string;
    }>,
    decision: 'approve' | 'skip'
  ) => Promise<
    | Readonly<{
        detail: string;
        ok: boolean;
        pageId?: string;
      }>
    | undefined
  >;
  respond: (
    request: WorkspaceAiSessionTurnRequest<
      WorkspaceAiSessionStreamEvent<TClient>,
      TTools
    >
  ) => Promise<TReply> | TReply;
  setThreads: (
    next:
      | ((current: readonly TThread[]) => readonly TThread[])
      | readonly TThread[]
  ) => void;
  shownThreads: readonly TThread[];
  testConnector: (
    connector: TTools['connectors'][number]
  ) => Promise<
    | WorkspaceAiSessionConnectorResult<TClient>
    | Readonly<{ detail: string; ok: boolean }>
  >;
  threads: readonly TThread[];
  tools: TTools;
  updateTools: <TField extends keyof TTools & WorkspaceAiToolsField>(
    field: TField,
    value: TTools[TField]
  ) => void;
  usingFallback: boolean;
}>;

/**
 * Headless React controller bridging `createWorkspaceAiSessionRuntime` with active-editor
 * snapshots, remote thread/tool synchronization, live streaming turns, demo fallback,
 * tool-proposal resolution, connector tests, and cross-page citation jumps.
 */
export const useWorkspaceAiSession = <
  TThread extends WorkspaceAiThreadLike,
  TTools extends WorkspaceAiToolsBundle,
  TReply extends Readonly<{ edits?: readonly EditorEditItem[]; text: string }>,
  TClient extends WorkspaceAiSessionClient<TThread, TTools, TReply> =
    WorkspaceAiSessionClient<TThread, TTools, TReply>,
>(
  options: UseWorkspaceAiSessionOptions<TThread, TTools, TReply, TClient>
): UseWorkspaceAiSessionResult<TThread, TTools, TReply, TClient> => {
  const {
    activeEditor,
    activePage,
    actor,
    agentId,
    approvalMode,
    buildSystemInstructions,
    citationJumpMaxFrames = 180,
    client,
    createInitialThread,
    defaultModelId,
    defaultSettingsForPage,
    demoGrant,
    draftThread = null,
    editLens,
    fallbackRespond,
    initialTools,
    isAllowedModel,
    isPage,
    jumpToBlockAnchor,
    live,
    liveAccess,
    model,
    onAttachmentWarning,
    onCitationJumpSettled,
    onThreadDeleted,
    onThreadDeleteStarted,
    onThreadSaved,
    onThreadSaveError,
    onToolsSaved,
    onToolsSaveError,
    onWorkspaceMutated,
    ownerGrant,
    pages,
    pendingCitationJump,
    recordProviders,
    serializeAttachments,
    spaceId,
    storedThreads,
    storedTools,
    workspacePageId,
  } = options;

  const [nowMs] = useState(() => Date.now());
  const [runtime] = useState(() =>
    createWorkspaceAiSessionRuntime<TThread, TTools>({
      deleteThread: client.deleteThread,
      initialThreads: [createInitialThread()],
      initialTools,
      onThreadDeleted,
      onThreadSaved,
      onThreadSaveError,
      onToolsSaved,
      onToolsSaveError,
      saveThread: client.saveThread,
      saveTools: client.saveTools,
    })
  );

  runtime.updateHandlers({
    deleteThread: client.deleteThread,
    onThreadDeleted,
    onThreadSaved,
    onThreadSaveError,
    onToolsSaved,
    onToolsSaveError,
    saveThread: client.saveThread,
    saveTools: client.saveTools,
  });

  const snapshot = useSyncExternalStore(
    runtime.subscribe,
    runtime.getSnapshot,
    runtime.getSnapshot
  );

  const editor =
    activeEditor?.documentId === activePage.id ? activeEditor.editor : null;

  useEffect(() => {
    if (!storedThreads) return;

    runtime.syncStoredThreads(storedThreads);
  }, [runtime, storedThreads]);

  useEffect(() => {
    void runtime.flushDirtyThreads(isPage ? activePage.id : null, { live });
  }, [activePage.id, isPage, live, runtime, snapshot.threads]);

  useEffect(() => {
    if (storedTools !== undefined) {
      runtime.hydrateTools(storedTools);
    }
  }, [runtime, storedTools]);

  const attemptCitationJump = useEffectEvent(
    (target: Editor, anchor: WorkspaceAiPendingCitationJump) =>
      jumpToBlockAnchor ? jumpToBlockAnchor(target, anchor) : true
  );
  const settleCitationJump = useEffectEvent(() => {
    onCitationJumpSettled?.();
  });

  useEffect(() => {
    if (
      !pendingCitationJump ||
      !jumpToBlockAnchor ||
      activeEditor?.documentId !== pendingCitationJump.pageId
    ) {
      return undefined;
    }

    const target = activeEditor.editor;

    return scheduleWorkspaceAiCitationJump({
      maxFrames: citationJumpMaxFrames,
      onDone: settleCitationJump,
      tryJump: () => attemptCitationJump(target, pendingCitationJump),
    });
  }, [
    activeEditor,
    citationJumpMaxFrames,
    jumpToBlockAnchor,
    pendingCitationJump,
  ]);

  const readEditableBlocks = useCallback(
    (target: Editor) =>
      readWorkspaceAiEditableBlocks(target, {
        authorId: agentId,
        lens: editLens,
      }),
    [agentId, editLens]
  );

  const defaultPages = useMemo(() => {
    const activeMarkdown = editor
      ? readEditableBlocks(editor)
          .map((block) => block.markdown)
          .filter(Boolean)
          .join('\n\n')
      : (activePage.preview ?? '');

    return buildWorkspaceAiContextPages({
      activeMarkdown,
      activePage,
      pages,
      spaceId,
    });
  }, [activePage, editor, pages, readEditableBlocks, spaceId]);

  const access = useMemo(
    () =>
      resolveWorkspaceAiAccess({
        activePageId: activePage.id,
        actor,
        agentId,
        defaultSettingsForPage,
        demoGrant,
        isPage,
        live,
        liveAccess,
        nowMs,
        ownerGrant,
        pages: defaultPages,
        spaceId,
      }),
    [
      activePage.id,
      actor,
      agentId,
      defaultPages,
      defaultSettingsForPage,
      demoGrant,
      isPage,
      live,
      liveAccess,
      nowMs,
      ownerGrant,
      spaceId,
    ]
  );

  const shownThreads = useMemo(
    () =>
      draftThread &&
      !snapshot.threads.some((thread) => thread.id === draftThread.id)
        ? [draftThread, ...snapshot.threads]
        : snapshot.threads,
    [draftThread, snapshot.threads]
  );

  const updateTools = useCallback(
    <TField extends keyof TTools & WorkspaceAiToolsField>(
      field: TField,
      value: TTools[TField]
    ) => {
      runtime.updateToolsField(field, value, { live });
    },
    [live, runtime]
  );

  const deleteThread = useCallback(
    (threadId: string) => {
      const promise = runtime.deleteThread(threadId, { live });

      if (promise) onThreadDeleteStarted?.(promise);
    },
    [live, onThreadDeleteStarted, runtime]
  );

  const testConnector = useCallback(
    (connector: TTools['connectors'][number]) =>
      testWorkspaceAiConnector({
        connector,
        live,
        testConnector: client.testConnector as (
          connector: TTools['connectors'][number]
        ) => Promise<WorkspaceAiSessionConnectorResult<TClient>>,
      }),
    [client.testConnector, live]
  );

  const resolveToolProposal = useCallback(
    (
      proposal: Readonly<{
        args: Readonly<Record<string, unknown>>;
        toolName: string;
      }>,
      decision: 'approve' | 'skip'
    ) =>
      executeWorkspaceAiToolProposal({
        decision,
        executeApprovedTool: client.executeApprovedTool,
        live,
        onWorkspaceMutated,
        proposal,
      }),
    [client.executeApprovedTool, live, onWorkspaceMutated]
  );

  type SessionRequest = WorkspaceAiSessionTurnRequest<
    WorkspaceAiSessionStreamEvent<TClient>,
    TTools
  >;

  const invokeFallbackRespond = useCallback(
    (request: SessionRequest) =>
      fallbackRespond(request, {
        getBlocks: () => (editor ? readEditableBlocks(editor) : []),
        getPages: () => defaultPages,
      }),
    [defaultPages, editor, fallbackRespond, readEditableBlocks]
  );

  const liveRespond = useCallback(
    async (request: SessionRequest): Promise<TReply> => {
      if (runtime.getSnapshot().usingFallback) {
        return invokeFallbackRespond(request);
      }

      const pageId =
        request.page && request.page.pageId !== workspacePageId
          ? request.page.pageId
          : null;
      const rawBlocks =
        request.blocks ?? (editor ? readEditableBlocks(editor) : []);
      const blocks = editor
        ? annotatePendingAuthoredBlocks(editor, rawBlocks)
        : rawBlocks;
      const recordRefs =
        request.recordRefs && request.recordRefs.length > 0
          ? request.recordRefs
          : editor
            ? readWorkspaceAiRecordRefs(editor, {
                authorId: agentId,
                recordProviders,
              })
            : [];

      try {
        const serialized = serializeAttachments
          ? await serializeAttachments(request.attachments)
          : {
              payloads: [] as readonly WorkspaceAiAttachmentPayload[],
              warnings: [] as readonly string[],
            };

        for (const warning of serialized.warnings) {
          onAttachmentWarning?.(warning);
        }

        const candidateModel = request.model ?? model;
        const effectiveModel =
          !isAllowedModel || isAllowedModel(candidateModel)
            ? candidateModel
            : defaultModelId;

        const reply = await client.streamChatTurn(
          {
            activePageId: pageId,
            activePageTitle: request.page?.title ?? '',
            approvalMode: request.approvalMode ?? approvalMode,
            attachedPages: request.context.attachedPageIds.flatMap((id) => {
              const page = defaultPages.find((item) => item.pageId === id);

              return page && id !== pageId
                ? [{ id, markdown: page.markdown, title: page.title }]
                : [];
            }),
            ...(serialized.payloads.length > 0
              ? { attachments: serialized.payloads }
              : {}),
            blocks: pageId ? blocks : [],
            incognito: Boolean(request.incognito),
            messages: request.messages ?? [],
            model: effectiveModel,
            prompt: request.query,
            recordRefs,
            systemInstructions: buildSystemInstructions?.(request) || undefined,
            threadId: request.threadId,
            webSearch: Boolean(request.webSearch),
            ...(request.mode ? { mode: request.mode } : {}),
            ...(request.activeConnectorIds
              ? { connectorIds: request.activeConnectorIds }
              : {}),
          },
          (event) =>
            request.onStream?.(event as WorkspaceAiSessionStreamEvent<TClient>),
          request.signal
        );

        if (hasWorkspaceAiMutations(reply.workspaceMutations)) {
          onWorkspaceMutated?.();
        }

        const parsedEdits =
          reply.edits && reply.edits.length > 0
            ? parseEditorEdits(reply.edits)
            : null;

        return {
          ...reply,
          edits: parsedEdits?.ok ? parsedEdits.edits : [],
        } as unknown as TReply;
      } catch (error) {
        const outcome = classifyWorkspaceAiTurnError(error, {
          signal: request.signal,
        });

        if (outcome.kind === 'aborted') {
          return { text: '' } as TReply;
        }
        if (outcome.kind === 'fallback') {
          runtime.setUsingFallback(true);

          return invokeFallbackRespond(request);
        }

        return { text: outcome.text } as TReply;
      }
    },
    [
      agentId,
      approvalMode,
      buildSystemInstructions,
      client,
      defaultModelId,
      defaultPages,
      editor,
      invokeFallbackRespond,
      isAllowedModel,
      model,
      onAttachmentWarning,
      onWorkspaceMutated,
      readEditableBlocks,
      recordProviders,
      runtime,
      serializeAttachments,
      workspacePageId,
    ]
  );

  return {
    access,
    defaultPages,
    deleteThread,
    editor,
    readEditableBlocks,
    resolveToolProposal,
    respond: live ? liveRespond : invokeFallbackRespond,
    setThreads: runtime.setThreads,
    shownThreads,
    testConnector,
    threads: snapshot.threads,
    tools: snapshot.tools,
    updateTools,
    usingFallback: snapshot.usingFallback,
  };
};
