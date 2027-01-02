'use client';

import { ClockIcon, FileTextIcon } from 'lucide-react';
import type { NodeJSON } from 'platejs';
import {
  type AgentProject,
  type AgentProjectFile,
  getThreadBranchLineage,
  type MemoryProvenance,
  sha256HexSync,
  type ThreadBranchNode,
} from 'platejs/agent/memory';
import { EditorRoot, useCreateEditor } from 'platejs/react';
import * as React from 'react';

import {
  applyMemoryAction,
  type CreateMemoryEntryInput,
  createMemoryEntry,
  MemoryPanelSheet,
  ProjectWorkspaceShell,
  ThreadBranchTree,
} from '@/registry/components/editor/agent-memory';
import { BasicNodesKit } from '@/registry/components/editor/basic-nodes';
import { Editor, EditorContainer } from '@/registry/components/editor/editor';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import { AgentSkillsTasksDemo } from '@/registry/examples/agent-skills-tasks-demo';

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

const OWNER_ID = 'priya';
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
const toValue = (v: number): readonly NodeJSON[] =>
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

function ProjectsMemoryPanel() {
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
              <li className="flex flex-col items-start gap-2" key={turn.id}>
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

export default function AgentSkillsTasksHost({
  defaultTab = 'skills',
}: {
  defaultTab?: AgentSkillsTasksTab;
}) {
  const [tab, setTab] = React.useState<AgentSkillsTasksTab>(defaultTab);
  const activeTab = TABS.find((item) => item.id === tab) ?? TABS[0];

  return (
    <div
      className="flex h-full min-h-[640px] flex-col bg-background in-data-[block-preview]:min-h-0"
      data-slot="agent-skills-tasks-host"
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

      <div className="flex min-h-0 flex-1 flex-col *:min-h-0! *:flex-1">
        {tab === 'skills' ? <AgentSkillsTasksDemo /> : <ProjectsMemoryPanel />}
      </div>
    </div>
  );
}
