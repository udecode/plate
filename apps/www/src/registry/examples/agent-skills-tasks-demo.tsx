'use client';

import { ClockIcon } from 'lucide-react';
import * as React from 'react';

import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import {
  ProjectsMemoryPanel,
  SkillsTasksPanel,
} from '@/registry/examples/agent-skills-tasks-panels';

export type AgentSkillsTasksTab = 'memory' | 'skills';

const TABS: ReadonlyArray<{
  hint: string;
  icon: React.ReactNode;
  id: AgentSkillsTasksTab;
  label: string;
}> = [
  {
    hint: 'Reusable skills, scheduled tracked-change runs & tool approvals',
    icon: <ClockIcon className="size-3.5 shrink-0" />,
    id: 'skills',
    label: 'Skills & Tasks',
  },
  {
    hint: 'Project scoping, confirm/forget memory, Incognito & checkpoint forks',
    icon: <PlateAiIcon className="size-3.5 shrink-0" />,
    id: 'memory',
    label: 'Projects & Memory',
  },
];

export function AgentSkillsTasksDemo({
  defaultTab = 'skills',
}: {
  defaultTab?: AgentSkillsTasksTab;
}) {
  const [tab, setTab] = React.useState<AgentSkillsTasksTab>(defaultTab);
  const activeTab = TABS.find((item) => item.id === tab) ?? TABS[0];

  return (
    <div
      className="flex h-full min-h-[640px] flex-col bg-background in-data-[block-preview]:min-h-0"
      data-slot="agent-skills-tasks-demo"
    >
      <div className="flex h-10 shrink-0 items-center gap-2 border-b bg-muted/30 px-3">
        <div
          aria-label="Agent automation view"
          className="inline-flex items-center gap-0.5 rounded-lg bg-muted p-0.5"
          role="tablist"
        >
          {TABS.map((item) => (
            <button
              aria-selected={tab === item.id}
              className="inline-flex h-6 shrink-0 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground aria-selected:bg-background aria-selected:text-foreground aria-selected:shadow-xs"
              data-agent-automation-tab={item.id}
              key={item.id}
              onClick={() => setTab(item.id)}
              role="tab"
              type="button"
            >
              {item.icon}
              {item.label}
            </button>
          ))}
        </div>
        <span className="hidden min-w-0 truncate text-xs text-muted-foreground md:inline">
          {activeTab.hint}
        </span>
      </div>

      <div className="flex min-h-0 flex-1 flex-col">
        {tab === 'skills' ? <SkillsTasksPanel /> : <ProjectsMemoryPanel />}
      </div>
    </div>
  );
}

export default AgentSkillsTasksDemo;
