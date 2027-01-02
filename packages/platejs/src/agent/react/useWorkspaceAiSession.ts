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

import type {
  PageAgentAccessSettings,
  PageAgentGrant,
  WorkspaceAiApprovalMode,
} from '../policy/access';
import type {
  WorkspaceAiAttachmentFile,
  WorkspaceAiAttachmentPayload,
} from '../runs/attachments';
import {
  formatWorkspaceAiClientError,
  isWorkspaceAiMissingKeyError,
  type WorkspaceAiActor,
  type WorkspaceAiChatMode,
  type WorkspaceAiChatTurn,
  WorkspaceAiClientError,
  type WorkspaceAiPageAgentAccessResponse,
  type WorkspaceAiStreamedReply,
  type WorkspaceAiToolResult,
} from '../runs/client';
import type { WorkspaceContextPage } from '../runs/context';
import type { WorkspaceAiPendingCitationJump } from '../runs/preferences';
import {
  createWorkspaceAiSessionRuntime,
  type WorkspaceAiThreadLike,
  type WorkspaceAiToolsBundle,
  type WorkspaceAiToolsField,
} from '../runs/session';
import { clamp } from '../shared';
import {
  resolveSessionAccess,
  type SessionAccess,
  type SessionPage,
  toContextPages,
} from './session-access';

/** A page that opens needs some frames before its blocks are there. */
const MAX_JUMP_FRAMES = 180;
const MAX_TIMEOUT_MS = 2 ** 31 - 1;

const useIsomorphicLayoutEffect =
  typeof window === 'undefined' ? useEffect : useLayoutEffect;

type Reply = Readonly<{ edits?: readonly unknown[]; text: string }>;

type Outcome = Readonly<{ detail: string; ok: boolean }>;

type SaveResult = Promise<Readonly<{ updatedAtMs: number }>>;

type ToolCall = Readonly<{
  args: Readonly<Record<string, unknown>>;
  toolName: string;
}>;

type TurnRequest<
  TBlock,
  TTools extends WorkspaceAiToolsBundle,
  TStreamEvent,
> = Readonly<{
  activeConnectorIds?: readonly string[];
  activeSkills?: TTools['skills'];
  approvalMode?: WorkspaceAiApprovalMode;
  attachments?: readonly WorkspaceAiAttachmentFile[];
  blocks?: readonly TBlock[];
  connectors?: TTools['connectors'];
  context: Readonly<{
    attachedPageIds: readonly string[];
    instructionPageIds?: readonly string[];
    skillPageIds?: readonly string[];
    systemInstructions?: string;
  }>;
  incognito?: boolean;
  memories?: TTools['memories'];
  messages?: WorkspaceAiChatTurn['messages'];
  mode?: WorkspaceAiChatMode;
  model?: string;
  onStream?: (event: TStreamEvent) => void;
  page: WorkspaceContextPage | null;
  query: string;
  recordRefs?: readonly unknown[];
  revision?: string;
  signal?: AbortSignal;
  source?: 'chat' | 'task';
  threadId?: string;
  toolOverrides?: TTools['toolOverrides'];
  webSearch?: boolean;
}>;

type PreparedTurn<TBlock, TReply> = Readonly<{
  blocks?: readonly TBlock[];
  extraTurnFields?: Pick<
    WorkspaceAiChatTurn,
    'activeTabTitle' | 'documentTabs'
  >;
  transformReply?: (reply: TReply) => TReply;
}>;

/** Accepts a client whatever it streams, because its events go to the panel and not to the hook. */
type StreamChatTurn = (
  body: WorkspaceAiChatTurn,
  onEvent: (event: unknown) => void,
  signal?: AbortSignal
) => Promise<WorkspaceAiStreamedReply<Reply>>;

type StreamEventOf<TStream> = TStream extends (
  body: never,
  onEvent: (event: infer TEvent) => void,
  signal?: AbortSignal
) => unknown
  ? TEvent
  : unknown;

type SessionClient<
  TThread,
  TTools extends WorkspaceAiToolsBundle,
  TReply,
  TStream,
  TConnectorResult,
> = Readonly<{
  deleteThread: (threadId: string) => Promise<unknown>;
  executeApprovedTool?: (call: ToolCall) => Promise<WorkspaceAiToolResult>;
  saveThread: (thread: TThread, pageId: string | null) => SaveResult;
  saveTools: (tools: TTools) => SaveResult;
  streamChatTurn: TStream &
    ((...args: never) => Promise<WorkspaceAiStreamedReply<TReply>>);
  testConnector: (
    connector: TTools['connectors'][number]
  ) => Promise<TConnectorResult>;
}>;

type AccessDefaults = Readonly<{
  defaultSettingsForPage: (pageId: string) => PageAgentAccessSettings;
  demoGrant: PageAgentGrant;
  ownerGrant: PageAgentGrant;
}>;

type SessionOptions<
  TThread extends WorkspaceAiThreadLike,
  TTools extends WorkspaceAiToolsBundle,
  TReply extends Reply,
  TEditor,
  TBlock,
  TStream,
  TConnectorResult,
> = (
  | (AccessDefaults & Readonly<{ access?: undefined }>)
  | (Partial<AccessDefaults> & Readonly<{ access: SessionAccess }>)
) &
  Readonly<{
    activeEditor: Readonly<{ documentId: string; editor: TEditor }> | null;
    activePage: SessionPage;
    actor: WorkspaceAiActor;
    agentId: string;
    approvalMode: WorkspaceAiApprovalMode;
    buildSystemInstructions?: (
      request: TurnRequest<TBlock, TTools, StreamEventOf<TStream>>
    ) => string | undefined;
    client: SessionClient<TThread, TTools, TReply, TStream, TConnectorResult>;
    createInitialThread: () => TThread;
    defaultModelId: string;
    draftThread?: TThread | null;
    /** Answers when nobody is signed in or the server has no AI key. */
    fallbackRespond: (
      request: TurnRequest<TBlock, TTools, StreamEventOf<TStream>>,
      context: Readonly<{
        getBlocks: () => readonly TBlock[];
        getPages: () => readonly WorkspaceContextPage[];
      }>
    ) => Promise<TReply> | TReply;
    initialTools: TTools & Readonly<{ updatedAtMs?: number }>;
    isAllowedModel?: (modelId: string) => boolean;
    isPage: boolean;
    /** Scrolls to a citation. Returns `false` while the page still loads. */
    jumpToBlockAnchor?: (
      editor: TEditor,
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
    pages: readonly SessionPage[];
    pendingCitationJump?: WorkspaceAiPendingCitationJump | null;
    prepareTurn?: (
      request: TurnRequest<TBlock, TTools, StreamEventOf<TStream>>,
      context: Readonly<{
        activePageId: string | null;
        blocks: readonly TBlock[];
        defaultPages: readonly WorkspaceContextPage[];
        editor: TEditor | null;
      }>
    ) => PreparedTurn<TBlock, TReply> | void;
    readActiveMarkdown?: (editor: TEditor) => string;
    /** The blocks that a turn sends, such as those of `createEditorAI(editor, options).read()`. Keep it stable, because another function reads the page again. */
    readBlocks: (editor: TEditor) => readonly TBlock[];
    /** What the blocks of the page refer to, such as databases. A request can bring its own. */
    readRecordRefs?: (editor: TEditor) => readonly unknown[];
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

/**
 * Runs the AI panel of a workspace: its threads and tools, what the agent may do
 * on each page, and the turns. Spread the result into the panel.
 */
export const useWorkspaceAiSession = <
  TThread extends WorkspaceAiThreadLike,
  TTools extends WorkspaceAiToolsBundle,
  TReply extends Reply,
  TEditor,
  TBlock extends Readonly<{ markdown: string }>,
  TStream extends StreamChatTurn = StreamChatTurn,
  TConnectorResult extends Outcome = Outcome,
>({
  access: givenAccess,
  activeEditor,
  activePage,
  actor,
  agentId,
  approvalMode,
  buildSystemInstructions,
  client,
  createInitialThread,
  defaultModelId,
  defaultSettingsForPage,
  demoGrant,
  draftThread = null,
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
  readBlocks,
  readRecordRefs,
  serializeAttachments,
  spaceId,
  storedThreads,
  storedTools,
  turnErrorFallbackText = 'Workspace AI could not answer. Try again.',
  workspacePageId,
}: SessionOptions<
  TThread,
  TTools,
  TReply,
  TEditor,
  TBlock,
  TStream,
  TConnectorResult
>) => {
  type StreamEvent = StreamEventOf<TStream>;
  type Request = TurnRequest<TBlock, TTools, StreamEvent>;

  const handlers = useMemo(
    () => ({
      deleteThread: (threadId: string) => client.deleteThread(threadId),
      onThreadDeleted,
      onThreadSaved,
      onThreadSaveError,
      onToolsSaved,
      onToolsSaveError,
      saveThread: (thread: TThread, pageId: string | null) =>
        client.saveThread(thread, pageId),
      saveTools: (changed: TTools) => client.saveTools(changed),
    }),
    [
      client,
      onThreadDeleted,
      onThreadSaved,
      onThreadSaveError,
      onToolsSaved,
      onToolsSaveError,
    ]
  );
  const [runtime] = useState(() =>
    createWorkspaceAiSessionRuntime<TThread, TTools>({
      ...handlers,
      initialThreads: [createInitialThread()],
      initialTools,
    })
  );
  const { threads, tools, usingFallback } = useSyncExternalStore(
    runtime.subscribe,
    runtime.getSnapshot,
    runtime.getSnapshot
  );
  const editor =
    activeEditor?.documentId === activePage.id ? activeEditor.editor : null;

  useEffect(() => {
    runtime.updateHandlers(handlers);
  }, [handlers, runtime]);

  useEffect(() => {
    if (storedThreads) runtime.syncStoredThreads(storedThreads);
  }, [runtime, storedThreads]);

  useEffect(() => {
    void runtime.flushDirtyThreads(isPage ? activePage.id : null, { live });
  }, [activePage.id, isPage, live, runtime, threads]);

  useEffect(() => {
    if (storedTools !== undefined) runtime.hydrateTools(storedTools);
  }, [runtime, storedTools]);

  const tryJump = useEffectEvent(
    (target: TEditor, anchor: WorkspaceAiPendingCitationJump) =>
      jumpToBlockAnchor?.(target, anchor) ?? true
  );
  const settleJump = useEffectEvent(() => onCitationJumpSettled?.());

  useEffect(() => {
    if (
      !pendingCitationJump ||
      !jumpToBlockAnchor ||
      activeEditor?.documentId !== pendingCitationJump.pageId
    ) {
      return undefined;
    }
    let framesLeft = MAX_JUMP_FRAMES;
    let frame = 0;
    const attempt = () => {
      framesLeft -= 1;
      if (tryJump(activeEditor.editor, pendingCitationJump) || !framesLeft) {
        settleJump();
      } else {
        frame = requestAnimationFrame(attempt);
      }
    };
    frame = requestAnimationFrame(attempt);

    return () => cancelAnimationFrame(frame);
  }, [activeEditor, jumpToBlockAnchor, pendingCitationJump]);

  const defaultPages = useMemo(() => {
    let markdown = activePage.preview ?? '';
    if (editor) {
      markdown = readActiveMarkdown
        ? readActiveMarkdown(editor)
        : readBlocks(editor)
            .map((block) => block.markdown)
            .filter(Boolean)
            .join('\n\n');
    }

    return toContextPages(activePage, markdown, pages, spaceId);
  }, [activePage, editor, pages, readActiveMarkdown, readBlocks, spaceId]);

  const [nowMs, setNowMs] = useState(() => Date.now());
  const access = useMemo(() => {
    if (givenAccess) return givenAccess;
    if (!defaultSettingsForPage || !demoGrant || !ownerGrant) {
      throw new Error(
        'useWorkspaceAiSession requires either `access` or `defaultSettingsForPage`, `demoGrant`, and `ownerGrant`.'
      );
    }

    return resolveSessionAccess({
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
    activePage.id,
    actor,
    agentId,
    defaultPages,
    defaultSettingsForPage,
    demoGrant,
    givenAccess,
    isPage,
    live,
    liveAccess,
    nowMs,
    ownerGrant,
    spaceId,
  ]);

  // A grant that ends while the panel is open must stop counting right then.
  const nextExpiryMs = Math.min(
    ...(givenAccess ? [] : access.grants)
      .map(({ expiresAtMs }) => expiresAtMs)
      .filter((expiresAtMs) => expiresAtMs > nowMs)
  );
  useEffect(() => {
    if (!Number.isFinite(nextExpiryMs)) return undefined;
    const timer = setTimeout(
      () => setNowMs(Date.now()),
      clamp(nextExpiryMs - Date.now() + 16, 0, MAX_TIMEOUT_MS)
    );

    return () => clearTimeout(timer);
  }, [nextExpiryMs, nowMs]);

  const draftThreadRef = useRef(draftThread);
  useIsomorphicLayoutEffect(() => {
    draftThreadRef.current = draftThread;
  }, [draftThread]);

  const shownThreads = useMemo(
    () =>
      draftThread && !threads.some(({ id }) => id === draftThread.id)
        ? [draftThread, ...threads]
        : threads,
    [draftThread, threads]
  );

  const setThreads = useCallback(
    (
      next:
        | readonly TThread[]
        | ((current: readonly TThread[]) => readonly TThread[])
    ) => {
      // An untouched draft is shown, but it is not a thread yet.
      const draft = draftThreadRef.current;
      runtime.setThreads((current) => {
        const updated =
          typeof next === 'function'
            ? next(runtime.getVisibleThreads(draft))
            : next;
        const kept = updated.filter((thread) => thread !== draft);

        return kept.length === current.length &&
          kept.every((thread, index) => thread === current[index])
          ? current
          : kept;
      });
    },
    [runtime]
  );

  const updateTools = useCallback(
    <TField extends WorkspaceAiToolsField>(
      field: TField,
      value: TTools[TField]
    ) => runtime.updateToolsField(field, value, { live }),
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
    async (
      connector: TTools['connectors'][number]
    ): Promise<Outcome | TConnectorResult> => {
      if (!live) return { detail: 'Sign in to test connectors.', ok: false };
      try {
        return await client.testConnector(connector);
      } catch (error) {
        return {
          detail:
            error instanceof WorkspaceAiClientError && error.status === 429
              ? 'Too many connector tests. Try again in a minute.'
              : 'Could not reach this connector.',
          ok: false,
        };
      }
    },
    [client, live]
  );

  const resolveToolProposal = useCallback(
    async (
      { args, toolName }: ToolCall,
      decision: 'approve' | 'skip'
    ): Promise<(Outcome & Readonly<{ pageId?: string }>) | undefined> => {
      const fail = (detail: string) => ({ detail, ok: false });
      if (decision === 'skip') return undefined;
      if (!live) return fail('Sign in to run workspace tools.');
      if (!client.executeApprovedTool) {
        return fail('Workspace tool execution is not enabled here.');
      }
      try {
        const { detail, ok, pageId } = await client.executeApprovedTool({
          args,
          toolName,
        });
        if (ok) onWorkspaceMutated?.();

        return { detail, ok, ...(pageId ? { pageId } : {}) };
      } catch (error) {
        return fail(
          error instanceof WorkspaceAiClientError &&
            error.code === 'tool-denied'
            ? `${toolName} is set to Deny in Workspace tools.`
            : 'Could not run this tool. Try again.'
        );
      }
    },
    [client, live, onWorkspaceMutated]
  );

  const respond = useCallback(
    async (request: Request): Promise<TReply> => {
      const pageId =
        request.page && request.page.pageId !== workspacePageId
          ? request.page.pageId
          : null;
      const targetEditor =
        pageId && activeEditor?.documentId === pageId
          ? activeEditor.editor
          : null;
      const readTarget = () => (targetEditor ? readBlocks(targetEditor) : []);
      const pageBlocks = request.blocks ?? readTarget();
      const prepared = prepareTurn?.(request, {
        activePageId: pageId,
        blocks: pageBlocks,
        defaultPages,
        editor: targetEditor,
      });
      const finish = (reply: TReply): TReply =>
        prepared?.transformReply?.(reply) ?? reply;
      const answerWithFallback = async () =>
        finish(
          await fallbackRespond(request, {
            getBlocks: () => prepared?.blocks ?? readTarget(),
            getPages: () => defaultPages,
          })
        );
      if (!live || runtime.getSnapshot().usingFallback) {
        return answerWithFallback();
      }

      try {
        const files = await serializeAttachments?.(request.attachments);
        if (request.signal?.aborted) return { text: '' } as TReply;
        for (const warning of files?.warnings ?? []) {
          onAttachmentWarning?.(warning);
        }
        const wantedModel = request.model ?? model;
        const reply = await client.streamChatTurn(
          {
            activePageId: pageId,
            activePageTitle: request.page?.title ?? '',
            ...prepared?.extraTurnFields,
            approvalMode: request.approvalMode ?? approvalMode,
            attachedPages: request.context.attachedPageIds.flatMap((id) => {
              const page = defaultPages.find((each) => each.pageId === id);

              return page && id !== pageId
                ? [{ id, markdown: page.markdown, title: page.title }]
                : [];
            }),
            ...(files?.payloads.length ? { attachments: files.payloads } : {}),
            blocks: pageId ? (prepared?.blocks ?? pageBlocks) : [],
            incognito: !!request.incognito,
            messages: request.messages ?? [],
            model:
              !isAllowedModel || isAllowedModel(wantedModel)
                ? wantedModel
                : defaultModelId,
            prompt: request.query,
            recordRefs: pageId
              ? (request.recordRefs ??
                (targetEditor && readRecordRefs?.(targetEditor)) ??
                [])
              : [],
            systemInstructions: buildSystemInstructions?.(request) || undefined,
            threadId: request.threadId,
            webSearch: !!request.webSearch,
            ...(request.mode ? { mode: request.mode } : {}),
            ...(request.activeConnectorIds
              ? { connectorIds: request.activeConnectorIds }
              : {}),
          },
          (event) => request.onStream?.(event as StreamEvent),
          request.signal
        );
        if (
          Object.values(reply.workspaceMutations ?? {}).some(
            (ids) => !!ids?.length
          )
        ) {
          onWorkspaceMutated?.();
        }

        return finish({
          ...reply,
          edits: reply.edits ?? [],
        } as unknown as TReply);
      } catch (error) {
        if (request.signal?.aborted) return { text: '' } as TReply;
        onTurnError?.(error);
        if (isWorkspaceAiMissingKeyError(error)) {
          runtime.setUsingFallback(true);

          return answerWithFallback();
        }

        return {
          text:
            error instanceof WorkspaceAiClientError
              ? formatWorkspaceAiClientError(error)
              : turnErrorFallbackText,
        } as TReply;
      }
    },
    [
      activeEditor,
      approvalMode,
      buildSystemInstructions,
      client,
      defaultModelId,
      defaultPages,
      fallbackRespond,
      isAllowedModel,
      live,
      model,
      onAttachmentWarning,
      onTurnError,
      onWorkspaceMutated,
      prepareTurn,
      readBlocks,
      readRecordRefs,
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
    editor,
    model,
    ownerId: actor.id,
    readRecordRefs,
    resolveToolProposal,
    respond,
    setThreads,
    shownThreads,
    testConnector,
    threads,
    tools,
    updateTools,
    usingFallback,
  };
};
