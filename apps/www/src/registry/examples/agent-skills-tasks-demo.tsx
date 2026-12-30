'use client';

import {
  CalendarIcon,
  ChevronUpIcon,
  PlayIcon,
  SlidersHorizontalIcon,
  TriangleAlertIcon,
} from 'lucide-react';
import type { NodeJSON } from 'platejs';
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
  type AgentTaskRunDraft,
  type AgentTaskRunProducer,
  type AgentToolCall,
  AutomationModeSwitch,
  ScheduledTasksPanel,
  SkillPluginStudio,
  ToolApprovalCard,
  useAgentAutomations,
} from '@/registry/components/editor/agent-automations';
import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import { BasicMarksKit } from '@/registry/components/editor/basic-marks';
import { CalloutKit } from '@/registry/components/editor/callout';
import { Editor, EditorContainer } from '@/registry/components/editor/editor';
import { ListKit } from '@/registry/components/editor/list';
import { SuggestionKit } from '@/registry/components/editor/suggestion';
import { SuggestionReviewBar } from '@/registry/components/editor/suggestion-review-bar';
import { TableKit } from '@/registry/components/editor/table';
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
  ...CalloutKit,
  ...ListKit,
  ...TableKit,
  ...SuggestionKit,
];

type Leaf = Readonly<{ bold?: true; code?: true; text: string }>;

const leaves = (content: string | readonly Leaf[]) =>
  typeof content === 'string' ? [{ text: content }] : [...content];
const p = (
  content: string | readonly Leaf[],
  props: Record<string, unknown> = {}
) => ({ ...props, children: leaves(content), type: 'paragraph' });
const h = (text: string, level = 2) => ({
  children: [{ text }],
  level,
  type: 'heading',
});
const li = (content: string | readonly Leaf[]) =>
  p(content, { indent: 1, listType: 'bulleted' });
const task = (content: string | readonly Leaf[], checked: boolean) =>
  p(content, { checked, indent: 1, listType: 'task' });
const row = (cells: readonly string[], header = false) => ({
  children: cells.map((text) => ({
    children: [p(text)],
    header,
    type: 'tableCell',
  })),
  type: 'tableRow',
});

const BRIEF_VALUE: readonly NodeJSON[] = [
  h('Release Brief: Editor 52.4', 1),
  {
    children: [
      p([
        { code: true, text: '$release-digest' },
        { text: ' runs weekdays 09:00 UTC from ' },
        { bold: true, text: 'GitHub' },
        { text: ' and queues ' },
        { code: true, text: '#releases' },
        { text: ' in ' },
        { bold: true, text: 'Slack' },
        { text: '.' },
      ]),
    ],
    type: 'callout',
    variant: 'note',
  },
  {
    children: [
      row(['Rollout', 'When', 'Status'], true),
      row(['10% teams', 'Wed', 'Scheduled']),
      row(['100% teams', 'Thu', 'Pending']),
    ],
    type: 'table',
  },
  h('Go/no-go'),
  task(
    [
      { text: 'Review scheduled changes with ' },
      { code: true, text: 'F7' },
      { text: '.' },
    ],
    false
  ),
  task(
    [
      { text: 'Word paste keeps nested lists on ' },
      { bold: true, text: 'Safari 18' },
      { text: '.' },
    ],
    false
  ),
];

const releasesPost = (text: string, baseline: string): AgentToolCall => ({
  args: { channel: '#releases', text },
  baselineArgs: { channel: '#releases', text: baseline },
  connectorId: 'slack-ops',
  toolName: 'slack.post_message',
});
const LIST_PRS = {
  args: { repo: 'acme/editor', state: 'merged' },
  connectorId: 'github-main',
  toolName: 'github.list_prs',
};

// Each brief run drafts the next tracked section and a #releases post diffed
// against the previous one, so every click shows a fresh update.
const BRIEF_RUNS: readonly [AgentTaskRunDraft, ...AgentTaskRunDraft[]] = [
  {
    blocks: [
      h('Merged since yesterday'),
      li('Comments sidebar no longer jumps when a thread resolves.'),
      li([
        { text: 'Large-table paste drops from ' },
        { bold: true, text: '3.1s to 0.4s' },
        { text: ' on 5,000 cells.' },
      ]),
    ],
    toolCalls: [
      LIST_PRS,
      releasesPost(
        'Editor 52.4: 2 fixes merged, rollout starts Wednesday.',
        'Editor 52.4: rollout starts Wednesday.'
      ),
    ],
  },
  {
    blocks: [
      h('Merged since 09:00'),
      li('Mobile toolbar no longer covers the caret on iOS 18.'),
      li([
        { text: 'DOCX export keeps ' },
        { code: true, text: '<thead>' },
        { text: ' rows on every page.' },
      ]),
    ],
    toolCalls: [
      LIST_PRS,
      releasesPost(
        'Editor 52.4: 4 fixes merged, 10% rollout Wednesday.',
        'Editor 52.4: 2 fixes merged, rollout starts Wednesday.'
      ),
    ],
  },
  {
    blocks: [
      h('Go/no-go update'),
      li([
        { text: 'Safari 18 nested-list fix ' },
        { bold: true, text: 'verified on staging' },
        { text: '.' },
      ]),
      li('Error rate flat at 0.02% across the 10% cohort.'),
    ],
    toolCalls: [
      LIST_PRS,
      releasesPost(
        'Editor 52.4: go for 100% rollout Thursday.',
        'Editor 52.4: 4 fixes merged, 10% rollout Wednesday.'
      ),
    ],
  },
];

// The KPI run embeds a credential in its args, so its approval is refused.
const KPI_RUN: AgentTaskRunDraft = {
  blocks: [h('Weekly KPIs'), li('Activation 41%, up 2 points.')],
  toolCalls: [
    {
      args: { authorization: 'Bearer tok_8f2c91d04ab7', window: '7d' },
      connectorId: 'mcp-analytics',
      toolName: 'mcp.query_metrics',
    },
  ],
};

export function AgentSkillsTasksDemo() {
  const [railOpen, setRailOpen] = React.useState(true);
  const [mobileApprovalOpen, setMobileApprovalOpen] = React.useState(false);
  const [briefRuns, setBriefRuns] = React.useState(0);
  const editor = useCreateEditor({
    initialValue: BRIEF_VALUE,
    plugins: AUTOMATION_PLUGINS,
    userId: OWNER_ID,
  });
  // Stands in for a model call.
  const produceRun: AgentTaskRunProducer = ({ task: runTask }) => {
    if (runTask.id === 'task_weekly_kpi') return KPI_RUN;
    setBriefRuns((count) => count + 1);
    return BRIEF_RUNS[briefRuns % BRIEF_RUNS.length] ?? BRIEF_RUNS[0];
  };
  const automations = useAgentAutomations({
    ...FIXTURES,
    editor,
    produce: produceRun,
  });
  const { pending, skills, tasks } = automations;
  const [briefTask] = tasks;
  const [skill] = skills;

  // Open on a completed scheduled run. The ref keeps StrictMode's second
  // effect pass from drafting a duplicate section and approval.
  const seeded = React.useRef(false);
  const runSeed = React.useEffectEvent(() => {
    if (briefTask) void automations.run(briefTask);
  });
  React.useEffect(() => {
    if (seeded.current) return;
    seeded.current = true;
    runSeed();
  }, []);

  if (!briefTask || !skill) return null;

  const run = () => {
    void automations.run(briefTask);
    setRailOpen(true);
  };
  const approval = railOpen ? pending[0] : undefined;

  return (
    <UserDirectoryProvider initialUsers={USERS}>
      <EditorRoot editor={editor}>
        <div
          className="flex h-full min-h-[640px] flex-col bg-background in-data-[block-preview]:min-h-0"
          data-slot="agent-skills-tasks-demo"
        >
          <header className="flex h-12 shrink-0 items-center gap-1 border-b px-2.5 sm:gap-1.5 sm:px-3">
            <CalendarIcon className="hidden size-4 shrink-0 text-muted-foreground sm:block" />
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
          <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
            <EditorContainer className="min-h-0 flex-1 bg-background">
              <Editor
                aria-label="Release Brief"
                className="mx-auto max-w-3xl ps-6 pe-4 pt-1 pb-10 text-[15px] leading-[1.55] sm:px-10 sm:pt-2 sm:pb-14 sm:text-[15.5px] sm:leading-[1.6] [&_div:has(>[data-table-scroll-frame])]:md:pe-0 [&_h1]:mt-2 sm:[&_h1]:mt-4 [&_h2]:mt-4"
                variant="none"
              />
            </EditorContainer>
            {approval && (
              <aside
                aria-label="Pending approval"
                className="flex shrink-0 flex-col border-t bg-muted/40 lg:w-96 lg:overflow-y-auto lg:border-t-0 lg:border-l lg:p-4 xl:w-104"
              >
                {!mobileApprovalOpen && (
                  <div className="flex h-12 items-center gap-2 px-3 lg:hidden">
                    <TriangleAlertIcon
                      aria-hidden
                      className="size-4 shrink-0 text-amber-600 dark:text-amber-400"
                    />
                    <span className="min-w-0 flex-1 truncate font-mono text-xs font-semibold">
                      {approval.toolName}
                    </span>
                    <span className="shrink-0 text-xs text-muted-foreground">
                      Approval required
                    </span>
                    <Button
                      onClick={() => setMobileApprovalOpen(true)}
                      size="xs"
                      variant="outline"
                    >
                      Review
                      <ChevronUpIcon />
                    </Button>
                  </div>
                )}
                <div
                  className={
                    mobileApprovalOpen
                      ? 'flex flex-col gap-2 p-3 lg:p-0'
                      : 'hidden flex-col gap-2 lg:flex'
                  }
                >
                  <div className="hidden items-center justify-between text-xs font-medium text-muted-foreground lg:flex">
                    <span className="tracking-wide uppercase">
                      Pending approval
                    </span>
                    <span className="tabular-nums">
                      {pending.length} in inbox
                    </span>
                  </div>
                  <ToolApprovalCard
                    onDecide={automations.decide}
                    onDismiss={() => {
                      setMobileApprovalOpen(false);
                      setRailOpen(false);
                    }}
                    request={approval}
                  />
                </div>
              </aside>
            )}
          </div>
        </div>
      </EditorRoot>
    </UserDirectoryProvider>
  );
}

export default AgentSkillsTasksDemo;
