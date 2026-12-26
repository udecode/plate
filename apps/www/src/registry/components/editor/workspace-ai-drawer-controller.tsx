'use client';

import { FileTextIcon, PilcrowIcon, ScrollTextIcon, XIcon } from 'lucide-react';
import {
  type Value,
  createBranch,
  createView,
  type EditorBranch,
  isElementList,
  isElementNode,
  nodeText,
  rangeEdges,
  rangeIsCollapsed,
  childrenGet,
  nodesBlock,
  nodesById,
  nodesInsert,
  selectionGet,
  textString,
} from 'platejs';
import {
  createEditorAgent,
  type EditorEditItem,
  finalizeAIToolActivities,
} from 'platejs/ai';
import type { AgentConnectorManifest } from 'platejs/ai/automations';
import { type AgentMemoryEntry, forkThreadBranch } from 'platejs/ai/memory';
import {
  createPromptCiteSelector,
  formatPromptTitle,
  type PromptCite,
  stripPromptTokens,
} from 'platejs/ai/prompt';
import {
  compileWorkspaceAiContext,
  computeWorkspacePageContentSha256,
  sanitizeWorkspaceInstructionText,
  type ScheduledAiTask,
  type WorkspaceAiApprovalMode,
  type WorkspaceContextPage,
} from 'platejs/ai/workspace';
import { isComposingKeyEvent, isHotkey } from 'platejs/dom';
import { markdownParseSlice } from 'platejs/markdown';
import { type Editor, useCreateEditor } from 'platejs/react';
import * as React from 'react';

import {
  type AgentTaskRunProducer,
  useAgentAutomations,
} from '@/registry/components/editor/agent-automations';
import {
  applyMemoryAction,
  isMemoryInScope,
  type MemoryPanelAction,
} from '@/registry/components/editor/agent-memory';
import { jumpToEditorBlockAnchor } from '@/registry/components/editor/chat-cite-reader';
import type { PromptInlineCitation } from '@/registry/components/editor/chat-inline-citations';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import { scrollAndHighlightCite } from '@/registry/components/editor/prompt-cite-dom';
import type {
  PromptCommand,
  PromptContextSource,
  PromptEditorHandle,
  PromptSkill,
} from '@/registry/components/editor/prompt-editor';
import {
  promptAttachmentFiles,
  usePromptComposer,
} from '@/registry/components/editor/use-prompt-composer';
import { getActionModes } from '@/registry/components/editor/workspace-ai-controls';
import {
  type AiMessage,
  type ComposeMode,
  DEFAULT_WORKSPACE_AI_MODELS,
  EMPTY_IDS,
  EMPTY_MEMORIES,
  EMPTY_TASKS,
  type Message,
  type Outcome,
  type TaskPlan,
  type Thread,
  type ToolProposalState,
  type WorkspaceAiActionMode,
  type WorkspaceAiAttachment,
  type WorkspaceAiAutomations,
  type WorkspaceAiDrawerProps,
  type WorkspaceAiEdit,
  type WorkspaceAiPageAnchor,
  type WorkspaceAiStreamEvent,
  type WorkspaceAiThread,
  type WorkspaceAiToolProposal,
  type WorkspaceAiView,
  type WorkspaceEntityLabel,
  allowAll,
  applyWorkspaceAiEdits,
  branchMessages,
  clampDelivery,
  clip,
  createDefaultWorkspaceAutomations,
  createWorkspaceAiThread,
  dedupe,
  editsDeniedMessage,
  groupThreads,
  listPageBlocks,
  mentionRefs,
  newId,
  pageItem,
  planTask,
  plural,
  promptForModel,
  readReply,
  resolveToolOverride,
  threadHasMessages,
  threadLink,
  toggleId,
  upsertTool,
  workspaceEntityTerms,
} from '@/registry/components/editor/workspace-ai-drawer-model';
import {
  describeApproval,
  resolveWorkspaceAgentAccess,
  resolveWorkspaceApproval,
} from '@/registry/components/editor/workspace-ai-drawer-static';
import {
  formatWorkspaceAiBlockedReason,
  REPLY_MARKDOWN_PLUGINS,
} from '@/registry/components/editor/workspace-ai-reply';

const applyPendingDrawerEdits = ({
  authorId,
  delivery,
  editLens,
  editor,
  edits,
  effectiveMode,
  entityLabel = 'page',
  reason,
  stagedEntry,
}: Readonly<{
  authorId: string;
  delivery: 'direct' | 'suggest';
  editLens: Parameters<typeof createEditorAgent>[1]['lens'];
  editor: Editor | null | undefined;
  edits: readonly EditorEditItem[];
  effectiveMode: 'edit' | 'suggest';
  entityLabel?: WorkspaceEntityLabel;
  reason?: string;
  stagedEntry?: Readonly<{
    branch: EditorBranch;
    editor: Editor;
    expectedRevisions: Readonly<Record<string, string>>;
  }>;
}>) => {
  if (!editor) {
    return {
      ok: false as const,
      reason: `Open the ${entityLabel} to apply these edits.`,
    };
  }
  const applyAgent = createEditorAgent(editor, {
    access: effectiveMode,
    authorId,
    lens: editLens,
  });
  try {
    if (stagedEntry && stagedEntry.editor === editor) {
      return applyAgent.commitBranch(stagedEntry.branch, {
        delivery,
        expectedRevisions: stagedEntry.expectedRevisions,
        ...(reason ? { reason } : {}),
      });
    }
    return applyAgent.executeSync('editor_edit', {
      delivery,
      edits: edits.map((edit) => ({ ...edit })),
      ...(reason ? { reason } : {}),
    });
  } finally {
    applyAgent.dispose();
  }
};

export function useWorkspaceAiDrawerController({
  access,
  activePageId,
  activeThreadId: activeThreadIdProp,
  agentName = 'Workspace AI',
  approvalMode: approvalModeProp,
  automations: automationsProp,
  canReadPage = allowAll,
  className,
  defaultApprovalMode = 'review-for-me',
  defaultIncognito = false,
  defaultInstructionPageIds = EMPTY_IDS,
  defaultMemories = EMPTY_MEMORIES,
  defaultModel,
  defaultOpen = true,
  defaultPages,
  defaultSkillPageIds = EMPTY_IDS,
  defaultTasks = EMPTY_TASKS,
  demoBadge,
  editLens = 'allow-all',
  editor,
  embedded = false,
  entityLabel = 'page',
  headerLeading,
  hideActivePageChip = false,
  incognito: incognitoProp,
  layoutMode = 'sidebar',
  members,
  memories: memoriesProp,
  modeDescriptions,
  model: modelProp,
  models = DEFAULT_WORKSPACE_AI_MODELS,
  onActiveThreadIdChange,
  onApprovalModeChange,
  onConnectorsChange,
  onCopyThreadLink,
  onCreatePage,
  onDeleteThread,
  onIncognitoChange,
  onInsertText,
  onLayoutModeChange,
  onMemoriesChange,
  onModelChange,
  onOpenChange,
  onOpenPage,
  onPendingAskHandled,
  onRequestedViewHandled,
  onResolveToolProposal,
  onSearchOpenChange,
  onShareThread,
  onSkillsChange,
  onTasksChange,
  onTestConnector,
  onThreadsChange,
  onToolOverridesChange,
  open: openProp,
  openShortcut = 'mod+alt+a',
  pendingAsk,
  policy,
  recordProviders,
  requestedView,
  respond,
  searchOpen,
  searchShortcut,
  threads: threadsProp,
  userId,
}: WorkspaceAiDrawerProps) {
  const ownerId = userId ?? Object.keys(members)[0] ?? 'me';
  const tenantId = access.spaceId;
  const entityTerms = workspaceEntityTerms(entityLabel);
  const [uncontrolledOpen, setUncontrolledOpen] = React.useState(defaultOpen);
  const [view, setView] = React.useState<WorkspaceAiView>('chat');
  const [uncontrolledApprovalMode, setUncontrolledApprovalMode] =
    React.useState(defaultApprovalMode);
  const [uncontrolledModel, setUncontrolledModel] = React.useState(
    () => defaultModel ?? models[0]?.id ?? 'auto'
  );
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
  const [uncontrolledThreads, setUncontrolledThreads] = React.useState<
    readonly WorkspaceAiThread[]
  >(() => [createWorkspaceAiThread({ ownerId, tenantId })]);
  const [uncontrolledActiveThreadId, setUncontrolledActiveThreadId] =
    React.useState<string | null>(null);
  const [threadsOpen, setThreadsOpen] = React.useState(false);
  const [threadQuery, setThreadQuery] = React.useState('');
  const [showArchived, setShowArchived] = React.useState(false);
  const [renaming, setRenaming] = React.useState<string | null>(null);
  const [listNowMs, setListNowMs] = React.useState(() => Date.now());
  const [forkError, setForkError] = React.useState<string | null>(null);
  const [toolsOpen, setToolsOpen] = React.useState(false);
  const [toolsView, setToolsView] = React.useState<'pages' | 'root'>('root');
  const [webSearch, setWebSearch] = React.useState(false);
  const [activeMode, setActiveMode] = React.useState<ComposeMode | null>(null);
  const [localConnectors, setLocalConnectors] = React.useState<
    readonly AgentConnectorManifest[] | null
  >(null);
  const [disabledConnectorIds, setDisabledConnectorIds] = React.useState<
    readonly string[]
  >([]);
  const [pendingThreadId, setPendingThreadId] = React.useState<string | null>(
    null
  );
  const [copy, setCopy] = React.useState<{ id: string; ok: boolean } | null>(
    null
  );
  const [tasks, setTasks] = React.useState(defaultTasks);
  const [plans, setPlans] = React.useState<Record<string, TaskPlan>>({});
  const [taskNotes, setTaskNotes] = React.useState<Record<string, string>>({});
  const [runsToday, setRunsToday] = React.useState<Record<string, number>>({});
  const [uncontrolledMemories, setUncontrolledMemories] =
    React.useState(defaultMemories);
  const [uncontrolledIncognito, setUncontrolledIncognito] =
    React.useState(defaultIncognito);
  const [editingMessageId, setEditingMessageId] = React.useState<string | null>(
    null
  );
  const [creatingPageId, setCreatingPageId] = React.useState<string | null>(
    null
  );
  const [defaultAutomations] = React.useState<WorkspaceAiAutomations>(() =>
    createDefaultWorkspaceAutomations(entityLabel)
  );
  const [studioSkillId, setStudioSkillId] = React.useState<string | null>(null);
  const promptEditorRef = React.useRef<PromptEditorHandle>(null);
  const threadRef = React.useRef<HTMLDivElement>(null);
  const renameInputRef = React.useRef<HTMLInputElement>(null);
  const fileInputRef = React.useRef<HTMLInputElement>(null);
  const objectUrlsRef = React.useRef(new Set<string>());
  const runRef = React.useRef<Readonly<{
    branchId: string;
    controller: AbortController;
    messageId: string;
    threadId: string;
  }> | null>(null);
  const stagedBranchesRef = React.useRef(
    new Map<
      string,
      Readonly<{
        branch: EditorBranch;
        editor: Editor;
        expectedRevisions: Readonly<Record<string, string>>;
      }>
    >()
  );
  const markdownEditor = useCreateEditor({ plugins: REPLY_MARKDOWN_PLUGINS });

  // A staged branch forks its page's editor, so leaving that page destroys it.
  // The pending card stays, and approving it after returning applies the edits afresh.
  React.useEffect(() => {
    const branches = stagedBranchesRef.current;

    for (const [messageId, entry] of branches) {
      if (entry.editor === editor) continue;

      entry.branch.destroy();
      branches.delete(messageId);
    }
  }, [activePageId, editor]);

  React.useEffect(() => {
    const branches = stagedBranchesRef.current;

    return () => {
      for (const entry of branches.values()) {
        entry.branch.destroy();
      }
      branches.clear();
    };
  }, []);

  React.useEffect(() => {
    const urls = objectUrlsRef.current;

    return () => {
      runRef.current?.controller.abort();
      for (const url of urls) URL.revokeObjectURL(url);
      urls.clear();
    };
  }, []);

  const automationConfig = automationsProp ?? defaultAutomations;
  const connectors = localConnectors ?? automationConfig.connectors;
  const setConnectors = (next: readonly AgentConnectorManifest[]) => {
    if (!onConnectorsChange) setLocalConnectors(next);
    onConnectorsChange?.(next);
  };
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
  const toggleOpenFromShortcut = React.useEffectEvent(() => setOpen(!open));

  React.useEffect(() => {
    if (embedded || openShortcut === false) return undefined;

    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.repeat ||
        event.getModifierState?.('AltGraph') ||
        isComposingKeyEvent(event) ||
        !isHotkey(openShortcut, event)
      ) {
        return;
      }
      event.preventDefault();
      toggleOpenFromShortcut();
    };

    window.addEventListener('keydown', onKeyDown);

    return () => window.removeEventListener('keydown', onKeyDown);
  }, [embedded, openShortcut]);
  const model = modelProp ?? uncontrolledModel;
  const selectModel = (next: string) => {
    if (modelProp === undefined) setUncontrolledModel(next);
    onModelChange?.(next);
  };
  const approvalMode = approvalModeProp ?? uncontrolledApprovalMode;
  const setApprovalMode = (next: WorkspaceAiApprovalMode) => {
    if (approvalModeProp === undefined) setUncontrolledApprovalMode(next);
    onApprovalModeChange?.(next);
  };
  const threads = threadsProp ?? uncontrolledThreads;
  // Stream chunks can land before the host re-renders with the last change, so
  // each update builds on the newest list rather than this render's copy.
  const threadsRef = React.useRef(threads);

  React.useLayoutEffect(() => {
    threadsRef.current = threads;
  }, [threads]);

  // Replies land after awaits, when the user may have switched pages and the
  // editor captured at send time is unmounted, so writes check the live page.
  const activePageIdRef = React.useRef(activePageId);
  const editorRef = React.useRef(editor);

  React.useLayoutEffect(() => {
    activePageIdRef.current = activePageId;
    editorRef.current = editor;
  }, [activePageId, editor]);

  const setThreads = (
    update: (
      current: readonly WorkspaceAiThread[]
    ) => readonly WorkspaceAiThread[]
  ) => {
    const next = update(threadsRef.current);

    threadsRef.current = next;
    if (threadsProp === undefined) setUncontrolledThreads(next);
    onThreadsChange?.(next);
  };
  const activeThreadId =
    activeThreadIdProp === undefined
      ? uncontrolledActiveThreadId
      : activeThreadIdProp;
  const setActiveThreadId = (next: string | null) => {
    if (activeThreadIdProp === undefined) setUncontrolledActiveThreadId(next);
    onActiveThreadIdChange?.(next);
  };
  const memories = memoriesProp ?? uncontrolledMemories;
  // Memory suggestions land after awaits, so merges build on the newest list.
  const memoriesRef = React.useRef(memories);

  React.useLayoutEffect(() => {
    memoriesRef.current = memories;
  }, [memories]);

  const setMemories = (next: readonly AgentMemoryEntry[]) => {
    memoriesRef.current = next;
    if (memoriesProp === undefined) setUncontrolledMemories(next);
    onMemoriesChange?.(next);
  };
  const incognito = incognitoProp ?? uncontrolledIncognito;
  const busy = pendingThreadId !== null;
  const activeThread =
    threads.find((thread) => thread.id === activeThreadId) ??
    threads.find((thread) => !thread.archivedAtMs) ??
    threads[0];
  const messages = activeThread ? branchMessages(activeThread) : [];
  // Turns in an Incognito chat stay ephemeral even after the toggle flips.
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
          isMemoryInScope(memory, {
            allowGlobalMemory: true,
            ownerId,
            projectId: null,
            tenantId,
          })
      );

  const parseReplyMarkdownBlocks = (raw: string): Value => {
    const trimmed = raw.trim();

    if (!trimmed) return [];

    const parsed = markdownParseSlice(markdownEditor, trimmed, {
      lossPolicy: 'allow',
    });

    if (
      parsed.ok &&
      isElementList(parsed.slice.content) &&
      parsed.slice.content.length > 0
    ) {
      return parsed.slice.content;
    }

    return trimmed
      .split(/\n{2,}/)
      .filter((paragraph) => paragraph.trim())
      .map((paragraph) => ({
        children: [{ text: paragraph }],
        type: 'paragraph',
      }));
  };

  const produceTaskRun: AgentTaskRunProducer = async ({ skill, task }) => {
    const reply = await readReply(
      respond({
        activeSkills: [skill],
        approvalMode: 'always-ask',
        context: await compile(activePageId, [], instructionIds, skillIds),
        memories: scopedMemories,
        model,
        page: activePage ?? null,
        query: `${task.name}\n\n${task.instructions}`,
        source: 'task',
      }),
      () => {}
    );

    return {
      blocks: parseReplyMarkdownBlocks(reply?.text ?? ''),
      toolCalls: [],
    };
  };
  const produce = automationConfig.produce ?? produceTaskRun;
  const automations = useAgentAutomations({
    connectors,
    // The drawer never calls `run`, so the preview editor stands in for no page.
    editor: editor ?? markdownEditor,
    onSkillsChange,
    onTasksChange,
    onToolOverridesChange,
    orgPolicy: automationConfig.orgPolicy,
    produce,
    skills: automationConfig.skills,
    tasks: automationConfig.tasks,
    toolOverrides: automationConfig.toolOverrides,
  });
  const toolDecision = (toolName: string) =>
    resolveToolOverride(automations.toolOverrides, toolName);
  const webSearchDenied = toolDecision('web_search') === 'deny';
  const studioSkill =
    automations.skills.find((skill) => skill.id === studioSkillId) ??
    automations.skills[0];
  const studioTask = automations.tasks.find(
    (task) => task.skillId === studioSkill?.id
  );
  const activeSkills = automations.skills.filter((skill) =>
    activeSkillIds.includes(skill.id)
  );

  const activateMode = (next: WorkspaceAiActionMode, toggle = false) => {
    if (next === 'connections') {
      openView('connections');
      return;
    }
    setActiveMode((current) => (toggle && current === next ? null : next));
    if (next === 'research' && !webSearchDenied) setWebSearch(true);
  };
  const promptSources: PromptContextSource[] = [
    {
      icon: <FileTextIcon />,
      id: 'pages',
      items: [
        ...(activePage && agentVisible(activePage)
          ? [pageItem(activePage, `Current ${entityTerms.singular}`)]
          : []),
        ...documentPages.map((page) => pageItem(page, entityTerms.Singular)),
      ],
      label: entityTerms.Plural,
    },
    ...(instructionPages.length > 0 || skillPages.length > 0
      ? [
          {
            icon: <ScrollTextIcon />,
            id: 'instructions',
            items: [
              ...instructionPages.map((page) => ({
                description: 'Instructions',
                label: page.title,
                ref: `instructions:${page.pageId}`,
              })),
              ...skillPages.map((page) => ({
                description: `Skill ${entityTerms.singular}`,
                label: page.trigger ?? page.title,
                ref: `skill-page:${page.pageId}`,
              })),
            ],
            label: 'Instructions & skills',
          },
        ]
      : []),
    ...(editor && !hideActivePageChip
      ? [
          {
            icon: <PilcrowIcon />,
            id: 'blocks',
            label: `Blocks in ${activePage?.title ?? `this ${entityTerms.singular}`}`,
            search: (query: string) => listPageBlocks(editor, query),
          },
        ]
      : []),
  ];
  const baseActionModes = getActionModes(entityLabel);
  const actionModes = modeDescriptions
    ? baseActionModes.map((mode) => {
        const description = modeDescriptions[mode.value];

        return description ? { ...mode, description } : mode;
      })
    : baseActionModes;
  const modeNames = new Set<string>(actionModes.map((mode) => mode.value));
  const hasActiveModeOrSkill = activeMode !== null || activeSkillIds.length > 0;
  const hasTargetPage = Boolean(
    (activePage && activeAttached) || attachedPageIds.length > 0
  );
  const availableSkills = automations.skills.filter(
    (skill) => skill.id !== 'page-brief' || hasTargetPage
  );
  const promptCommands: PromptCommand[] = [
    ...actionModes.map((mode) => ({
      description: mode.description,
      group: 'Modes',
      icon: mode.icon,
      label: mode.label,
      name: mode.value,
      onRun: () => activateMode(mode.value),
    })),
    ...(hasActiveModeOrSkill
      ? [
          {
            description: 'Turn off the active mode and skills',
            group: 'Modes',
            icon: <XIcon />,
            label: 'Clear mode',
            name: 'clear',
            onRun: () => {
              setActiveMode(null);
              setActiveSkillIds([]);
            },
          },
        ]
      : []),
    ...availableSkills
      .filter((skill) => !modeNames.has(skill.name) && skill.name !== 'clear')
      .map((skill) => ({
        ...(skill.description ? { description: skill.description } : {}),
        group: 'Skills',
        icon: <PlateAiIcon />,
        ...(skill.keywords ? { keywords: skill.keywords } : {}),
        label: skill.label,
        name: skill.name,
        onRun: () =>
          setActiveSkillIds((current) => toggleId(current, skill.id)),
      })),
  ];
  const promptSkills: PromptSkill[] = availableSkills.map((skill) => ({
    ...(skill.description ? { description: skill.description } : {}),
    group: skill.group ?? 'Skills',
    ...(skill.keywords ? { keywords: skill.keywords } : {}),
    label: skill.label,
    name: skill.name,
    ...(skill.template ? { template: skill.template } : {}),
  }));

  React.useEffect(() => {
    let cancelled = false;

    void Promise.all(
      tasks.map(
        async (task) =>
          [
            task.taskId,
            await planTask(task, {
              access,
              members,
              pages: contextPages,
              policy,
              runsToday: runsToday[task.taskId] ?? 0,
            }),
          ] as const
      )
    ).then((entries) => {
      if (!cancelled) setPlans(Object.fromEntries(entries));
    });

    return () => {
      cancelled = true;
    };
  }, [access, contextPages, members, policy, runsToday, tasks]);

  React.useEffect(() => {
    if (renaming) renameInputRef.current?.select();
  }, [renaming]);

  React.useEffect(() => {
    if (!copy) return undefined;

    const timer = setTimeout(() => setCopy(null), 1500);

    return () => clearTimeout(timer);
  }, [copy]);

  function compile(
    pageId: string | null,
    attached: readonly string[],
    instructions: readonly string[],
    skills: readonly string[]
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
      skillPageIds: skills,
    });
  }

  const applyOrBlock = (
    messageId: string,
    pageId: string,
    edits: readonly WorkspaceAiEdit[],
    target: Editor,
    replyMeta?: Readonly<{
      deliveryCeiling?: 'edit' | 'suggest';
      effectiveApprovalMode?: WorkspaceAiApprovalMode;
      reason?: string;
    }>
  ): Outcome => {
    const editRule = toolDecision('propose_edits');

    if (editRule === 'deny') {
      return { kind: 'blocked', reason: editsDeniedMessage(entityLabel) };
    }

    const resolution = resolveWorkspaceApproval(
      access,
      pageId,
      approvalMode,
      policy
    );

    if (!resolution.allowed) {
      return {
        kind: 'blocked',
        reason: formatWorkspaceAiBlockedReason(resolution.reason, entityLabel),
      };
    }
    if (resolution.capability === 'read-only') {
      return {
        kind: 'blocked',
        reason: `${agentName} can only read ${pageById(pageId)?.title ?? `this ${entityTerms.singular}`}.`,
      };
    }

    const effectiveMode = clampDelivery(
      resolution.editorAccess,
      replyMeta?.deliveryCeiling
    );

    const targetMounted =
      target === editorRef.current && pageId === activePageIdRef.current;
    const askedByToolPolicy = editRule === 'always-ask';
    // An Auto rule skips the approval mode's pause, but never a policy's.
    const autoResolution =
      editRule === 'auto'
        ? resolveWorkspaceApproval(access, pageId, 'auto', policy)
        : resolution;
    const requiresPreToolApproval =
      askedByToolPolicy ||
      replyMeta?.effectiveApprovalMode === 'always-ask' ||
      !autoResolution.allowed ||
      autoResolution.capability === 'read-only' ||
      autoResolution.requiresPreToolApproval;

    if (requiresPreToolApproval || !targetMounted) {
      if (targetMounted) {
        let confinedTarget: Editor | null = target;

        if (editLens !== 'allow-all') {
          try {
            const { root } = target.state;
            confinedTarget = createView(target, {
              lens: editLens,
              ...(root && root !== 'main' ? { root } : {}),
            });
          } catch {
            confinedTarget = null;
          }
        }

        if (confinedTarget) {
          const branch = createBranch(confinedTarget);
          const branchAgent = createEditorAgent(branch, {
            access: 'edit',
            authorId: access.agentId,
            lens: 'allow-all',
          });
          const staged = branchAgent.executeSync('editor_edit', {
            delivery: 'direct',
            edits: edits.map((edit) => ({ ...edit })),
          });
          branchAgent.dispose();

          if (staged.ok) {
            const expectedRevisions: Record<string, string> = {};

            for (const edit of edits) {
              expectedRevisions[edit.blockId] = edit.expectedRevision;
            }
            stagedBranchesRef.current.set(messageId, {
              branch,
              editor: target,
              expectedRevisions,
            });
          } else {
            branch.destroy();
          }
        }
      }

      return {
        ...(askedByToolPolicy ? { askedByToolPolicy } : {}),
        ...(replyMeta?.deliveryCeiling
          ? { deliveryCeiling: replyMeta.deliveryCeiling }
          : {}),
        edits,
        kind: 'pending',
        pageId,
        ...(replyMeta?.reason ? { reason: replyMeta.reason } : {}),
      };
    }

    const editAgent = createEditorAgent(target, {
      access: effectiveMode,
      authorId: access.agentId,
      lens: editLens,
    });
    const receipt = editAgent.executeSync('editor_edit', {
      delivery: effectiveMode === 'edit' ? 'direct' : 'suggest',
      edits: edits.map((edit) => ({ ...edit })),
      ...(replyMeta?.reason ? { reason: replyMeta.reason } : {}),
    });
    editAgent.dispose();

    if (!receipt.ok || receipt.kind !== 'write') {
      return {
        kind: 'blocked',
        reason: formatWorkspaceAiBlockedReason(
          receipt.ok ? undefined : receipt.reason,
          entityLabel
        ),
      };
    }

    return {
      count: receipt.affectedBlockIds.length,
      edits,
      kind: 'applied',
      mode: effectiveMode,
      pageId,
    };
  };

  const updateThread = (threadId: string, update: (thread: Thread) => Thread) =>
    setThreads((current) =>
      current.map((thread) =>
        thread.id === threadId ? update(thread) : thread
      )
    );

  const updateMessages = (
    threadId: string,
    branchId: string,
    update: (messages: readonly Message[]) => readonly Message[]
  ) =>
    updateThread(threadId, (thread) => ({
      ...thread,
      messagesByBranch: {
        ...thread.messagesByBranch,
        [branchId]: update(branchMessages(thread, branchId)),
      },
    }));

  const patchAiMessage = (
    threadId: string,
    branchId: string,
    messageId: string,
    update: (message: AiMessage) => AiMessage
  ) =>
    updateMessages(threadId, branchId, (current) =>
      current.map((message) =>
        message.id === messageId && message.role === 'ai'
          ? update(message)
          : message
      )
    );

  const toAttachment = (file: File): WorkspaceAiAttachment => {
    const image = file.type.startsWith('image/');
    const previewUrl = image ? URL.createObjectURL(file) : undefined;

    if (previewUrl) objectUrlsRef.current.add(previewUrl);

    return {
      file,
      id: newId(),
      kind: image ? 'image' : 'file',
      name: file.name,
      ...(previewUrl ? { previewUrl } : {}),
      size: file.size,
      type: file.type,
    };
  };

  const revokeAttachment = (attachment: WorkspaceAiAttachment) => {
    if (!attachment.previewUrl) return;
    URL.revokeObjectURL(attachment.previewUrl);
    objectUrlsRef.current.delete(attachment.previewUrl);
  };

  /**
   * Sends one turn. `base` with `branchId` re-runs a prompt: that branch is
   * reset to `base` before the turn. `raw` may hold composer mention and cite
   * tokens: `@` pages attach, `@` blocks quote into the prompt, `$` skills
   * join the turn, and the user message keeps the tokens as pills.
   */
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

    // `runRef` rather than `busy`, so a steer can send right after `stop()`.
    if ((!stripPromptTokens(prompt).trim() && !hasFiles) || runRef.current) {
      return;
    }

    const rerun = options.base !== undefined;
    const current = activeThread;
    // Incognito turns never land in a saved chat: a chat with messages hands
    // the turn to a fresh Incognito one.
    const fresh =
      !current ||
      (incognito &&
        !current.incognito &&
        (options.base ?? branchMessages(current)).length > 0);
    const chat = fresh
      ? createWorkspaceAiThread({ incognito, ownerId, tenantId })
      : current;

    if (fresh) {
      setThreads((list) => [chat, ...list]);
      setActiveThreadId(chat.id);
    } else if (incognito && !chat.incognito) {
      updateThread(chat.id, (thread) => ({ ...thread, incognito: true }));
    }

    const ephemeralTurn = incognito || Boolean(chat.incognito);
    const threadId = chat.id;
    const branchId = fresh
      ? chat.activeBranchId
      : (options.branchId ?? chat.activeBranchId);
    const prior = options.base ?? (fresh ? [] : branchMessages(chat, branchId));
    const history = prior.flatMap((message) =>
      message.text.trim()
        ? [
            {
              role:
                message.role === 'user'
                  ? ('user' as const)
                  : ('assistant' as const),
              text:
                message.role === 'user'
                  ? promptForModel(message.text)
                  : message.text,
            },
          ]
        : []
    );
    const mentionedPageIds = mentionRefs(prompt, 'page:');
    const pageId =
      activeAttached ||
      (!hideActivePageChip && mentionedPageIds.includes(activePageId))
        ? activePageId
        : null;
    const attached = dedupe([
      ...attachedPageIds,
      ...(options.pageIds ?? []),
      ...mentionedPageIds,
    ]).filter((id) => id !== pageId);
    const turnInstructionIds = dedupe([
      ...instructionIds,
      ...mentionRefs(prompt, 'instructions:'),
    ]);
    const turnSkillPageIds = dedupe([
      ...skillIds,
      ...mentionRefs(prompt, 'skill-page:'),
    ]);
    const skillNames = mentionRefs(prompt, 'skill:');
    const turnSkills = automations.skills.filter(
      (skill) =>
        activeSkillIds.includes(skill.id) || skillNames.includes(skill.name)
    );
    const target = editor;
    const quotedBlocks = target
      ? mentionRefs(prompt, 'block:').flatMap((blockId) => {
          const entry = nodesById(target, blockId);
          const text = entry ? nodeText(entry.node).trim() : '';

          return text ? [`- [${blockId}] ${clip(text, 600)}`] : [];
        })
      : [];
    const query = [
      promptForModel(prompt),
      quotedBlocks.length > 0 &&
        `Blocks referenced from ${activePage?.title ?? 'the active page'}:\n${quotedBlocks.join('\n')}`,
    ]
      .filter(Boolean)
      .join('\n\n');
    const turnMode = activeMode ?? undefined;
    const sentAttachments = rerun
      ? []
      : (options.files ?? []).map(toAttachment);
    const messageId = newId();
    const controller = new AbortController();
    const patch = (update: (message: AiMessage) => AiMessage) =>
      patchAiMessage(threadId, branchId, messageId, update);
    let streamed = '';

    runRef.current = { branchId, controller, messageId, threadId };
    if (!rerun) setAttachedPageIds(attached);
    updateThread(threadId, (thread) => ({
      ...thread,
      messagesByBranch: {
        ...thread.messagesByBranch,
        [branchId]: [
          ...(options.base ?? branchMessages(thread, branchId)),
          {
            attachments: sentAttachments.map(({ id, name }) => ({ id, name })),
            id: newId(),
            role: 'user',
            text: prompt,
          },
          {
            blocks: {},
            citations: [],
            context: '',
            id: messageId,
            ...(turnMode ? { mode: turnMode } : {}),
            outcome: { kind: 'answer' },
            role: 'ai',
            status: 'streaming',
            text: '',
            tools: [
              { id: 'editor_read', name: 'editor_read', status: 'running' },
            ],
            trace: [],
          },
        ],
      },
      title:
        thread.title ??
        (formatPromptTitle(prompt) || sentAttachments[0]?.name || 'New chat'),
      updatedAtMs: Date.now(),
    }));
    setPendingThreadId(threadId);

    const onStream = (event: WorkspaceAiStreamEvent) => {
      if (controller.signal.aborted) return;
      if (event.type === 'text-delta') {
        streamed += event.delta;
        patch((message) => ({ ...message, text: message.text + event.delta }));
      } else if (event.type === 'text') {
        streamed = event.text;
        patch((message) => ({ ...message, text: event.text }));
      } else if (event.type === 'tool') {
        patch((message) => ({
          ...message,
          tools: upsertTool(message.tools, event.tool),
        }));
      }
    };

    try {
      const workspaceSnapshot = (() => {
        if (!pageId || !target) return null;
        const readAgent = createEditorAgent(target, {
          authorId: access.agentId,
          lens: editLens,
          ...(recordProviders ? { recordProviders } : {}),
        });
        const readRes = readAgent.executeSync('editor_read', {});
        readAgent.dispose();
        return readRes.ok && readRes.kind === 'read'
          ? {
              blocks: readRes.blocks,
              recordRefs: readRes.recordRefs ?? [],
              revision: readRes.postRevision,
            }
          : {
              blocks: [],
              recordRefs: [],
              revision: readRes.postRevision,
            };
      })();
      const context = await compile(
        pageId,
        attached,
        turnInstructionIds,
        turnSkillPageIds
      );
      const readPageIds = dedupe([
        ...context.attachedPageIds,
        ...context.instructionPageIds,
        ...context.skillPageIds,
      ]);
      const filtered = context.sanitizedPatterns.length;

      patch((message) => ({
        ...message,
        context: [
          `Read ${plural(readPageIds.length, entityLabel)}`,
          filtered > 0 && `${plural(filtered, 'directive')} filtered`,
        ]
          .filter(Boolean)
          .join(' · '),
        tools: upsertTool(message.tools, {
          counts: {
            blocks: workspaceSnapshot?.blocks.length ?? 0,
            pages: readPageIds.length,
            records: workspaceSnapshot?.recordRefs.length ?? 0,
          },
          id: 'editor_read',
          items: [
            ...readPageIds.flatMap((id) => pageById(id)?.title ?? []),
            ...(filtered > 0
              ? [`${plural(filtered, 'directive')} filtered`]
              : []),
          ],
          name: 'editor_read',
          status: 'done',
        }),
      }));

      const reply = (await readReply(
        respond({
          activeConnectorIds,
          activeSkills: turnSkills,
          approvalMode,
          attachments: sentAttachments,
          ...(workspaceSnapshot
            ? {
                blocks: workspaceSnapshot.blocks,
                recordRefs: workspaceSnapshot.recordRefs,
                revision: workspaceSnapshot.revision,
              }
            : {}),
          connectors: activeConnectors,
          context,
          incognito: ephemeralTurn,
          memories: ephemeralTurn ? EMPTY_MEMORIES : scopedMemories,
          messages: history,
          ...(turnMode ? { mode: turnMode } : {}),
          model,
          onStream,
          page: pageId ? (pageById(pageId) ?? null) : null,
          query,
          signal: controller.signal,
          source: 'chat',
          threadId,
          toolOverrides: automations.toolOverrides,
          webSearch: (webSearch || turnMode === 'research') && !webSearchDenied,
        }),
        onStream,
        controller.signal
      )) ?? { text: streamed };

      if (controller.signal.aborted) return;

      const edits = reply.edits ?? [];
      const targeted = new Set(edits.map((edit) => edit.blockId));
      let outcome: Outcome = { kind: 'answer' };

      if (edits.length > 0) {
        outcome =
          pageId && target
            ? applyOrBlock(messageId, pageId, edits, target, {
                deliveryCeiling: reply.deliveryCeiling,
                effectiveApprovalMode: reply.effectiveApprovalMode,
                reason: reply.reason,
              })
            : {
                kind: 'blocked',
                reason: pageId
                  ? `Open the ${entityTerms.singular} to let me edit it.`
                  : `Attach the active ${entityTerms.singular} to let me edit it.`,
              };
      }

      // Incognito turns never keep memories, even ones a host suggests.
      const proposedMemories = ephemeralTurn
        ? []
        : (reply.proposedMemories ?? []);
      const known = new Set(memoriesRef.current.map((memory) => memory.id));
      const unseen = proposedMemories.filter((entry) => !known.has(entry.id));

      if (unseen.length > 0) setMemories([...unseen, ...memoriesRef.current]);

      patch((message) => ({
        ...message,
        blocks: Object.fromEntries(
          (workspaceSnapshot?.blocks ?? [])
            .filter((block) => targeted.has(block.id))
            .map((block) => [block.id, block.markdown])
        ),
        citations: reply.citations ?? [],
        ...(reply.effectiveApprovalMode
          ? { effectiveApprovalMode: reply.effectiveApprovalMode }
          : {}),
        outcome,
        ...(reply.pendingTools && reply.pendingTools.length > 0
          ? { pendingTools: reply.pendingTools }
          : {}),
        ...(proposedMemories.length > 0 ? { proposedMemories } : {}),
        status: 'done',
        text: reply.text || streamed || message.text,
        tools: finalizeAIToolActivities(
          (reply.tools ?? []).reduce(upsertTool, message.tools),
          { outcome: 'done' }
        ),
        trace: reply.trace ?? [],
      }));
    } catch {
      if (controller.signal.aborted) return;
      patch((message) => ({
        ...message,
        outcome: {
          kind: 'blocked',
          reason: `${agentName} could not answer. Try again.`,
        },
        status: 'done',
        tools: finalizeAIToolActivities(message.tools, { outcome: 'error' }),
      }));
    } finally {
      for (const item of sentAttachments) revokeAttachment(item);
      updateThread(threadId, (thread) => ({
        ...thread,
        updatedAtMs: Date.now(),
      }));
      if (runRef.current?.controller === controller) {
        runRef.current = null;
        setPendingThreadId(null);
      }
    }
  };

  const stop = () => {
    const run = runRef.current;

    if (!run) return;
    run.controller.abort();
    runRef.current = null;
    patchAiMessage(run.threadId, run.branchId, run.messageId, (message) => ({
      ...message,
      status: 'stopped',
      tools: finalizeAIToolActivities(message.tools, { outcome: 'aborted' }),
    }));
    setPendingThreadId(null);
    promptEditorRef.current?.focus();
  };

  const [shownAskId, setShownAskId] = React.useState<number | null>(null);

  if (pendingAsk && pendingAsk.id !== shownAskId) {
    setShownAskId(pendingAsk.id);
    setView('chat');
  }

  const resolvePending = (
    threadId: string,
    branchId: string,
    messageId: string,
    pending: Extract<Outcome, { kind: 'pending' }>,
    approve: boolean
  ) => {
    if (approve && (pending.pageId !== activePageId || !editor)) return;

    const stagedEntry = stagedBranchesRef.current.get(messageId);
    let outcome: Outcome;

    const discardStaged = () => {
      if (!stagedEntry) return;
      stagedEntry.branch.destroy();
      stagedBranchesRef.current.delete(messageId);
    };

    if (!approve) {
      discardStaged();
      outcome = { kind: 'blocked', reason: 'Skipped.' };
    } else if (toolDecision('propose_edits') === 'deny') {
      discardStaged();
      outcome = { kind: 'blocked', reason: editsDeniedMessage(entityLabel) };
    } else {
      const resolution = resolveWorkspaceApproval(
        access,
        pending.pageId,
        approvalMode,
        policy
      );

      if (!resolution.allowed || resolution.capability === 'read-only') {
        discardStaged();
        outcome = {
          kind: 'blocked',
          reason: resolution.allowed
            ? `${agentName} can only read ${pageById(pending.pageId)?.title ?? `this ${entityTerms.singular}`}.`
            : formatWorkspaceAiBlockedReason(resolution.reason, entityLabel),
        };
      } else {
        const effectiveMode = clampDelivery(
          resolution.editorAccess,
          pending.deliveryCeiling
        );
        const delivery = effectiveMode === 'edit' ? 'direct' : 'suggest';
        const receipt = applyPendingDrawerEdits({
          authorId: access.agentId,
          delivery,
          editLens,
          editor,
          edits: pending.edits,
          effectiveMode,
          entityLabel,
          reason: pending.reason,
          stagedEntry,
        });

        if (stagedEntry) {
          stagedEntry.branch.destroy();
          stagedBranchesRef.current.delete(messageId);
        }

        outcome =
          receipt.ok && receipt.kind === 'write'
            ? {
                count: receipt.affectedBlockIds.length,
                edits: pending.edits,
                kind: 'applied',
                mode: effectiveMode,
                pageId: pending.pageId,
              }
            : {
                kind: 'blocked',
                reason: formatWorkspaceAiBlockedReason(
                  receipt.ok ? undefined : receipt.reason,
                  entityLabel
                ),
              };
      }
    }

    patchAiMessage(threadId, branchId, messageId, (message) => ({
      ...message,
      outcome,
    }));
  };

  const resetQueueRef = React.useRef<() => void>(() => {});

  /** Opens a fresh chat; an Incognito chat being left is dropped for good. */
  const replaceActiveThread = (nextIncognito: boolean) => {
    const left = activeThread?.incognito ? activeThread.id : null;
    const thread = createWorkspaceAiThread({
      incognito: nextIncognito,
      ownerId,
      tenantId,
    });

    if (left && runRef.current?.threadId === left) stop();
    resetQueueRef.current();
    setThreads((current) => [
      thread,
      ...current.filter((item) => item.id !== left),
    ]);
    setActiveThreadId(thread.id);
  };

  /** Marks an empty chat to match `next`, or opens a fresh one. */
  const setIncognito = (next: boolean) => {
    if (incognitoProp === undefined) setUncontrolledIncognito(next);
    onIncognitoChange?.(next);
    if (!activeThread || Boolean(activeThread.incognito) === next) return;
    if (threadHasMessages(activeThread)) {
      replaceActiveThread(next);

      return;
    }

    updateThread(activeThread.id, ({ incognito: _incognito, ...thread }) =>
      next ? { ...thread, incognito: true } : thread
    );
  };

  const newChat = () => {
    setView('chat');
    setThreadsOpen(false);
    if (!activeThread || threadHasMessages(activeThread)) {
      replaceActiveThread(incognito);
    } else if (Boolean(activeThread.incognito) !== incognito) {
      setIncognito(incognito);
    }
  };

  const selectThread = (threadId: string) => {
    if (threadId !== activeThread?.id) {
      const left = activeThread?.incognito ? activeThread.id : null;

      if (left && runRef.current?.threadId === left) stop();
      resetQueueRef.current();
      if (left) {
        setThreads((current) => current.filter((item) => item.id !== left));
      }
      // Saved chats are never Incognito, so opening one leaves Incognito.
      if (incognito) {
        if (incognitoProp === undefined) setUncontrolledIncognito(false);
        onIncognitoChange?.(false);
      }
    }
    setActiveThreadId(threadId);
    setThreadsOpen(false);
    setView('chat');
  };

  /** Moves off `threadId` when it is open, to the newest other chat or a new one. */
  const leaveThread = (threadId: string) => {
    if (activeThread?.id !== threadId) return;

    if (runRef.current?.threadId === threadId) stop();
    resetQueueRef.current();

    const next = threadsRef.current.find(
      (thread) => thread.id !== threadId && !thread.archivedAtMs
    );

    if (next) {
      setActiveThreadId(next.id);
      return;
    }

    const thread = createWorkspaceAiThread({ incognito, ownerId, tenantId });

    setThreads((current) => [thread, ...current]);
    setActiveThreadId(thread.id);
  };

  const renameThread = (threadId: string, title: string) => {
    const next = title.trim();

    setRenaming(null);
    if (!next) return;
    updateThread(threadId, (thread) =>
      thread.title === next
        ? thread
        : { ...thread, title: next, updatedAtMs: Date.now() }
    );
  };

  const togglePin = (threadId: string) =>
    updateThread(threadId, (thread) => ({
      ...thread,
      pinnedAtMs: thread.pinnedAtMs ? null : Date.now(),
    }));

  const toggleArchive = (threadId: string) => {
    const archived = threadsRef.current.find(
      (thread) => thread.id === threadId
    )?.archivedAtMs;

    updateThread(threadId, (thread) => ({
      ...thread,
      archivedAtMs: archived ? null : Date.now(),
    }));
    if (!archived) leaveThread(threadId);
  };

  const deleteThread = (threadId: string) => {
    if (runRef.current?.threadId === threadId) stop();
    setThreads((current) => current.filter((thread) => thread.id !== threadId));
    leaveThread(threadId);
    onDeleteThread?.(threadId);
  };

  const copyThreadLink = async (threadId: string) => {
    if (onCopyThreadLink) {
      onCopyThreadLink(threadId);
      return;
    }

    const copyId = `link:${threadId}`;

    try {
      await navigator.clipboard.writeText(threadLink(threadId));
      setCopy({ id: copyId, ok: true });
    } catch {
      setCopy({ id: copyId, ok: false });
    }
  };

  const shareThread = (threadId: string) => {
    if (onShareThread) onShareThread(threadId);
    else void copyThreadLink(threadId);
  };

  /** Forks the open branch after `fromMessageId` holding `seed`, then opens it. */
  const forkActiveBranch = (
    fromMessageId: string,
    seed: readonly Message[],
    onForked: (branchId: string) => void
  ) => {
    if (!activeThread) return;

    const fork: { result?: ReturnType<typeof forkThreadBranch> } = {};

    updateThread(activeThread.id, (thread) => {
      const parent = thread.branches.find(
        (branch) => branch.id === thread.activeBranchId
      );

      if (!parent) return thread;

      const result = forkThreadBranch(thread.branches, {
        artifactState: { kind: 'none' },
        branchId: `${thread.id}-branch-${thread.branches.length + 1}`,
        forkedFromMessageId: fromMessageId,
        incognito: ephemeral,
        label: `Branch ${thread.branches.length}`,
        nowMs: Date.now(),
        ownerId: parent.ownerId,
        parentBranchId: parent.id,
        projectId: parent.projectId,
        tenantId: parent.tenantId,
        threadId: thread.id,
      });

      fork.result = result;

      return result.ok
        ? {
            ...thread,
            activeBranchId: result.branch.id,
            branches: result.branches,
            messagesByBranch: {
              ...thread.messagesByBranch,
              [result.branch.id]: seed,
            },
          }
        : thread;
    });

    if (!fork.result) return;
    if (!fork.result.ok) {
      setForkError(fork.result.reason);

      return;
    }
    setForkError(null);
    onForked(fork.result.branch.id);
  };

  const forkBranch = () => {
    const last = messages.at(-1);

    if (last) forkActiveBranch(last.id, messages, () => setThreadsOpen(false));
  };

  /**
   * Runs `text` in place of the prompt at `userIndex`. Saved chats keep the
   * earlier answer on its own branch; the first prompt and Incognito chats
   * replace it.
   */
  const rerun = (userIndex: number, text: string) => {
    const previous = messages[userIndex - 1];
    const base = messages.slice(0, userIndex);

    if (!activeThread || busy) return;

    setEditingMessageId(null);

    const run = (branchId: string) => void send(text, { base, branchId });

    if (!ephemeral && previous) forkActiveBranch(previous.id, base, run);
    else run(activeThread.activeBranchId);
  };

  /** Re-runs the prompt before the reply at `index`. */
  const retry = (index: number) => {
    let userIndex = -1;
    for (let i = Math.min(index - 1, messages.length - 1); i >= 0; i -= 1) {
      if (messages[i]?.role === 'user') {
        userIndex = i;
        break;
      }
    }
    const prompt = messages[userIndex];

    if (prompt?.role === 'user') rerun(userIndex, prompt.text);
  };

  const runMemoryAction = (action: MemoryPanelAction) =>
    setMemories(
      applyMemoryAction(memoriesRef.current, action, {
        nowMs: Date.now(),
        ownerId,
        ...(activeThread
          ? {
              sourceLabel: activeThread.title ?? 'New chat',
              sourceThreadId: activeThread.id,
            }
          : {}),
        tenantId,
      })
    );

  const resolveToolProposal = async (
    messageId: string,
    proposal: WorkspaceAiToolProposal,
    decision: 'approve' | 'skip'
  ) => {
    if (!activeThread) return;

    const threadId = activeThread.id;
    const branchId = activeThread.activeBranchId;
    const record = (state: ToolProposalState) =>
      patchAiMessage(threadId, branchId, messageId, (message) => ({
        ...message,
        toolResults: { ...message.toolResults, [proposal.id]: state },
      }));

    if (decision === 'skip') {
      record({ status: 'skipped' });
      void onResolveToolProposal?.(proposal, 'skip');

      return;
    }
    if (toolDecision(proposal.toolName) === 'deny') {
      record({
        detail: `${proposal.toolName} is set to Deny in Workspace tools.`,
        status: 'blocked',
      });

      return;
    }
    if (!onResolveToolProposal) {
      record({ detail: 'This workspace cannot run tools.', status: 'blocked' });

      return;
    }

    record({ status: 'running' });
    try {
      const result = await onResolveToolProposal(proposal, 'approve');

      record(
        result && !result.ok
          ? {
              detail: result.detail ?? 'The tool did not run.',
              status: 'blocked',
            }
          : {
              ...(result?.detail ? { detail: result.detail } : {}),
              ...(result?.pageId ? { pageId: result.pageId } : {}),
              status: 'approved',
            }
      );
    } catch {
      record({
        detail: 'The tool could not run. Try again.',
        status: 'blocked',
      });
    }
  };

  const createPageFromReply = async (message: AiMessage, title: string) => {
    if (!activeThread || !onCreatePage || creatingPageId) return;

    const threadId = activeThread.id;
    const branchId = activeThread.activeBranchId;

    setCreatingPageId(message.id);
    try {
      const created = await onCreatePage({ markdown: message.text, title });

      if (created) {
        patchAiMessage(threadId, branchId, message.id, (current) => ({
          ...current,
          createdPage: {
            pageId: created.pageId,
            title: created.title ?? title,
          },
        }));
      }
    } catch {
      // The host reports the failure; the button stays so the user can retry.
    } finally {
      setCreatingPageId(null);
    }
  };

  const copyText = async (messageId: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopy({ id: messageId, ok: true });
    } catch {
      setCopy({ id: messageId, ok: false });
    }
  };

  /** Inserts `blocks` below the selection; `false` when the page refuses them. */
  const insertBlocks = (blocks: Value) => {
    if (!editor || blocks.length === 0) return false;

    const block = nodesBlock(editor);
    const at = [block ? (block[1][0] ?? 0) + 1 : childrenGet(editor).length];

    try {
      editor.update((tx) => {
        nodesInsert(tx, blocks, { at });
      });
    } catch {
      // The page's schema lacks a block type the reply uses.
      return false;
    }

    return true;
  };

  const jumpToCitation = (citation: PromptInlineCitation) => {
    if (citation.kind === 'web') {
      if (!citation.url) return;
      if (onOpenPage) onOpenPage(citation.url);
      else window.open(citation.url, '_blank', 'noopener,noreferrer');

      return;
    }
    if (!citation.pageId) return;

    const anchor: WorkspaceAiPageAnchor = {
      ...(citation.blockId ? { blockId: citation.blockId } : {}),
      ...((citation.quote ?? citation.snippet)
        ? { quote: citation.quote ?? citation.snippet }
        : {}),
    };

    if (
      citation.pageId === activePageId &&
      editor &&
      jumpToEditorBlockAnchor(editor, anchor)
    ) {
      return;
    }
    if (anchor.blockId || anchor.quote) onOpenPage?.(citation.pageId, anchor);
    else onOpenPage?.(citation.pageId);
  };

  const jumpToCite = (cite: PromptCite) => {
    if (cite.source === 'document' && editor) {
      jumpToEditorBlockAnchor(editor, {
        ...(cite.blockId ? { blockId: cite.blockId } : {}),
        quote: cite.text,
      });

      return;
    }
    scrollAndHighlightCite(threadRef.current, cite);
  };

  /** Quotes the page editor's selection into the composer as a cite chip. */
  const quotePageSelection = () => {
    const selection = editor ? selectionGet(editor) : undefined;

    setToolsOpen(false);
    if (!editor || !selection || rangeIsCollapsed(selection)) return;

    const text = textString(editor, selection).trim();
    const selector = createPromptCiteSelector(text, 0, text.length);
    const block = childrenGet(editor)[rangeEdges(selection)[0].path[0] ?? -1];

    if (!selector) return;
    promptEditorRef.current?.cite({
      ...selector,
      ...(isElementNode(block) && typeof block.id === 'string'
        ? { blockId: block.id }
        : {}),
      label: activePage?.title ?? entityTerms.Singular,
      source: 'document',
      sourceId: activePageId,
    });
  };

  const pendingMentionRef = React.useRef(false);

  React.useEffect(() => {
    if (!toolsOpen && pendingMentionRef.current) {
      pendingMentionRef.current = false;
      promptEditorRef.current?.insertText('@', { typed: true });
    }
  }, [toolsOpen]);

  /** Focuses the composer and opens its `@` page menu imperatively. */
  const startMention = () => {
    setToolsView('root');
    if (toolsOpen) {
      pendingMentionRef.current = true;
      setToolsOpen(false);
    } else {
      promptEditorRef.current?.insertText('@', { typed: true });
    }
  };

  const promptQueue = usePromptComposer({
    status: busy ? 'streaming' : 'ready',
    onFocus: () => promptEditorRef.current?.focus(),
    onSend: (item, steer) => {
      if (steer) stop();
      void send(item.message, {
        files: promptAttachmentFiles(item.attachments),
      });
    },
  });
  React.useLayoutEffect(() => {
    resetQueueRef.current = promptQueue.reset;
  });
  const { draft, setDraft } = promptQueue;

  const handledAskIdRef = React.useRef<number | null>(null);
  const sendPendingAsk = React.useEffectEvent(
    (ask: NonNullable<typeof pendingAsk>) => {
      onPendingAskHandled?.(ask.id);

      if (ask.mode === 'draft') {
        promptQueue.setDraft(ask.query);
        promptEditorRef.current?.focus();

        return;
      }

      void send(ask.query, { pageIds: ask.pageIds });
    }
  );

  React.useEffect(() => {
    if (!pendingAsk || busy || handledAskIdRef.current === pendingAsk.id) {
      return;
    }

    handledAskIdRef.current = pendingAsk.id;
    sendPendingAsk(pendingAsk);
  }, [busy, pendingAsk]);
  const attachments: readonly WorkspaceAiAttachment[] = React.useMemo(
    () =>
      promptQueue.attachments.flatMap((item): WorkspaceAiAttachment[] => {
        if (!item.file) return [];
        const image = item.mimeType.startsWith('image/');
        return [
          {
            file: item.file,
            id: item.id,
            kind: image ? 'image' : 'file',
            name: item.name,
            ...(item.dataUrl ? { previewUrl: item.dataUrl } : {}),
            size: item.sizeBytes,
            type: item.mimeType,
          },
        ];
      }),
    [promptQueue.attachments]
  );

  const insertText = (text: string) => {
    if (onInsertText) {
      onInsertText(text);
      return;
    }
    if (!editor) return;

    const block = nodesBlock(editor);
    const at = [block ? (block[1][0] ?? 0) + 1 : childrenGet(editor).length];
    const parsedBlocks = parseReplyMarkdownBlocks(text);

    if (parsedBlocks.length === 0) return;

    try {
      editor.update((tx) => {
        nodesInsert(tx, parsedBlocks, { at });
      });
    } catch {
      editor.update((tx) => {
        nodesInsert(
          tx,
          text
            .split(/\n{2,}/)
            .filter((paragraph) => paragraph.trim())
            .map((paragraph) => ({
              children: [{ text: paragraph }],
              type: 'paragraph',
            })),
          { at }
        );
      });
    }
  };

  const addFiles = (files: FileList | readonly File[] | null) => {
    if (!files || files.length === 0) return;

    void promptQueue.addFiles(files);
  };

  const removeAttachment = (attachment: WorkspaceAiAttachment) => {
    promptQueue.removeAttachment(attachment.id);
  };

  const editInstructions = (pageId: string, markdown: string) =>
    setEditedMarkdown((current) => ({ ...current, [pageId]: markdown }));

  const openView = (next: WorkspaceAiView) => {
    setView(next);
    setToolsOpen(false);
    setToolsView('root');
    setThreadsOpen(false);
  };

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

  const pinLinkedPages = async (task: ScheduledAiTask) => {
    const linked = [...task.instructionPageIds, ...task.skillPageIds].flatMap(
      (id) => pageById(id) ?? []
    );
    const digests = await Promise.all(
      linked.map(async (page) => ({
        contentSha256: await computeWorkspacePageContentSha256(page),
        kind:
          page.kind === 'skill'
            ? ('skill' as const)
            : ('instructions' as const),
        pageId: page.pageId,
        revision: page.revision,
      }))
    );

    setTasks((current) =>
      current.map((item) =>
        item.taskId === task.taskId
          ? {
              ...item,
              pinnedContextDigests: digests,
              revision: item.revision + 1,
            }
          : item
      )
    );
    setTaskNotes((current) => ({
      ...current,
      [task.taskId]: `Approved ${plural(digests.length, `linked ${entityTerms.singular}`)}.`,
    }));
  };

  const runPreview = async (task: ScheduledAiTask) => {
    const note = (text: string) =>
      setTaskNotes((current) => ({ ...current, [task.taskId]: text }));
    const plan = await planTask(task, {
      access,
      members,
      pages: contextPages,
      policy,
      runsToday: runsToday[task.taskId] ?? 0,
    });

    if (!plan.allowed) {
      note(plan.reason);
      return;
    }
    if (task.targetPageId !== activePageId || !editor) {
      note(
        `Open ${pageById(task.targetPageId)?.title ?? `the target ${entityTerms.singular}`} to preview this run.`
      );
      return;
    }

    const target = editor;
    const context = await compile(
      task.targetPageId,
      task.attachedPageIds,
      task.instructionPageIds,
      task.skillPageIds
    );
    const taskReadAgent = createEditorAgent(target, {
      authorId: access.agentId,
      lens: editLens,
      ...(recordProviders ? { recordProviders } : {}),
    });
    const taskReadRes = taskReadAgent.executeSync('editor_read', {});
    taskReadAgent.dispose();
    const workspaceSnapshot =
      taskReadRes.ok && taskReadRes.kind === 'read'
        ? {
            blocks: taskReadRes.blocks,
            recordRefs: taskReadRes.recordRefs ?? [],
            revision: taskReadRes.postRevision,
          }
        : {
            blocks: [],
            recordRefs: [],
            revision: taskReadRes.postRevision,
          };
    const reply = await readReply(
      respond({
        approvalMode: task.approvalMode,
        blocks: workspaceSnapshot.blocks,
        context,
        model,
        page: pageById(task.targetPageId) ?? null,
        query: task.prompt,
        recordRefs: workspaceSnapshot.recordRefs,
        revision: workspaceSnapshot.revision,
        source: 'task',
      }),
      () => {}
    );

    if (
      editorRef.current !== target ||
      activePageIdRef.current !== task.targetPageId
    ) {
      note(
        `Open ${pageById(task.targetPageId)?.title ?? `the target ${entityTerms.singular}`} to preview this run.`
      );
      return;
    }

    const count = applyWorkspaceAiEdits(target, reply?.edits ?? [], {
      access: 'suggest',
      authorId: access.agentId,
      lens: editLens,
      mode: 'suggest',
      ...(reply?.reason ? { reason: reply.reason } : {}),
    });

    setRunsToday((current) => ({
      ...current,
      [task.taskId]: (current[task.taskId] ?? 0) + 1,
    }));
    note(
      `Preview proposed ${plural(count, 'tracked change')}. Scheduled runs will ${
        plan.effectiveAccess === 'edit' ? 'edit directly' : 'suggest'
      }.`
    );
  };

  // Incognito chats are never saved, so they stay out of the chat history.
  const savedThreads = threads.filter((thread) => !thread.incognito);
  const archivedThreads = savedThreads.filter((thread) => thread.archivedAtMs);
  const threadQueryText = threadQuery.trim().toLowerCase();
  const matchesQuery = (thread: Thread) =>
    (thread.title ?? 'New chat').toLowerCase().includes(threadQueryText);
  const threadGroups = groupThreads(
    savedThreads.filter(
      (thread) => !thread.archivedAtMs && matchesQuery(thread)
    ),
    listNowMs
  );
  const shownArchived = archivedThreads.filter(matchesQuery);
  const hasMessages = messages.length > 0;
  // An empty or Incognito chat is not saved, so it has no link or state to keep.
  const threadSaved = hasMessages && !activeThread?.incognito;
  const branchIndex =
    activeThread?.branches.findIndex(
      (branch) => branch.id === activeThread.activeBranchId
    ) ?? -1;
  const selectBranch = (branchId: string) =>
    activeThread &&
    updateThread(activeThread.id, (thread) => ({
      ...thread,
      activeBranchId: branchId,
    }));
  const linkCopy =
    activeThread && copy?.id === `link:${activeThread.id}` ? copy : null;
  const branches =
    activeThread?.branches.map((branch) => ({
      ...branch,
      turnCount: branchMessages(activeThread, branch.id).filter(
        (message) => message.role === 'user'
      ).length,
    })) ?? [];

  // Full screen with nothing said yet centers the composer under a headline.
  const hero = layoutMode === 'fullscreen' && messages.length === 0;
  const activeModeOption = actionModes.find(
    (mode) => mode.value === activeMode
  );

  return {
    access,
    actionModes,
    activateMode,
    activeAttached,
    activeConnectorIds,
    activeConnectors,
    activeMode,
    activeModeOption,
    activeModel,
    activePage,
    activePageId,
    activeSkillIds,
    activeSkills,
    activeThread,
    addFiles,
    agentAccess,
    agentName,
    approvalMode,
    archivedThreads,
    attachedPageIds,
    attachments,
    automationConfig,
    automations,
    branchIndex,
    branches,
    busy,
    canReadPage,
    capability,
    className,
    connectors,
    contextGroups,
    contextPages,
    copy,
    copyText,
    copyThreadLink,
    createPageFromReply,
    creatingPageId,
    deleteThread,
    demoBadge,
    detachedPageId,
    documentPages,
    draft,
    editInstructions,
    editingMessageId,
    editingPage,
    editor,
    embedded,
    entityLabel,
    ephemeral,
    fileInputRef,
    filteredDirectives,
    forkActiveBranch,
    forkBranch,
    forkError,
    hasMessages,
    headerLeading,
    hero,
    hideActivePageChip,
    incognito,
    insertBlocks,
    insertText,
    instructionIds,
    instructionPages,
    jumpToCitation,
    jumpToCite,
    layoutMode,
    linkCopy,
    listNowMs,
    markdownEditor,
    memories,
    messages,
    model,
    models,
    newChat,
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
    ownerId,
    pageById,
    pinLinkedPages,
    plans,
    produce,
    promptCommands,
    promptEditorRef,
    promptQueue,
    promptSkills,
    promptSources,
    quotePageSelection,
    removeAttachment,
    renameInputRef,
    renameThread,
    renaming,
    resolvePending,
    resolveToolProposal,
    retry,
    rerun,
    runMemoryAction,
    runPreview,
    savedThreads,
    searchOpen,
    searchShortcut,
    selectBranch,
    selectModel,
    selectThread,
    send,
    setActiveMode,
    setActiveSkillIds,
    setApprovalMode,
    setAttachedPageIds,
    setConnectors,
    setDetachedPageId,
    setDraft,
    setEditingMessageId,
    setEditingPageId,
    setIncognito,
    setInstructionIds,
    setListNowMs,
    setOpen,
    setRenaming,
    setShowArchived,
    setSkillIds,
    setStudioSkillId,
    setThreadQuery,
    setThreadsOpen,
    setToolsOpen,
    setToolsView,
    setWebSearch,
    shareThread,
    showArchived,
    shownArchived,
    skillIds,
    skillPages,
    startMention,
    stop,
    studioSkill,
    studioTask,
    taskNotes,
    tasks,
    tenantId,
    threadGroups,
    threadQuery,
    threadRef,
    threadSaved,
    threadsOpen,
    toggleArchive,
    toggleConnector,
    togglePin,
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
