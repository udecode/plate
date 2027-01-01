'use client';

import type { Plugin } from 'platejs';
import type { AgentMemoryEntry, ThreadBranchNode } from 'platejs/agent/memory';
import type { WorkspaceAiApprovalMode } from 'platejs/agent/policy';
import {
  type AgentConnectorManifest,
  type AgentSkillSpec,
  createWorkspaceAiSessionRuntime,
  type OrgAutomationManagedPolicy,
  type ScheduledAgentTaskSpec,
  type ScheduledAiTask,
  type ToolGovernanceDecision,
  type WorkspaceAiToolsBundle,
  type WorkspaceAiToolsField,
  type WorkspaceContextPage,
} from 'platejs/agent/runs';
import type { AIVisibilityLens } from 'platejs/ai';
import type { Editor } from 'platejs/react';
import * as React from 'react';

import {
  DEFAULT_WORKSPACE_AI_MODELS,
  type StarterPrompt,
  type WorkspaceAiActionMode,
  type WorkspaceAiAutomations,
  type WorkspaceAiConnectorTestResult,
  type WorkspaceAiLayoutMode,
  type WorkspaceAiMember,
  type WorkspaceAiModelOption,
  type WorkspaceAiPageAnchor,
  type WorkspaceAiRespond,
  type WorkspaceAiTaskRunProducer,
  type WorkspaceAiThread,
  type WorkspaceAiToolProposal,
  type WorkspaceAiView,
  type WorkspaceEntityLabel,
  createDefaultWorkspaceAutomations,
  createWorkspaceAiThread,
} from '@/registry/components/editor/workspace-ai-drawer-model';
import type {
  WorkspaceAiAccessModel,
  WorkspaceAiPolicy,
} from '@/registry/components/editor/workspace-ai-drawer-shell';

export type WorkspaceAiDrawerTools = WorkspaceAiToolsBundle<
  AgentConnectorManifest,
  AgentMemoryEntry,
  AgentSkillSpec,
  ScheduledAgentTaskSpec,
  ToolGovernanceDecision
>;

/**
 * Single domain and persistence session contract consumed by `<WorkspaceAiDrawer session={session} />`.
 * Satisfied directly by `useWorkspaceAiSession` (Space/Paper) and `useLocalWorkspaceAiSession` (demos/tests).
 */
export type WorkspaceAiDrawerSession = Readonly<{
  access: WorkspaceAiAccessModel;
  activePageId: string;
  activeThreadId?: string | null;
  approvalMode: WorkspaceAiApprovalMode;
  canReadPage?: (pageId: string) => boolean;
  defaultPages: readonly WorkspaceContextPage[];
  deleteThread: (threadId: string) => void;
  editLens?: AIVisibilityLens;
  editor: Editor | null;
  incognito?: boolean;
  members: Readonly<Record<string, WorkspaceAiMember>>;
  model: string;
  orgPolicy?: OrgAutomationManagedPolicy;
  ownerId?: string;
  policy?: WorkspaceAiPolicy;
  produceTaskRun?: WorkspaceAiTaskRunProducer;
  readRecordRefs?: (editor: Editor) => readonly unknown[];
  resolveToolProposal?: (
    proposal: WorkspaceAiToolProposal,
    decision: 'approve' | 'skip'
  ) =>
    | Promise<Readonly<{
        detail?: string;
        ok: boolean;
        pageId?: string;
      }> | void>
    | Readonly<{
        detail?: string;
        ok: boolean;
        pageId?: string;
      }>
    | void;
  respond: WorkspaceAiRespond;
  setActiveThreadId?: (threadId: string | null) => void;
  setApprovalMode?: (mode: WorkspaceAiApprovalMode) => void;
  setIncognito?: (incognito: boolean) => void;
  setModel?: (modelId: string) => void;
  setThreads: (
    next:
      | ((
          current: readonly WorkspaceAiThread[]
        ) => readonly WorkspaceAiThread[])
      | readonly WorkspaceAiThread[]
  ) => void;
  shownThreads?: readonly WorkspaceAiThread[];
  testConnector?: (
    connector: AgentConnectorManifest
  ) => Promise<WorkspaceAiConnectorTestResult>;
  threads: readonly WorkspaceAiThread[];
  tools: WorkspaceAiDrawerTools;
  updateTools: <TField extends WorkspaceAiToolsField>(
    field: TField,
    value: WorkspaceAiDrawerTools[TField]
  ) => void;
  usingFallback?: boolean;
}>;

export type WorkspaceAiBranchTreeSlotProps = Readonly<{
  activeBranchId: string;
  branches: readonly ThreadBranchNode[];
  className?: string;
  incognito: boolean;
  onSelectBranch: (branchId: string) => void;
}>;

export type WorkspaceAiMemoryPanelSlotProps = Readonly<{
  incognito: boolean;
  memories: readonly AgentMemoryEntry[];
  onMemoriesChange: (memories: readonly AgentMemoryEntry[]) => void;
  ownerId: string;
  sourceLabel?: string;
  sourceThreadId?: string;
  tenantId: string;
}>;

export type WorkspaceAiSkillStudioSlotProps = Readonly<{
  connectors: readonly AgentConnectorManifest[];
  executionMode: ScheduledAgentTaskSpec['executionMode'];
  onPinDigest: (digest: string) => void;
  onSkillChange: (skill: AgentSkillSpec) => void;
  onToolOverrideChange: (
    toolName: string,
    decision: ToolGovernanceDecision
  ) => void;
  orgPolicy: OrgAutomationManagedPolicy;
  pinnedDigestSha256?: string;
  skill: AgentSkillSpec;
  toolOverrides: Readonly<Record<string, ToolGovernanceDecision>>;
}>;

export type WorkspaceAiDeckPresenterSlotProps = Readonly<{
  /** A throwaway editor that holds the reply's slides. */
  editor: Editor;
  onClose: () => void;
  /** Static plugins that render the slides the way the chat renders replies. */
  presentation: readonly Plugin[];
}>;

export type WorkspaceAiScheduledTasksSlotProps = Readonly<{
  connectors: readonly AgentConnectorManifest[];
  editor: Editor;
  onSkillsChange: (skills: readonly AgentSkillSpec[]) => void;
  onTasksChange: (tasks: readonly ScheduledAgentTaskSpec[]) => void;
  onToolOverridesChange: (
    toolOverrides: Readonly<Record<string, ToolGovernanceDecision>>
  ) => void;
  orgPolicy: OrgAutomationManagedPolicy;
  produce: WorkspaceAiTaskRunProducer;
  skills: readonly AgentSkillSpec[];
  tasks: readonly ScheduledAgentTaskSpec[];
  toolOverrides: Readonly<Record<string, ToolGovernanceDecision>>;
}>;

/**
 * Optional extension slots that decouple `WorkspaceAiDrawer` from `agent-memory.tsx`,
 * `agent-automations.tsx` and `deck-presenter.tsx`. Wire `workspaceAiExtensionSlots`
 * for the full demo UI.
 */
export type WorkspaceAiDrawerSlots = Readonly<{
  renderBranchTree?: (props: WorkspaceAiBranchTreeSlotProps) => React.ReactNode;
  /** Shows "Present" on slide replies and renders them full screen. */
  renderDeckPresenter?: (
    props: WorkspaceAiDeckPresenterSlotProps
  ) => React.ReactNode;
  renderMemoryPanel?: (
    props: WorkspaceAiMemoryPanelSlotProps
  ) => React.ReactNode;
  renderScheduledTasks?: (
    props: WorkspaceAiScheduledTasksSlotProps
  ) => React.ReactNode;
  renderSkillStudio?: (
    props: WorkspaceAiSkillStudioSlotProps
  ) => React.ReactNode;
}>;

export type WorkspaceAiDrawerProps = Readonly<{
  agentName?: string;
  className?: string;
  defaultInstructionPageIds?: readonly string[];
  defaultOpen?: boolean;
  defaultSkillPageIds?: readonly string[];
  /** Legacy scheduled-task previews listed above the Tasks panel. */
  defaultTasks?: readonly ScheduledAiTask[];
  /** Small note under the composer, such as "Demo preview". */
  demoBadge?: React.ReactNode;
  /** Fills its container and drops the floating launcher. */
  embedded?: boolean;
  /** Optional subtitle in the empty chat state when no mode is active. */
  emptyDescription?: React.ReactNode;
  /** Entity noun used in copy (`'page'` for wikis, `'document'` for paginated docs). Defaults to `'page'`. */
  entityLabel?: WorkspaceEntityLabel;
  /** Optional leading control in the drawer header, such as a sidebar toggle on full-page chat. */
  headerLeading?: React.ReactNode;
  /** Hides capability mode chips and slash mode entries (e.g. local guest preview). */
  hideActionModes?: boolean;
  /** Hides the active page chip, such as when `activePageId` is not a real page. */
  hideActivePageChip?: boolean;
  /** How the host shows the drawer; `fullscreen` centers the chat column. */
  layoutMode?: WorkspaceAiLayoutMode;
  /** Optional per-mode tooltip and slash-command descriptions overriding the built-in copy. */
  modeDescriptions?: Readonly<Partial<Record<WorkspaceAiActionMode, string>>>;
  models?: readonly WorkspaceAiModelOption[];
  /** Replaces the default copy, which puts the page URL with `?chat=<id>` on the clipboard. */
  onCopyThreadLink?: (threadId: string) => void;
  /** Shows "Create page" on replies; resolves with the new page to open. */
  onCreatePage?: (
    payload: Readonly<{ markdown: string; title: string }>
  ) =>
    | Promise<Readonly<{ pageId: string; title?: string }> | void>
    | Readonly<{ pageId: string; title?: string }>
    | void;
  /** Replaces the default "Insert into page", which adds paragraphs below the selection. */
  onInsertText?: (text: string) => void;
  /** Shows the layout switcher; the host moves the drawer. */
  onLayoutModeChange?: (mode: WorkspaceAiLayoutMode) => void;
  onOpenChange?: (open: boolean) => void;
  /**
   * Opens a page or a web URL. Citation jumps to another page pass `anchor`,
   * the block or quote to scroll to once the page shows.
   */
  onOpenPage?: (pageId: string, anchor?: WorkspaceAiPageAnchor) => void;
  /** Called once the drawer has taken `pendingAsk`, so the host can clear it. */
  onPendingAskHandled?: (id: number) => void;
  /** Called once the drawer shows `requestedView`, so the host can clear it. */
  onRequestedViewHandled?: () => void;
  onSearchOpenChange: (open: boolean) => void;
  /** Replaces the header's share button action; defaults to copying the chat link. */
  onShareThread?: (threadId: string) => void;
  /** Controls whether the drawer is open; pair with `onOpenChange`. */
  open?: boolean;
  /** Keyboard shortcut that toggles the non-embedded drawer; pass `false` to disable. */
  openShortcut?: string | false;
  /**
   * A question asked from outside the drawer; each new `id` sends once. With
   * `mode: 'draft'` it fills the composer for the user to finish instead.
   */
  pendingAsk?: Readonly<{
    id: number;
    mode?: 'draft' | 'send';
    pageIds?: readonly string[];
    query: string;
  }> | null;
  /** A view the host opens from outside, such as Personalize from settings. */
  requestedView?: WorkspaceAiView | null;
  searchOpen: boolean;
  searchShortcut?: string;
  session: WorkspaceAiDrawerSession;
  slots?: WorkspaceAiDrawerSlots;
  /** Optional starter prompt override when no mode is active. */
  starterPrompts?: readonly StarterPrompt[];
}>;

export type UseLocalWorkspaceAiSessionOptions = Readonly<{
  access: WorkspaceAiAccessModel;
  activePageId: string;
  approvalMode?: WorkspaceAiApprovalMode;
  canReadPage?: (pageId: string) => boolean;
  defaultApprovalMode?: WorkspaceAiApprovalMode;
  defaultIncognito?: boolean;
  defaultModel?: string;
  defaultPages: readonly WorkspaceContextPage[];
  editLens?: AIVisibilityLens;
  editor: Editor | null;
  entityLabel?: WorkspaceEntityLabel;
  initialAutomations?: WorkspaceAiAutomations;
  initialMemories?: readonly AgentMemoryEntry[];
  initialThreads?: readonly WorkspaceAiThread[];
  members: Readonly<Record<string, WorkspaceAiMember>>;
  onDeleteThread?: (threadId: string) => void;
  onThreadsChange?: (threads: readonly WorkspaceAiThread[]) => void;
  onToolsChange?: <TField extends WorkspaceAiToolsField>(
    field: TField,
    value: WorkspaceAiDrawerTools[TField]
  ) => void;
  policy?: WorkspaceAiPolicy;
  readRecordRefs?: (editor: Editor) => readonly unknown[];
  resolveToolProposal?: WorkspaceAiDrawerSession['resolveToolProposal'];
  respond: WorkspaceAiRespond;
  testConnector?: WorkspaceAiDrawerSession['testConnector'];
  userId?: string;
}>;

/**
 * Lean local session helper backed by `createWorkspaceAiSessionRuntime` for
 * stateless demos and unit tests. Keeps thread and tools state inside the same
 * external store runtime used by `useWorkspaceAiSession`.
 */
export function useLocalWorkspaceAiSession({
  access,
  activePageId,
  approvalMode: approvalModeProp,
  canReadPage,
  defaultApprovalMode = 'review-for-me',
  defaultIncognito = false,
  defaultModel,
  defaultPages,
  editLens = 'allow-all',
  editor,
  entityLabel = 'page',
  initialAutomations,
  initialMemories = [],
  initialThreads,
  members,
  onDeleteThread,
  onThreadsChange,
  onToolsChange,
  policy,
  readRecordRefs,
  resolveToolProposal,
  respond,
  testConnector,
  userId,
}: UseLocalWorkspaceAiSessionOptions): WorkspaceAiDrawerSession {
  const ownerId = userId ?? Object.keys(members)[0] ?? 'me';
  const tenantId = access.spaceId;
  const [defaultAutomationBundle] = React.useState(
    () => initialAutomations ?? createDefaultWorkspaceAutomations(entityLabel)
  );
  const [runtime] = React.useState(() =>
    createWorkspaceAiSessionRuntime<WorkspaceAiThread, WorkspaceAiDrawerTools>({
      initialThreads: initialThreads ?? [
        createWorkspaceAiThread({ ownerId, tenantId }),
      ],
      initialTools: {
        connectors: defaultAutomationBundle.connectors,
        memories: initialMemories,
        skills: defaultAutomationBundle.skills,
        tasks: defaultAutomationBundle.tasks,
        toolOverrides: defaultAutomationBundle.toolOverrides ?? {},
      },
    })
  );
  const snapshot = React.useSyncExternalStore(
    runtime.subscribe,
    runtime.getSnapshot,
    runtime.getSnapshot
  );

  const [activeThreadId, setActiveThreadId] = React.useState<string | null>(
    null
  );
  const [localApprovalMode, setLocalApprovalMode] =
    React.useState<WorkspaceAiApprovalMode>(
      approvalModeProp ?? defaultApprovalMode
    );
  const [incognito, setIncognito] = React.useState(defaultIncognito);
  const [model, setModel] = React.useState(
    () => defaultModel ?? DEFAULT_WORKSPACE_AI_MODELS[0]?.id ?? 'auto'
  );
  const approvalMode = approvalModeProp ?? localApprovalMode;

  const onThreadsChangeRef = React.useRef(onThreadsChange);
  const onDeleteThreadRef = React.useRef(onDeleteThread);
  const onToolsChangeRef = React.useRef(onToolsChange);

  React.useLayoutEffect(() => {
    onThreadsChangeRef.current = onThreadsChange;
    onDeleteThreadRef.current = onDeleteThread;
    onToolsChangeRef.current = onToolsChange;
  });

  const setThreads = React.useCallback<WorkspaceAiDrawerSession['setThreads']>(
    (next) => {
      runtime.setThreads(next);
      onThreadsChangeRef.current?.(runtime.getSnapshot().threads);
    },
    [runtime]
  );

  const deleteThread = React.useCallback(
    (threadId: string) => {
      void runtime.deleteThread(threadId, { live: false });
      onDeleteThreadRef.current?.(threadId);
    },
    [runtime]
  );

  const updateTools = React.useCallback<
    WorkspaceAiDrawerSession['updateTools']
  >(
    (field, value) => {
      runtime.updateToolsField(field, value, { live: false });
      onToolsChangeRef.current?.(field, value);
    },
    [runtime]
  );

  return {
    access,
    activePageId,
    activeThreadId,
    approvalMode,
    canReadPage,
    defaultPages,
    deleteThread,
    editLens,
    editor,
    incognito,
    members,
    model,
    orgPolicy: defaultAutomationBundle.orgPolicy,
    ownerId,
    policy,
    produceTaskRun: defaultAutomationBundle.produce,
    readRecordRefs,
    resolveToolProposal,
    respond,
    setActiveThreadId,
    setApprovalMode: setLocalApprovalMode,
    setIncognito,
    setModel,
    setThreads,
    shownThreads: snapshot.threads,
    testConnector,
    threads: snapshot.threads,
    tools: snapshot.tools,
    updateTools,
    usingFallback: snapshot.usingFallback,
  };
}

export function createSessionAutomationActions(
  session: WorkspaceAiDrawerSession
) {
  const { tools, updateTools } = session;

  return {
    pinSkillDigest: (skillId: string, digest: string) =>
      updateTools(
        'tasks',
        tools.tasks.map((task) =>
          task.skillId === skillId
            ? { ...task, pinnedSkillDigestSha256: digest }
            : task
        )
      ),
    setSkills: (next: readonly AgentSkillSpec[]) => updateTools('skills', next),
    setTasks: (next: readonly ScheduledAgentTaskSpec[]) =>
      updateTools('tasks', next),
    setToolOverride: (toolName: string, decision: ToolGovernanceDecision) =>
      updateTools('toolOverrides', {
        ...tools.toolOverrides,
        [toolName]: decision,
      }),
    setToolOverrides: (
      next: Readonly<Record<string, ToolGovernanceDecision>>
    ) => updateTools('toolOverrides', next),
    skills: tools.skills,
    tasks: tools.tasks,
    toolOverrides: tools.toolOverrides,
    updateSkill: (nextSkill: AgentSkillSpec) =>
      updateTools(
        'skills',
        tools.skills.map((skill) =>
          skill.id === nextSkill.id ? nextSkill : skill
        )
      ),
  };
}
