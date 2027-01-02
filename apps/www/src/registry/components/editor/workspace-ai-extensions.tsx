'use client';

import type { NodeJSON } from 'platejs';
import { Plate } from 'platejs/react';

import {
  type AgentTaskRunProducer,
  ScheduledTasksPanel,
  SkillPluginStudio,
  useAgentAutomations,
} from '@/registry/components/editor/agent-automations';
import {
  MemoryPanel,
  ThreadBranchTree,
  applyMemoryAction,
} from '@/registry/components/editor/agent-memory';
import { lazyComponent } from '@/registry/components/editor/lazy-component';
import type {
  WorkspaceAiDrawerSlots,
  WorkspaceAiScheduledTasksSlotProps,
} from '@/registry/components/editor/workspace-ai-session';

const DeckPresenter = lazyComponent(async () => {
  const mod = await import('@/registry/components/editor/deck-presenter');
  return { default: mod.DeckPresenter };
});

function WorkspaceAiScheduledTasksSlot({
  connectors,
  editor,
  onSkillsChange,
  onTasksChange,
  onToolOverridesChange,
  orgPolicy,
  produce,
  skills,
  tasks,
  toolOverrides,
}: WorkspaceAiScheduledTasksSlotProps) {
  const producer: AgentTaskRunProducer = async (input) => {
    const draft = await produce(input);

    return {
      blocks: draft.blocks as readonly NodeJSON[],
      toolCalls: (draft.toolCalls ?? []) as [],
    };
  };

  const automations = useAgentAutomations({
    connectors,
    editor,
    onSkillsChange,
    onTasksChange,
    onToolOverridesChange,
    orgPolicy,
    produce: producer,
    skills,
    tasks,
    toolOverrides,
  });

  return (
    <Plate editor={editor}>
      <ScheduledTasksPanel
        approvals={automations.approvals}
        className="min-w-0"
        governance={automations.governance}
        onApprovalDecide={automations.decide}
        onRunComplete={automations.recordRun}
        onTasksChange={automations.setTasks}
        produce={producer}
        skills={automations.skills}
        tasks={automations.tasks}
      />
    </Plate>
  );
}

/**
 * Full extension slots wiring `agent-memory.tsx`, `agent-automations.tsx` and
 * `deck-presenter.tsx` into
 * `<WorkspaceAiDrawer slots={workspaceAiExtensionSlots} />` without coupling
 * the core drawer to any of them.
 */
export const workspaceAiExtensionSlots: WorkspaceAiDrawerSlots = {
  renderBranchTree: ({
    activeBranchId,
    branches,
    className,
    incognito,
    onSelectBranch,
  }) => (
    <ThreadBranchTree
      activeBranchId={activeBranchId}
      branches={branches}
      className={className}
      incognito={incognito}
      onSelectBranch={onSelectBranch}
    />
  ),
  renderDeckPresenter: ({ editor, onClose, presentation }) => (
    <DeckPresenter
      editable={false}
      editor={editor}
      mode="static"
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      open
      presentation={presentation}
    />
  ),
  renderMemoryPanel: ({
    incognito,
    memories,
    onMemoriesChange,
    ownerId,
    sourceLabel,
    sourceThreadId,
    tenantId,
  }) => (
    <MemoryPanel
      className="min-w-0"
      incognito={incognito}
      memories={memories}
      onAction={(action) =>
        onMemoriesChange(
          applyMemoryAction(memories, action, {
            nowMs: Date.now(),
            ownerId,
            ...(sourceThreadId ? { sourceLabel, sourceThreadId } : {}),
            tenantId,
          })
        )
      }
      ownerId={ownerId}
      projectId={null}
      tenantId={tenantId}
    />
  ),
  renderScheduledTasks: (props) => <WorkspaceAiScheduledTasksSlot {...props} />,
  renderSkillStudio: ({
    connectors,
    executionMode,
    onPinDigest,
    onSkillChange,
    onToolOverrideChange,
    orgPolicy,
    pinnedDigestSha256,
    skill,
    toolOverrides,
  }) => (
    <SkillPluginStudio
      className="min-w-0"
      connectors={connectors}
      executionMode={executionMode}
      key={skill.id}
      onPinDigest={onPinDigest}
      onSkillChange={onSkillChange}
      onToolOverrideChange={onToolOverrideChange}
      orgPolicy={orgPolicy}
      pinnedDigestSha256={pinnedDigestSha256}
      skill={skill}
      toolOverrides={toolOverrides}
    />
  ),
};
