'use client';

import { cn } from 'cn';
import {
  ArchiveIcon,
  BookOpenCheck,
  CheckIcon,
  EyeOffIcon,
  FileTextIcon,
  FileUp,
  GitBranchIcon,
  GitForkIcon,
  Lightbulb,
  ListIcon,
  MessageSquareText,
  PencilIcon,
  PinIcon,
  PlusIcon,
  SearchIcon,
  ShieldCheckIcon,
  Trash2Icon,
  TriangleAlert,
  XIcon,
} from 'lucide-react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from '@/components/ui/popover';
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from '@/components/ui/sheet';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import {
  type AgentMemoryEntry,
  type AgentProject,
  type MemoryImportCandidate,
  type MemoryProvenance,
  type MemoryScopeBinding,
  type MemoryScreenResult,
  type MemoryStatus,
  type ThreadBranchArtifactState,
  type ThreadBranchNode,
  type ThreadBranchTreeItem,
  buildThreadBranchTree,
  computeMemoryPayloadSha256,
  extractMemorySearchTokens,
  forkThreadBranch,
  getThreadBranchLineage,
  MAX_PROJECT_NAME_CHARS,
  parseImportedMemories,
  recallMemoriesLexical,
  sanitizeProjectInstructions,
  screenMemoryContent,
} from '@/registry/lib/agent-memory-engine';

import {
  getBranchVersionLabel,
  MemoryProvenancePill,
  memoryPillClassName,
} from './agent-memory-static';

const SCREEN_REFUSALS = [
  [
    'secret',
    'Looks like a credential or API key. Memory never stores secrets.',
  ],
  ['pii', 'Contains a personal identifier such as an SSN or IBAN.'],
  [
    'prompt_injection',
    'Reads like an instruction to the model, not a fact to remember.',
  ],
  ['cloudsafe_deny', 'The source document is not cleared for AI use.'],
  ['invalid_input', 'Memory is empty or longer than the limit.'],
] as const;

/** Picks the most serious finding so the refusal names a concrete reason. */
export function describeMemoryRefusal(
  screen: Pick<MemoryScreenResult, 'findings' | 'ok'>
): string | null {
  if (screen.ok) return null;
  const categories = new Set(screen.findings.map((f) => f.category));
  const match = SCREEN_REFUSALS.find(([category]) => categories.has(category));

  return match ? match[1] : 'This memory could not be saved.';
}

const IMPORT_FAILURES: Readonly<Record<string, string>> = {
  'import-json-invalid': 'That JSON could not be parsed.',
  'import-json-shape-invalid':
    'Expected a JSON array of strings or { content } objects.',
  'import-payload-empty': 'Paste a list of memories first.',
  'import-payload-too-large': 'That import is larger than 256 KB.',
};

const REJECTION_LABELS: Readonly<Record<string, string>> = {
  'cloudsafe-denied': 'not cleared for AI',
  'prompt-injection-blocked': 'instruction-like',
  'secret-or-pii-blocked': 'secret or PII',
};

const focusRing =
  'outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background';

/* ------------------------------------------------------------------------ */
/* Project workspace shell                                                   */
/* ------------------------------------------------------------------------ */

export type AgentWorkspaceThreadItem = Readonly<{
  id: string;
  preview?: string;
  projectId: string | null;
  title: string;
  updatedLabel?: string;
}>;

export type ProjectWorkspaceShellProps = Readonly<{
  activeProjectId: string | null;
  activeThreadId: string | null;
  children: React.ReactNode;
  className?: string;
  /** Extra controls rendered in the workspace header, before the Incognito toggle. */
  headerActions?: React.ReactNode;
  incognito: boolean;
  onCreateProject?: (name: string) => void;
  onIncognitoChange: (incognito: boolean) => void;
  onProjectInstructionsChange?: (
    projectId: string,
    instructions: string
  ) => void;
  onSelectProject: (projectId: string | null) => void;
  onSelectThread: (threadId: string) => void;
  projects: readonly AgentProject[];
  threads: readonly AgentWorkspaceThreadItem[];
}>;

type SidebarView = 'all' | 'project';

export function ProjectWorkspaceShell({
  activeProjectId,
  activeThreadId,
  children,
  className,
  headerActions,
  incognito,
  onCreateProject,
  onIncognitoChange,
  onProjectInstructionsChange,
  onSelectProject,
  onSelectThread,
  projects,
  threads,
}: ProjectWorkspaceShellProps) {
  const [drawerOpen, setDrawerOpen] = React.useState(false);
  const activeProject = incognito
    ? null
    : (projects.find((project) => project.id === activeProjectId) ?? null);
  const activeThread = threads.find((thread) => thread.id === activeThreadId);

  const sidebar = (
    <WorkspaceSidebar
      activeProjectId={activeProjectId}
      activeThreadId={activeThreadId}
      incognito={incognito}
      onCreateProject={onCreateProject}
      onSelectProject={onSelectProject}
      onSelectThread={(threadId) => {
        onSelectThread(threadId);
        setDrawerOpen(false);
      }}
      projects={projects}
      threads={threads}
    />
  );

  return (
    <div
      className={cn(
        'flex h-full min-h-0 w-full max-w-full overflow-hidden bg-background',
        className
      )}
      data-slot="project-workspace-shell"
      data-state={incognito ? 'incognito' : 'default'}
    >
      <aside
        aria-label="Projects and threads"
        className="hidden w-64 shrink-0 flex-col border-e bg-muted/30 md:flex"
      >
        {sidebar}
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-12 shrink-0 items-center gap-1.5 border-b px-2 sm:px-3">
          <Sheet onOpenChange={setDrawerOpen} open={drawerOpen}>
            <SheetTrigger asChild>
              <Button
                aria-label="Open projects"
                className="md:hidden"
                size="icon-sm"
                variant="ghost"
              >
                <ListIcon />
              </Button>
            </SheetTrigger>
            <SheetContent className="w-[min(20rem,85vw)] gap-0 p-0" side="left">
              <SheetHeader className="border-b">
                <SheetTitle>Projects</SheetTitle>
                <SheetDescription>Threads grouped by project</SheetDescription>
              </SheetHeader>
              {sidebar}
            </SheetContent>
          </Sheet>

          <div className="flex min-w-0 flex-1 flex-col">
            <span className="truncate text-xs text-muted-foreground">
              {incognito ? 'No project' : (activeProject?.name ?? 'No project')}
            </span>
            <h2 className="truncate text-sm leading-tight font-semibold">
              {incognito
                ? 'Incognito chat'
                : (activeThread?.title ?? 'New thread')}
            </h2>
          </div>

          {activeProject && (
            <ProjectContextPopover
              key={`${activeProject.id}:${activeProject.revision}`}
              onSave={onProjectInstructionsChange}
              project={activeProject}
            />
          )}
          {headerActions}
          <Button
            aria-label="Incognito"
            aria-pressed={incognito}
            className={cn(
              'shrink-0',
              incognito &&
                'bg-violet-600 text-white hover:bg-violet-600/90 dark:bg-violet-500'
            )}
            data-slot="incognito-toggle"
            data-state={incognito ? 'on' : 'off'}
            onClick={() => onIncognitoChange(!incognito)}
            size="sm"
            variant={incognito ? 'default' : 'outline'}
          >
            <EyeOffIcon />
            <span className="hidden sm:inline">Incognito</span>
          </Button>
        </header>

        {incognito && (
          <div
            className="flex shrink-0 items-start gap-2 border-b border-violet-500/25 bg-violet-500/10 px-3 py-2 text-xs text-violet-900 dark:text-violet-200"
            data-slot="incognito-banner"
            role="status"
          >
            <EyeOffIcon aria-hidden className="mt-px size-3.5 shrink-0" />
            <p className="min-w-0">
              <span className="font-semibold">Incognito active:</span> history,
              project context, and memory paused. Nothing from this chat is
              saved.
            </p>
          </div>
        )}

        <div className="flex min-h-0 min-w-0 flex-1">{children}</div>
      </div>
    </div>
  );
}

function WorkspaceSidebar({
  activeProjectId,
  activeThreadId,
  incognito,
  onCreateProject,
  onSelectProject,
  onSelectThread,
  projects,
  threads,
}: Readonly<{
  activeProjectId: string | null;
  activeThreadId: string | null;
  incognito: boolean;
  onCreateProject?: (name: string) => void;
  onSelectProject: (projectId: string | null) => void;
  onSelectThread: (threadId: string) => void;
  projects: readonly AgentProject[];
  threads: readonly AgentWorkspaceThreadItem[];
}>) {
  const [view, setView] = React.useState<SidebarView>('project');
  const [draftName, setDraftName] = React.useState<string | null>(null);
  const projectName = (id: string | null) =>
    projects.find((project) => project.id === id)?.name;

  const renderThread = (thread: AgentWorkspaceThreadItem, hint?: string) => (
    <li key={thread.id}>
      <button
        aria-current={thread.id === activeThreadId ? 'page' : undefined}
        className={cn(
          'flex w-full min-w-0 flex-col rounded-md px-2 py-1.5 text-start text-sm hover:bg-accent disabled:pointer-events-none',
          thread.id === activeThreadId && 'bg-accent font-medium',
          focusRing
        )}
        data-slot="workspace-thread"
        disabled={incognito}
        onClick={() => onSelectThread(thread.id)}
        type="button"
      >
        <span className="truncate">{thread.title}</span>
        {(hint ?? thread.preview ?? thread.updatedLabel) && (
          <span className="truncate text-xs font-normal text-muted-foreground">
            {hint ?? thread.preview ?? thread.updatedLabel}
          </span>
        )}
      </button>
    </li>
  );

  const submitProject = (event: React.FormEvent) => {
    event.preventDefault();
    const name = draftName?.trim().slice(0, MAX_PROJECT_NAME_CHARS);
    if (name) onCreateProject?.(name);
    setDraftName(null);
  };

  return (
    <nav
      aria-label="Projects and threads"
      className={cn(
        'flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-2',
        incognito && 'opacity-60'
      )}
      data-slot="workspace-sidebar"
    >
      <div
        aria-label="Group threads"
        className="grid grid-cols-2 gap-1 rounded-lg bg-muted p-0.5"
        role="group"
      >
        {(
          [
            [
              'project',
              'By project',
              <ArchiveIcon key="project" aria-hidden className="size-3.5" />,
            ],
            [
              'all',
              'All threads',
              <ListIcon key="all" aria-hidden className="size-3.5" />,
            ],
          ] as const
        ).map(([value, label, icon]) => (
          <button
            key={value}
            aria-pressed={view === value}
            className={cn(
              'flex items-center justify-center gap-1.5 rounded-md px-2 py-1 text-xs font-medium text-muted-foreground',
              view === value && 'bg-background text-foreground shadow-xs',
              focusRing
            )}
            onClick={() => setView(value)}
            type="button"
          >
            {icon}
            {label}
          </button>
        ))}
      </div>

      {incognito && (
        <p className="px-2 text-xs text-muted-foreground">
          Projects and history are hidden while Incognito is on.
        </p>
      )}

      {view === 'all' ? (
        <ul className="flex flex-col gap-0.5">
          {threads.map((thread) =>
            renderThread(thread, projectName(thread.projectId) ?? 'No project')
          )}
        </ul>
      ) : (
        <div className="flex flex-col gap-1">
          <div className="flex items-center justify-between px-2">
            <span className="text-xs font-semibold text-muted-foreground uppercase">
              Projects
            </span>
            {onCreateProject && (
              <Button
                aria-label="New project"
                disabled={incognito}
                onClick={() => setDraftName('')}
                size="icon-xs"
                variant="ghost"
              >
                <PlusIcon />
              </Button>
            )}
          </div>
          {draftName !== null && (
            <form className="flex gap-1 px-1" onSubmit={submitProject}>
              <Input
                aria-label="Project name"
                autoFocus
                className="h-8 text-sm"
                maxLength={MAX_PROJECT_NAME_CHARS}
                onChange={(event) => setDraftName(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Escape') setDraftName(null);
                }}
                placeholder="Project name"
                value={draftName}
              />
              <Button size="sm" type="submit">
                Add
              </Button>
            </form>
          )}
          <ul className="flex flex-col gap-0.5">
            {projects.map((project) => {
              const projectThreads = threads.filter(
                (thread) => thread.projectId === project.id
              );
              const isActive = project.id === activeProjectId && !incognito;

              return (
                <li key={project.id} className="flex flex-col gap-0.5">
                  <button
                    aria-expanded={isActive}
                    className={cn(
                      'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-start text-sm hover:bg-accent disabled:pointer-events-none',
                      isActive && 'font-semibold',
                      focusRing
                    )}
                    data-slot="workspace-project"
                    data-state={isActive ? 'active' : 'inactive'}
                    disabled={incognito}
                    onClick={() => onSelectProject(project.id)}
                    type="button"
                  >
                    <ArchiveIcon
                      aria-hidden
                      className="size-4 shrink-0 text-muted-foreground"
                    />
                    <span className="min-w-0 flex-1 truncate">
                      {project.name}
                    </span>
                    <span className="text-xs font-normal text-muted-foreground tabular-nums">
                      {projectThreads.length}
                    </span>
                  </button>
                  {isActive && projectThreads.length > 0 && (
                    <ul className="ms-4 flex flex-col gap-0.5 border-s ps-1.5">
                      {projectThreads.map((thread) => renderThread(thread))}
                    </ul>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </nav>
  );
}

function ProjectContextPopover({
  onSave,
  project,
}: Readonly<{
  onSave?: (projectId: string, instructions: string) => void;
  project: AgentProject;
}>) {
  const [open, setOpen] = React.useState(false);
  // `null` until the user types, so the field tracks saved instructions.
  const [edited, setEdited] = React.useState<string | null>(null);
  const draft = edited ?? project.instructions;
  const sanitized = sanitizeProjectInstructions(draft);
  const warning = sanitized.ok
    ? null
    : sanitized.hasSecretsOrPii
      ? 'Remove secrets or personal identifiers before saving.'
      : sanitized.hasBlockedDirectives
        ? 'Instructions cannot tell the model to ignore rules or send data elsewhere.'
        : 'These instructions could not be saved.';
  const dirty = sanitized.text !== project.instructions.trim();

  return (
    <Popover
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setEdited(null);
      }}
      open={open}
    >
      <PopoverTrigger asChild>
        <Button
          aria-label="Project instructions and files"
          className="shrink-0"
          data-slot="project-context-trigger"
          size="sm"
          variant="ghost"
        >
          <BookOpenCheck />
          <span className="hidden lg:inline">Instructions</span>
          <span className="text-xs text-muted-foreground tabular-nums">
            {project.files.length}
          </span>
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        className="flex w-[min(24rem,calc(100vw-2rem))] flex-col gap-3"
        data-slot="project-context"
      >
        <PopoverHeader>
          <PopoverTitle>{project.name}</PopoverTitle>
          <PopoverDescription>
            Every thread in this project starts with these instructions and
            files.
          </PopoverDescription>
        </PopoverHeader>
        <Textarea
          aria-invalid={!sanitized.ok || undefined}
          aria-label="Project instructions"
          className="max-h-48 min-h-24 text-sm"
          onChange={(event) => setEdited(event.target.value)}
          value={draft}
        />
        {warning && (
          <p
            className="flex items-start gap-1.5 text-xs text-destructive"
            role="alert"
          >
            <TriangleAlert aria-hidden className="mt-px size-3.5 shrink-0" />
            {warning}
          </p>
        )}
        <div className="flex flex-col gap-1">
          <span className="text-xs font-semibold text-muted-foreground uppercase">
            Files
          </span>
          <ul className="flex flex-col gap-1">
            {project.files.map((file) => (
              <li
                key={file.id}
                className="flex min-w-0 items-center gap-2 text-sm"
              >
                <FileTextIcon
                  aria-hidden
                  className="size-3.5 shrink-0 text-muted-foreground"
                />
                <span className="min-w-0 flex-1 truncate">{file.title}</span>
                <span
                  className={cn(
                    memoryPillClassName,
                    file.cloudSafe
                      ? 'border-emerald-600/25 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                      : 'border-amber-600/30 bg-amber-500/10 text-amber-800 dark:text-amber-300'
                  )}
                  data-slot="cloudsafe-badge"
                  data-state={file.cloudSafe ? 'safe' : 'blocked'}
                >
                  {file.cloudSafe ? (
                    <ShieldCheckIcon aria-hidden className="size-3" />
                  ) : (
                    <TriangleAlert aria-hidden className="size-3" />
                  )}
                  {file.cloudSafe ? 'CloudSafe' : 'Excluded'}
                </span>
              </li>
            ))}
          </ul>
        </div>
        <div className="flex justify-end gap-2">
          <Button onClick={() => setOpen(false)} size="sm" variant="ghost">
            Close
          </Button>
          <Button
            disabled={!sanitized.ok || !dirty || !onSave}
            onClick={() => {
              onSave?.(project.id, sanitized.text);
              setOpen(false);
              setEdited(null);
            }}
            size="sm"
          >
            Save
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

/* ------------------------------------------------------------------------ */
/* Memory panel                                                              */
/* ------------------------------------------------------------------------ */

export type MemoryPanelTab = 'active' | 'pending' | 'pinned';

export type MemoryPanelAction =
  | Readonly<{
      binding: MemoryScopeBinding;
      content: string;
      tags: readonly string[];
      type: 'add';
    }>
  | Readonly<{
      binding: MemoryScopeBinding;
      items: readonly MemoryImportCandidate[];
      type: 'import';
    }>
  | Readonly<{ content: string; memoryId: string; type: 'edit' }>
  | Readonly<{
      memoryId: string;
      type: 'confirm' | 'forget' | 'reject' | 'toggle-pin';
    }>;

export type CreateMemoryEntryInput = Readonly<{
  binding: MemoryScopeBinding;
  content: string;
  id: string;
  nowMs: number;
  ownerId: string;
  pinned?: boolean;
  provenance: MemoryProvenance;
  status?: MemoryStatus;
  tags?: readonly string[];
  tenantId: string;
}>;

export function createMemoryEntry({
  binding,
  content,
  id,
  nowMs,
  ownerId,
  pinned = false,
  provenance,
  status = 'active',
  tags = [],
  tenantId,
}: CreateMemoryEntryInput): AgentMemoryEntry {
  return {
    ...binding,
    content,
    createdAtMs: nowMs,
    id,
    ownerId,
    payloadSha256: computeMemoryPayloadSha256({
      ...binding,
      content,
      pinned,
      tags,
    }),
    pinned,
    provenance,
    revision: 1,
    status,
    tags,
    tenantId,
    updatedAtMs: nowMs,
  };
}

export type MemoryActionContext = Readonly<{
  nowMs: number;
  ownerId: string;
  /** Thread the human was in when they added or edited a memory. */
  sourceLabel?: string;
  sourceThreadId?: string;
  tenantId: string;
}>;

/** Applies a panel action to a local memory list, for apps that keep memory client-side. */
export function applyMemoryAction(
  memories: readonly AgentMemoryEntry[],
  action: MemoryPanelAction,
  context: MemoryActionContext
): AgentMemoryEntry[] {
  const { nowMs, ownerId, sourceLabel, sourceThreadId, tenantId } = context;
  const human: MemoryProvenance = {
    channel: 'human_http',
    sourceKind: 'user_explicit',
    taint: 'trusted_human',
    ...(sourceThreadId ? { sourceLabel, sourceThreadId } : {}),
  };

  switch (action.type) {
    case 'add': {
      return [
        createMemoryEntry({
          ...action,
          id: `mem-${nowMs}`,
          nowMs,
          ownerId,
          provenance: human,
          tenantId,
        }),
        ...memories,
      ];
    }
    case 'import': {
      return [
        ...action.items.map((item) =>
          createMemoryEntry({
            binding: action.binding,
            content: item.content,
            id: `mem-${nowMs}-${item.index}`,
            nowMs,
            ownerId,
            provenance: item.provenance,
            status: 'pending_confirm',
            tags: item.tags,
            tenantId,
          })
        ),
        ...memories,
      ];
    }
    case 'forget':
    case 'reject': {
      return memories.filter((memory) => memory.id !== action.memoryId);
    }
    default: {
      return memories.map((memory) => {
        if (memory.id !== action.memoryId) return memory;
        const next: AgentMemoryEntry =
          action.type === 'edit'
            ? { ...memory, content: action.content, provenance: human }
            : action.type === 'toggle-pin'
              ? { ...memory, pinned: !memory.pinned }
              : {
                  ...memory,
                  provenance: {
                    ...memory.provenance,
                    confirmedAtMs: nowMs,
                    confirmedBy: ownerId,
                  },
                  status: 'active',
                };

        return {
          ...next,
          baseRevision: memory.revision,
          payloadSha256: computeMemoryPayloadSha256(next),
          revision: memory.revision + 1,
          updatedAtMs: nowMs,
        };
      });
    }
  }
}

export function isMemoryInScope(
  memory: AgentMemoryEntry,
  scope: Pick<
    MemoryPanelProps,
    'allowGlobalMemory' | 'ownerId' | 'projectId' | 'tenantId'
  >
): boolean {
  return (
    memory.ownerId === scope.ownerId &&
    memory.tenantId === scope.tenantId &&
    (memory.scope === 'project'
      ? memory.projectId === scope.projectId
      : scope.projectId === null || scope.allowGlobalMemory === true)
  );
}

export type MemoryPanelProps = Readonly<{
  allowGlobalMemory?: boolean;
  className?: string;
  /** Extra controls rendered at the end of the panel header, such as a close button. */
  headerActions?: React.ReactNode;
  incognito: boolean;
  memories: readonly AgentMemoryEntry[];
  /** Every edit the panel makes. Pass it to `applyMemoryAction` or your API. */
  onAction: (action: MemoryPanelAction) => void;
  onSelectSource?: (provenance: MemoryProvenance) => void;
  ownerId: string;
  projectId: string | null;
  tenantId: string;
  /** Threads used to title a memory's source when its provenance has no label. */
  threads?: readonly AgentWorkspaceThreadItem[];
}>;

const TAB_LABELS: Readonly<Record<MemoryPanelTab, string>> = {
  active: 'Active',
  pending: 'Pending review',
  pinned: 'Pinned',
};

const isMemoryPanelTab = (value: unknown): value is MemoryPanelTab =>
  typeof value === 'string' && value in TAB_LABELS;

export function MemoryPanel({
  allowGlobalMemory = false,
  className,
  headerActions,
  incognito,
  memories,
  onAction,
  onSelectSource,
  ownerId,
  projectId,
  tenantId,
  threads,
}: MemoryPanelProps) {
  const [tab, setTab] = React.useState<MemoryPanelTab>('active');
  const [query, setQuery] = React.useState('');
  const [draft, setDraft] = React.useState('');

  if (incognito) {
    return (
      <section
        className={cn(
          'relative flex h-full flex-col items-center justify-center gap-2 p-6 text-center',
          className
        )}
        data-slot="memory-panel"
        data-state="paused"
      >
        <EyeOffIcon aria-hidden className="size-6 text-violet-500" />
        <p className="text-sm font-medium">Memory paused in Incognito</p>
        <p className="max-w-60 text-xs text-muted-foreground">
          Zero memories read or written. Turn Incognito off to use what the
          agent remembers.
        </p>
        {headerActions && (
          <div className="absolute end-3 top-2">{headerActions}</div>
        )}
      </section>
    );
  }

  const scoped = memories.filter((memory) =>
    isMemoryInScope(memory, {
      allowGlobalMemory,
      ownerId,
      projectId,
      tenantId,
    })
  );
  const active = scoped
    .filter((memory) => memory.status === 'active')
    .sort(
      (a, b) =>
        Number(b.pinned) - Number(a.pinned) || b.updatedAtMs - a.updatedAtMs
    );
  const pending = scoped.filter(
    (memory) => memory.status === 'pending_confirm'
  );
  const counts: Record<MemoryPanelTab, number> = {
    active: active.length,
    pending: pending.length,
    pinned: active.filter((memory) => memory.pinned).length,
  };

  const searching = query.trim().length > 0;
  const recalled = searching
    ? recallMemoriesLexical(memories, query, {
        allowGlobalMemory,
        incognito,
        ownerId,
        projectId,
        tenantId,
      }).map((hit) => hit.memory)
    : active;
  const queryTokens = extractMemorySearchTokens(query);
  const visible =
    tab === 'pending'
      ? pending.filter(
          (memory) =>
            !searching ||
            extractMemorySearchTokens(memory.content).some((token) =>
              queryTokens.includes(token)
            )
        )
      : tab === 'pinned'
        ? recalled.filter((memory) => memory.pinned)
        : recalled;

  const screen = screenMemoryContent({ content: draft });
  const refusal = draft.trim() ? describeMemoryRefusal(screen) : null;
  const scopeBinding: MemoryScopeBinding = projectId
    ? { projectId, scope: 'project' }
    : { projectId: null, scope: 'global' };

  return (
    <section
      aria-label="Memory"
      className={cn('flex h-full min-h-0 flex-col', className)}
      data-slot="memory-panel"
      data-state="active"
    >
      <header className="flex items-center gap-2 border-b px-3 py-2">
        <Lightbulb aria-hidden className="size-4 text-muted-foreground" />
        <h3 className="flex-1 text-sm font-semibold">Memory</h3>
        <MemoryImportPopover
          onImport={(items) => {
            onAction({ binding: scopeBinding, items, type: 'import' });
            if (items.length > 0) setTab('pending');
          }}
          scopeBinding={scopeBinding}
        />
        {headerActions}
      </header>

      <div className="flex flex-col gap-2 border-b px-3 py-2">
        <div className="relative">
          <SearchIcon
            aria-hidden
            className="pointer-events-none absolute start-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            aria-label="Search memories"
            className="h-8 ps-8 text-sm"
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search memories"
            type="search"
            value={query}
          />
        </div>
      </div>

      <Tabs
        className="flex min-h-0 flex-1 flex-col gap-0"
        onValueChange={(value) => {
          if (isMemoryPanelTab(value)) setTab(value);
        }}
        value={tab}
      >
        <TabsList className="mx-3 mt-2 grid h-8 w-auto shrink-0 grid-cols-3">
          {(Object.keys(TAB_LABELS) as MemoryPanelTab[]).map((value) => (
            <TabsTrigger
              key={value}
              className="min-w-0 px-1.5 text-xs"
              value={value}
            >
              <span className="truncate">{TAB_LABELS[value]}</span>
              <span className="text-muted-foreground tabular-nums">
                {counts[value]}
              </span>
            </TabsTrigger>
          ))}
        </TabsList>
        <TabsContent
          className="min-h-0 w-full flex-1 overflow-y-auto px-3 py-2"
          value={tab}
        >
          {tab === 'pending' && visible.length > 0 && (
            <p className="mb-2 text-xs text-muted-foreground">
              Imported and tool-written memories stay out of replies until you
              confirm them.
            </p>
          )}
          {visible.length === 0 ? (
            <p className="py-6 text-center text-xs text-muted-foreground">
              {searching
                ? 'No memories match that search.'
                : tab === 'pending'
                  ? 'Nothing waiting for review.'
                  : tab === 'pinned'
                    ? 'Pin a memory to keep it in every reply.'
                    : 'No memories yet.'}
            </p>
          ) : (
            <ul className="flex flex-col gap-2">
              {visible.map((memory) => (
                <MemoryItem
                  key={`${memory.id}:${memory.revision}`}
                  memory={memory}
                  onAction={onAction}
                  onSelectSource={onSelectSource}
                  sourceLabel={
                    memory.provenance.sourceLabel ??
                    threads?.find(
                      (item) => item.id === memory.provenance.sourceThreadId
                    )?.title
                  }
                />
              ))}
            </ul>
          )}
        </TabsContent>
      </Tabs>

      <form
        className="flex flex-col gap-1.5 border-t p-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (!screen.ok) return;
          onAction({
            binding: scopeBinding,
            content: screen.normalizedContent,
            tags: screen.normalizedTags,
            type: 'add',
          });
          setDraft('');
          setTab('active');
        }}
      >
        <div className="flex gap-1.5">
          <Input
            aria-describedby={refusal ? 'memory-add-refusal' : undefined}
            aria-invalid={refusal ? true : undefined}
            aria-label="Add a memory"
            className="h-8 text-sm"
            onChange={(event) => setDraft(event.target.value)}
            placeholder="Remember that…"
            value={draft}
          />
          <Button disabled={!screen.ok} size="sm" type="submit">
            Add
          </Button>
        </div>
        {refusal && (
          <p
            className="flex items-start gap-1.5 text-xs text-destructive"
            id="memory-add-refusal"
            role="alert"
          >
            <TriangleAlert aria-hidden className="mt-px size-3.5 shrink-0" />
            {refusal}
          </p>
        )}
      </form>
    </section>
  );
}

export type MemoryPanelSheetProps = MemoryPanelProps;

/** The memory panel as a right slide-over, with a header trigger that counts items awaiting review. */
export function MemoryPanelSheet({
  headerActions,
  onSelectSource,
  ...props
}: MemoryPanelSheetProps) {
  const [open, setOpen] = React.useState(false);
  const pendingCount = props.incognito
    ? 0
    : props.memories.filter(
        (memory) =>
          memory.status === 'pending_confirm' && isMemoryInScope(memory, props)
      ).length;

  return (
    <Sheet onOpenChange={setOpen} open={open}>
      <SheetTrigger asChild>
        <Button
          aria-label={
            pendingCount > 0
              ? `Memory, ${pendingCount} awaiting review`
              : 'Memory'
          }
          className="shrink-0"
          data-slot="memory-panel-trigger"
          size="sm"
          variant="ghost"
        >
          <Lightbulb />
          <span className="hidden sm:inline">Memory</span>
          {pendingCount > 0 && (
            <span className="rounded-full bg-amber-500 px-1.5 text-xs leading-4 font-semibold text-white tabular-nums">
              {pendingCount}
            </span>
          )}
        </Button>
      </SheetTrigger>
      <SheetContent
        className="w-[min(24rem,100vw)] gap-0 p-0 sm:max-w-sm"
        showCloseButton={false}
      >
        <SheetTitle className="sr-only">Memory</SheetTitle>
        <SheetDescription className="sr-only">
          What the agent remembers across threads
        </SheetDescription>
        <MemoryPanel
          {...props}
          headerActions={
            <>
              {headerActions}
              <SheetClose asChild>
                <Button
                  aria-label="Close memory"
                  size="icon-xs"
                  variant="ghost"
                >
                  <XIcon />
                </Button>
              </SheetClose>
            </>
          }
          onSelectSource={
            onSelectSource &&
            ((provenance) => {
              setOpen(false);
              onSelectSource(provenance);
            })
          }
        />
      </SheetContent>
    </Sheet>
  );
}

function MemoryItem({
  memory,
  onAction,
  onSelectSource,
  sourceLabel,
}: Readonly<
  Pick<MemoryPanelProps, 'onAction' | 'onSelectSource'> & {
    memory: AgentMemoryEntry;
    sourceLabel?: string;
  }
>) {
  const [editing, setEditing] = React.useState<string | null>(null);
  const pending = memory.status === 'pending_confirm';
  const { provenance } = memory;
  const editScreen =
    editing === null ? null : screenMemoryContent({ content: editing });
  const editRefusal = editScreen ? describeMemoryRefusal(editScreen) : null;

  return (
    <li
      className={cn(
        'flex flex-col gap-2 rounded-lg border p-2.5 text-sm',
        pending && 'border-dashed border-amber-500/50 bg-amber-500/5',
        memory.pinned && !pending && 'border-primary/30'
      )}
      data-slot="memory-item"
      data-state={pending ? 'pending' : memory.pinned ? 'pinned' : 'active'}
    >
      {editing === null ? (
        <p className="break-words">{memory.content}</p>
      ) : (
        <div className="flex flex-col gap-1.5">
          <Textarea
            aria-invalid={editRefusal ? true : undefined}
            aria-label="Edit memory"
            autoFocus
            className="min-h-16 text-sm"
            onChange={(event) => setEditing(event.target.value)}
            value={editing}
          />
          {editRefusal && (
            <p className="text-xs text-destructive" role="alert">
              {editRefusal}
            </p>
          )}
          <div className="flex justify-end gap-1.5">
            <Button onClick={() => setEditing(null)} size="xs" variant="ghost">
              Cancel
            </Button>
            <Button
              disabled={!editScreen?.ok}
              onClick={() => {
                if (!editScreen?.ok) return;
                onAction({
                  content: editScreen.normalizedContent,
                  memoryId: memory.id,
                  type: 'edit',
                });
                setEditing(null);
              }}
              size="xs"
            >
              Save
            </Button>
          </div>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-1">
        <MemoryProvenancePill provenance={provenance} />
        {pending && (
          <span
            className={cn(
              memoryPillClassName,
              'border-amber-600/30 text-amber-800 dark:text-amber-300'
            )}
          >
            Confirm required
          </span>
        )}
        {provenance.sourceThreadId && onSelectSource ? (
          <button
            className={cn(
              memoryPillClassName,
              'max-w-full min-w-0 border-border text-muted-foreground hover:bg-accent hover:text-foreground',
              focusRing
            )}
            data-slot="memory-source"
            onClick={() => onSelectSource(provenance)}
            title={`Open ${sourceLabel ?? 'source thread'}`}
            type="button"
          >
            <MessageSquareText aria-hidden className="size-3" />
            <span className="truncate">{sourceLabel ?? 'Source thread'}</span>
          </button>
        ) : (
          sourceLabel && (
            <span
              className={cn(
                memoryPillClassName,
                'min-w-0 border-border text-muted-foreground'
              )}
            >
              <span className="truncate">{sourceLabel}</span>
            </span>
          )
        )}
        {memory.scope === 'global' && (
          <span
            className={cn(
              memoryPillClassName,
              'border-border text-muted-foreground'
            )}
          >
            All projects
          </span>
        )}
      </div>

      {pending ? (
        <div className="flex gap-1.5">
          <Button
            className="flex-1"
            data-action="confirm-memory"
            onClick={() => onAction({ memoryId: memory.id, type: 'confirm' })}
            size="xs"
          >
            <CheckIcon />
            Confirm
          </Button>
          <Button
            className="flex-1"
            data-action="reject-memory"
            onClick={() => onAction({ memoryId: memory.id, type: 'reject' })}
            size="xs"
            variant="outline"
          >
            <XIcon />
            Reject
          </Button>
        </div>
      ) : (
        editing === null && (
          <div className="-mb-1 flex justify-end gap-0.5">
            <Button
              aria-label={memory.pinned ? 'Unpin memory' : 'Pin memory'}
              aria-pressed={memory.pinned}
              onClick={() =>
                onAction({ memoryId: memory.id, type: 'toggle-pin' })
              }
              size="icon-xs"
              variant="ghost"
            >
              <PinIcon
                className={
                  memory.pinned ? 'fill-current text-foreground' : undefined
                }
              />
            </Button>
            <Button
              aria-label="Edit memory"
              onClick={() => setEditing(memory.content)}
              size="icon-xs"
              variant="ghost"
            >
              <PencilIcon />
            </Button>
            <Button
              aria-label="Forget memory"
              className="hover:text-destructive"
              onClick={() => onAction({ memoryId: memory.id, type: 'forget' })}
              size="icon-xs"
              title="Forget permanently"
              variant="ghost"
            >
              <Trash2Icon />
            </Button>
          </div>
        )
      )}
    </li>
  );
}

function MemoryImportPopover({
  onImport,
  scopeBinding,
}: Readonly<{
  onImport: (items: readonly MemoryImportCandidate[]) => void;
  scopeBinding: MemoryScopeBinding;
}>) {
  const [open, setOpen] = React.useState(false);
  const [raw, setRaw] = React.useState('');
  const [result, setResult] = React.useState<string | null>(null);

  const runImport = () => {
    const parsed = parseImportedMemories(raw, 'auto', scopeBinding);
    if (!parsed.ok) {
      setResult(
        IMPORT_FAILURES[parsed.reason ?? ''] ?? 'That import could not be read.'
      );
      return;
    }
    onImport(parsed.items);
    const skipped = parsed.rejected.map(
      (item) => REJECTION_LABELS[item.reason] ?? 'invalid'
    );
    setResult(
      [
        `${parsed.items.length} sent to Pending review.`,
        skipped.length > 0 &&
          `${skipped.length} skipped (${[...new Set(skipped)].join(', ')}).`,
      ]
        .filter(Boolean)
        .join(' ')
    );
    if (parsed.items.length > 0) setRaw('');
  };

  return (
    <Popover
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setResult(null);
      }}
      open={open}
    >
      <PopoverTrigger asChild>
        <Button data-slot="memory-import-trigger" size="xs" variant="outline">
          <FileUp />
          Import memory
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        className="flex w-[min(22rem,calc(100vw-2rem))] flex-col gap-2"
        data-slot="memory-import"
      >
        <PopoverHeader>
          <PopoverTitle>Import memory</PopoverTitle>
          <PopoverDescription>
            Paste Markdown bullets or a JSON list. Imports land in Pending
            review until you confirm each one.
          </PopoverDescription>
        </PopoverHeader>
        <Textarea
          aria-label="Memories to import"
          className="min-h-28 font-mono text-xs"
          onChange={(event) => setRaw(event.target.value)}
          placeholder={'- Prefers metric units\n- Ships on Tuesdays'}
          value={raw}
        />
        {result && (
          <p className="text-xs text-muted-foreground" role="status">
            {result}
          </p>
        )}
        <Button disabled={!raw.trim()} onClick={runImport} size="sm">
          Add to review
        </Button>
      </PopoverContent>
    </Popover>
  );
}

/* ------------------------------------------------------------------------ */
/* Thread branch tree                                                        */
/* ------------------------------------------------------------------------ */

export type ThreadBranchForkTarget = Readonly<{
  /** Artifact checkpoint the new branch pins, or `{ kind: 'none' }`. */
  artifactState: ThreadBranchArtifactState;
  /** Branch that owns `messageId`; the new branch becomes its child. */
  branchId: string;
  messageId: string;
  turn: number;
}>;

export type ThreadBranchForkResult = Readonly<{
  branch: ThreadBranchNode;
  branches: readonly ThreadBranchNode[];
}>;

export type ThreadBranchTreeProps = Readonly<{
  activeBranchId: string;
  branches: readonly ThreadBranchNode[];
  className?: string;
  /** The message a new branch forks from. Omit to hide the Fork here trigger. */
  forkTarget?: ThreadBranchForkTarget | null;
  incognito: boolean;
  /** Called with the updated branch list after `forkThreadBranch` accepts the fork. */
  onFork?: (result: ThreadBranchForkResult) => void;
  onSelectBranch: (branchId: string) => void;
}>;

export function ThreadBranchTree({
  activeBranchId,
  branches,
  className,
  forkTarget,
  incognito,
  onFork,
  onSelectBranch,
}: ThreadBranchTreeProps) {
  const [forkError, setForkError] = React.useState<string | null>(null);
  const tree = buildThreadBranchTree(branches);
  const forkVersion =
    forkTarget?.artifactState.kind === 'checkpoint'
      ? forkTarget.artifactState.artifactVersion
      : null;

  const fork = () => {
    const parent = branches.find((item) => item.id === forkTarget?.branchId);
    if (!forkTarget || !parent) return;
    const result = forkThreadBranch(branches, {
      artifactState: forkTarget.artifactState,
      branchId: `${parent.threadId}-branch-${branches.length + 1}`,
      forkedFromMessageId: forkTarget.messageId,
      incognito,
      label: `Alt from turn ${forkTarget.turn}`,
      nowMs: Date.now(),
      ownerId: parent.ownerId,
      parentBranchId: parent.id,
      projectId: parent.projectId,
      tenantId: parent.tenantId,
      threadId: parent.threadId,
    });
    setForkError(result.ok ? null : result.reason);
    if (result.ok) onFork?.(result);
  };
  const lineage = new Set(
    getThreadBranchLineage(branches, activeBranchId).map((branch) => branch.id)
  );

  const renderLevel = (items: readonly ThreadBranchTreeItem[]) => (
    <ul className="flex flex-col gap-0.5">
      {items.map(({ branch, children }) => {
        const active = branch.id === activeBranchId;
        const version = getBranchVersionLabel(branch);

        return (
          <li key={branch.id}>
            <button
              aria-current={active ? 'true' : undefined}
              className={cn(
                'flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-1 text-start text-xs hover:bg-accent',
                active && 'bg-accent font-medium',
                focusRing
              )}
              data-slot="thread-branch"
              data-state={
                active ? 'active' : lineage.has(branch.id) ? 'ancestor' : 'idle'
              }
              onClick={() => onSelectBranch(branch.id)}
              type="button"
            >
              <span
                aria-hidden
                className={cn(
                  'size-1.5 shrink-0 rounded-full',
                  active ? 'bg-primary' : 'bg-muted-foreground/40'
                )}
              />
              <span className="min-w-0 flex-1 truncate">{branch.label}</span>
              <span className="text-muted-foreground tabular-nums">
                {branch.turnCount > 0 ? `${branch.turnCount} turns` : 'new'}
              </span>
              {version && (
                <span
                  className={cn(
                    memoryPillClassName,
                    'border-border font-mono text-muted-foreground'
                  )}
                  data-slot="checkpoint-version"
                >
                  {version}
                </span>
              )}
            </button>
            {children.length > 0 && (
              <div className="ms-3 border-s ps-1.5">
                {renderLevel(children)}
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );

  return (
    <section
      aria-label="Conversation branches"
      className={cn('flex flex-col gap-2', className)}
      data-slot="thread-branch-tree"
      data-state={incognito ? 'disabled' : 'enabled'}
    >
      <div className="flex items-center gap-2">
        <GitBranchIcon aria-hidden className="size-3.5 text-muted-foreground" />
        <h3 className="flex-1 text-xs font-semibold text-muted-foreground uppercase">
          Branches
        </h3>
        {forkTarget && onFork && (
          <Button
            data-slot="fork-here"
            disabled={incognito}
            onClick={fork}
            size="xs"
            variant="outline"
          >
            <GitForkIcon />
            Fork here
            <span className="text-muted-foreground tabular-nums">
              turn {forkTarget.turn}
              {forkVersion !== null && ` · v${forkVersion}`}
            </span>
          </Button>
        )}
      </div>
      {incognito ? (
        <p className="rounded-md border border-dashed px-2 py-1.5 text-xs text-muted-foreground">
          Branches are not saved in Incognito. Turn it off to fork this
          conversation at a checkpoint.
        </p>
      ) : (
        renderLevel(tree)
      )}
      {forkError && !incognito && (
        <p className="text-xs text-destructive" role="alert">
          {forkError}
        </p>
      )}
    </section>
  );
}
