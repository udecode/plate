'use client';

import { cn } from 'cn';
import {
  ArrowDownToLineIcon,
  ArrowUpIcon,
  CalendarIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CopyIcon,
  FileTextIcon,
  LanguagesIcon,
  Loader2Icon,
  MessageSquareIcon,
  PenLineIcon,
  PlayIcon,
  PlusIcon,
  ScrollTextIcon,
  SearchIcon,
  ShieldCheckIcon,
  SparklesIcon,
  SquarePenIcon,
  WandIcon,
  XIcon,
} from 'lucide-react';
import {
  type AIContextRecordProvider,
  type AIContextRecordRef,
  type AIEditPatch,
  type AIEditPatchSession,
  applyAIEditPatches,
  createAIEditPatchSession,
  type EditorReadBlock,
  type EditorVisibilityFilter,
  serializeAIWorkspaceContext,
} from 'platejs/ai';
import type { Editor } from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/registry/components/editor/dropdown-menu';
import {
  ACCESS_LABELS,
  APPROVAL_MODE_LABELS,
  CAPABILITY_TONE,
  describeApproval,
  findActivePageGrant,
  formatUtcRun,
  GRANTOR_POLICY_LABELS,
  resolveWorkspaceAgentAccess,
  resolveWorkspaceApproval,
  type WorkspaceAiAccessModel,
  type WorkspaceAiPolicy,
} from '@/registry/components/editor/workspace-ai-drawer-static';
import {
  compileWorkspaceAiContext,
  computeNextCronRunMs,
  computeWorkspacePageContentSha256,
  evaluatePageAgentAccessSettingsUpdate,
  evaluatePageAgentGrantRequest,
  evaluateSearchOrAskQuery,
  type PageAgentAccessSettings,
  type PageAgentGrant,
  planScheduledAiTaskRun,
  sanitizeWorkspaceInstructionText,
  type ScheduledAiTask,
  type WorkspaceAgentAccessLevel,
  type WorkspaceAiApprovalMode,
  type WorkspaceContextPage,
  type WorkspaceContextPageKind,
  type WorkspaceMemberRole,
} from '@/registry/lib/workspace-ai-engine';

export type WorkspaceAiEdit = AIEditPatch;

/** A page an answer drew on, shown as a clickable source pill. */
export type WorkspaceAiCitation = Readonly<{
  pageId: string;
  snippet?: string;
  title: string;
}>;

/** One step the agent took, shown in the reply's collapsed trace. */
export type WorkspaceAiTraceStep = Readonly<{
  detail?: string;
  label: string;
  status?: 'done' | 'running';
}>;

export interface WorkspaceAiReply {
  readonly citations?: readonly WorkspaceAiCitation[];
  readonly deliveryCeiling?: 'edit' | 'suggest';
  readonly edits?: readonly WorkspaceAiEdit[];
  readonly reason?: string;
  readonly text: string;
  readonly trace?: readonly WorkspaceAiTraceStep[];
}

export type WorkspaceAiCompiledContext = Awaited<
  ReturnType<typeof compileWorkspaceAiContext>
>;

export interface WorkspaceAiRequest {
  readonly approvalMode?: WorkspaceAiApprovalMode;
  readonly blocks?: readonly EditorReadBlock[];
  readonly context: WorkspaceAiCompiledContext;
  readonly page: WorkspaceContextPage | null;
  readonly query: string;
  readonly recordRefs?: readonly AIContextRecordRef[];
  readonly revision?: string;
  readonly source: 'chat' | 'task';
}

export type WorkspaceAiRespond = (
  request: WorkspaceAiRequest
) => Promise<WorkspaceAiReply> | WorkspaceAiReply;

export type WorkspaceAiMember = Readonly<{
  pageAccess: WorkspaceAgentAccessLevel;
  role: WorkspaceMemberRole;
}>;

type TaskPlan = Awaited<ReturnType<typeof planScheduledAiTaskRun>>;

type Outcome =
  | { kind: 'answer' }
  | { kind: 'applied'; count: number; mode: 'edit' | 'suggest' }
  | { kind: 'blocked'; reason: string }
  | {
      deliveryCeiling?: 'edit' | 'suggest';
      edits: readonly WorkspaceAiEdit[];
      kind: 'pending';
      pageId: string;
      reason?: string;
    };

type Message =
  | { id: string; role: 'user'; text: string }
  | {
      citations: readonly WorkspaceAiCitation[];
      context: string;
      id: string;
      outcome: Outcome;
      role: 'ai';
      text: string;
      trace: readonly WorkspaceAiTraceStep[];
    };

type Thread = {
  id: string;
  messages: readonly Message[];
  /** The first prompt, or `null` until the thread has one. */
  title: string | null;
};

/** An `@query` being typed in the composer; `start` indexes the `@`. */
type Mention = { query: string; start: number };

const APPROVAL_MODES: ReadonlyArray<{
  description: string;
  value: WorkspaceAiApprovalMode;
}> = [
  {
    description: 'Confirm before applying any page edits',
    value: 'always-ask',
  },
  {
    description: 'Suggest edits directly; confirm risky actions',
    value: 'review-for-me',
  },
  { description: 'Apply allowed edits without pausing', value: 'auto' },
];

const GRANT_LEVELS = ['read', 'suggest', 'edit'] as const;

const KIND_FILTERS: ReadonlyArray<{
  label: string;
  value: 'all' | WorkspaceContextPageKind;
}> = [
  { label: 'All', value: 'all' },
  { label: 'Pages', value: 'document' },
  { label: 'Instructions', value: 'instructions' },
  { label: 'Skills', value: 'skill' },
];

const STARTER_PROMPTS: ReadonlyArray<{
  icon: React.ReactNode;
  label: string;
}> = [
  { icon: <FileTextIcon />, label: 'Summarize this page' },
  { icon: <WandIcon />, label: 'Improve writing' },
  { icon: <PenLineIcon />, label: 'Draft with page context' },
  { icon: <LanguagesIcon />, label: 'Translate this page' },
];

const EMPTY_IDS: readonly string[] = [];
const EMPTY_TASKS: readonly ScheduledAiTask[] = [];

const allowAll = () => true;

const toggleId = (ids: readonly string[], id: string) =>
  ids.includes(id) ? ids.filter((item) => item !== id) : [...ids, id];

const newId = () => crypto.randomUUID().replaceAll('-', '');

const createThread = (): Thread => ({ id: newId(), messages: [], title: null });

const dedupe = (ids: readonly string[]) => [...new Set(ids)];

const plural = (count: number, word: string) =>
  `${count} ${word}${count === 1 ? '' : 's'}`;

/**
 * Writes structured AI edit patches into the editor through `platejs/ai`.
 * `suggest` records one tracked `AuthoredPlugin` proposal; `edit` changes the
 * document directly when authorized.
 */
export function applyWorkspaceAiEdits(
  editor: Editor,
  edits: readonly WorkspaceAiEdit[],
  options: {
    access?: 'edit' | 'suggest';
    authorId: string;
    filter?: EditorVisibilityFilter;
    mode: 'edit' | 'suggest';
    reason?: string;
  }
): number {
  if (edits.length === 0) return 0;

  const receipt = applyAIEditPatches(editor, edits, {
    access: options.access ?? options.mode,
    authorId: options.authorId,
    delivery: options.mode === 'edit' ? 'direct' : 'suggest',
    filter: options.filter ?? 'allow-all',
    ...(options.reason ? { reason: options.reason } : {}),
  });

  return receipt.ok ? receipt.affectedBlockIds.length : 0;
}

function matchesShortcut(event: KeyboardEvent, shortcut: string) {
  const parts = shortcut.toLowerCase().split('+');
  const key = parts.at(-1);

  return (
    event.key.toLowerCase() === key &&
    (event.metaKey || event.ctrlKey) === parts.includes('mod') &&
    event.shiftKey === parts.includes('shift') &&
    event.altKey === parts.includes('alt')
  );
}

async function planTask(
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

function CapabilityBadge({
  label,
  reason,
}: ReturnType<typeof describeApproval>) {
  return (
    <span
      className={cn(
        'shrink-0 rounded-md border px-1.5 py-0.5 text-[11px] font-medium',
        CAPABILITY_TONE[label]
      )}
      data-workspace-ai-capability={label}
      title={reason}
    >
      {label}
    </span>
  );
}

function MenuSelect<T extends string>({
  className,
  labels,
  onValueChange,
  options,
  value,
  ...props
}: Omit<React.ComponentProps<'button'>, 'children' | 'type' | 'value'> & {
  labels: Readonly<Record<T, string>>;
  onValueChange: (value: T) => void;
  options: readonly T[];
  value: T;
}) {
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger>
        <button
          {...props}
          className={cn(
            'flex h-8 w-full items-center justify-between gap-2 rounded-md border border-input bg-background px-2.5 text-xs font-medium text-foreground shadow-xs outline-none hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring/50',
            className
          )}
          data-value={value}
          type="button"
        >
          <span className="truncate">{labels[value]}</span>
          <ChevronDownIcon className="size-3.5 shrink-0 text-muted-foreground" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-40">
        <DropdownMenuRadioGroup
          onValueChange={(next) => {
            const option = options.find((item) => item === next);

            if (option) onValueChange(option);
          }}
          value={value}
        >
          {options.map((option) => (
            <DropdownMenuRadioItem key={option} value={option}>
              {labels[option]}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function PendingActions({
  activePageId,
  onResolve,
  pending,
}: {
  activePageId: string;
  onResolve: (approve: boolean) => void;
  pending: Extract<Outcome, { kind: 'pending' }>;
}) {
  return (
    <div
      className="flex items-center gap-2 rounded-lg border border-border/80 bg-muted/40 px-2.5 py-2"
      data-slot="workspace-ai-pending"
    >
      <span className="min-w-0 flex-1 text-xs text-muted-foreground">
        {pending.pageId === activePageId
          ? `${plural(pending.edits.length, 'change')} ready to review`
          : 'Open the page to review these changes'}
      </span>
      <Button
        data-workspace-ai-approve=""
        disabled={pending.pageId !== activePageId}
        onClick={() => onResolve(true)}
        size="xs"
      >
        Suggest {plural(pending.edits.length, 'change')}
      </Button>
      <Button onClick={() => onResolve(false)} size="xs" variant="ghost">
        Skip
      </Button>
    </div>
  );
}

function PageChip({
  children,
  onRemove,
  removeLabel,
  ...props
}: React.ComponentProps<'span'> & {
  onRemove?: () => void;
  removeLabel?: string;
}) {
  return (
    <span
      className="inline-flex max-w-full items-center gap-1 rounded-md bg-muted py-0.5 ps-1.5 pe-0.5 text-xs font-medium text-foreground/90"
      {...props}
    >
      <FileTextIcon className="size-3 shrink-0 text-muted-foreground" />
      <span className="truncate">{children}</span>
      {onRemove && (
        <button
          aria-label={removeLabel}
          className="rounded-sm p-0.5 text-muted-foreground hover:bg-background hover:text-foreground"
          onClick={onRemove}
          type="button"
        >
          <XIcon className="size-3" />
        </button>
      )}
    </span>
  );
}

function AssistantMessage({
  activePageId,
  copy,
  message,
  onCopy,
  onInsert,
  onOpenPage,
  onResolve,
}: {
  activePageId: string;
  copy: Readonly<{ id: string; ok: boolean }> | null;
  message: Extract<Message, { role: 'ai' }>;
  onCopy: () => void;
  onInsert: () => void;
  onOpenPage?: (pageId: string) => void;
  onResolve: (
    pending: Extract<Outcome, { kind: 'pending' }>,
    approve: boolean
  ) => void;
}) {
  const { outcome } = message;
  const copyState = copy?.id === message.id ? copy : null;

  return (
    <div
      className="flex flex-col gap-2 text-sm"
      data-workspace-ai-message="ai"
      data-workspace-ai-outcome={outcome.kind}
    >
      {message.trace.length > 0 ? (
        <details
          className="group text-xs text-muted-foreground"
          data-slot="workspace-ai-trace"
        >
          <summary className="flex w-fit cursor-pointer list-none items-center gap-1 select-none hover:text-foreground [&::-webkit-details-marker]:hidden">
            <ChevronRightIcon className="size-3 transition-transform group-open:rotate-90" />
            {message.context}
          </summary>
          <ol className="ms-1.5 mt-1.5 flex flex-col gap-1.5 border-s border-border/80 ps-3">
            {message.trace.map((step) => (
              <li
                className="flex items-start gap-1.5"
                data-state={step.status ?? 'done'}
                key={`${step.label}:${step.detail ?? ''}`}
              >
                {step.status === 'running' ? (
                  <Loader2Icon className="mt-0.5 size-3 shrink-0 animate-spin" />
                ) : (
                  <CheckIcon className="mt-0.5 size-3 shrink-0" />
                )}
                <span className="min-w-0">
                  <span className="text-foreground/80">{step.label}</span>
                  {step.detail && (
                    <span className="block truncate">{step.detail}</span>
                  )}
                </span>
              </li>
            ))}
          </ol>
        </details>
      ) : (
        <span
          className="text-xs text-muted-foreground"
          data-slot="workspace-ai-trace"
        >
          {message.context}
        </span>
      )}
      <p className="leading-relaxed whitespace-pre-wrap text-foreground">
        {message.text}
      </p>
      {message.citations.length > 0 && (
        <div
          className="flex flex-wrap gap-1"
          data-slot="workspace-ai-citations"
        >
          {message.citations.map((citation) => (
            <button
              className="inline-flex max-w-full items-center gap-1 rounded-full border border-border/80 bg-background px-2 py-0.5 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
              data-workspace-ai-citation={citation.pageId}
              key={citation.pageId}
              onClick={() => onOpenPage?.(citation.pageId)}
              title={citation.snippet}
              type="button"
            >
              <FileTextIcon className="size-3 shrink-0" />
              <span className="truncate">{citation.title}</span>
            </button>
          ))}
        </div>
      )}
      {outcome.kind === 'applied' && (
        <span className="inline-flex w-fit items-center gap-1.5 rounded-full bg-emerald-500/10 px-2 py-0.5 text-xs font-medium text-emerald-700 dark:text-emerald-300">
          <CheckIcon className="size-3" />
          {outcome.mode === 'edit'
            ? `Edited ${plural(outcome.count, 'block')} directly`
            : `Suggested ${plural(outcome.count, 'change')} · review on the page`}
        </span>
      )}
      {outcome.kind === 'blocked' && (
        <span className="text-xs text-muted-foreground">{outcome.reason}</span>
      )}
      {outcome.kind === 'pending' && (
        <PendingActions
          activePageId={activePageId}
          onResolve={(approve) => onResolve(outcome, approve)}
          pending={outcome}
        />
      )}
      <div className="-ms-1.5 flex items-center gap-0.5 text-muted-foreground">
        <Button
          className="text-muted-foreground"
          data-workspace-ai-copy=""
          onClick={onCopy}
          size="xs"
          variant="ghost"
        >
          {copyState?.ok ? <CheckIcon /> : <CopyIcon />}
          {copyState ? (copyState.ok ? 'Copied' : 'Copy failed') : 'Copy'}
        </Button>
        <Button
          className="text-muted-foreground"
          data-workspace-ai-insert=""
          onClick={onInsert}
          size="xs"
          variant="ghost"
        >
          <ArrowDownToLineIcon />
          Insert into page
        </Button>
      </div>
    </div>
  );
}

/**
 * Unified Search-or-Ask modal. Opens on `mod+shift+k` by default so the
 * editor's `mod+k` link shortcut keeps working.
 */
export function WorkspaceSearchOrAsk({
  activePageId,
  canReadPage = allowAll,
  onAsk,
  onOpenChange,
  onOpenPage,
  open,
  pages,
  resolvePageAgentAccess,
  shortcut = 'mod+shift+k',
  spaceId,
}: {
  activePageId?: string | null;
  canReadPage?: (pageId: string) => boolean;
  onAsk: (query: string, matchedPageIds: readonly string[]) => void;
  onOpenChange: (open: boolean) => void;
  onOpenPage?: (pageId: string) => void;
  open: boolean;
  pages: readonly WorkspaceContextPage[];
  resolvePageAgentAccess?: (pageId: string) => WorkspaceAgentAccessLevel;
  shortcut?: string;
  spaceId?: string;
}) {
  const [query, setQuery] = React.useState('');
  const [titleOnly, setTitleOnly] = React.useState(false);
  const [kind, setKind] = React.useState<'all' | WorkspaceContextPageKind>(
    'all'
  );
  const [highlight, setHighlight] = React.useState(0);

  const openFromShortcut = React.useEffectEvent(() => onOpenChange(true));

  React.useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!matchesShortcut(event, shortcut)) return;
      event.preventDefault();
      openFromShortcut();
    };

    window.addEventListener('keydown', onKeyDown);

    return () => window.removeEventListener('keydown', onKeyDown);
  }, [shortcut]);

  const { askAction, hits } = evaluateSearchOrAskQuery({
    activePageId,
    canReadPage,
    expectedSpaceId: spaceId,
    kindFilter: kind,
    limit: 8,
    pages,
    query,
    resolvePageAgentAccess,
    titleOnly,
  });

  const close = () => {
    onOpenChange(false);
    setQuery('');
    setHighlight(0);
  };

  const ask = () => {
    if (!askAction.query) return;
    onAsk(askAction.query, askAction.matchedPageIds);
    close();
  };

  const openHit = (pageId: string) => {
    onOpenPage?.(pageId);
    close();
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setHighlight(Math.min(highlight + 1, hits.length));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setHighlight(Math.max(highlight - 1, 0));
    } else if (event.key === 'Enter') {
      event.preventDefault();
      const hit = hits[highlight - 1];

      if (hit) openHit(hit.pageId);
      else ask();
    }
  };

  return (
    <Dialog
      onOpenChange={(next) => (next ? onOpenChange(true) : close())}
      open={open}
    >
      <DialogContent
        className="gap-0 overflow-hidden p-0 sm:max-w-xl"
        data-workspace-ai-search=""
        showCloseButton={false}
      >
        <DialogTitle className="sr-only">Search or ask</DialogTitle>
        <DialogDescription className="sr-only">
          Search workspace pages or hand the question to Workspace AI.
        </DialogDescription>
        <div className="flex items-center gap-2 border-b px-3">
          <SearchIcon className="size-4 text-muted-foreground" />
          <input
            aria-label="Search or ask"
            className="h-12 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
            data-workspace-ai-search-input=""
            onChange={(event) => {
              setQuery(event.target.value);
              setHighlight(0);
            }}
            onKeyDown={onKeyDown}
            placeholder="Search pages or ask Workspace AI…"
            value={query}
          />
          <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <Switch
              aria-label="Title only"
              checked={titleOnly}
              data-workspace-ai-title-only=""
              onCheckedChange={setTitleOnly}
              size="sm"
            />
            Title only
          </span>
        </div>
        <div className="flex gap-1 border-b px-3 py-2">
          {KIND_FILTERS.map((filter) => (
            <button
              aria-pressed={kind === filter.value}
              className={cn(
                'rounded-full border px-2.5 py-0.5 text-xs',
                kind === filter.value
                  ? 'border-foreground bg-foreground text-background'
                  : 'text-muted-foreground hover:bg-muted'
              )}
              data-workspace-ai-kind={filter.value}
              key={filter.value}
              onClick={() => {
                setKind(filter.value);
                setHighlight(0);
              }}
              type="button"
            >
              {filter.label}
            </button>
          ))}
        </div>
        <ul className="max-h-80 overflow-y-auto p-1.5">
          <li>
            <button
              className={cn(
                'flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-start text-sm',
                highlight === 0 && 'bg-muted'
              )}
              data-workspace-ai-ask=""
              disabled={!askAction.query}
              onClick={ask}
              onMouseEnter={() => setHighlight(0)}
              type="button"
            >
              <SparklesIcon className="size-4 text-violet-500" />
              <span className="flex-1 truncate">{askAction.label}</span>
              <kbd className="text-[11px] text-muted-foreground">Enter</kbd>
            </button>
          </li>
          {hits.map((hit, index) => (
            <li key={hit.pageId}>
              <button
                className={cn(
                  'flex w-full items-start gap-2 rounded-md px-2.5 py-2 text-start',
                  highlight === index + 1 && 'bg-muted'
                )}
                data-workspace-ai-hit={hit.pageId}
                onClick={() => openHit(hit.pageId)}
                onMouseEnter={() => setHighlight(index + 1)}
                type="button"
              >
                {hit.kind === 'document' ? (
                  <FileTextIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                ) : (
                  <ScrollTextIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                )}
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium">
                    {hit.title}
                    {hit.trigger && (
                      <span className="ms-1.5 font-mono text-xs text-muted-foreground">
                        {hit.trigger}
                      </span>
                    )}
                  </span>
                  <span className="block truncate text-xs text-muted-foreground">
                    {hit.snippet}
                  </span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      </DialogContent>
    </Dialog>
  );
}

/** Share-modal panel that edits page agent access and per-page agent grants. */
export function AgentAccessSettingsPanel({
  actor,
  agentId,
  agentName = 'Workspace AI',
  grantTtlMs = 14 * 24 * 60 * 60 * 1000,
  grants,
  nowMs,
  onGrantsChange,
  onSettingsChange,
  settings,
}: {
  actor: Readonly<{ id: string } & WorkspaceAiMember>;
  agentId: string;
  agentName?: string;
  grantTtlMs?: number;
  grants: readonly PageAgentGrant[];
  nowMs: number;
  onGrantsChange: (grants: readonly PageAgentGrant[]) => void;
  onSettingsChange: (settings: PageAgentAccessSettings) => void;
  settings: PageAgentAccessSettings;
}) {
  const grantorSelectId = React.useId();
  const maxAccessSelectId = React.useId();
  const [requested, setRequested] =
    React.useState<WorkspaceAgentAccessLevel>('suggest');
  const [error, setError] = React.useState<string | null>(null);
  const pageGrants = grants.filter((grant) => grant.pageId === settings.pageId);

  const update = (
    patch: Partial<
      Pick<
        PageAgentAccessSettings,
        'allowScheduledRuns' | 'grantorPolicy' | 'maxAccess'
      >
    >
  ) => {
    const next = {
      allowScheduledRuns: settings.allowScheduledRuns,
      defaultAccess: settings.defaultAccess,
      grantorPolicy: settings.grantorPolicy,
      maxAccess: settings.maxAccess,
      ...patch,
    };
    const verdict = evaluatePageAgentAccessSettingsUpdate({
      actorId: actor.id,
      actorRole: actor.role,
      current: settings,
      expectedRevision: settings.revision,
      next,
    });

    if (!verdict.allowed) {
      setError(verdict.reason);
      return;
    }
    setError(null);
    onSettingsChange({
      ...settings,
      ...next,
      revision: settings.revision + 1,
      updatedAtMs: nowMs,
      updatedBy: actor.id,
    });
  };

  const grant = () => {
    const verdict = evaluatePageAgentGrantRequest({
      agentId,
      allowScheduledRuns: settings.allowScheduledRuns,
      grantorActorId: actor.id,
      grantorPageAccess: actor.pageAccess,
      grantorRole: actor.role,
      nowMs,
      requestedAccess: requested,
      settings,
      ttlMs: grantTtlMs,
    });

    if (!verdict.allowed) {
      setError(verdict.reason);
      return;
    }
    setError(null);

    const previous = findActivePageGrant(
      { agentId, grants, nowMs, settingsByPage: {}, spaceId: settings.spaceId },
      settings.pageId
    );

    onGrantsChange([
      ...grants.map((item) =>
        item === previous
          ? { ...item, revokedAtMs: nowMs, revokedBy: actor.id }
          : item
      ),
      {
        access: verdict.effectiveAccess,
        agentId,
        allowScheduledRuns: settings.allowScheduledRuns,
        createdAtMs: nowMs + grants.length,
        expiresAtMs: verdict.expiresAtMs,
        grantId: `${settings.pageId}:grant-${grants.length + 1}`,
        grantedBy: actor.id,
        grantorRole: actor.role,
        pageId: settings.pageId,
        spaceId: settings.spaceId,
      },
    ]);
  };

  const revoke = (target: PageAgentGrant) =>
    onGrantsChange(
      grants.map((item) =>
        item === target
          ? { ...item, revokedAtMs: nowMs, revokedBy: actor.id }
          : item
      )
    );

  return (
    <div className="flex flex-col text-sm" data-workspace-ai-agent-access="">
      <div className="flex items-start gap-2.5 pb-3">
        <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-purple-500/10">
          <SparklesIcon className="size-4 text-purple-600 dark:text-purple-400" />
        </span>
        <div className="min-w-0">
          <h3 className="leading-tight font-semibold">Agent access settings</h3>
          <p className="text-xs text-muted-foreground">
            Controls what {agentName} can do on this page.
          </p>
        </div>
      </div>
      <section className="flex flex-col gap-3 border-t border-border/60 py-3">
        <div className="flex items-center justify-between gap-3">
          <label className="min-w-0 flex-1" htmlFor={grantorSelectId}>
            <span className="block">Who can grant access</span>
            <span className="block text-xs text-muted-foreground">
              Members allowed to give {agentName} page access.
            </span>
          </label>
          <div className="w-44 shrink-0">
            <MenuSelect
              data-workspace-ai-grantor-policy=""
              id={grantorSelectId}
              labels={GRANTOR_POLICY_LABELS}
              onValueChange={(grantorPolicy) => update({ grantorPolicy })}
              options={[
                'disabled',
                'editors-and-owners',
                'owners-only',
                'workspace-members',
              ]}
              value={settings.grantorPolicy}
            />
          </div>
        </div>
        <div className="flex items-center justify-between gap-3">
          <label className="min-w-0 flex-1" htmlFor={maxAccessSelectId}>
            <span className="block">Max access</span>
            <span className="block text-xs text-muted-foreground">
              The most any grant can allow here.
            </span>
          </label>
          <div className="w-44 shrink-0">
            <MenuSelect
              data-workspace-ai-max-access=""
              id={maxAccessSelectId}
              labels={ACCESS_LABELS}
              onValueChange={(maxAccess) => update({ maxAccess })}
              options={GRANT_LEVELS}
              value={settings.maxAccess}
            />
          </div>
        </div>
        <div className="flex items-center justify-between gap-3">
          <span className="min-w-0">
            <span className="block">Allow scheduled AI runs</span>
            <span className="block text-xs text-muted-foreground">
              Lets tasks run on this page without you.
            </span>
          </span>
          <Switch
            aria-label="Allow scheduled AI runs"
            checked={settings.allowScheduledRuns}
            data-workspace-ai-allow-scheduled=""
            onCheckedChange={(checked) =>
              update({ allowScheduledRuns: checked })
            }
          />
        </div>
      </section>
      <section className="flex flex-col gap-2 border-t border-border/60 pt-3">
        <span className="text-xs font-medium text-muted-foreground">
          Page grants
        </span>
        {pageGrants.length === 0 && (
          <span className="rounded-md bg-muted/50 px-2.5 py-2 text-xs text-muted-foreground">
            No grants yet.
          </span>
        )}
        {pageGrants.length > 0 && (
          <div className="flex flex-col divide-y divide-border/60 rounded-md border border-border/60">
            {pageGrants.map((item) => {
              const live =
                item.revokedAtMs === undefined && item.expiresAtMs > nowMs;

              return (
                <div
                  className="flex items-center justify-between gap-2 px-2.5 py-1.5 text-xs"
                  data-workspace-ai-grant={item.grantId}
                  data-state={live ? 'active' : 'revoked'}
                  key={item.grantId}
                >
                  <span
                    className={cn(
                      'min-w-0 truncate',
                      !live && 'text-muted-foreground line-through'
                    )}
                  >
                    {agentName} · {ACCESS_LABELS[item.access]} · until{' '}
                    {formatUtcRun(item.expiresAtMs).slice(0, 10)}
                  </span>
                  {live && (
                    <Button
                      onClick={() => revoke(item)}
                      size="xs"
                      variant="ghost"
                    >
                      Revoke
                    </Button>
                  )}
                </div>
              );
            })}
          </div>
        )}
        <div className="flex items-center gap-2">
          <MenuSelect
            aria-label="Grant access level"
            className="w-28"
            labels={ACCESS_LABELS}
            onValueChange={setRequested}
            options={GRANT_LEVELS}
            value={requested}
          />
          <Button data-workspace-ai-grant-submit="" onClick={grant} size="sm">
            Grant {agentName}
          </Button>
        </div>
      </section>
      {error && (
        <p
          className="mt-3 rounded-md bg-destructive/10 px-2.5 py-1.5 text-xs text-destructive"
          data-workspace-ai-access-error=""
          role="alert"
        >
          {error}
        </p>
      )}
    </div>
  );
}

/**
 * Docked workspace AI companion. The active-page chip follows document
 * switches while each chat thread stays open; edits land as tracked
 * suggestions or direct edits only as far as the effective approval mode
 * allows.
 */
const clampDelivery = (
  requested: 'edit' | 'suggest',
  ceiling?: 'edit' | 'suggest'
): 'edit' | 'suggest' =>
  requested === 'edit' && ceiling !== 'suggest' ? 'edit' : 'suggest';

export function WorkspaceAiDrawer({
  access,
  activePageId,
  agentName = 'Workspace AI',
  canReadPage = allowAll,
  className,
  defaultApprovalMode = 'review-for-me',
  defaultInstructionPageIds = EMPTY_IDS,
  defaultOpen = true,
  defaultPages,
  defaultSkillPageIds = EMPTY_IDS,
  defaultTasks = EMPTY_TASKS,
  demoBadge,
  editFilter = 'allow-all',
  editor,
  embedded = false,
  members,
  onInsertText,
  onOpenChange,
  onOpenPage,
  onPendingAskHandled,
  onSearchOpenChange,
  open: openProp,
  pendingAsk,
  policy,
  recordProviders,
  respond,
  searchOpen,
  searchShortcut,
}: {
  access: WorkspaceAiAccessModel;
  activePageId: string;
  agentName?: string;
  canReadPage?: (pageId: string) => boolean;
  className?: string;
  defaultApprovalMode?: WorkspaceAiApprovalMode;
  defaultInstructionPageIds?: readonly string[];
  defaultOpen?: boolean;
  /** Workspace pages; instruction and skill edits stay local to the drawer. */
  defaultPages: readonly WorkspaceContextPage[];
  defaultSkillPageIds?: readonly string[];
  defaultTasks?: readonly ScheduledAiTask[];
  /** Small note under the composer, such as "Demo preview". */
  demoBadge?: string;
  /** Visibility filter constraining which blocks Workspace AI can edit. */
  editFilter?: EditorVisibilityFilter;
  /** Editor of the active page. */
  editor: Editor;
  /** Fills its container and drops the floating launcher. */
  embedded?: boolean;
  members: Readonly<Record<string, WorkspaceAiMember>>;
  /** Replaces the default "Insert into page", which adds paragraphs below the selection. */
  onInsertText?: (text: string) => void;
  onOpenChange?: (open: boolean) => void;
  onOpenPage?: (pageId: string) => void;
  /** Called once the drawer has taken `pendingAsk`, so the host can clear it. */
  onPendingAskHandled?: (id: number) => void;
  onSearchOpenChange: (open: boolean) => void;
  /** Controls whether the drawer is open; pair with `onOpenChange`. */
  open?: boolean;
  /** A question asked from outside the drawer; each new `id` sends once. */
  pendingAsk?: Readonly<{
    id: number;
    pageIds?: readonly string[];
    query: string;
  }> | null;
  policy?: WorkspaceAiPolicy;
  /** Pluggable structured-record / database extractors for workspace context. */
  recordProviders?: readonly AIContextRecordProvider[];
  respond: WorkspaceAiRespond;
  searchOpen: boolean;
  searchShortcut?: string;
}) {
  const [uncontrolledOpen, setUncontrolledOpen] = React.useState(defaultOpen);
  const [tab, setTab] = React.useState<'chat' | 'tasks'>('chat');
  const [approvalMode, setApprovalMode] = React.useState(defaultApprovalMode);
  const [detachedPageId, setDetachedPageId] = React.useState<string | null>(
    null
  );
  const [attachedPageIds, setAttachedPageIds] = React.useState<string[]>([]);
  const [instructionIds, setInstructionIds] = React.useState<string[]>([
    ...defaultInstructionPageIds,
  ]);
  const [skillIds, setSkillIds] = React.useState<string[]>([
    ...defaultSkillPageIds,
  ]);
  const [contextPages, setContextPages] = React.useState(defaultPages);
  const [editingPageId, setEditingPageId] = React.useState<string | null>(null);
  const [threads, setThreads] = React.useState(() => [createThread()]);
  const [activeThreadId, setActiveThreadId] = React.useState<string | null>(
    null
  );
  const [threadsOpen, setThreadsOpen] = React.useState(false);
  const [draft, setDraft] = React.useState('');
  const [mention, setMention] = React.useState<Mention | null>(null);
  const [mentionIndex, setMentionIndex] = React.useState(0);
  const [pendingThreadId, setPendingThreadId] = React.useState<string | null>(
    null
  );
  const [copy, setCopy] = React.useState<{ id: string; ok: boolean } | null>(
    null
  );
  const [tasks, setTasks] = React.useState(defaultTasks);
  const [plans, setPlans] = React.useState<Record<string, TaskPlan>>({});
  const [taskNotes, setTaskNotes] = React.useState<Record<string, string>>({});
  const [runsToday, setRunsToday] = React.useState<Record<string, number>>({});
  const composerRef = React.useRef<HTMLTextAreaElement>(null);
  const mentionListId = React.useId();
  const stagedSessionsRef = React.useRef(
    new Map<string, Readonly<{ editor: Editor; session: AIEditPatchSession }>>()
  );

  React.useEffect(() => {
    const sessions = stagedSessionsRef.current;

    return () => {
      for (const entry of sessions.values()) {
        entry.session.dispose();
      }
      sessions.clear();
    };
  }, [activePageId, editor]);

  const open = openProp ?? uncontrolledOpen;
  const setOpen = (next: boolean) => {
    if (openProp === undefined) setUncontrolledOpen(next);
    onOpenChange?.(next);
  };
  const busy = pendingThreadId !== null;
  const activeThread =
    threads.find((thread) => thread.id === activeThreadId) ?? threads[0];
  const messages = activeThread?.messages ?? [];

  const agentAccess = (pageId: string) =>
    canReadPage(pageId) ? resolveWorkspaceAgentAccess(access, pageId) : 'none';
  const pageById = (pageId: string) =>
    contextPages.find((page) => page.pageId === pageId);
  const agentVisible = (page: WorkspaceContextPage) =>
    agentAccess(page.pageId) !== 'none';

  const activePage = pageById(activePageId);
  const activeAttached = detachedPageId !== activePageId;
  const capability = describeApproval(
    resolveWorkspaceApproval(access, activePageId, approvalMode, policy)
  );
  const instructionPages = contextPages.filter(
    (page) => page.kind === 'instructions' && agentVisible(page)
  );
  const skillPages = contextPages.filter(
    (page) => page.kind === 'skill' && agentVisible(page)
  );
  const documentPages = contextPages.filter(
    (page) =>
      page.kind === 'document' &&
      page.pageId !== activePageId &&
      agentVisible(page)
  );
  const filteredDirectives = [...instructionIds, ...skillIds].reduce(
    (count, id) => {
      const page = pageById(id);

      return page && agentVisible(page)
        ? count +
            sanitizeWorkspaceInstructionText(page.markdown).strippedPatterns
              .length
        : count;
    },
    0
  );
  const editingPage = editingPageId ? pageById(editingPageId) : undefined;
  const mentionQuery = mention?.query.toLowerCase() ?? '';
  const mentionOptions = mention
    ? [
        ...(activePage && agentVisible(activePage)
          ? [{ current: true, page: activePage }]
          : []),
        ...documentPages.map((page) => ({ current: false, page })),
      ].filter(({ page }) => page.title.toLowerCase().includes(mentionQuery))
    : [];
  const activeMention = Math.min(mentionIndex, mentionOptions.length - 1);

  React.useEffect(() => {
    let cancelled = false;

    void Promise.all(
      tasks.map(
        async (task) =>
          [
            task.taskId,
            await planTask(task, {
              access,
              members,
              pages: contextPages,
              policy,
              runsToday: runsToday[task.taskId] ?? 0,
            }),
          ] as const
      )
    ).then((entries) => {
      if (!cancelled) setPlans(Object.fromEntries(entries));
    });

    return () => {
      cancelled = true;
    };
  }, [access, contextPages, members, policy, runsToday, tasks]);

  React.useEffect(() => {
    if (!copy) return undefined;

    const timer = setTimeout(() => setCopy(null), 1500);

    return () => clearTimeout(timer);
  }, [copy]);

  const compile = (
    pageId: string | null,
    attached: readonly string[],
    instructions: readonly string[],
    skills: readonly string[]
  ) =>
    compileWorkspaceAiContext({
      activePageId: pageId,
      attachedPageIds: attached,
      canReadPage,
      expectedSpaceId: access.spaceId,
      instructionPageIds: instructions,
      nonce: newId(),
      pages: contextPages,
      resolvePageAgentAccess: agentAccess,
      skillPageIds: skills,
    });

  const applyOrBlock = (
    messageId: string,
    pageId: string,
    edits: readonly WorkspaceAiEdit[],
    target: Editor,
    replyMeta?: Readonly<{
      deliveryCeiling?: 'edit' | 'suggest';
      reason?: string;
    }>
  ): Outcome => {
    const resolution = resolveWorkspaceApproval(
      access,
      pageId,
      approvalMode,
      policy
    );

    if (!resolution.allowed) {
      return { kind: 'blocked', reason: resolution.reason };
    }
    if (resolution.capability === 'read-only') {
      return {
        kind: 'blocked',
        reason: `${agentName} can only read ${pageById(pageId)?.title ?? 'this page'}.`,
      };
    }

    const effectiveMode = clampDelivery(
      resolution.editorAccess,
      replyMeta?.deliveryCeiling
    );

    if (resolution.requiresPreToolApproval) {
      if (target === editor && pageId === activePageId) {
        const session = createAIEditPatchSession(target, {
          access: effectiveMode,
          authorId: access.agentId,
          filter: editFilter,
        });
        const staged = session.stage(edits);

        if (staged.status === 'staged') {
          stagedSessionsRef.current.set(messageId, { editor: target, session });
        } else {
          session.dispose();
        }
      }

      return {
        ...(replyMeta?.deliveryCeiling
          ? { deliveryCeiling: replyMeta.deliveryCeiling }
          : {}),
        edits,
        kind: 'pending',
        pageId,
        ...(replyMeta?.reason ? { reason: replyMeta.reason } : {}),
      };
    }

    const receipt = applyAIEditPatches(target, edits, {
      access: effectiveMode,
      authorId: access.agentId,
      delivery: effectiveMode === 'edit' ? 'direct' : 'suggest',
      filter: editFilter,
      ...(replyMeta?.reason ? { reason: replyMeta.reason } : {}),
    });

    if (!receipt.ok) {
      return { kind: 'blocked', reason: receipt.reason };
    }

    return {
      count: receipt.affectedBlockIds.length,
      kind: 'applied',
      mode: effectiveMode,
    };
  };

  const updateThread = (threadId: string, update: (thread: Thread) => Thread) =>
    setThreads((current) =>
      current.map((thread) =>
        thread.id === threadId ? update(thread) : thread
      )
    );

  const send = async (raw: string, extraPageIds: readonly string[] = []) => {
    const query = raw.trim();

    if (!query || busy || !activeThread) return;

    const threadId = activeThread.id;
    const pageId = activeAttached ? activePageId : null;
    const attached = dedupe([...attachedPageIds, ...extraPageIds]).filter(
      (id) => id !== pageId
    );
    const target = editor;

    setAttachedPageIds(attached);
    setDraft('');
    setMention(null);
    updateThread(threadId, (thread) => ({
      ...thread,
      messages: [
        ...thread.messages,
        { id: newId(), role: 'user', text: query },
      ],
      title: thread.title ?? query,
    }));
    setPendingThreadId(threadId);

    try {
      const context = await compile(pageId, attached, instructionIds, skillIds);
      const workspaceSnapshot = pageId
        ? serializeAIWorkspaceContext(target, {
            filter: editFilter,
            ...(recordProviders ? { recordProviders } : {}),
          })
        : null;
      const reply = await respond({
        approvalMode,
        ...(workspaceSnapshot
          ? {
              blocks: workspaceSnapshot.blocks,
              recordRefs: workspaceSnapshot.recordRefs,
              revision: workspaceSnapshot.revision,
            }
          : {}),
        context,
        page: pageId ? (pageById(pageId) ?? null) : null,
        query,
        source: 'chat',
      });
      const edits = reply.edits ?? [];
      const messageId = newId();
      let outcome: Outcome = { kind: 'answer' };

      if (edits.length > 0) {
        outcome = pageId
          ? applyOrBlock(messageId, pageId, edits, target, {
              deliveryCeiling: reply.deliveryCeiling,
              reason: reply.reason,
            })
          : {
              kind: 'blocked',
              reason: 'Attach the active page to let me edit it.',
            };
      }

      const pagesRead =
        context.attachedPageIds.length +
        context.instructionPageIds.length +
        context.skillPageIds.length;

      updateThread(threadId, (thread) => ({
        ...thread,
        messages: [
          ...thread.messages,
          {
            citations: reply.citations ?? [],
            context: [
              `Read ${plural(pagesRead, 'page')}`,
              context.sanitizedPatterns.length > 0 &&
                `${plural(context.sanitizedPatterns.length, 'directive')} filtered`,
            ]
              .filter(Boolean)
              .join(' · '),
            id: messageId,
            outcome,
            role: 'ai',
            text: reply.text,
            trace: reply.trace ?? [],
          },
        ],
      }));
    } finally {
      setPendingThreadId(null);
    }
  };

  const [shownAskId, setShownAskId] = React.useState<number | null>(null);

  if (pendingAsk && pendingAsk.id !== shownAskId) {
    setShownAskId(pendingAsk.id);
    setTab('chat');
  }

  const handledAskIdRef = React.useRef<number | null>(null);
  const sendPendingAsk = React.useEffectEvent(
    (ask: NonNullable<typeof pendingAsk>) => {
      onPendingAskHandled?.(ask.id);
      void send(ask.query, ask.pageIds ?? []);
    }
  );

  React.useEffect(() => {
    if (!pendingAsk || busy || handledAskIdRef.current === pendingAsk.id) {
      return;
    }

    handledAskIdRef.current = pendingAsk.id;
    sendPendingAsk(pendingAsk);
  }, [busy, pendingAsk]);

  const resolvePending = (
    threadId: string,
    messageId: string,
    pending: Extract<Outcome, { kind: 'pending' }>,
    approve: boolean
  ) => {
    if (approve && pending.pageId !== activePageId) return;

    const stagedEntry = stagedSessionsRef.current.get(messageId);
    let outcome: Outcome;

    if (!approve) {
      if (stagedEntry) {
        stagedEntry.session.discard();
        stagedEntry.session.dispose();
        stagedSessionsRef.current.delete(messageId);
      }
      outcome = { kind: 'blocked', reason: 'Skipped.' };
    } else {
      const resolution = resolveWorkspaceApproval(
        access,
        pending.pageId,
        approvalMode,
        policy
      );

      if (!resolution.allowed || resolution.capability === 'read-only') {
        if (stagedEntry) {
          stagedEntry.session.discard();
          stagedEntry.session.dispose();
          stagedSessionsRef.current.delete(messageId);
        }
        outcome = {
          kind: 'blocked',
          reason: resolution.allowed
            ? `${agentName} can only read ${pageById(pending.pageId)?.title ?? 'this page'}.`
            : resolution.reason,
        };
      } else {
        const effectiveMode = clampDelivery(
          resolution.editorAccess,
          pending.deliveryCeiling
        );
        const delivery = effectiveMode === 'edit' ? 'direct' : 'suggest';
        const receipt =
          stagedEntry && stagedEntry.editor === editor
            ? stagedEntry.session.commit({
                delivery,
                ...(pending.reason ? { reason: pending.reason } : {}),
              })
            : applyAIEditPatches(editor, pending.edits, {
                access: effectiveMode,
                authorId: access.agentId,
                delivery,
                filter: editFilter,
                ...(pending.reason ? { reason: pending.reason } : {}),
              });

        if (stagedEntry) {
          stagedEntry.session.dispose();
          stagedSessionsRef.current.delete(messageId);
        }

        outcome = receipt.ok
          ? {
              count: receipt.affectedBlockIds.length,
              kind: 'applied',
              mode: effectiveMode,
            }
          : { kind: 'blocked', reason: receipt.reason };
      }
    }

    updateThread(threadId, (thread) => ({
      ...thread,
      messages: thread.messages.map((message) =>
        message.id === messageId && message.role === 'ai'
          ? { ...message, outcome }
          : message
      ),
    }));
  };

  const newChat = () => {
    setTab('chat');
    setThreadsOpen(false);
    if (activeThread?.messages.length === 0) return;

    const thread = createThread();

    setThreads((current) => [thread, ...current]);
    setActiveThreadId(thread.id);
  };

  const copyText = async (messageId: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopy({ id: messageId, ok: true });
    } catch {
      setCopy({ id: messageId, ok: false });
    }
  };

  const insertText = (text: string) => {
    if (onInsertText) {
      onInsertText(text);
      return;
    }

    const block = editor.read.nodes.block();
    const at = [block ? (block[1][0] ?? 0) + 1 : editor.read.children().length];

    editor.update((tx) => {
      tx.nodes.insert(
        text
          .split(/\n{2,}/)
          .filter((paragraph) => paragraph.trim())
          .map((paragraph) => ({
            children: [{ text: paragraph }],
            type: 'paragraph',
          })),
        { at }
      );
    });
  };

  const readMention = (value: string, caret: number) => {
    const match = /(?:^|\s)@([^\s@]*)$/.exec(value.slice(0, caret));
    const query = match?.[1];

    setMention(
      query === undefined ? null : { query, start: caret - query.length - 1 }
    );
    setMentionIndex(0);
  };

  const pickMention = (
    option: Readonly<{ current: boolean; page: WorkspaceContextPage }>
  ) => {
    if (!mention) return;

    if (option.current) setDetachedPageId(null);
    else setAttachedPageIds(dedupe([...attachedPageIds, option.page.pageId]));

    setDraft(
      draft.slice(0, mention.start) +
        draft.slice(mention.start + mention.query.length + 1)
    );
    setMention(null);
    composerRef.current?.focus();
  };

  const editInstructions = (pageId: string, markdown: string) =>
    setContextPages((current) =>
      current.map((page) =>
        page.pageId === pageId
          ? { ...page, markdown, revision: page.revision + 1 }
          : page
      )
    );

  const pinLinkedPages = async (task: ScheduledAiTask) => {
    const linked = [...task.instructionPageIds, ...task.skillPageIds].flatMap(
      (id) => pageById(id) ?? []
    );
    const digests = await Promise.all(
      linked.map(async (page) => ({
        contentSha256: await computeWorkspacePageContentSha256(page),
        kind:
          page.kind === 'skill'
            ? ('skill' as const)
            : ('instructions' as const),
        pageId: page.pageId,
        revision: page.revision,
      }))
    );

    setTasks((current) =>
      current.map((item) =>
        item.taskId === task.taskId
          ? {
              ...item,
              pinnedContextDigests: digests,
              revision: item.revision + 1,
            }
          : item
      )
    );
    setTaskNotes((current) => ({
      ...current,
      [task.taskId]: `Approved ${plural(digests.length, 'linked page')}.`,
    }));
  };

  const runPreview = async (task: ScheduledAiTask) => {
    const note = (text: string) =>
      setTaskNotes((current) => ({ ...current, [task.taskId]: text }));
    const plan = await planTask(task, {
      access,
      members,
      pages: contextPages,
      policy,
      runsToday: runsToday[task.taskId] ?? 0,
    });

    if (!plan.allowed) {
      note(plan.reason);
      return;
    }
    if (task.targetPageId !== activePageId) {
      note(
        `Open ${pageById(task.targetPageId)?.title ?? 'the target page'} to preview this run.`
      );
      return;
    }

    const target = editor;
    const context = await compile(
      task.targetPageId,
      task.attachedPageIds,
      task.instructionPageIds,
      task.skillPageIds
    );
    const workspaceSnapshot = serializeAIWorkspaceContext(target, {
      filter: editFilter,
      ...(recordProviders ? { recordProviders } : {}),
    });
    const reply = await respond({
      approvalMode: task.approvalMode,
      blocks: workspaceSnapshot.blocks,
      context,
      page: pageById(task.targetPageId) ?? null,
      query: task.prompt,
      recordRefs: workspaceSnapshot.recordRefs,
      revision: workspaceSnapshot.revision,
      source: 'task',
    });
    const count = applyWorkspaceAiEdits(target, reply.edits ?? [], {
      access: 'suggest',
      authorId: access.agentId,
      filter: editFilter,
      mode: 'suggest',
      ...(reply.reason ? { reason: reply.reason } : {}),
    });

    setRunsToday((current) => ({
      ...current,
      [task.taskId]: (current[task.taskId] ?? 0) + 1,
    }));
    note(
      `Preview proposed ${plural(count, 'tracked change')}. Scheduled runs will ${
        plan.effectiveAccess === 'edit' ? 'edit directly' : 'suggest'
      }.`
    );
  };

  const search = (
    <WorkspaceSearchOrAsk
      activePageId={activePageId}
      canReadPage={canReadPage}
      onAsk={(query, matchedPageIds) => {
        setOpen(true);
        setTab('chat');
        void send(query, matchedPageIds);
      }}
      onOpenChange={onSearchOpenChange}
      onOpenPage={onOpenPage}
      open={searchOpen}
      pages={contextPages}
      resolvePageAgentAccess={agentAccess}
      shortcut={searchShortcut}
      spaceId={access.spaceId}
    />
  );

  if (!open) {
    return (
      <>
        {search}
        {!embedded && (
          <Button
            className="absolute end-4 bottom-4 z-20 rounded-full shadow-lg [&_svg]:text-purple-300 dark:[&_svg]:text-purple-600"
            data-workspace-ai-launcher=""
            onClick={() => setOpen(true)}
          >
            <SparklesIcon />
            {agentName}
          </Button>
        )}
      </>
    );
  }

  return (
    <aside
      aria-label={agentName}
      className={cn(
        'flex flex-col bg-background',
        embedded
          ? 'h-full w-full border-0'
          : 'w-full shrink-0 border-s md:w-[22rem]',
        className
      )}
      data-state={busy ? 'busy' : 'idle'}
      data-workspace-ai-drawer=""
    >
      {search}
      <header className="flex h-11 min-w-0 shrink-0 items-center gap-1 overflow-hidden border-b border-border/60 px-2.5">
        <SparklesIcon className="ms-1 size-4 shrink-0 text-purple-600 dark:text-purple-400" />
        <Popover onOpenChange={setThreadsOpen} open={threadsOpen}>
          <PopoverTrigger asChild>
            <button
              className="flex max-w-full min-w-0 items-center gap-1 overflow-hidden rounded-md px-1.5 py-1 text-sm font-medium hover:bg-muted"
              data-workspace-ai-thread-switcher=""
              type="button"
            >
              <span className="truncate">
                {activeThread?.title ?? 'New chat'}
              </span>
              <ChevronDownIcon className="size-3.5 shrink-0 text-muted-foreground" />
            </button>
          </PopoverTrigger>
          <PopoverContent align="start" className="w-64 p-1">
            <p className="px-2 py-1.5 text-xs font-medium text-muted-foreground">
              Chats
            </p>
            {threads.map((thread) => (
              <button
                aria-current={
                  thread.id === activeThread?.id ? 'true' : undefined
                }
                className={cn(
                  'flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-start text-sm hover:bg-muted',
                  thread.id === activeThread?.id && 'bg-muted/70'
                )}
                data-workspace-ai-thread-option={thread.id}
                key={thread.id}
                onClick={() => {
                  setActiveThreadId(thread.id);
                  setThreadsOpen(false);
                  setTab('chat');
                }}
                type="button"
              >
                <MessageSquareIcon className="size-3.5 shrink-0 text-muted-foreground" />
                <span className="flex-1 truncate">
                  {thread.title ?? 'New chat'}
                </span>
                <span className="shrink-0 text-xs text-muted-foreground">
                  {plural(thread.messages.length, 'message')}
                </span>
              </button>
            ))}
            <div className="-mx-1 my-1 h-px bg-border" />
            <button
              className="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-start text-sm hover:bg-muted"
              data-workspace-ai-new-chat-option=""
              onClick={newChat}
              type="button"
            >
              <PlusIcon className="size-3.5 text-muted-foreground" />
              New chat
            </button>
          </PopoverContent>
        </Popover>
        <div className="ms-auto flex shrink-0 items-center gap-0.5">
          <Button
            aria-label="New chat"
            data-workspace-ai-new-chat=""
            onClick={newChat}
            size="icon-sm"
            variant="ghost"
          >
            <SquarePenIcon />
          </Button>
          {tasks.length > 0 && (
            <div className="flex rounded-md bg-muted p-0.5">
              {(['chat', 'tasks'] as const).map((value) => (
                <button
                  aria-pressed={tab === value}
                  className={cn(
                    'rounded px-2 py-0.5 text-xs capitalize',
                    tab === value
                      ? 'bg-background font-medium shadow-xs'
                      : 'text-muted-foreground hover:text-foreground'
                  )}
                  data-workspace-ai-tab={value}
                  key={value}
                  onClick={() => setTab(value)}
                  type="button"
                >
                  {value}
                </button>
              ))}
            </div>
          )}
          {(!embedded || onOpenChange) && (
            <Button
              aria-label={`Collapse ${agentName}`}
              onClick={() => setOpen(false)}
              size="icon-sm"
              variant="ghost"
            >
              <ChevronRightIcon />
            </Button>
          )}
        </div>
      </header>

      {tab === 'chat' || tasks.length === 0 ? (
        <>
          <div
            className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto overscroll-contain px-4 py-4"
            data-workspace-ai-thread=""
          >
            {messages.length === 0 && pendingThreadId !== activeThread?.id ? (
              <div
                className="mt-auto flex flex-col gap-3"
                data-slot="workspace-ai-empty"
              >
                <span className="flex size-9 items-center justify-center rounded-full border border-border/80 bg-background shadow-xs">
                  <SparklesIcon className="size-4 text-purple-600 dark:text-purple-400" />
                </span>
                <div className="flex flex-col gap-1">
                  <p className="text-base font-semibold">
                    What would you like to work on?
                  </p>
                  <p className="text-xs text-muted-foreground">
                    Ask about {activePage?.title ?? 'this page'}, or ask for an
                    edit. Edits follow your approval mode.
                  </p>
                </div>
                <div className="-mx-2 flex flex-col">
                  {STARTER_PROMPTS.map((starter) => (
                    <button
                      className="flex items-center gap-2 rounded-md px-2 py-1.5 text-start text-sm text-foreground/90 hover:bg-muted [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-muted-foreground"
                      data-workspace-ai-starter={starter.label}
                      disabled={busy}
                      key={starter.label}
                      onClick={() => void send(starter.label)}
                      type="button"
                    >
                      {starter.icon}
                      {starter.label}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              messages.map((message) =>
                message.role === 'user' ? (
                  <div
                    className="ms-10 self-end rounded-2xl bg-muted px-3.5 py-2 text-sm whitespace-pre-wrap text-foreground"
                    data-workspace-ai-message="user"
                    key={message.id}
                  >
                    {message.text}
                  </div>
                ) : (
                  <AssistantMessage
                    activePageId={activePageId}
                    copy={copy}
                    key={message.id}
                    message={message}
                    onCopy={() => void copyText(message.id, message.text)}
                    onInsert={() => insertText(message.text)}
                    onOpenPage={onOpenPage}
                    onResolve={(pending, approve) =>
                      activeThread &&
                      resolvePending(
                        activeThread.id,
                        message.id,
                        pending,
                        approve
                      )
                    }
                  />
                )
              )
            )}
            {pendingThreadId !== null &&
              pendingThreadId === activeThread?.id && (
                <div
                  className="flex items-center gap-2 text-sm text-muted-foreground"
                  data-slot="workspace-ai-thinking"
                >
                  <SparklesIcon className="size-4 animate-pulse text-purple-600 dark:text-purple-400" />
                  Thinking...
                </div>
              )}
          </div>

          <form
            className="flex shrink-0 flex-col gap-1.5 px-3 pt-1 pb-[max(0.75rem,env(safe-area-inset-bottom))]"
            onSubmit={(event) => {
              event.preventDefault();
              void send(draft);
            }}
          >
            {capability.reason && (
              <p
                className="rounded-md bg-amber-500/10 px-2.5 py-1.5 text-xs text-amber-800 dark:text-amber-200"
                data-workspace-ai-clamp=""
              >
                {capability.reason}
              </p>
            )}
            <div
              className="relative flex flex-col rounded-xl border border-border/80 bg-background p-2 shadow-xs transition-colors focus-within:border-ring/60"
              data-slot="workspace-ai-composer-card"
            >
              {mention && mentionOptions.length > 0 && (
                <div
                  aria-label="Mention a page"
                  className="absolute inset-x-0 bottom-full z-10 mb-1.5 overflow-hidden rounded-lg border border-border/80 bg-popover p-1 text-popover-foreground shadow-lg"
                  data-slot="workspace-ai-mention-menu"
                  id={mentionListId}
                  role="listbox"
                >
                  <p className="px-2 py-1 text-xs font-medium text-muted-foreground">
                    Mention a page
                  </p>
                  {mentionOptions.map((option, index) => (
                    <button
                      aria-selected={index === activeMention}
                      className={cn(
                        'flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-start text-sm',
                        index === activeMention && 'bg-muted'
                      )}
                      data-workspace-ai-mention-option={option.page.pageId}
                      id={`${mentionListId}-${index}`}
                      key={option.page.pageId}
                      onClick={() => pickMention(option)}
                      onMouseDown={(event) => event.preventDefault()}
                      onMouseEnter={() => setMentionIndex(index)}
                      role="option"
                      tabIndex={-1}
                      type="button"
                    >
                      <FileTextIcon className="size-3.5 shrink-0 text-muted-foreground" />
                      <span className="flex-1 truncate">
                        {option.page.title}
                      </span>
                      {option.current && (
                        <span className="shrink-0 text-xs text-muted-foreground">
                          Current page
                        </span>
                      )}
                    </button>
                  ))}
                </div>
              )}
              <div className="flex flex-wrap items-center gap-1">
                {activeAttached && activePage ? (
                  <PageChip
                    data-workspace-ai-active-chip=""
                    onRemove={() => setDetachedPageId(activePageId)}
                    removeLabel="Remove active page"
                  >
                    {activePage.title}
                  </PageChip>
                ) : (
                  <button
                    className="rounded-md border border-dashed px-1.5 py-0.5 text-xs text-muted-foreground hover:bg-muted"
                    data-workspace-ai-reattach=""
                    onClick={() => setDetachedPageId(null)}
                    type="button"
                  >
                    + {activePage?.title ?? 'Active page'}
                  </button>
                )}
                {attachedPageIds.flatMap((id) => {
                  const page = pageById(id);

                  return page ? (
                    <PageChip
                      data-workspace-ai-attached={id}
                      key={id}
                      onRemove={() =>
                        setAttachedPageIds(
                          attachedPageIds.filter((item) => item !== id)
                        )
                      }
                      removeLabel={`Remove ${page.title}`}
                    >
                      @{page.title}
                    </PageChip>
                  ) : (
                    []
                  );
                })}
                {skillIds.flatMap((id) => {
                  const page = pageById(id);

                  return page ? (
                    <PageChip data-workspace-ai-skill={id} key={id}>
                      {page.trigger ?? page.title}
                    </PageChip>
                  ) : (
                    []
                  );
                })}
                <Popover>
                  <PopoverTrigger asChild>
                    <Button
                      className="h-6 px-1.5 text-muted-foreground"
                      data-workspace-ai-add-page=""
                      size="xs"
                      variant="ghost"
                    >
                      <PlusIcon />
                      Page
                    </Button>
                  </PopoverTrigger>
                  <PopoverContent align="start" className="w-60 p-1">
                    {documentPages.length === 0 && (
                      <p className="p-2 text-xs text-muted-foreground">
                        No other pages.
                      </p>
                    )}
                    {documentPages.map((page) => (
                      <button
                        className="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-start text-sm hover:bg-muted"
                        key={page.pageId}
                        onClick={() =>
                          setAttachedPageIds(
                            toggleId(attachedPageIds, page.pageId)
                          )
                        }
                        type="button"
                      >
                        <FileTextIcon className="size-3.5 text-muted-foreground" />
                        <span className="flex-1 truncate">@{page.title}</span>
                        {attachedPageIds.includes(page.pageId) && (
                          <CheckIcon className="size-3.5" />
                        )}
                      </button>
                    ))}
                  </PopoverContent>
                </Popover>
                {(instructionPages.length > 0 ||
                  skillPages.length > 0 ||
                  filteredDirectives > 0) && (
                  <Popover
                    onOpenChange={(next) => !next && setEditingPageId(null)}
                  >
                    <PopoverTrigger asChild>
                      <Button
                        className="h-6 px-1.5 text-muted-foreground"
                        data-workspace-ai-context=""
                        size="xs"
                        variant="ghost"
                      >
                        <ScrollTextIcon />$ Context
                        {filteredDirectives > 0 && (
                          <span
                            className="rounded bg-amber-500/15 px-1 text-amber-700 dark:text-amber-300"
                            data-workspace-ai-filtered={filteredDirectives}
                          >
                            {filteredDirectives}
                          </span>
                        )}
                      </Button>
                    </PopoverTrigger>
                    <PopoverContent align="start" className="w-72 p-2">
                      {editingPage ? (
                        <div className="flex flex-col gap-2">
                          <span className="text-xs font-medium">
                            {editingPage.title}
                          </span>
                          <Textarea
                            aria-label={`Edit ${editingPage.title}`}
                            className="min-h-32 text-xs"
                            data-workspace-ai-instructions-editor=""
                            onChange={(event) =>
                              editInstructions(
                                editingPage.pageId,
                                event.target.value
                              )
                            }
                            value={editingPage.markdown}
                          />
                          <Button
                            onClick={() => setEditingPageId(null)}
                            size="xs"
                            variant="outline"
                          >
                            Done
                          </Button>
                        </div>
                      ) : (
                        <div className="flex flex-col gap-1 text-sm">
                          {[
                            {
                              ids: instructionIds,
                              label: 'Instructions',
                              list: instructionPages,
                              set: setInstructionIds,
                            },
                            {
                              ids: skillIds,
                              label: 'Skills',
                              list: skillPages,
                              set: setSkillIds,
                            },
                          ].map((group) => (
                            <div className="flex flex-col" key={group.label}>
                              <span className="px-1 pt-1 text-xs font-medium text-muted-foreground">
                                {group.label}
                              </span>
                              {group.list.map((page) => (
                                <div
                                  className="flex items-center gap-1"
                                  key={page.pageId}
                                >
                                  <label className="flex flex-1 items-center gap-2 rounded-sm px-1 py-1 hover:bg-muted">
                                    <input
                                      checked={group.ids.includes(page.pageId)}
                                      data-workspace-ai-link={page.pageId}
                                      onChange={() =>
                                        group.set(
                                          toggleId(group.ids, page.pageId)
                                        )
                                      }
                                      type="checkbox"
                                    />
                                    <span className="truncate">
                                      {page.trigger ?? page.title}
                                    </span>
                                  </label>
                                  <Button
                                    onClick={() =>
                                      setEditingPageId(page.pageId)
                                    }
                                    size="xs"
                                    variant="ghost"
                                  >
                                    Edit
                                  </Button>
                                </div>
                              ))}
                            </div>
                          ))}
                          {filteredDirectives > 0 && (
                            <p className="px-1 pt-1 text-xs text-amber-700 dark:text-amber-300">
                              {plural(filteredDirectives, 'control directive')}{' '}
                              will be filtered before {agentName} reads these
                              pages.
                            </p>
                          )}
                        </div>
                      )}
                    </PopoverContent>
                  </Popover>
                )}
              </div>
              <Textarea
                aria-activedescendant={
                  mention && mentionOptions.length > 0
                    ? `${mentionListId}-${activeMention}`
                    : undefined
                }
                aria-controls={mention ? mentionListId : undefined}
                aria-label={`Message ${agentName}`}
                className="max-h-40 min-h-11 resize-none rounded-none border-0 bg-transparent px-1 py-2 text-sm shadow-none focus-visible:ring-0 dark:bg-transparent [@media(pointer:coarse)]:text-base"
                data-workspace-ai-composer=""
                onBlur={() => setMention(null)}
                onChange={(event) => {
                  setDraft(event.target.value);
                  readMention(
                    event.target.value,
                    event.target.selectionStart ?? event.target.value.length
                  );
                }}
                onKeyDown={(event) => {
                  if (event.nativeEvent.isComposing) return;

                  const option = mentionOptions[activeMention];

                  if (mention && option) {
                    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                      event.preventDefault();
                      const step = event.key === 'ArrowDown' ? 1 : -1;

                      setMentionIndex(
                        (activeMention + step + mentionOptions.length) %
                          mentionOptions.length
                      );

                      return;
                    }
                    if (
                      (event.key === 'Enter' && !event.shiftKey) ||
                      event.key === 'Tab'
                    ) {
                      event.preventDefault();
                      pickMention(option);

                      return;
                    }
                  }
                  if (mention && event.key === 'Escape') {
                    event.preventDefault();
                    event.stopPropagation();
                    setMention(null);

                    return;
                  }
                  if (event.key === 'Enter' && !event.shiftKey) {
                    event.preventDefault();
                    void send(draft);
                  }
                }}
                placeholder="Ask a question, request edits, or @ a page…"
                ref={composerRef}
                rows={1}
                value={draft}
              />
              <div className="flex items-center gap-1.5">
                <DropdownMenu modal={false}>
                  <DropdownMenuTrigger>
                    <button
                      aria-label="Approval mode"
                      className="flex h-7 min-w-0 items-center gap-1 rounded-md px-2 text-xs font-medium text-foreground/90 outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/50"
                      data-value={approvalMode}
                      data-workspace-ai-approval-select=""
                      type="button"
                    >
                      <ShieldCheckIcon className="size-3.5 shrink-0 text-muted-foreground" />
                      <span className="truncate">
                        {APPROVAL_MODE_LABELS[approvalMode]}
                      </span>
                      <ChevronDownIcon className="size-3 shrink-0 text-muted-foreground" />
                    </button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent
                    align="start"
                    className="w-72 max-w-[calc(100vw-2rem)] p-1"
                    side="top"
                    sideOffset={6}
                  >
                    <DropdownMenuLabel className="px-2 py-1 text-xs font-medium text-muted-foreground">
                      Approval mode
                    </DropdownMenuLabel>
                    <DropdownMenuRadioGroup
                      onValueChange={(next) => {
                        const mode = APPROVAL_MODES.find(
                          (item) => item.value === next
                        );

                        if (mode) setApprovalMode(mode.value);
                      }}
                      value={approvalMode}
                    >
                      {APPROVAL_MODES.map((mode) => (
                        <DropdownMenuRadioItem
                          className="items-start py-1.5"
                          data-workspace-ai-approval-option={mode.value}
                          key={mode.value}
                          value={mode.value}
                        >
                          <span className="flex min-w-0 flex-col">
                            <span className="leading-snug font-medium">
                              {APPROVAL_MODE_LABELS[mode.value]}
                            </span>
                            <span className="text-xs leading-snug text-muted-foreground">
                              {mode.description}
                            </span>
                          </span>
                        </DropdownMenuRadioItem>
                      ))}
                    </DropdownMenuRadioGroup>
                  </DropdownMenuContent>
                </DropdownMenu>
                <CapabilityBadge {...capability} />
                <Button
                  aria-label="Send"
                  className="ms-auto size-7 rounded-full"
                  data-workspace-ai-send=""
                  disabled={busy || !draft.trim()}
                  size="icon"
                  type="submit"
                >
                  <ArrowUpIcon />
                </Button>
              </div>
            </div>
            {demoBadge && (
              <p
                className="text-center text-xs text-muted-foreground"
                data-workspace-ai-demo-badge=""
              >
                {demoBadge}
              </p>
            )}
          </form>
        </>
      ) : (
        <ul
          className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto overscroll-contain p-3"
          data-workspace-ai-tasks=""
        >
          {tasks.map((task) => {
            const plan = plans[task.taskId];
            const driftCount = plan?.allowed ? plan.driftedPageIds.length : 0;

            return (
              <li
                className="flex flex-col gap-1.5 rounded-lg border bg-background p-3 text-sm"
                data-workspace-ai-task={task.taskId}
                data-state={
                  plan ? (plan.allowed ? 'ready' : 'blocked') : 'checking'
                }
                key={task.taskId}
              >
                <div className="flex items-start gap-2">
                  <CalendarIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                  <div className="min-w-0 flex-1">
                    <div className="font-medium">{task.title}</div>
                    <div className="text-xs text-muted-foreground">
                      <code>{task.cron}</code> · next{' '}
                      {formatUtcRun(
                        computeNextCronRunMs(task.cron, access.nowMs)
                      )}
                    </div>
                  </div>
                </div>
                <div className="text-xs text-muted-foreground">
                  {pageById(task.targetPageId)?.title} · creator ceiling{' '}
                  {ACCESS_LABELS[task.creatorCeilingAccess]} ·{' '}
                  {APPROVAL_MODE_LABELS[task.approvalMode]}
                </div>
                <div className="text-xs" data-workspace-ai-plan="">
                  {!plan && (
                    <span className="text-muted-foreground">Checking…</span>
                  )}
                  {plan?.allowed && (
                    <span className="text-emerald-700 dark:text-emerald-300">
                      Ready · runs as{' '}
                      {plan.effectiveAccess === 'edit'
                        ? 'direct edit'
                        : 'suggestions'}
                      {driftCount > 0 &&
                        ` · ${plural(driftCount, 'linked page')} changed`}
                    </span>
                  )}
                  {plan && !plan.allowed && (
                    <span className="text-destructive">{plan.reason}</span>
                  )}
                </div>
                {taskNotes[task.taskId] && (
                  <p
                    className="text-xs text-muted-foreground"
                    data-workspace-ai-task-note=""
                  >
                    {taskNotes[task.taskId]}
                  </p>
                )}
                <div className="flex gap-1.5">
                  <Button
                    data-workspace-ai-run-preview=""
                    disabled={!plan?.allowed}
                    onClick={() => void runPreview(task)}
                    size="xs"
                  >
                    <PlayIcon />
                    Run preview
                  </Button>
                  <Button
                    onClick={() => void pinLinkedPages(task)}
                    size="xs"
                    variant="ghost"
                  >
                    Approve linked pages
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </aside>
  );
}
