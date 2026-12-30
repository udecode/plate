import { byId, isElementNode, type NodeJSON, nodeOf } from 'platejs';
import {
  type AIVisibilityLens,
  createEditorAgent,
  finalizeAIToolActivities,
} from 'platejs/ai';
import type {
  AgentConnectorManifest,
  AgentSkillSpec,
  ToolGovernanceDecision,
} from 'platejs/ai/automations';
import type { AgentMemoryEntry } from 'platejs/ai/memory';
import { formatPromptTitle } from 'platejs/ai/prompt';
import {
  type compileWorkspaceAiContext,
  planScheduledAiTaskRun,
  type ScheduledAiTask,
  type WorkspaceAiApprovalMode,
  type WorkspaceContextPage,
} from 'platejs/ai/workspace';
import type { Editor } from 'platejs/react';

import {
  type AiMessage,
  type ComposeMode,
  EMPTY_MEMORIES,
  type Message,
  type Outcome,
  type TaskPlan,
  type Thread,
  type ToolProposalState,
  type WorkspaceAiAttachment,
  type WorkspaceAiMember,
  type WorkspaceAiRespond,
  type WorkspaceAiStreamEvent,
  type WorkspaceAiToolProposal,
  type WorkspaceEntityLabel,
  branchMessages,
  clip,
  dedupe,
  newId,
  plural,
  readReply,
  upsertTool,
  workspaceEntityTerms,
} from '@/registry/components/editor/workspace-ai-drawer-model';
import type {
  WorkspaceAiAccessModel,
  WorkspaceAiPolicy,
} from '@/registry/components/editor/workspace-ai-drawer-shell';
import {
  type StagedBranchEntry,
  applyOrBlockDrawerEdits,
  parseReplyMarkdownBlocks,
} from '@/registry/components/editor/workspace-ai-edits';
import {
  mentionRefs,
  promptForModel,
} from '@/registry/components/editor/workspace-ai-formatting';
import type { WorkspaceAiDrawerSession } from '@/registry/components/editor/workspace-ai-session';

const nodeText = (node: NodeJSON): string =>
  isElementNode(node) ? node.children.map(nodeText).join('') : node.text;

export async function planTask(
  task: ScheduledAiTask,
  input: {
    access: WorkspaceAiAccessModel;
    members: Readonly<Record<string, WorkspaceAiMember>>;
    pages: readonly WorkspaceContextPage[];
    policy?: WorkspaceAiPolicy;
    runsToday: number;
  }
): Promise<TaskPlan> {
  const settings = input.access.settingsByPage[task.targetPageId];
  const creator = input.members[task.creatorActorId];

  if (!settings) {
    return {
      allowed: false,
      code: 'missing-settings',
      reason: 'Target page has no agent access settings.',
    };
  }

  return planScheduledAiTaskRun({
    creatorCurrentAccess: creator?.pageAccess ?? 'none',
    creatorCurrentRole: creator?.role ?? null,
    currentPinnedPages: input.pages,
    disableAutoMode: input.policy?.disableAutoMode,
    expectedAgentId: input.access.agentId,
    grant:
      input.access.grants.find(
        (grant) => grant.grantId === task.pinnedGrantId
      ) ?? null,
    maxApprovalMode: input.policy?.maxApprovalMode,
    nowMs: input.access.nowMs,
    runsToday: input.runsToday,
    settings,
    task,
  });
}

export type ActiveDrawerRun = Readonly<{
  branchId: string;
  controller: AbortController;
  messageId: string;
  threadId: string;
}>;

export type ExecuteWorkspaceAiTurnInput = Readonly<{
  access: WorkspaceAiAccessModel;
  activeAttached: boolean;
  activeConnectorIds: readonly string[];
  activeConnectors: readonly AgentConnectorManifest[];
  activeMode: ComposeMode | null;
  activePage: WorkspaceContextPage | undefined;
  activePageId: string;
  activeSkillIds: readonly string[];
  agentName: string;
  approvalMode: WorkspaceAiApprovalMode;
  attachedPageIds: readonly string[];
  base?: readonly Message[];
  branchId: string;
  chat: Thread;
  compile: (
    pageId: string | null,
    attached: readonly string[],
    instructions: readonly string[],
    skills: readonly string[]
  ) => ReturnType<typeof compileWorkspaceAiContext>;
  editLens: AIVisibilityLens;
  editRule: ToolGovernanceDecision | undefined;
  editor: Editor | null;
  entityLabel: WorkspaceEntityLabel;
  ephemeralTurn: boolean;
  fresh: boolean;
  getLiveSession: () => WorkspaceAiDrawerSession;
  hideActivePageChip: boolean;
  instructionIds: readonly string[];
  model: string;
  onFinishRun: (controller: AbortController) => void;
  onStartRun: (run: ActiveDrawerRun) => void;
  pageById: (pageId: string) => WorkspaceContextPage | undefined;
  pageIds?: readonly string[];
  patchAiMessage: (
    threadId: string,
    branchId: string,
    messageId: string,
    update: (message: AiMessage) => AiMessage
  ) => void;
  policy?: WorkspaceAiPolicy;
  prompt: string;
  recordProviders: WorkspaceAiDrawerSession['recordProviders'];
  respond: WorkspaceAiRespond;
  revokeAttachment: (attachment: WorkspaceAiAttachment) => void;
  scopedMemories: readonly AgentMemoryEntry[];
  sentAttachments: readonly WorkspaceAiAttachment[];
  setAttachedPageIds: (ids: string[]) => void;
  skillIds: readonly string[];
  skills: readonly AgentSkillSpec[];
  stagedBranches: Map<string, StagedBranchEntry>;
  toolOverrides: Readonly<Record<string, ToolGovernanceDecision>>;
  updateThread: (threadId: string, update: (thread: Thread) => Thread) => void;
  webSearch: boolean;
  webSearchDenied: boolean;
}>;

export async function executeWorkspaceAiTurn(
  input: ExecuteWorkspaceAiTurnInput
): Promise<void> {
  const {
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
    base,
    branchId,
    chat,
    compile,
    editLens,
    editRule,
    editor: target,
    entityLabel,
    ephemeralTurn,
    fresh,
    getLiveSession,
    hideActivePageChip,
    instructionIds,
    model,
    onFinishRun,
    onStartRun,
    pageById,
    pageIds,
    patchAiMessage,
    policy,
    prompt,
    recordProviders,
    respond,
    revokeAttachment,
    scopedMemories,
    sentAttachments,
    setAttachedPageIds,
    skillIds,
    skills,
    stagedBranches,
    toolOverrides,
    updateThread,
    webSearch,
    webSearchDenied,
  } = input;

  const entityTerms = workspaceEntityTerms(entityLabel);
  const rerun = base !== undefined;
  const threadId = chat.id;
  const prior = base ?? (fresh ? [] : branchMessages(chat, branchId));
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
    ...(pageIds ?? []),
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
  const turnSkills = skills.filter(
    (skill) =>
      activeSkillIds.includes(skill.id) || skillNames.includes(skill.name)
  );
  const quotedBlocks = target
    ? mentionRefs(prompt, 'block:').flatMap((blockId) => {
        const key = byId(target, blockId);
        const node = key ? nodeOf(target, key) : null;
        const text = node ? nodeText(node).trim() : '';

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
  const messageId = newId();
  const controller = new AbortController();
  const patch = (update: (message: AiMessage) => AiMessage) =>
    patchAiMessage(threadId, branchId, messageId, update);
  let streamed = '';

  onStartRun({ branchId, controller, messageId, threadId });
  if (!rerun) setAttachedPageIds(attached);
  updateThread(threadId, (thread) => ({
    ...thread,
    messagesByBranch: {
      ...thread.messagesByBranch,
      [branchId]: [
        ...(base ?? branchMessages(thread, branchId)),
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
        toolOverrides,
        webSearch: (webSearch || turnMode === 'research') && !webSearchDenied,
      }),
      onStream,
      controller.signal
    )) ?? { text: streamed };

    if (controller.signal.aborted) return;

    const liveSession = getLiveSession();
    const edits = reply.edits ?? [];
    const targeted = new Set(edits.map((edit) => edit.blockId));
    let outcome: Outcome = { kind: 'answer' };

    if (edits.length > 0) {
      outcome =
        pageId && target
          ? applyOrBlockDrawerEdits({
              access,
              agentName,
              approvalMode,
              currentActivePageId: liveSession.activePageId,
              currentEditor: liveSession.editor,
              editLens,
              editRule,
              edits,
              entityLabel,
              messageId,
              pageId,
              pageTitle: pageById(pageId)?.title,
              policy,
              replyMeta: {
                deliveryCeiling: reply.deliveryCeiling,
                effectiveApprovalMode: reply.effectiveApprovalMode,
                reason: reply.reason,
              },
              stagedBranches,
              target,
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
    const liveMemories = liveSession.tools.memories;
    const known = new Set(liveMemories.map((memory) => memory.id));
    const unseen = proposedMemories.filter((entry) => !known.has(entry.id));

    if (unseen.length > 0) {
      liveSession.updateTools('memories', [...unseen, ...liveMemories]);
    }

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
    onFinishRun(controller);
  }
}

export async function runToolProposalDecision({
  activeThread,
  decision,
  messageId,
  patchAiMessage,
  proposal,
  resolveRemote,
  toolDecision,
}: Readonly<{
  activeThread: Thread | undefined;
  decision: 'approve' | 'skip';
  messageId: string;
  patchAiMessage: (
    threadId: string,
    branchId: string,
    messageId: string,
    update: (message: AiMessage) => AiMessage
  ) => void;
  proposal: WorkspaceAiToolProposal;
  resolveRemote: WorkspaceAiDrawerSession['resolveToolProposal'];
  toolDecision: (toolName: string) => ToolGovernanceDecision | undefined;
}>): Promise<void> {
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
    void resolveRemote?.(proposal, 'skip');

    return;
  }
  if (toolDecision(proposal.toolName) === 'deny') {
    record({
      detail: `${proposal.toolName} is set to Deny in Workspace tools.`,
      status: 'blocked',
    });

    return;
  }
  if (!resolveRemote) {
    record({ detail: 'This workspace cannot run tools.', status: 'blocked' });

    return;
  }

  record({ status: 'running' });
  try {
    const result = await resolveRemote(proposal, 'approve');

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
}

export async function runCreatePageFromReply({
  activeThread,
  creatingPageId,
  message,
  onCreatePage,
  patchAiMessage,
  setCreatingPageId,
  title,
}: Readonly<{
  activeThread: Thread | undefined;
  creatingPageId: string | null;
  message: AiMessage;
  onCreatePage?: (
    payload: Readonly<{ markdown: string; title: string }>
  ) =>
    | Promise<Readonly<{ pageId: string; title?: string }> | void>
    | Readonly<{ pageId: string; title?: string }>
    | void;
  patchAiMessage: (
    threadId: string,
    branchId: string,
    messageId: string,
    update: (message: AiMessage) => AiMessage
  ) => void;
  setCreatingPageId: (id: string | null) => void;
  title: string;
}>): Promise<void> {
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
}

export async function copyWorkspaceText(
  messageId: string,
  text: string,
  setCopy: (copy: { id: string; ok: boolean } | null) => void
): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    setCopy({ id: messageId, ok: true });
  } catch {
    setCopy({ id: messageId, ok: false });
  }
}

export function createDefaultTaskRunProducer({
  activePage,
  activePageId,
  compile,
  instructionIds,
  markdownEditor,
  model,
  respond,
  scopedMemories,
  skillIds,
}: Readonly<{
  activePage: WorkspaceContextPage | undefined;
  activePageId: string;
  compile: ExecuteWorkspaceAiTurnInput['compile'];
  instructionIds: readonly string[];
  markdownEditor: Editor;
  model: string;
  respond: WorkspaceAiRespond;
  scopedMemories: readonly AgentMemoryEntry[];
  skillIds: readonly string[];
}>) {
  return async ({
    skill,
    task,
  }: Readonly<{
    skill: AgentSkillSpec;
    task: Readonly<{ instructions: string; name: string }>;
  }>) => {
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
      blocks: parseReplyMarkdownBlocks(markdownEditor, reply?.text ?? ''),
      toolCalls: [],
    };
  };
}
