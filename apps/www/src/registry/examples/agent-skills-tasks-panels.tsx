'use client';

import {
  CalendarIcon,
  FileTextIcon,
  PlayIcon,
  SlidersHorizontalIcon,
} from 'lucide-react';
import type { Value } from 'platejs';
import {
  type AgentProject,
  type AgentProjectFile,
  getThreadBranchLineage,
  type MemoryProvenance,
  sha256HexSync,
  type ThreadBranchNode,
} from 'platejs/ai/memory';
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
import {
  applyMemoryAction,
  type CreateMemoryEntryInput,
  createMemoryEntry,
  MemoryPanelSheet,
  ProjectWorkspaceShell,
  ThreadBranchTree,
} from '@/registry/components/editor/agent-memory';
import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import { BasicMarksKit } from '@/registry/components/editor/basic-marks';
import { BasicNodesKit } from '@/registry/components/editor/basic-nodes';
import { Editor, EditorContainer } from '@/registry/components/editor/editor';
import { ListKit } from '@/registry/components/editor/list';
import { SuggestionKit } from '@/registry/components/editor/suggestion';
import { SuggestionReviewBar } from '@/registry/components/editor/suggestion-review-bar';
import { UserDirectoryProvider } from '@/registry/components/editor/user-directory';
import { createDemoAutomationFixtures } from '@/registry/examples/values/agent-automations-presets';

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

export function SkillsTasksPanel() {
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
        <div className="flex min-h-0 flex-1 flex-col bg-background">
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

const TENANT = 'northwind';
const SPEC = 't-spec';
const T0 = Date.UTC(2026, 10, 2);
const META = { createdAtMs: T0, ownerId: OWNER_ID, tenantId: TENANT };

const project = (
  id: string,
  name: string,
  instructions = '',
  files: AgentProjectFile[] = []
): AgentProject => ({
  ...META,
  allowGlobalMemory: true,
  description: '',
  files,
  id,
  instructions,
  name,
  revision: 1,
  updatedAtMs: T0,
});
const file = (id: string, title: string, cloudSafe = true) =>
  ({ cloudSafe, id, title, updatedAtMs: T0 }) as const;
const PROJECTS = [
  project('q4', 'Q4 Launch Specs', 'Lead with the decision. Cite the sheet.', [
    file('f-1', 'Pricing sheet FY27.pdf'),
    file('f-2', 'Launch checklist.md'),
    file('f-3', 'Board notes (restricted).docx', false),
  ]),
  project('ops', 'Customer Ops', 'Answer as the support lead, plainly.'),
];

const THREADS = [
  [SPEC, 'q4', 'Launch readiness spec', 'Drafting the GA spec.'],
  ['t-pricing', 'q4', 'Pricing page copy', 'Hero: one plan per team size.'],
  ['t-risks', 'q4', 'Risk register review', 'SSO migration is the blocker.'],
  ['t-refund', 'ops', 'Refund escalation macro', 'Route over $500 to billing.'],
  ['t-csat', 'ops', 'CSAT dip in EMEA', 'Slow first replies after the move.'],
].map(([id, projectId, title, preview]) => ({ id, preview, projectId, title }));

const TURNS = [
  'Draft the launch readiness spec from the checklist.',
  'Add the staged rollout plan.',
  'Now add risks and pricing from the sheet.',
].map((ask, i) => ({ ask, id: `turn-${i + 1}`, v: i + 1 }));

const SECTIONS = [
  ['Decision', 'Go for general availability on November 18.'],
  ['Owners', 'Priya runs the launch. Marco owns rollout.'],
  ['Rollout', 'Staff for a week, then 10% of teams, then everyone.'],
  ['Risks and pricing', 'SSO is the one blocker. Team is $12 per seat.'],
];
const toValue = (v: number): Value =>
  SECTIONS.slice(0, v + 1).flatMap(([title, text]) => [
    { children: [{ text: title }], level: 2, type: 'heading' },
    { children: [{ text }], type: 'paragraph' },
  ]);

const checkpoint = (v: number, branchId: string) => ({
  artifactCheckpointId: `spec-v${v}`,
  artifactDocumentSha256: sha256HexSync(`launch-spec:v${v}`),
  artifactId: 'launch-spec',
  artifactVersion: v,
  forkedArtifactId: `spec-${branchId}`,
  kind: 'checkpoint' as const,
});
const MAIN: ThreadBranchNode = {
  ...META,
  artifactState: checkpoint(3, 'main'),
  forkedFromMessageId: null,
  id: 'main',
  label: 'Main',
  parentBranchId: null,
  projectId: 'q4',
  threadId: SPEC,
  turnCount: 3,
  updatedAtMs: T0,
};

const USER = {
  channel: 'human_http',
  sourceKind: 'user_explicit',
  taint: 'trusted_human',
} as const;
const GLOBAL = { projectId: null, scope: 'global' } as const;
const memory = (
  id: string,
  content: string,
  provenance: MemoryProvenance,
  extra?: Partial<CreateMemoryEntryInput>
) =>
  createMemoryEntry({
    binding: { projectId: 'q4', scope: 'project' },
    content,
    id,
    nowMs: T0,
    ownerId: OWNER_ID,
    provenance,
    tenantId: TENANT,
    ...extra,
  });
const MEMORIES = [
  memory(
    'm-board',
    'Specs reach the board by Wednesday noon.',
    { ...USER, sourceThreadId: SPEC },
    { pinned: true }
  ),
  memory('m-eur', 'Quote EMEA prices in EUR first, then USD.', {
    channel: 'agent_tool',
    confirmedBy: OWNER_ID,
    sourceKind: 'assistant_extracted',
    sourceThreadId: 't-pricing',
    taint: 'untrusted_derived',
  }),
  memory('m-style', 'Priya wants decisions first.', USER, { binding: GLOBAL }),
  memory(
    'm-jira',
    'Launch date moved to November 25 per LAUNCH-212.',
    {
      channel: 'agent_tool',
      sourceKind: 'tool_output',
      sourceThreadId: 't-risks',
      taint: 'untrusted_external',
    },
    { status: 'pending_confirm' }
  ),
];

export function ProjectsMemoryPanel() {
  const [projects, setProjects] = React.useState<AgentProject[]>(PROJECTS);
  const [projectId, setProjectId] = React.useState('q4');
  const [threadId, setThreadId] = React.useState(SPEC);
  const [incognito, setIncognito] = React.useState(false);
  const [memories, setMemories] = React.useState(MEMORIES);
  const [branches, setBranches] = React.useState([MAIN]);
  const [{ branchId, pick }, setView] = React.useState({
    branchId: 'main',
    pick: '',
  });

  // A branch replays the thread up to the turn it forked from.
  const lineage = getThreadBranchLineage(branches, branchId);
  const forkedAt = lineage.findLast((node) => node.forkedFromMessageId);
  const cut = TURNS.findIndex((t) => t.id === forkedAt?.forkedFromMessageId);
  const turns = cut === -1 ? TURNS : TURNS.slice(0, cut + 1);
  const current = turns.find((t) => t.id === pick) ?? turns.at(-1) ?? TURNS[0];
  const thread = THREADS.find((item) => item.id === threadId);
  const isSpec = threadId === SPEC && !incognito;
  const editor = useCreateEditor(
    { initialValue: toValue(current.v), plugins: BasicNodesKit },
    [current.v]
  );

  const openThread = (id?: string) => {
    const next = THREADS.find((item) => item.id === id);
    setThreadId(next?.id ?? '');
    if (next) setProjectId(next.projectId);
  };

  return (
    <ProjectWorkspaceShell
      activeProjectId={projectId}
      activeThreadId={threadId}
      className="min-h-0 flex-1"
      headerActions={
        <MemoryPanelSheet
          allowGlobalMemory
          incognito={incognito}
          memories={memories}
          onAction={(action) =>
            setMemories((all) =>
              applyMemoryAction(all, action, {
                nowMs: Date.now(),
                ownerId: OWNER_ID,
                sourceThreadId: thread?.id,
                tenantId: TENANT,
              })
            )
          }
          onSelectSource={(source) => openThread(source.sourceThreadId)}
          ownerId={OWNER_ID}
          projectId={projectId}
          tenantId={TENANT}
          threads={THREADS}
        />
      }
      incognito={incognito}
      onCreateProject={(name) => {
        const id = `p-${projects.length + 1}`;
        setProjects((all) => [...all, project(id, name)]);
        setProjectId(id);
      }}
      onIncognitoChange={setIncognito}
      onProjectInstructionsChange={(id, instructions) =>
        setProjects((all) =>
          all.map((item) => (item.id === id ? { ...item, instructions } : item))
        )
      }
      onSelectProject={(id) =>
        openThread(THREADS.find((item) => item.projectId === id)?.id)
      }
      onSelectThread={openThread}
      projects={projects}
      threads={THREADS}
    >
      <div className="flex min-w-0 flex-1 flex-col overflow-y-auto lg:flex-row lg:overflow-hidden">
        <section className="flex min-w-0 flex-col gap-4 border-b p-3 lg:w-80 lg:shrink-0 lg:overflow-y-auto lg:border-e lg:border-b-0 xl:w-96">
          {(isSpec || incognito) && (
            <ThreadBranchTree
              activeBranchId={branchId}
              branches={branches}
              forkTarget={{
                artifactState: checkpoint(current.v, current.id),
                branchId,
                messageId: current.id,
                turn: current.v,
              }}
              incognito={incognito}
              onFork={(result) => {
                setBranches([...result.branches]);
                setView({ branchId: result.branch.id, pick: '' });
              }}
              onSelectBranch={(id) => setView({ branchId: id, pick: '' })}
            />
          )}
          <ol className="flex flex-col gap-3 text-sm">
            {(isSpec ? turns : []).map((turn) => (
              <li key={turn.id} className="flex flex-col items-start gap-2">
                <p className="ms-8 self-end rounded-2xl rounded-ee-sm bg-muted px-3 py-2">
                  {turn.ask}
                </p>
                <button
                  aria-pressed={turn.id === current.id}
                  className="flex items-center gap-2 rounded-lg border px-3 py-2 outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring aria-pressed:border-primary/40 aria-pressed:bg-primary/5"
                  onClick={() => setView({ branchId, pick: turn.id })}
                  type="button"
                >
                  <FileTextIcon className="size-4 text-muted-foreground" />
                  Updated the spec · v{turn.v}
                </button>
              </li>
            ))}
            {!isSpec && !incognito && thread && (
              <li className="text-muted-foreground">{thread.preview}</li>
            )}
          </ol>
        </section>
        {isSpec && (
          <section className="flex min-h-[420px] min-w-0 flex-1 flex-col">
            <header className="flex h-11 shrink-0 items-center gap-2 border-b px-3 text-sm font-medium">
              <h3 className="min-w-0 flex-1 truncate">
                Launch readiness spec · v{current.v} · {lineage.at(-1)?.label}
              </h3>
            </header>
            <EditorRoot editor={editor} readOnly>
              <EditorContainer className="flex-1">
                <Editor
                  aria-label="Launch readiness spec"
                  className="mx-auto max-w-2xl px-6 py-6 sm:px-10"
                  variant="none"
                />
              </EditorContainer>
            </EditorRoot>
          </section>
        )}
      </div>
    </ProjectWorkspaceShell>
  );
}
