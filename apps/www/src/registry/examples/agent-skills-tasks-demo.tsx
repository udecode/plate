'use client';

import { CalendarIcon, PlayIcon, SlidersHorizontalIcon } from 'lucide-react';
import type { Value } from 'platejs';
import { EditorRoot, useCreateEditor } from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from '@/components/ui/sheet';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  AGENT_AUTOMATION_AUTHOR_ID,
  type AgentTaskRunProducer,
  AutomationModeSwitch,
  ScheduledTasksPanel,
  SkillPluginStudio,
  ToolApprovalCard,
  useAgentAutomations,
} from '@/registry/components/editor/agent-automations';
import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import { BasicMarksKit } from '@/registry/components/editor/basic-marks';
import { Editor, EditorContainer } from '@/registry/components/editor/editor';
import { ListKit } from '@/registry/components/editor/list';
import { SuggestionKit } from '@/registry/components/editor/suggestion';
import { SuggestionReviewBar } from '@/registry/components/editor/suggestion-review-bar';
import { UserDirectoryProvider } from '@/registry/components/editor/user-directory';

import { createDemoAutomationFixtures } from './values/agent-automations-presets';

const FIXTURES = createDemoAutomationFixtures();
const OWNER_ID = 'priya';
const USERS = {
  [AGENT_AUTOMATION_AUTHOR_ID]: {
    id: AGENT_AUTOMATION_AUTHOR_ID,
    name: 'Scheduled task',
  },
  [OWNER_ID]: { id: OWNER_ID, name: 'Priya Raman' },
};
const AUTOMATION_PLUGINS = [
  ...BasicBlocksKit,
  ...BasicMarksKit,
  ...ListKit,
  ...SuggestionKit,
];

const p = (text: string, props: Record<string, unknown> = {}) => ({
  ...props,
  children: [{ text }],
  type: 'paragraph',
});
const h = (text: string, level = 2) => ({
  children: [{ text }],
  level,
  type: 'heading',
});
const li = (text: string) => p(text, { indent: 1, listType: 'bulleted' });

const BRIEF_VALUE: Value = [
  h('Release Brief: Editor 52.4', 1),
  p('Owner Priya Raman. Release candidate cut Monday, ships Thursday.'),
  h('Highlights'),
  li('Tables keep column widths when you paste from Sheets.'),
  li('The review bar steps through suggestions with F7.'),
  li('Markdown import keeps task list checkboxes.'),
  h('Risks'),
  p('Paste from Word still drops nested list numbering on Safari 18.'),
  h('Rollout'),
  p('10% of workspaces Wednesday, 100% Thursday after the go/no-go.'),
];

// Stands in for a model call: the brief drafts a section and a Slack post;
// the KPI run embeds a credential in its args so its approval is refused.
const produceRun: AgentTaskRunProducer = ({ task }) =>
  task.id === 'task_weekly_kpi'
    ? {
        blocks: [h('Weekly KPIs'), li('Activation 41%, up 2 points.')],
        toolCalls: [
          {
            args: { authorization: 'Bearer tok_8f2c91d04ab7', window: '7d' },
            connectorId: 'mcp-analytics',
            toolName: 'mcp.query_metrics',
          },
        ],
      }
    : {
        blocks: [
          h('Merged since yesterday'),
          li('Comments sidebar no longer jumps when a thread resolves.'),
          li('Slash menu remembers the last block you inserted.'),
          li('Large-table paste drops from 3.1s to 0.4s on 5,000 cells.'),
        ],
        toolCalls: [
          {
            args: { repo: 'acme/editor', state: 'merged' },
            connectorId: 'github-main',
            toolName: 'github.list_prs',
          },
          {
            args: {
              channel: '#releases',
              text: 'Editor 52.4: 3 fixes merged, rollout starts Wednesday.',
            },
            baselineArgs: {
              channel: '#releases',
              text: 'Editor 52.4: rollout starts Wednesday.',
            },
            connectorId: 'slack-ops',
            toolName: 'slack.post_message',
          },
        ],
      };

export function AgentSkillsTasksDemo() {
  const [railOpen, setRailOpen] = React.useState(true);
  const editor = useCreateEditor({
    initialValue: BRIEF_VALUE,
    plugins: AUTOMATION_PLUGINS,
    userId: OWNER_ID,
  });
  const automations = useAgentAutomations({
    ...FIXTURES,
    editor,
    produce: produceRun,
  });
  const { pending, skills, tasks } = automations;
  const [briefTask] = tasks;
  const [skill] = skills;
  if (!briefTask || !skill) return null;

  const run = () => {
    void automations.run(briefTask);
    setRailOpen(true);
  };

  return (
    <UserDirectoryProvider initialUsers={USERS}>
      <EditorRoot editor={editor}>
        <div
          className="flex h-full min-h-[640px] flex-col bg-background in-data-[block-preview]:min-h-0"
          data-slot="agent-skills-tasks-demo"
        >
          <header className="flex h-12 shrink-0 items-center gap-1.5 border-b px-3">
            <CalendarIcon className="size-4 shrink-0 text-muted-foreground" />
            <h1 className="min-w-0 flex-1 truncate text-sm font-semibold">
              Release Brief
              <span
                className="ml-2 hidden font-normal text-muted-foreground lg:inline"
                role="status"
              >
                {automations.status ?? 'Daily brief runs weekdays 09:00 UTC'}
              </span>
            </h1>
            <AutomationModeSwitch
              label="Daily Release Brief mode"
              onChange={(mode) => automations.setTaskMode(briefTask.id, mode)}
              value={briefTask.executionMode}
            />
            <Button data-action="run-brief" onClick={run} size="sm">
              <PlayIcon />
              Run<span className="hidden sm:inline"> Scheduled Brief</span>
            </Button>
            <Sheet>
              <SheetTrigger asChild>
                <Button
                  aria-label={`Studio & Tasks, ${pending.length} pending approvals`}
                  size="sm"
                  variant="outline"
                >
                  <SlidersHorizontalIcon />
                  <span className="hidden md:inline">Studio & Tasks</span>
                  {pending.length > 0 && (
                    <span className="rounded-full bg-amber-500 px-1.5 text-xs text-white tabular-nums">
                      {pending.length}
                    </span>
                  )}
                </Button>
              </SheetTrigger>
              <SheetContent className="w-full gap-0 overflow-y-auto sm:max-w-xl">
                <SheetHeader>
                  <SheetTitle>Studio & Tasks</SheetTitle>
                  <SheetDescription>
                    Edit the skill, set connector rules, schedule runs, and
                    clear the approval inbox.
                  </SheetDescription>
                </SheetHeader>
                <Tabs className="px-4 pb-6" defaultValue="skill">
                  <TabsList className="w-full">
                    <TabsTrigger value="skill">Skill & connectors</TabsTrigger>
                    <TabsTrigger value="tasks">
                      Tasks & inbox ({pending.length})
                    </TabsTrigger>
                  </TabsList>
                  <TabsContent className="pt-3" value="skill">
                    <SkillPluginStudio
                      connectors={FIXTURES.connectors}
                      executionMode={briefTask.executionMode}
                      onPinDigest={(digest) =>
                        automations.pinSkillDigest(skill.id, digest)
                      }
                      onSkillChange={automations.updateSkill}
                      onToolOverrideChange={automations.setToolOverride}
                      orgPolicy={FIXTURES.orgPolicy}
                      pinnedDigestSha256={briefTask.pinnedSkillDigestSha256}
                      skill={skill}
                      toolOverrides={automations.toolOverrides}
                    />
                  </TabsContent>
                  <TabsContent className="pt-3" value="tasks">
                    <ScheduledTasksPanel
                      approvals={automations.approvals}
                      governance={automations.governance}
                      onApprovalDecide={automations.decide}
                      onRunComplete={automations.recordRun}
                      onTasksChange={automations.setTasks}
                      produce={produceRun}
                      skills={skills}
                      tasks={tasks}
                    />
                  </TabsContent>
                </Tabs>
              </SheetContent>
            </Sheet>
          </header>
          <SuggestionReviewBar />
          <div className="relative flex min-h-0 flex-1">
            <EditorContainer className="flex-1 bg-background">
              <Editor
                aria-label="Release Brief"
                className="mx-auto max-w-3xl px-6 pt-8 pb-72 text-[16px] leading-[1.7] sm:px-12"
                variant="none"
              />
            </EditorContainer>
            {railOpen && pending[0] && (
              <aside
                aria-label="Pending approval"
                className="absolute right-3 bottom-3 left-3 z-10 flex flex-col items-end gap-1 sm:left-auto sm:w-96"
              >
                <ToolApprovalCard
                  className="w-full"
                  onDecide={automations.decide}
                  request={pending[0]}
                />
                <Button
                  onClick={() => setRailOpen(false)}
                  size="xs"
                  variant="ghost"
                >
                  Decide later in the inbox
                </Button>
              </aside>
            )}
          </div>
        </div>
      </EditorRoot>
    </UserDirectoryProvider>
  );
}

export default AgentSkillsTasksDemo;
