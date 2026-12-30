import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';

import type { Editor } from '../../core';
import {
  type AIContextRecordProvider,
  type AIContextRecordRef,
  type AIVisibilityLens,
  type EditorEditItem,
  type EditorReadBlock,
  parseEditorEdits,
} from '../plugin';
import {
  annotatePendingAuthoredBlocks,
  readWorkspaceAiEditableBlocks,
  readWorkspaceAiRecordRefs,
} from '../plugin/contracts/workspace-projection';
import {
  buildWorkspaceAiContextPages,
  classifyWorkspaceAiTurnError,
  createWorkspaceAiSessionRuntime,
  executeWorkspaceAiToolProposal,
  hasWorkspaceAiMutations,
  type PageAgentAccessSettings,
  type PageAgentGrant,
  type ResolvedWorkspaceAiAccess,
  resolveWorkspaceAiAccess,
  scheduleWorkspaceAiCitationJump,
  testWorkspaceAiConnector,
  type WorkspaceAiActor,
  type WorkspaceAiApprovalMode,
  type WorkspaceAiAttachmentFile,
  type WorkspaceAiAttachmentPayload,
  type WorkspaceAiChatMode,
  type WorkspaceAiChatTurn,
  type WorkspaceAiPageAgentAccessResponse,
  type WorkspaceAiPendingCitationJump,
  type WorkspaceAiSessionPageSummary,
  type WorkspaceAiStreamedReply,
  type WorkspaceAiThreadLike,
  type WorkspaceAiToolResult,
  type WorkspaceAiToolsBundle,
  type WorkspaceAiToolsField,
  type WorkspaceContextPage,
} from '../workspace';

const useIsomorphicLayoutEffect =
  typeof window !== 'undefined' ? useLayoutEffect : useEffect;

/** Structural Workspace AI turn request accepted by `useWorkspaceAiSession().respond`. */
type WorkspaceAiSessionTurnRequest<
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
type WorkspaceAiSessionClient<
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
  executeApprovedTool?: (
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
type WorkspaceAiSessionStreamEvent<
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
type WorkspaceAiSessionConnectorResult<
  TClient extends Readonly<{
    testConnector: (
      connector: never
    ) => Promise<Readonly<{ detail: string; ok: boolean }>>;
  }>,
> = Awaited<ReturnType<TClient['testConnector']>>;

/** Turn-preparation overrides returned by `prepareTurn` before live or fallback dispatch. */
export type WorkspaceAiPreparedTurn<TReply> = Readonly<{
  blocks?: readonly EditorReadBlock[];
  extraTurnFields?: Readonly<{
    activeTabTitle?: string;
    documentTabs?: readonly unknown[];
  }>;
  transformReply?: (reply: TReply) => TReply;
}>;

/** Options configuring `useWorkspaceAiSession`. */
export type UseWorkspaceAiSessionOptions<
  TThread extends WorkspaceAiThreadLike,
  TTools extends WorkspaceAiToolsBundle,
  TReply extends Readonly<{ edits?: readonly EditorEditItem[]; text: string }>,
  TClient extends WorkspaceAiSessionClient<TThread, TTools, TReply> =
    WorkspaceAiSessionClient<TThread, TTools, TReply>,
> = (
  | Readonly<{
      access: ResolvedWorkspaceAiAccess;
      defaultSettingsForPage?: (pageId: string) => PageAgentAccessSettings;
      demoGrant?: PageAgentGrant;
      ownerGrant?: PageAgentGrant;
    }>
  | Readonly<{
      access?: undefined;
      defaultSettingsForPage: (pageId: string) => PageAgentAccessSettings;
      demoGrant: PageAgentGrant;
      ownerGrant: PageAgentGrant;
    }>
) &
  Readonly<{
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
    initialTools: TTools & Readonly<{ updatedAtMs?: number }>;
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
    onTurnError?: (error: unknown) => void;
    onWorkspaceMutated?: () => void;
    pages: readonly WorkspaceAiSessionPageSummary[];
    pendingCitationJump?: WorkspaceAiPendingCitationJump | null;
    prepareTurn?: (
      request: WorkspaceAiSessionTurnRequest<
        WorkspaceAiSessionStreamEvent<TClient>,
        TTools
      >,
      context: Readonly<{
        activePageId: string | null;
        blocks: readonly EditorReadBlock[];
        defaultPages: readonly WorkspaceContextPage[];
        editor: Editor | null;
      }>
    ) => WorkspaceAiPreparedTurn<TReply> | void;
    readActiveMarkdown?: (editor: Editor) => string;
    readLens?: AIVisibilityLens;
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
    storedTools?: (NoInfer<TTools> & Readonly<{ updatedAtMs?: number }>) | null;
    turnErrorFallbackText?: string;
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
  activePageId: string;
  approvalMode: WorkspaceAiApprovalMode;
  defaultPages: readonly WorkspaceContextPage[];
  deleteThread: (threadId: string) => void;
  editLens: AIVisibilityLens;
  editor: Editor | null;
  model: string;
  ownerId: string;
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
    access: accessOverride,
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
    onTurnError,
    onWorkspaceMutated,
    ownerGrant,
    pages,
    pendingCitationJump,
    prepareTurn,
    readActiveMarkdown,
    readLens,
    recordProviders,
    serializeAttachments,
    spaceId,
    storedThreads,
    storedTools,
    turnErrorFallbackText,
    workspacePageId,
  } = options;

  const [nowMs, setNowMs] = useState(() => Date.now());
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

  useEffect(() => {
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
  }, [
    client.deleteThread,
    client.saveThread,
    client.saveTools,
    onThreadDeleted,
    onThreadSaved,
    onThreadSaveError,
    onToolsSaved,
    onToolsSaveError,
    runtime,
  ]);

  const activeGrants = live
    ? liveAccess
      ? liveAccess.grants
      : actor.role === 'owner' && isPage && ownerGrant
        ? [ownerGrant]
        : []
    : demoGrant
      ? [demoGrant]
      : [];

  let nextGrantExpiresAtMs: number | undefined;
  for (const grant of activeGrants) {
    if (
      grant &&
      typeof grant.expiresAtMs === 'number' &&
      grant.expiresAtMs > nowMs &&
      (nextGrantExpiresAtMs === undefined ||
        grant.expiresAtMs < nextGrantExpiresAtMs)
    ) {
      nextGrantExpiresAtMs = grant.expiresAtMs;
    }
  }

  useEffect(() => {
    if (nextGrantExpiresAtMs === undefined) return undefined;
    const remaining = nextGrantExpiresAtMs - Date.now();
    const delay =
      remaining <= 0
        ? 0
        : remaining > 2_147_483_647
          ? 2_147_483_647
          : remaining + 16;
    const timer = setTimeout(() => setNowMs(Date.now()), delay);
    return () => clearTimeout(timer);
  }, [nextGrantExpiresAtMs, nowMs]);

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
      ? readActiveMarkdown
        ? readActiveMarkdown(editor)
        : readEditableBlocks(editor)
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
  }, [
    activePage,
    editor,
    pages,
    readActiveMarkdown,
    readEditableBlocks,
    spaceId,
  ]);

  const access = useMemo(() => {
    if (accessOverride) return accessOverride;
    if (!defaultSettingsForPage || !demoGrant || !ownerGrant) {
      throw new Error(
        'useWorkspaceAiSession requires either `access` or `defaultSettingsForPage`, `demoGrant`, and `ownerGrant`.'
      );
    }

    return resolveWorkspaceAiAccess({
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
    });
  }, [
    accessOverride,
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
  ]);

  const draftThreadRef = useRef<TThread | null>(draftThread);

  useIsomorphicLayoutEffect(() => {
    draftThreadRef.current = draftThread;
  }, [draftThread]);

  const shownThreads = useMemo(
    () =>
      draftThread &&
      !snapshot.threads.some((thread) => thread.id === draftThread.id)
        ? [draftThread, ...snapshot.threads]
        : snapshot.threads,
    [draftThread, snapshot.threads]
  );

  const setThreads = useCallback(
    (
      next:
        | ((current: readonly TThread[]) => readonly TThread[])
        | readonly TThread[]
    ) => {
      const activeDraft = draftThreadRef.current;

      if (typeof next !== 'function') {
        runtime.setThreads(
          activeDraft ? next.filter((thread) => thread !== activeDraft) : next
        );
        return;
      }

      runtime.setThreads((current) => {
        const visible = runtime.getVisibleThreads(activeDraft);
        const updated = next(visible);

        if (updated === visible) return current;

        const filtered = activeDraft
          ? updated.filter((thread) => thread !== activeDraft)
          : updated;

        if (
          filtered.length === current.length &&
          filtered.every((thread, index) => thread === current[index])
        ) {
          return current;
        }

        return filtered;
      });
    },
    [runtime]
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
    async (
      request: SessionRequest,
      prepared?: WorkspaceAiPreparedTurn<TReply> | void
    ): Promise<TReply> => {
      const reply = await fallbackRespond(request, {
        getBlocks: () =>
          prepared?.blocks ?? (editor ? readEditableBlocks(editor) : []),
        getPages: () => defaultPages,
      });

      return prepared?.transformReply ? prepared.transformReply(reply) : reply;
    },
    [defaultPages, editor, fallbackRespond, readEditableBlocks]
  );

  const respond = useCallback(
    async (request: SessionRequest): Promise<TReply> => {
      const pageId =
        request.page && request.page.pageId !== workspacePageId
          ? request.page.pageId
          : null;
      const baseBlocks =
        request.blocks ?? (editor ? readEditableBlocks(editor) : []);
      const prepared = prepareTurn?.(request, {
        activePageId: pageId,
        blocks: baseBlocks,
        defaultPages,
        editor,
      });

      if (!live || runtime.getSnapshot().usingFallback) {
        return invokeFallbackRespond(request, prepared);
      }

      const rawBlocks = prepared?.blocks ?? baseBlocks;
      const blocks = editor
        ? annotatePendingAuthoredBlocks(editor, rawBlocks, { lens: editLens })
        : rawBlocks;
      const recordRefs =
        request.recordRefs !== undefined
          ? request.recordRefs
          : editor
            ? readWorkspaceAiRecordRefs(editor, {
                authorId: agentId,
                lens: readLens ?? 'allow-all',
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
            ...prepared?.extraTurnFields,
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
        const normalized = {
          ...reply,
          edits: parsedEdits?.ok ? parsedEdits.edits : [],
        } as unknown as TReply;

        return prepared?.transformReply
          ? prepared.transformReply(normalized)
          : normalized;
      } catch (error) {
        onTurnError?.(error);

        const outcome = classifyWorkspaceAiTurnError(error, {
          fallbackText: turnErrorFallbackText,
          signal: request.signal,
        });

        if (outcome.kind === 'aborted') {
          return { text: '' } as TReply;
        }
        if (outcome.kind === 'fallback') {
          runtime.setUsingFallback(true);

          return invokeFallbackRespond(request, prepared);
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
      editLens,
      editor,
      invokeFallbackRespond,
      isAllowedModel,
      live,
      model,
      onAttachmentWarning,
      onTurnError,
      onWorkspaceMutated,
      prepareTurn,
      readEditableBlocks,
      readLens,
      recordProviders,
      runtime,
      serializeAttachments,
      turnErrorFallbackText,
      workspacePageId,
    ]
  );

  return {
    access,
    activePageId: activePage.id,
    approvalMode,
    defaultPages,
    deleteThread,
    editLens,
    editor,
    model,
    ownerId: actor.id,
    readEditableBlocks,
    resolveToolProposal,
    respond,
    setThreads,
    shownThreads,
    testConnector,
    threads: snapshot.threads,
    tools: snapshot.tools,
    updateTools,
    usingFallback: snapshot.usingFallback,
  };
};
