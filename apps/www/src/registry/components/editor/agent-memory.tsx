'use client';

import { cn } from 'cn';
import {
  ArchiveIcon,
  BookOpenCheck,
  CheckIcon,
  ChevronDownIcon,
  EyeOffIcon,
  FileTextIcon,
  FileUp,
  GitBranchIcon,
  GitForkIcon,
  LayersIcon,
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
import {
  type AgentMemoryEntry,
  type AgentProject,
  buildThreadBranchTree,
  computeMemoryPayloadSha256,
  extractMemorySearchTokens,
  forkThreadBranch,
  getThreadBranchLineage,
  MAX_PROJECT_FILE_EXCERPT_CHARS,
  MAX_PROJECT_FILE_TITLE_CHARS,
  MAX_PROJECT_NAME_CHARS,
  type MemoryImportCandidate,
  type MemoryProvenance,
  type MemoryScopeBinding,
  type MemoryScreenResult,
  type MemoryStatus,
  parseImportedMemories,
  recallMemoriesLexical,
  sanitizeProjectInstructions,
  screenMemoryContent,
  type ThreadBranchArtifactState,
  type ThreadBranchNode,
  type ThreadBranchTreeItem,
} from 'platejs/agent/memory';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/registry/components/editor/dropdown-menu';
import { MiddleTruncate } from '@/registry/components/editor/middle-truncate';
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from '@/registry/components/editor/popover';
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from '@/registry/components/editor/sheet';

import {
  getBranchVersionLabel,
  MemoryProvenancePill,
  memoryPillClassName,
} from './agent-memory-shell';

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

const HEADER_TRIGGER_BUTTON =
  'extend-touch-target h-9 min-w-9 shrink-0 gap-1.5 px-0 has-[>svg]:px-0 sm:w-auto sm:px-2.5 sm:has-[>svg]:px-2.5 md:h-7 md:min-w-0 pointer-coarse:h-9 pointer-coarse:min-w-9 pointer-coarse:after:inset-x-0 pointer-coarse:after:-inset-y-1';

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
            <SheetTrigger
              aria-label="Open projects"
              className="extend-touch-target size-9 md:hidden pointer-coarse:size-9 pointer-coarse:after:inset-x-0 pointer-coarse:after:-inset-y-1"
              render={<Button size="icon-sm" variant="ghost" />}
            >
              <ListIcon />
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
              HEADER_TRIGGER_BUTTON,
              incognito &&
                'bg-foreground text-background hover:bg-foreground/90'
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
            className="flex shrink-0 items-start gap-2 border-b border-border bg-muted/60 px-3 py-2 text-xs text-foreground"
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

  const submitProject = (event: React.SyntheticEvent<HTMLFormElement>) => {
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
              'flex items-center justify-center gap-1.5 rounded-md px-2 py-1 text-xs font-medium text-foreground/75 hover:text-foreground',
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
  const warning = describeInstructionsRefusal(draft);
  const dirty = sanitized.text !== project.instructions.trim();

  return (
    <Popover
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setEdited(null);
      }}
      open={open}
    >
      <PopoverTrigger
        aria-label="Project instructions and files"
        className="extend-touch-target h-9 min-w-9 shrink-0 px-2 has-[>svg]:px-2 md:h-7 md:min-w-0 md:px-2.5 md:has-[>svg]:px-2.5 pointer-coarse:h-9 pointer-coarse:min-w-9 pointer-coarse:after:inset-x-0 pointer-coarse:after:-inset-y-1"
        render={
          <Button
            data-slot="project-context-trigger"
            size="sm"
            variant="ghost"
          />
        }
      >
        <BookOpenCheck />
        <span className="hidden lg:inline">Instructions</span>
        <span className="text-xs text-muted-foreground tabular-nums">
          {project.files.length}
        </span>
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
                <MiddleTruncate className="min-w-0 flex-1">
                  {file.title}
                </MiddleTruncate>
                <CloudSafeBadge cloudSafe={file.cloudSafe} />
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
  > & { readonly includeAllProjects?: boolean }
): boolean {
  return (
    memory.ownerId === scope.ownerId &&
    memory.tenantId === scope.tenantId &&
    (scope.includeAllProjects && scope.projectId === null
      ? true
      : memory.scope === 'project'
        ? memory.projectId === scope.projectId
        : scope.projectId === null || scope.allowGlobalMemory === true)
  );
}

export type ProjectPanelAction =
  | Readonly<{
      description?: string;
      instructions?: string;
      name: string;
      type: 'create';
    }>
  | Readonly<{
      allowGlobalMemory?: boolean;
      description?: string;
      expectedRevision: number;
      instructions?: string;
      name?: string;
      projectId: string;
      type: 'update';
    }>
  | Readonly<{ projectId: string; type: 'delete' }>
  | Readonly<{
      cloudSafe?: boolean;
      excerpt?: string;
      mimeType?: string;
      projectId: string;
      title: string;
      type: 'attach-file';
    }>
  | Readonly<{ fileId: string; projectId: string; type: 'remove-file' }>;

/** Applies a project action to a local project list, for apps that keep projects client-side. */
export function applyProjectAction(
  projects: readonly AgentProject[],
  action: ProjectPanelAction,
  { nowMs, ownerId, tenantId }: MemoryActionContext
): AgentProject[] {
  switch (action.type) {
    case 'create': {
      return [
        ...projects,
        {
          allowGlobalMemory: true,
          createdAtMs: nowMs,
          description: action.description ?? '',
          files: [],
          id: `proj-${nowMs}`,
          instructions: action.instructions ?? '',
          name: action.name,
          ownerId,
          revision: 1,
          tenantId,
          updatedAtMs: nowMs,
        },
      ];
    }
    case 'delete': {
      return projects.filter((project) => project.id !== action.projectId);
    }
    default: {
      return projects.map((project) => {
        if (project.id !== action.projectId) return project;
        const next: AgentProject =
          action.type === 'update'
            ? {
                ...project,
                allowGlobalMemory:
                  action.allowGlobalMemory ?? project.allowGlobalMemory,
                description: action.description ?? project.description,
                instructions: action.instructions ?? project.instructions,
                name: action.name ?? project.name,
              }
            : action.type === 'attach-file'
              ? {
                  ...project,
                  files: [
                    ...project.files,
                    {
                      cloudSafe: action.cloudSafe ?? true,
                      excerpt: action.excerpt,
                      id: `file-${nowMs}`,
                      mimeType: action.mimeType,
                      title: action.title,
                      updatedAtMs: nowMs,
                    },
                  ],
                }
              : {
                  ...project,
                  files: project.files.filter(
                    (file) => file.id !== action.fileId
                  ),
                };

        return { ...next, revision: project.revision + 1, updatedAtMs: nowMs };
      });
    }
  }
}

function describeInstructionsRefusal(text: string): string | null {
  const sanitized = sanitizeProjectInstructions(text);
  if (sanitized.ok) return null;
  if (sanitized.hasSecretsOrPii) {
    return 'Remove secrets or personal identifiers before saving.';
  }
  return sanitized.hasBlockedDirectives
    ? 'Instructions cannot tell the model to ignore rules or send data elsewhere.'
    : 'These instructions could not be saved.';
}

const FIELD_TEXT = 'text-base sm:text-sm';
const SECTION_LABEL = 'text-xs font-semibold text-muted-foreground uppercase';
const ALL_PROJECTS = '__all-projects__';
const PROJECT_FILE_ACCEPT = '.md,.markdown,.txt,text/markdown,text/plain';

function RefusalAlert({ message }: Readonly<{ message: string | null }>) {
  if (!message) return null;

  return (
    <p
      className="flex items-start gap-1.5 text-xs text-destructive"
      role="alert"
    >
      <TriangleAlert aria-hidden className="mt-px size-3.5 shrink-0" />
      {message}
    </p>
  );
}

function CloudSafeBadge({ cloudSafe }: Readonly<{ cloudSafe: boolean }>) {
  return (
    <span
      className={cn(
        memoryPillClassName,
        'shrink-0',
        cloudSafe
          ? 'border-emerald-600/25 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
          : 'border-amber-600/30 bg-amber-500/10 text-amber-800 dark:text-amber-300'
      )}
      data-slot="cloudsafe-badge"
      data-state={cloudSafe ? 'safe' : 'blocked'}
    >
      {cloudSafe ? (
        <ShieldCheckIcon aria-hidden className="size-3" />
      ) : (
        <TriangleAlert aria-hidden className="size-3" />
      )}
      {cloudSafe ? 'CloudSafe' : 'Excluded'}
    </span>
  );
}

function MemoryProjectBar({
  onProjectAction,
  onSelectProject,
  projectId,
  projects,
}: Readonly<{
  onProjectAction?: (action: ProjectPanelAction) => void;
  onSelectProject?: (projectId: string | null) => void;
  projectId: string | null;
  projects: readonly AgentProject[];
}>) {
  const [creating, setCreating] = React.useState(false);
  const project = projects.find((item) => item.id === projectId) ?? null;

  return (
    <div
      className="flex max-h-[45%] shrink-0 flex-col gap-2 overflow-y-auto overscroll-contain border-b px-3 py-2"
      data-slot="memory-project-bar"
    >
      <div className="flex min-w-0 items-center gap-1.5">
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger>
            <button
              aria-label={`Project scope: ${project?.name ?? 'All projects'}`}
              className={cn(
                'flex h-8 min-w-0 flex-1 items-center gap-1.5 rounded-md border border-input bg-background px-2.5 text-sm shadow-xs hover:bg-muted/50',
                focusRing
              )}
              data-slot="memory-project-scope"
              disabled={!onSelectProject}
              type="button"
            >
              <LayersIcon
                aria-hidden
                className="size-3.5 shrink-0 text-muted-foreground"
              />
              <span className="min-w-0 flex-1 truncate text-start">
                {project?.name ?? 'All projects'}
              </span>
              <ChevronDownIcon
                aria-hidden
                className="size-3.5 shrink-0 text-muted-foreground"
              />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="min-w-56">
            <DropdownMenuRadioGroup
              onValueChange={(value) =>
                onSelectProject?.(value === ALL_PROJECTS ? null : value)
              }
              value={projectId ?? ALL_PROJECTS}
            >
              <DropdownMenuRadioItem value={ALL_PROJECTS}>
                All projects
              </DropdownMenuRadioItem>
              {projects.map((item) => (
                <DropdownMenuRadioItem key={item.id} value={item.id}>
                  <span className="truncate">{item.name}</span>
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
        {onProjectAction && (
          <Button
            aria-expanded={creating}
            className="shrink-0"
            data-slot="new-project-trigger"
            onClick={() => setCreating((value) => !value)}
            size="sm"
            variant="ghost"
          >
            <PlusIcon />
            New
          </Button>
        )}
      </div>
      {creating && onProjectAction && (
        <NewProjectForm
          onCancel={() => setCreating(false)}
          onCreate={(input) => {
            onProjectAction({ ...input, type: 'create' });
            setCreating(false);
          }}
        />
      )}
      {project && (
        <ProjectContextSection
          key={project.id}
          onDeleted={() => onSelectProject?.(null)}
          onProjectAction={onProjectAction}
          project={project}
        />
      )}
    </div>
  );
}

function NewProjectForm({
  onCancel,
  onCreate,
}: Readonly<{
  onCancel: () => void;
  onCreate: (input: Readonly<{ instructions?: string; name: string }>) => void;
}>) {
  const [name, setName] = React.useState('');
  const [instructions, setInstructions] = React.useState('');
  const refusal = describeInstructionsRefusal(instructions);
  const trimmed = name.trim().slice(0, MAX_PROJECT_NAME_CHARS);

  return (
    <form
      aria-label="New project"
      className="flex flex-col gap-1.5 rounded-lg border border-dashed p-2.5"
      data-slot="new-project-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (!trimmed || refusal) return;
        const { text } = sanitizeProjectInstructions(instructions);
        onCreate({ instructions: text || undefined, name: trimmed });
      }}
    >
      <Input
        aria-label="Project name"
        autoFocus
        className={cn('h-8', FIELD_TEXT)}
        maxLength={MAX_PROJECT_NAME_CHARS}
        onChange={(event) => setName(event.target.value)}
        placeholder="Project name"
        value={name}
      />
      <Textarea
        aria-invalid={refusal ? true : undefined}
        aria-label="Project instructions"
        className={cn('min-h-16', FIELD_TEXT)}
        onChange={(event) => setInstructions(event.target.value)}
        placeholder="Instructions every thread in this project starts with (optional)"
        value={instructions}
      />
      <RefusalAlert message={refusal} />
      <div className="flex justify-end gap-1.5">
        <Button onClick={onCancel} size="xs" type="button" variant="ghost">
          Cancel
        </Button>
        <Button disabled={!trimmed || Boolean(refusal)} size="xs" type="submit">
          Create project
        </Button>
      </div>
    </form>
  );
}

function ProjectContextSection({
  onDeleted,
  onProjectAction,
  project,
}: Readonly<{
  onDeleted: () => void;
  onProjectAction?: (action: ProjectPanelAction) => void;
  project: AgentProject;
}>) {
  const [expanded, setExpanded] = React.useState(true);
  const [renaming, setRenaming] = React.useState<string | null>(null);
  const [confirmingDelete, setConfirmingDelete] = React.useState(false);
  const [instructions, setInstructions] = React.useState<string | null>(null);
  const [addingFile, setAddingFile] = React.useState(false);
  const instructionsRefusal =
    instructions === null ? null : describeInstructionsRefusal(instructions);
  const nextName = renaming?.trim().slice(0, MAX_PROJECT_NAME_CHARS) ?? '';

  const update = (
    patch: Readonly<{
      allowGlobalMemory?: boolean;
      instructions?: string;
      name?: string;
    }>
  ) =>
    onProjectAction?.({
      ...patch,
      expectedRevision: project.revision,
      projectId: project.id,
      type: 'update',
    });

  return (
    <section
      aria-label="Project context"
      className="flex flex-col gap-2 rounded-lg border bg-muted/30 p-2.5"
      data-slot="project-context-section"
      data-state={expanded ? 'open' : 'closed'}
    >
      <header className="flex min-w-0 items-center gap-1">
        {renaming === null ? (
          <button
            aria-expanded={expanded}
            className={cn(
              'flex min-w-0 flex-1 items-center gap-1.5 rounded-sm text-start text-sm font-semibold',
              focusRing
            )}
            onClick={() => setExpanded((value) => !value)}
            type="button"
          >
            <ChevronDownIcon
              aria-hidden
              className={cn(
                'size-3.5 shrink-0 text-muted-foreground transition-transform',
                !expanded && '-rotate-90'
              )}
            />
            <span className="min-w-0 truncate">{project.name}</span>
          </button>
        ) : (
          <form
            className="flex min-w-0 flex-1 items-center gap-1"
            onSubmit={(event) => {
              event.preventDefault();
              if (!nextName) return;
              if (nextName !== project.name) update({ name: nextName });
              setRenaming(null);
            }}
          >
            <Input
              aria-label="Rename project"
              autoFocus
              className={cn('h-7 min-w-0 flex-1', FIELD_TEXT)}
              maxLength={MAX_PROJECT_NAME_CHARS}
              onChange={(event) => setRenaming(event.target.value)}
              value={renaming}
            />
            <Button disabled={!nextName} size="xs" type="submit">
              Save
            </Button>
            <Button
              onClick={() => setRenaming(null)}
              size="xs"
              type="button"
              variant="ghost"
            >
              Cancel
            </Button>
          </form>
        )}
        {onProjectAction && renaming === null && (
          <div className="flex shrink-0 items-center gap-0.5">
            <Button
              aria-label="Rename project"
              onClick={() => setRenaming(project.name)}
              size="icon-xs"
              variant="ghost"
            >
              <PencilIcon />
            </Button>
            {confirmingDelete ? (
              <>
                <Button
                  data-action="confirm-delete-project"
                  onClick={() => {
                    onProjectAction({ projectId: project.id, type: 'delete' });
                    onDeleted();
                  }}
                  size="xs"
                  variant="destructive"
                >
                  Delete project
                </Button>
                <Button
                  onClick={() => setConfirmingDelete(false)}
                  size="xs"
                  variant="ghost"
                >
                  Keep
                </Button>
              </>
            ) : (
              <Button
                aria-label="Delete project"
                className="hover:text-destructive"
                onClick={() => setConfirmingDelete(true)}
                size="icon-xs"
                variant="ghost"
              >
                <Trash2Icon />
              </Button>
            )}
          </div>
        )}
      </header>

      {expanded && (
        <div className="flex flex-col gap-3">
          <div className="flex flex-col gap-1" data-slot="project-instructions">
            <div className="flex min-h-6 items-center gap-1.5">
              <span className={SECTION_LABEL}>Instructions</span>
              {onProjectAction && instructions === null && (
                <Button
                  className="ms-auto"
                  onClick={() => setInstructions(project.instructions)}
                  size="xs"
                  variant="ghost"
                >
                  <PencilIcon />
                  Edit
                </Button>
              )}
            </div>
            {instructions === null ? (
              <p className="line-clamp-4 text-xs break-words whitespace-pre-wrap text-muted-foreground">
                {project.instructions ||
                  'No instructions yet. Threads in this project start without shared guidance.'}
              </p>
            ) : (
              <>
                <Textarea
                  aria-invalid={instructionsRefusal ? true : undefined}
                  aria-label="Project instructions"
                  autoFocus
                  className={cn('max-h-48 min-h-24', FIELD_TEXT)}
                  onChange={(event) => setInstructions(event.target.value)}
                  value={instructions}
                />
                <RefusalAlert message={instructionsRefusal} />
                <div className="flex justify-end gap-1.5">
                  <Button
                    onClick={() => setInstructions(null)}
                    size="xs"
                    variant="ghost"
                  >
                    Cancel
                  </Button>
                  <Button
                    disabled={
                      Boolean(instructionsRefusal) ||
                      sanitizeProjectInstructions(instructions).text ===
                        project.instructions.trim()
                    }
                    onClick={() => {
                      update({
                        instructions:
                          sanitizeProjectInstructions(instructions).text,
                      });
                      setInstructions(null);
                    }}
                    size="xs"
                  >
                    Save
                  </Button>
                </div>
              </>
            )}
          </div>

          {onProjectAction && (
            <div className="flex items-center justify-between gap-2 text-xs">
              <span>Include memories from all projects</span>
              <Switch
                aria-label="Include memories from all projects"
                checked={project.allowGlobalMemory}
                onCheckedChange={(allowGlobalMemory) =>
                  update({ allowGlobalMemory })
                }
              />
            </div>
          )}

          <div className="flex flex-col gap-1" data-slot="project-files">
            <div className="flex min-h-6 items-center gap-1.5">
              <span className={SECTION_LABEL}>Shared files</span>
              <span className="text-xs text-muted-foreground tabular-nums">
                {project.files.length}
              </span>
              {onProjectAction && (
                <Button
                  aria-expanded={addingFile}
                  className="ms-auto"
                  onClick={() => setAddingFile((value) => !value)}
                  size="xs"
                  variant="ghost"
                >
                  <PlusIcon />
                  Add file
                </Button>
              )}
            </div>
            {project.files.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                No shared files yet.
              </p>
            ) : (
              <ul className="flex flex-col gap-1">
                {project.files.map((file) => (
                  <li
                    key={file.id}
                    className="flex min-w-0 items-center gap-2 text-sm"
                    data-slot="project-file"
                  >
                    <FileTextIcon
                      aria-hidden
                      className="size-3.5 shrink-0 text-muted-foreground"
                    />
                    <MiddleTruncate className="min-w-0 flex-1">
                      {file.title}
                    </MiddleTruncate>
                    <CloudSafeBadge cloudSafe={file.cloudSafe} />
                    {onProjectAction && (
                      <Button
                        aria-label={`Detach ${file.title}`}
                        className="shrink-0"
                        onClick={() =>
                          onProjectAction({
                            fileId: file.id,
                            projectId: project.id,
                            type: 'remove-file',
                          })
                        }
                        size="icon-xs"
                        variant="ghost"
                      >
                        <XIcon />
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            )}
            {addingFile && onProjectAction && (
              <ProjectFileForm
                onAttach={(file) => {
                  onProjectAction({
                    ...file,
                    projectId: project.id,
                    type: 'attach-file',
                  });
                  setAddingFile(false);
                }}
                onCancel={() => setAddingFile(false)}
              />
            )}
          </div>
        </div>
      )}
    </section>
  );
}

function ProjectFileForm({
  onAttach,
  onCancel,
}: Readonly<{
  onAttach: (
    file: Readonly<{
      cloudSafe: boolean;
      excerpt?: string;
      mimeType: string;
      title: string;
    }>
  ) => void;
  onCancel: () => void;
}>) {
  const [title, setTitle] = React.useState('');
  const [excerpt, setExcerpt] = React.useState('');
  const [readError, setReadError] = React.useState<string | null>(null);
  const trimmedTitle = title.trim().slice(0, MAX_PROJECT_FILE_TITLE_CHARS);
  const clipped = excerpt.slice(0, MAX_PROJECT_FILE_EXCERPT_CHARS);
  const screen = trimmedTitle
    ? screenMemoryContent({
        content: clipped.trim() || trimmedTitle,
        label: trimmedTitle,
        maxChars: MAX_PROJECT_FILE_EXCERPT_CHARS,
      })
    : null;
  // Matches the server gate: only secrets, PII, and CloudSafe denials block a shared file.
  const refusal = screen?.hasSecretsOrPii
    ? describeMemoryRefusal(screen)
    : screen?.hasCloudSafeDeny
      ? 'The source document is not cleared for AI use.'
      : null;

  const readFile = async (file: File | undefined) => {
    if (!file) return;
    if (!/\.(md|markdown|txt)$/i.test(file.name) || file.size > 1_000_000) {
      setReadError('Pick a text or Markdown file under 1 MB.');
      return;
    }
    setReadError(null);
    const text = await file.text();
    setTitle(file.name);
    setExcerpt(text.slice(0, MAX_PROJECT_FILE_EXCERPT_CHARS));
  };

  return (
    <form
      aria-label="Add a shared file"
      className="mt-1 flex flex-col gap-1.5 rounded-md border border-dashed bg-background p-2"
      data-slot="project-file-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (!trimmedTitle || refusal) return;
        onAttach({
          cloudSafe: true,
          excerpt: clipped.trim() || undefined,
          mimeType: /\.txt$/i.test(trimmedTitle)
            ? 'text/plain'
            : 'text/markdown',
          title: trimmedTitle,
        });
      }}
    >
      <label className="flex cursor-pointer items-center justify-center gap-1.5 rounded-md border bg-muted/40 px-2 py-2 text-xs font-medium focus-within:ring-2 focus-within:ring-ring hover:bg-muted">
        <FileUp aria-hidden className="size-3.5" />
        Upload a .md or .txt file
        <input
          accept={PROJECT_FILE_ACCEPT}
          className="sr-only"
          onChange={(event) => {
            void readFile(event.target.files?.[0]);
            event.target.value = '';
          }}
          type="file"
        />
      </label>
      <span className="text-center text-xs text-muted-foreground">
        or paste a snippet
      </span>
      <Input
        aria-label="File title"
        className={cn('h-8', FIELD_TEXT)}
        maxLength={MAX_PROJECT_FILE_TITLE_CHARS}
        onChange={(event) => setTitle(event.target.value)}
        placeholder="Title, e.g. brand-voice.md"
        value={title}
      />
      <Textarea
        aria-invalid={refusal ? true : undefined}
        aria-label="File excerpt"
        className={cn('max-h-40 min-h-20', FIELD_TEXT)}
        onChange={(event) => setExcerpt(event.target.value)}
        placeholder="Text this project should reference"
        value={excerpt}
      />
      <RefusalAlert message={readError ?? refusal} />
      <div className="flex items-center gap-1.5">
        <span className="text-xs text-muted-foreground tabular-nums">
          {clipped.length.toLocaleString()} /{' '}
          {MAX_PROJECT_FILE_EXCERPT_CHARS.toLocaleString()}
        </span>
        <Button
          className="ms-auto"
          onClick={onCancel}
          size="xs"
          type="button"
          variant="ghost"
        >
          Cancel
        </Button>
        <Button
          disabled={!trimmedTitle || Boolean(refusal)}
          size="xs"
          type="submit"
        >
          Attach
        </Button>
      </div>
    </form>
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
  /** Project edits from the project bar. Pass it to `applyProjectAction` or your API; omit for a read-only bar. */
  onProjectAction?: (action: ProjectPanelAction) => void;
  onSelectProject?: (projectId: string | null) => void;
  onSelectSource?: (provenance: MemoryProvenance) => void;
  /** Optional exact-entry restore handler for the post-forget Undo bar. */
  onUndoForget?: (entry: AgentMemoryEntry, index: number) => void;
  ownerId: string;
  projectId: string | null;
  /** Renders the project bar (scope selector, instructions, shared files) when set. */
  projects?: readonly AgentProject[];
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
  onProjectAction,
  onSelectProject,
  onSelectSource,
  onUndoForget,
  ownerId,
  projectId,
  projects,
  tenantId,
  threads,
}: MemoryPanelProps) {
  const [tab, setTab] = React.useState<MemoryPanelTab>('active');
  const [query, setQuery] = React.useState('');
  const [draft, setDraft] = React.useState('');
  const [forgotten, setForgotten] = React.useState<Readonly<{
    entry: AgentMemoryEntry;
    index: number;
  }> | null>(null);

  React.useEffect(() => {
    if (!forgotten) return undefined;
    const timer = window.setTimeout(() => setForgotten(null), 8000);
    return () => window.clearTimeout(timer);
  }, [forgotten]);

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
        <EyeOffIcon aria-hidden className="size-6 text-muted-foreground" />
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

  const includeAllProjects = projects !== undefined;
  const scoped = memories.filter((memory) =>
    isMemoryInScope(memory, {
      allowGlobalMemory,
      includeAllProjects,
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
  const queryTokens = extractMemorySearchTokens(query);
  const recalled = searching
    ? includeAllProjects && projectId === null
      ? active.filter((memory) =>
          extractMemorySearchTokens(memory.content).some((token) =>
            queryTokens.includes(token)
          )
        )
      : recallMemoriesLexical(memories, query, {
          allowGlobalMemory,
          incognito,
          ownerId,
          projectId,
          tenantId,
        }).map((hit) => hit.memory)
    : active;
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

      {projects && (
        <MemoryProjectBar
          onProjectAction={onProjectAction}
          onSelectProject={onSelectProject}
          projectId={projectId}
          projects={projects}
        />
      )}

      <div className="flex flex-col gap-2 border-b px-3 py-2">
        <div className="relative">
          <SearchIcon
            aria-hidden
            className="pointer-events-none absolute start-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            aria-label="Search memories"
            className={cn(
              'h-10 min-h-10 ps-8 md:h-8 md:min-h-0 pointer-coarse:h-10 pointer-coarse:min-h-10',
              FIELD_TEXT
            )}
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
        <TabsList className="mx-3 mt-2 flex h-auto min-h-11.5 w-auto shrink-0 md:h-8 md:min-h-0 pointer-coarse:h-auto pointer-coarse:min-h-11.5">
          {(Object.keys(TAB_LABELS) as MemoryPanelTab[]).map((value) => (
            <TabsTrigger
              key={value}
              className="h-10 min-h-10 flex-auto px-2 text-xs whitespace-nowrap text-neutral-600 data-[selected]:border-input data-[selected]:text-foreground data-[state=active]:border-input data-[state=active]:text-foreground md:h-[calc(100%-1px)] md:min-h-0 dark:text-neutral-300 dark:data-[selected]:text-foreground dark:data-[state=active]:text-foreground pointer-coarse:h-10 pointer-coarse:min-h-10 data-active:border-input data-active:text-foreground dark:data-active:text-foreground"
              value={value}
            >
              <span>{TAB_LABELS[value]}</span>
              <span className="tabular-nums">{counts[value]}</span>
            </TabsTrigger>
          ))}
        </TabsList>
        <TabsContent
          className="min-h-0 w-full flex-1 overflow-y-auto overscroll-contain px-3 py-2"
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
                  onAction={(action) => {
                    if (action.type === 'forget') {
                      const index = memories.findIndex(
                        (item) => item.id === action.memoryId
                      );
                      const entry = index !== -1 ? memories[index] : undefined;
                      if (entry) setForgotten({ entry, index });
                    }
                    onAction(action);
                  }}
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

      {forgotten && (
        <div
          className="flex items-center justify-between gap-2 border-t bg-muted/40 px-3 py-2 text-xs"
          data-slot="memory-undo-bar"
          role="status"
        >
          <span className="min-w-0 truncate text-muted-foreground">
            Memory forgotten
          </span>
          <div className="flex shrink-0 items-center gap-1">
            <Button
              onClick={() => {
                const { entry, index } = forgotten;
                setForgotten(null);
                if (onUndoForget) {
                  onUndoForget(entry, index);
                  return;
                }
                onAction({
                  binding:
                    entry.scope === 'project' && entry.projectId
                      ? { projectId: entry.projectId, scope: 'project' }
                      : { projectId: null, scope: 'global' },
                  content: entry.content,
                  tags: [...entry.tags],
                  type: 'add',
                });
              }}
              size="xs"
              type="button"
              variant="outline"
            >
              Undo
            </Button>
            <Button
              aria-label="Dismiss"
              onClick={() => setForgotten(null)}
              size="icon-xs"
              type="button"
              variant="ghost"
            >
              <XIcon />
            </Button>
          </div>
        </div>
      )}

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
        <div className="flex items-center gap-1.5">
          <Input
            aria-describedby={refusal ? 'memory-add-refusal' : undefined}
            aria-invalid={refusal ? true : undefined}
            aria-label="Add a memory"
            className={cn(
              'h-10 min-h-10 md:h-8 md:min-h-0 pointer-coarse:h-10 pointer-coarse:min-h-10',
              FIELD_TEXT
            )}
            onChange={(event) => setDraft(event.target.value)}
            placeholder="Remember that…"
            value={draft}
          />
          <Button
            className="h-10 min-h-10 bg-clip-border px-3 md:h-8 md:min-h-0 md:px-2.5 pointer-coarse:h-10 pointer-coarse:min-h-10 pointer-coarse:px-3"
            disabled={!screen.ok}
            size="sm"
            type="submit"
          >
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

export type MemoryPanelSheetProps = MemoryPanelProps &
  Readonly<{
    onOpenChange?: (open: boolean) => void;
    /** Controls the sheet. Omit to let the trigger own it. */
    open?: boolean;
    triggerClassName?: string;
  }>;

/** The memory panel as a right slide-over, with a header trigger that counts items awaiting review. */
export function MemoryPanelSheet({
  headerActions,
  onOpenChange,
  onSelectSource,
  open: openProp,
  triggerClassName,
  ...props
}: MemoryPanelSheetProps) {
  const [uncontrolledOpen, setUncontrolledOpen] = React.useState(false);
  const open = openProp ?? uncontrolledOpen;
  const setOpen = (next: boolean) => {
    setUncontrolledOpen(next);
    onOpenChange?.(next);
  };
  const pendingCount = props.incognito
    ? 0
    : props.memories.filter(
        (memory) =>
          memory.status === 'pending_confirm' &&
          isMemoryInScope(memory, {
            ...props,
            includeAllProjects: props.projects !== undefined,
          })
      ).length;

  return (
    <Sheet onOpenChange={setOpen} open={open}>
      <SheetTrigger
        aria-label={
          pendingCount > 0
            ? `Memory, ${pendingCount} awaiting review`
            : 'Memory'
        }
        className={cn(
          HEADER_TRIGGER_BUTTON,
          pendingCount > 0 && 'px-2 has-[>svg]:px-2',
          triggerClassName
        )}
        data-testid="agent-memory-trigger"
        render={
          <Button data-slot="memory-panel-trigger" size="sm" variant="ghost" />
        }
      >
        <Lightbulb />
        <span className="hidden sm:inline">Memory</span>
        {pendingCount > 0 && (
          <span className="rounded-full bg-secondary px-1.5 text-xs leading-4 font-medium text-secondary-foreground tabular-nums">
            {pendingCount}
          </span>
        )}
      </SheetTrigger>
      <SheetContent
        className="w-[min(28rem,100vw)] gap-0 overscroll-contain p-0 sm:max-w-md"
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
              <SheetClose
                aria-label="Close memory"
                className="extend-touch-target size-9 md:size-6 pointer-coarse:size-9 pointer-coarse:after:-inset-1"
                render={<Button size="icon-xs" variant="ghost" />}
              >
                <XIcon />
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
      <PopoverTrigger
        className="extend-touch-target h-10 min-h-10 px-3 md:h-6 md:min-h-0 md:px-2 pointer-coarse:h-10 pointer-coarse:min-h-10 pointer-coarse:px-3"
        render={
          <Button
            data-slot="memory-import-trigger"
            size="xs"
            variant="outline"
          />
        }
      >
        <FileUp />
        Import memory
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
          className="min-h-28 font-mono text-base sm:text-xs"
          onChange={(event) => setRaw(event.target.value)}
          placeholder="Paste bulleted notes or Markdown..."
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
