'use client';

import { finalizeAIToolActivities } from 'platejs/ai';
import type { AgentConnectorManifest } from 'platejs/ai/automations';
import type { AgentMemoryEntry } from 'platejs/ai/memory';
import { stripPromptTokens } from 'platejs/ai/prompt';
import {
  compileWorkspaceAiContext,
  sanitizeWorkspaceInstructionText,
  type WorkspaceAiApprovalMode,
  type WorkspaceContextPage,
} from 'platejs/ai/workspace';
import { useCreateEditor } from 'platejs/react';
import * as React from 'react';

import type { PromptEditorHandle } from '@/registry/components/editor/prompt-editor';
import {
  type AiMessage,
  type ComposeMode,
  DEFAULT_WORKSPACE_AI_MODELS,
  EMPTY_IDS,
  EMPTY_MEMORIES,
  EMPTY_TASKS,
  type Message,
  type Outcome,
  type WorkspaceAiActionMode,
  type WorkspaceAiToolProposal,
  type WorkspaceAiView,
  allowAll,
  branchMessages,
  createDefaultWorkspaceAutomations,
  createWorkspaceAiThread,
  dedupe,
  newId,
  resolveToolOverride,
  toggleId,
  workspaceEntityTerms,
} from '@/registry/components/editor/workspace-ai-drawer-model';
import {
  describeApproval,
  resolveWorkspaceAgentAccess,
  resolveWorkspaceApproval,
} from '@/registry/components/editor/workspace-ai-drawer-shell';
import {
  buildWorkspacePromptCatalog,
  useDrawerOpenShortcut,
  useWorkspaceAiComposerBridge,
  useWorkspaceAiEditorActions,
  useWorkspaceAiTaskPreviews,
} from '@/registry/components/editor/workspace-ai-editor-actions';
import {
  applyInlineMemoryDecision,
  isWorkspaceMemoryInScope,
  resolvePendingDrawerOutcome,
  useWorkspaceAiAttachmentUrls,
  useWorkspaceAiStagedBranches,
} from '@/registry/components/editor/workspace-ai-edits';
import { REPLY_MARKDOWN_PLUGINS } from '@/registry/components/editor/workspace-ai-reply-markdown';
import {
  type WorkspaceAiDrawerProps,
  createSessionAutomationActions,
} from '@/registry/components/editor/workspace-ai-session';
import { useWorkspaceAiThreadActions } from '@/registry/components/editor/workspace-ai-threads';
import {
  type ActiveDrawerRun,
  copyWorkspaceText,
  createDefaultTaskRunProducer,
  executeWorkspaceAiTurn,
  runCreatePageFromReply,
  runToolProposalDecision,
} from '@/registry/components/editor/workspace-ai-turn-runner';

export function useWorkspaceAiDrawerController({
  agentName = 'Workspace AI',
  className,
  defaultInstructionPageIds = EMPTY_IDS,
  defaultOpen = true,
  defaultSkillPageIds = EMPTY_IDS,
  defaultTasks = EMPTY_TASKS,
  demoBadge,
  embedded = false,
  emptyDescription,
  entityLabel = 'page',
  headerLeading,
  hideActionModes = false,
  hideActivePageChip = false,
  layoutMode = 'sidebar',
  modeDescriptions,
  models = DEFAULT_WORKSPACE_AI_MODELS,
  onCopyThreadLink,
  onCreatePage,
  onInsertText,
  onLayoutModeChange,
  onOpenChange,
  onOpenPage,
  onPendingAskHandled,
  onRequestedViewHandled,
  onSearchOpenChange,
  onShareThread,
  open: openProp,
  openShortcut = 'mod+alt+a',
  pendingAsk,
  requestedView,
  searchOpen,
  searchShortcut,
  session,
  slots,
  starterPrompts,
}: WorkspaceAiDrawerProps) {
  const {
    access,
    activePageId,
    approvalMode,
    canReadPage = allowAll,
    defaultPages,
    editLens = 'allow-all',
    editor,
    members,
    model,
    policy,
    recordProviders,
    resolveToolProposal: sessionResolveToolProposal,
    respond,
    testConnector: onTestConnector,
    tools,
  } = session;
  const ownerId = session.ownerId ?? Object.keys(members)[0] ?? 'me';
  const tenantId = access.spaceId;
  const entityTerms = workspaceEntityTerms(entityLabel);
  const [defaultOrgPolicy] = React.useState(
    () => createDefaultWorkspaceAutomations(entityLabel).orgPolicy
  );
  const orgPolicy = session.orgPolicy ?? defaultOrgPolicy;

  const [uncontrolledOpen, setUncontrolledOpen] = React.useState(defaultOpen);
  const [localActiveThreadId, setLocalActiveThreadId] = React.useState<
    string | null
  >(null);
  const [view, setView] = React.useState<WorkspaceAiView>('chat');
  const [detachedPageId, setDetachedPageId] = React.useState<string | null>(
    null
  );
  const [attachedPageIds, setAttachedPageIds] = React.useState<string[]>([]);
  const [instructionIds, setInstructionIds] = React.useState<string[]>([
    ...defaultInstructionPageIds,
  ]);
  const [skillIds, setSkillIds] = React.useState<string[]>([
    ...defaultSkillPageIds,
  ]);
  const [activeSkillIds, setActiveSkillIds] = React.useState<string[]>([]);
  const [editedMarkdown, setEditedMarkdown] = React.useState<
    Readonly<Record<string, string>>
  >({});
  const [editingPageId, setEditingPageId] = React.useState<string | null>(null);
  const [toolsOpen, setToolsOpen] = React.useState(false);
  const [toolsView, setToolsView] = React.useState<'pages' | 'root'>('root');
  const [webSearch, setWebSearch] = React.useState(false);
  const [activeMode, setActiveMode] = React.useState<ComposeMode | null>(null);
  const [disabledConnectorIds, setDisabledConnectorIds] = React.useState<
    readonly string[]
  >([]);
  const [pendingThreadId, setPendingThreadId] = React.useState<string | null>(
    null
  );
  const [copy, setCopy] = React.useState<{ id: string; ok: boolean } | null>(
    null
  );
  const [editingMessageId, setEditingMessageId] = React.useState<string | null>(
    null
  );
  const [creatingPageId, setCreatingPageId] = React.useState<string | null>(
    null
  );
  const [studioSkillId, setStudioSkillId] = React.useState<string | null>(null);
  const promptEditorRef = React.useRef<PromptEditorHandle>(null);
  const threadRef = React.useRef<HTMLDivElement>(null);
  const fileInputRef = React.useRef<HTMLInputElement>(null);
  const runRef = React.useRef<ActiveDrawerRun | null>(null);
  const stagedBranchesRef = useWorkspaceAiStagedBranches(activePageId, editor);
  const { revokeAttachment, toAttachment } = useWorkspaceAiAttachmentUrls(() =>
    runRef.current?.controller.abort()
  );
  const sessionRef = React.useRef(session);
  const resetQueueRef = React.useRef<() => void>(() => {});
  const markdownEditor = useCreateEditor({ plugins: REPLY_MARKDOWN_PLUGINS });

  React.useLayoutEffect(() => {
    sessionRef.current = session;
  }, [session]);

  React.useEffect(() => {
    if (!copy) return undefined;

    const timer = setTimeout(() => setCopy(null), 1500);

    return () => clearTimeout(timer);
  }, [copy]);

  const threads = session.shownThreads ?? session.threads;
  const { memories } = tools;
  const { connectors } = tools;
  const incognito = session.incognito ?? false;
  const activeThreadId =
    session.activeThreadId !== undefined
      ? session.activeThreadId
      : localActiveThreadId;

  const setActiveThreadId = (next: string | null) => {
    if (session.setActiveThreadId) session.setActiveThreadId(next);
    else setLocalActiveThreadId(next);
  };
  const setApprovalMode = (next: WorkspaceAiApprovalMode) =>
    session.setApprovalMode?.(next);
  const selectModel = (next: string) => session.setModel?.(next);
  const setMemories = (next: readonly AgentMemoryEntry[]) =>
    session.updateTools('memories', next);
  const setConnectors = (next: readonly AgentConnectorManifest[]) =>
    session.updateTools('connectors', next);

  const activeConnectors = connectors.filter(
    (connector) =>
      connector.status === 'connected' &&
      !disabledConnectorIds.includes(connector.connectorId)
  );
  const activeConnectorIds = activeConnectors.map(
    (connector) => connector.connectorId
  );
  const toggleConnector = (connectorId: string, active: boolean) =>
    setDisabledConnectorIds((current) =>
      active
        ? current.filter((id) => id !== connectorId)
        : dedupe([...current, connectorId])
    );

  const contextPages = React.useMemo(
    () =>
      defaultPages.map((page) => {
        const markdown = editedMarkdown[page.pageId];

        return markdown === undefined
          ? page
          : { ...page, markdown, revision: page.revision + 1 };
      }),
    [defaultPages, editedMarkdown]
  );

  const open = openProp ?? uncontrolledOpen;
  const setOpen = (next: boolean) => {
    if (openProp === undefined) setUncontrolledOpen(next);
    onOpenChange?.(next);
  };
  useDrawerOpenShortcut({
    embedded,
    onToggle: () => setOpen(!open),
    openShortcut,
  });

  const busy = pendingThreadId !== null;
  const activeThread =
    threads.find((thread) => thread.id === activeThreadId) ??
    threads.find((thread) => !thread.archivedAtMs) ??
    threads[0];
  const messages = activeThread ? branchMessages(activeThread) : [];
  const ephemeral = incognito || Boolean(activeThread?.incognito);
  const activeModel = models.find((option) => option.id === model);

  const agentAccess = (pageId: string) =>
    canReadPage(pageId) ? resolveWorkspaceAgentAccess(access, pageId) : 'none';
  const pageById = (pageId: string) =>
    contextPages.find((page) => page.pageId === pageId);
  const agentVisible = (page: WorkspaceContextPage) =>
    agentAccess(page.pageId) !== 'none';

  const activePage = pageById(activePageId);
  const activeAttached = !hideActivePageChip && detachedPageId !== activePageId;
  const capability = describeApproval(
    resolveWorkspaceApproval(access, activePageId, approvalMode, policy)
  );
  const instructionPages = contextPages.filter(
    (page) => page.kind === 'instructions' && agentVisible(page)
  );
  const skillPages = contextPages.filter(
    (page) => page.kind === 'skill' && agentVisible(page)
  );
  const documentPages = contextPages.filter(
    (page) =>
      page.kind === 'document' &&
      page.pageId !== activePageId &&
      agentVisible(page)
  );
  const filteredDirectives = [...instructionIds, ...skillIds].reduce(
    (count, id) => {
      const page = pageById(id);

      return page && agentVisible(page)
        ? count +
            sanitizeWorkspaceInstructionText(page.markdown).strippedPatterns
              .length
        : count;
    },
    0
  );
  const editingPage = editingPageId ? pageById(editingPageId) : undefined;
  const contextGroups = [
    {
      ids: instructionIds,
      label: 'Instructions',
      list: instructionPages,
      onToggle: (id: string) => setInstructionIds(toggleId(instructionIds, id)),
    },
    {
      ids: skillIds,
      label: `Skill ${entityTerms.plural}`,
      list: skillPages,
      onToggle: (id: string) => setSkillIds(toggleId(skillIds, id)),
    },
  ];
  const scopedMemories = ephemeral
    ? EMPTY_MEMORIES
    : memories.filter(
        (memory) =>
          memory.status === 'active' &&
          isWorkspaceMemoryInScope(memory, { ownerId, tenantId })
      );

  function compile(
    pageId: string | null,
    attached: readonly string[],
    instructions: readonly string[],
    skillsList: readonly string[]
  ) {
    return compileWorkspaceAiContext({
      activePageId: pageId,
      attachedPageIds: attached,
      canReadPage,
      expectedSpaceId: access.spaceId,
      instructionPageIds: instructions,
      nonce: newId(),
      pages: contextPages,
      resolvePageAgentAccess: agentAccess,
      skillPageIds: skillsList,
    });
  }

  const produce =
    session.produceTaskRun ??
    createDefaultTaskRunProducer({
      activePage,
      activePageId,
      compile,
      instructionIds,
      markdownEditor,
      model,
      respond,
      scopedMemories,
      skillIds,
    });
  const automations = createSessionAutomationActions(session);

  const toolDecision = (toolName: string) =>
    resolveToolOverride(tools.toolOverrides, toolName) ?? undefined;
  const webSearchDenied = toolDecision('web_search') === 'deny';
  const studioSkill =
    tools.skills.find((skill) => skill.id === studioSkillId) ?? tools.skills[0];
  const studioTask = tools.tasks.find(
    (task) => task.skillId === studioSkill?.id
  );
  const activeSkills = tools.skills.filter((skill) =>
    activeSkillIds.includes(skill.id)
  );

  const sendRef = React.useRef<
    (
      raw: string,
      options?: Readonly<{
        base?: readonly Message[];
        branchId?: string;
        files?: readonly File[];
        pageIds?: readonly string[];
      }>
    ) => Promise<void>
  >(async () => {});
  const stopRef = React.useRef<() => void>(() => {});

  const threadActions = useWorkspaceAiThreadActions({
    activeThread,
    busy,
    ephemeral,
    incognito,
    messages,
    onCopyThreadLink,
    onShareThread,
    ownerId,
    resetQueueRef,
    runRef,
    send: (raw, options) => sendRef.current(raw, options),
    session,
    sessionRef,
    setActiveThreadId,
    setCopy,
    setEditingMessageId,
    setView,
    stagedBranchesRef,
    stop: () => stopRef.current(),
    tenantId,
    threads,
  });

  const openView = (next: WorkspaceAiView) => {
    setView(next);
    setToolsOpen(false);
    setToolsView('root');
    threadActions.setThreadsOpen(false);
  };

  const activateMode = (next: WorkspaceAiActionMode, toggle = false) => {
    if (next === 'connections') {
      openView('connections');
      return;
    }
    setActiveMode((current) => (toggle && current === next ? null : next));
    if (next === 'research' && !webSearchDenied) setWebSearch(true);
  };

  const promptCatalog = buildWorkspacePromptCatalog({
    activateMode,
    activeAttached,
    activeMode,
    activePage,
    activeSkillIds,
    agentVisible,
    attachedPageIds,
    documentPages,
    editor,
    entityLabel,
    hideActionModes,
    hideActivePageChip,
    instructionPages,
    modeDescriptions,
    setActiveMode,
    setActiveSkillIds,
    skillPages,
    skills: tools.skills,
  });

  const send = async (
    raw: string,
    options: Readonly<{
      base?: readonly Message[];
      branchId?: string;
      files?: readonly File[];
      pageIds?: readonly string[];
    }> = {}
  ) => {
    const prompt = raw.trim();
    const hasFiles = (options.files?.length ?? 0) > 0;

    if ((!stripPromptTokens(prompt).trim() && !hasFiles) || runRef.current) {
      return;
    }

    const current = activeThread;
    const fresh =
      !current ||
      (incognito &&
        !current.incognito &&
        (options.base ?? branchMessages(current)).length > 0);
    const chat = fresh
      ? createWorkspaceAiThread({ incognito, ownerId, tenantId })
      : current;

    if (fresh) {
      session.setThreads((list) => [chat, ...list]);
      setActiveThreadId(chat.id);
    } else if (incognito && !chat.incognito) {
      threadActions.updateThread(chat.id, (thread) => ({
        ...thread,
        incognito: true,
      }));
    }

    const sentAttachments =
      options.base !== undefined ? [] : (options.files ?? []).map(toAttachment);

    await executeWorkspaceAiTurn({
      access,
      activeAttached,
      activeConnectorIds,
      activeConnectors,
      activeMode,
      activePage,
      activePageId,
      activeSkillIds,
      agentName,
      approvalMode,
      attachedPageIds,
      base: options.base,
      branchId: fresh
        ? chat.activeBranchId
        : (options.branchId ?? chat.activeBranchId),
      chat,
      compile,
      editLens,
      editRule: toolDecision('propose_edits'),
      editor,
      entityLabel,
      ephemeralTurn: incognito || Boolean(chat.incognito),
      fresh,
      getLiveSession: () => sessionRef.current,
      hideActivePageChip,
      instructionIds,
      model,
      onFinishRun: (controller) => {
        if (runRef.current?.controller === controller) {
          runRef.current = null;
          setPendingThreadId(null);
        }
      },
      onStartRun: (run) => {
        runRef.current = run;
        setPendingThreadId(run.threadId);
      },
      pageById,
      pageIds: options.pageIds,
      patchAiMessage: threadActions.patchAiMessage,
      policy,
      prompt,
      recordProviders,
      respond,
      revokeAttachment,
      scopedMemories,
      sentAttachments,
      setAttachedPageIds,
      skillIds,
      skills: tools.skills,
      stagedBranches: stagedBranchesRef.current,
      toolOverrides: tools.toolOverrides,
      updateThread: threadActions.updateThread,
      webSearch,
      webSearchDenied,
    });
  };

  const stop = () => {
    const run = runRef.current;

    if (!run) return;
    run.controller.abort();
    runRef.current = null;
    threadActions.patchAiMessage(
      run.threadId,
      run.branchId,
      run.messageId,
      (message) => ({
        ...message,
        status: 'stopped',
        tools: finalizeAIToolActivities(message.tools, { outcome: 'aborted' }),
      })
    );
    setPendingThreadId(null);
    promptEditorRef.current?.focus();
  };

  React.useLayoutEffect(() => {
    sendRef.current = send;
    stopRef.current = stop;
  });

  const [shownAskId, setShownAskId] = React.useState<number | null>(null);
  if (pendingAsk && pendingAsk.id !== shownAskId) {
    setShownAskId(pendingAsk.id);
    setView('chat');
  }

  const [shownRequestedView, setShownRequestedView] =
    React.useState<WorkspaceAiView | null>(null);
  if ((requestedView ?? null) !== shownRequestedView) {
    setShownRequestedView(requestedView ?? null);
    if (requestedView) openView(requestedView);
  }
  const reportRequestedViewHandled = React.useEffectEvent(() =>
    onRequestedViewHandled?.()
  );
  React.useEffect(() => {
    if (requestedView) reportRequestedViewHandled();
  }, [requestedView]);

  const editorActions = useWorkspaceAiEditorActions({
    activePage,
    activePageId,
    editor,
    entityLabel,
    markdownEditor,
    onInsertText,
    onOpenPage,
    promptEditorRef,
    setToolsOpen,
    threadRef,
  });

  const composerBridge = useWorkspaceAiComposerBridge({
    busy,
    onPendingAskHandled,
    pendingAsk,
    promptEditorRef,
    resetQueueRef,
    send,
    setToolsOpen,
    setToolsView,
    stop,
    toolsOpen,
  });

  const taskPreviews = useWorkspaceAiTaskPreviews({
    compile,
    contextPages,
    defaultTasks,
    entityLabel,
    pageById,
    session,
    sessionRef,
  });

  return {
    ...composerBridge,
    ...editorActions,
    ...promptCatalog,
    ...taskPreviews,
    ...threadActions,
    access,
    activateMode,
    activeAttached,
    activeConnectorIds,
    activeConnectors,
    activeMode,
    activeModeOption: promptCatalog.actionModes.find(
      (mode) => mode.value === activeMode
    ),
    activeModel,
    activePage,
    activePageId,
    activeSkillIds,
    activeSkills,
    activeThread,
    agentAccess,
    agentName,
    approvalMode,
    attachedPageIds,
    automations,
    busy,
    canReadPage,
    capability,
    className,
    connectors,
    contextGroups,
    contextPages,
    copy,
    copyText: (messageId: string, text: string) =>
      copyWorkspaceText(messageId, text, setCopy),
    createPageFromReply: (message: AiMessage, title: string) =>
      runCreatePageFromReply({
        activeThread,
        creatingPageId,
        message,
        onCreatePage,
        patchAiMessage: threadActions.patchAiMessage,
        setCreatingPageId,
        title,
      }),
    creatingPageId,
    decideMemoryProposal: (memoryId: string, decision: 'confirm' | 'reject') =>
      setMemories(
        applyInlineMemoryDecision(
          sessionRef.current.tools.memories,
          memoryId,
          decision,
          ownerId
        )
      ),
    demoBadge,
    detachedPageId,
    documentPages,
    editInstructions: (pageId: string, markdown: string) =>
      setEditedMarkdown((current) => ({ ...current, [pageId]: markdown })),
    editingMessageId,
    editingPage,
    editor,
    embedded,
    emptyDescription,
    entityLabel,
    ephemeral,
    fileInputRef,
    filteredDirectives,
    headerLeading,
    hero: layoutMode === 'fullscreen' && messages.length === 0,
    hideActionModes,
    hideActivePageChip,
    incognito,
    instructionIds,
    instructionPages,
    layoutMode,
    linkCopy:
      activeThread && copy?.id === `link:${activeThread.id}` ? copy : null,
    markdownEditor,
    memories,
    messages,
    model,
    models,
    onCreatePage,
    onInsertText,
    onLayoutModeChange,
    onOpenChange,
    onOpenPage,
    onSearchOpenChange,
    onTestConnector,
    open,
    openShortcut,
    openView,
    orgPolicy,
    ownerId,
    pageById,
    produce,
    promptEditorRef,
    resolvePending: (
      threadId: string,
      branchId: string,
      messageId: string,
      pending: Extract<Outcome, { kind: 'pending' }>,
      approve: boolean
    ) => {
      if (approve && (pending.pageId !== activePageId || !editor)) return;
      const outcome = resolvePendingDrawerOutcome({
        access,
        agentName,
        approvalMode,
        approve,
        editLens,
        editRule: toolDecision('propose_edits'),
        editor,
        entityLabel,
        messageId,
        pageTitle: pageById(pending.pageId)?.title,
        pending,
        policy,
        stagedBranches: stagedBranchesRef.current,
      });

      threadActions.patchAiMessage(
        threadId,
        branchId,
        messageId,
        (message) => ({
          ...message,
          outcome,
        })
      );
    },
    resolveToolProposal: (
      messageId: string,
      proposal: WorkspaceAiToolProposal,
      decision: 'approve' | 'skip'
    ) =>
      runToolProposalDecision({
        activeThread,
        decision,
        messageId,
        patchAiMessage: threadActions.patchAiMessage,
        proposal,
        resolveRemote: sessionResolveToolProposal,
        toolDecision,
      }),
    searchOpen,
    searchShortcut,
    selectModel,
    send,
    setActiveMode,
    setActiveSkillIds,
    setApprovalMode,
    setAttachedPageIds,
    setConnectors,
    setDetachedPageId,
    setEditingMessageId,
    setEditingPageId,
    setInstructionIds,
    setMemories,
    setOpen,
    setSkillIds,
    setStudioSkillId,
    setToolsOpen,
    setToolsView,
    setWebSearch,
    skillIds,
    skillPages,
    slots,
    starterPrompts,
    stop,
    studioSkill,
    studioTask,
    tenantId,
    threadRef,
    toggleConnector,
    toolDecision,
    toolsOpen,
    toolsView,
    view,
    webSearch,
    webSearchDenied,
  };
}

export type WorkspaceAiDrawerController = ReturnType<
  typeof useWorkspaceAiDrawerController
>;
