'use client';

import { cn } from 'cn';
import {
  ArrowUpIcon,
  CalendarIcon,
  ChevronRightIcon,
  FileTextIcon,
  PlayIcon,
  PlusIcon,
  ScrollTextIcon,
  SearchIcon,
  SparklesIcon,
  XIcon,
} from 'lucide-react';
import { createEditorView, ElementApi, TextApi } from 'platejs';
import { AuthoredPlugin } from 'platejs/authored';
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
  NativeSelect,
  NativeSelectOption,
} from '@/components/ui/native-select';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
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
  type AgentGrantorPolicy,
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

export type WorkspaceAiEdit =
  | Readonly<{ afterBlockId: string; reason: string; text: string }>
  | Readonly<{
      blockId: string;
      find: string;
      reason: string;
      replace: string;
    }>;

export interface WorkspaceAiReply {
  readonly edits?: readonly WorkspaceAiEdit[];
  readonly text: string;
}

export type WorkspaceAiCompiledContext = Awaited<
  ReturnType<typeof compileWorkspaceAiContext>
>;

export interface WorkspaceAiRequest {
  readonly context: WorkspaceAiCompiledContext;
  readonly page: WorkspaceContextPage | null;
  readonly query: string;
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
  | { edits: readonly WorkspaceAiEdit[]; kind: 'pending'; pageId: string };

type Message =
  | { id: string; role: 'user'; text: string }
  | {
      context: string;
      id: string;
      outcome: Outcome;
      role: 'ai';
      text: string;
    };

const APPROVAL_MODES: readonly WorkspaceAiApprovalMode[] = [
  'always-ask',
  'review-for-me',
  'auto',
];

const KIND_FILTERS: ReadonlyArray<{
  label: string;
  value: 'all' | WorkspaceContextPageKind;
}> = [
  { label: 'All', value: 'all' },
  { label: 'Pages', value: 'document' },
  { label: 'Instructions', value: 'instructions' },
  { label: 'Skills', value: 'skill' },
];

const EMPTY_IDS: readonly string[] = [];
const EMPTY_TASKS: readonly ScheduledAiTask[] = [];

const allowAll = () => true;

const toggleId = (ids: readonly string[], id: string) =>
  ids.includes(id) ? ids.filter((item) => item !== id) : [...ids, id];

const newId = () => crypto.randomUUID().replaceAll('-', '');

const dedupe = (ids: readonly string[]) => [...new Set(ids)];

const plural = (count: number, word: string) =>
  `${count} ${word}${count === 1 ? '' : 's'}`;

/**
 * Writes AI edits into the editor as the agent. `suggest` records one tracked
 * `AuthoredPlugin` proposal; `edit` changes the document directly.
 */
export function applyWorkspaceAiEdits(
  editor: Editor,
  edits: readonly WorkspaceAiEdit[],
  options: { authorId: string; mode: 'edit' | 'suggest' }
): number {
  let applied = 0;

  if (edits.length === 0) return applied;

  createEditorView(editor, { authorId: options.authorId }).update((tx) => {
    if (options.mode === 'suggest') {
      tx.plugin(AuthoredPlugin).propose({
        data: { reason: edits.map((edit) => edit.reason).join('; ') },
      });
    }

    for (const edit of edits) {
      if ('afterBlockId' in edit) {
        const entry = tx.nodes.byId(edit.afterBlockId);

        if (!entry) continue;

        tx.nodes.insert(
          { children: [{ text: edit.text }], type: 'paragraph' },
          { at: [(entry.path[0] ?? 0) + 1] }
        );
        applied += 1;
        continue;
      }

      const entry = tx.nodes.byId(edit.blockId);

      if (!entry || !ElementApi.isElement(entry.node)) continue;

      const index = entry.node.children.findIndex(
        (child) => TextApi.isText(child) && child.text.includes(edit.find)
      );
      const leaf = entry.node.children[index];

      if (!leaf || !TextApi.isText(leaf)) continue;

      const path = [...entry.path, index];
      const offset = leaf.text.indexOf(edit.find);

      tx.text.delete({
        at: {
          anchor: { offset, path },
          focus: { offset: offset + edit.find.length, path },
        },
      });
      tx.text.insert(edit.replace, { at: { offset, path } });
      applied += 1;
    }
  });

  return applied;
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
    <div className="flex items-center gap-1.5">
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
      className="inline-flex max-w-full items-center gap-1 rounded-md border bg-background py-0.5 ps-1.5 pe-0.5 text-xs font-medium shadow-xs"
      {...props}
    >
      <span className="truncate">{children}</span>
      {onRemove && (
        <button
          aria-label={removeLabel}
          className="rounded-sm p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
          onClick={onRemove}
          type="button"
        >
          <XIcon className="size-3" />
        </button>
      )}
    </span>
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
    <div
      className="flex flex-col gap-3 text-sm"
      data-workspace-ai-agent-access=""
    >
      <div>
        <h3 className="font-semibold">Agent access settings</h3>
        <p className="text-xs text-muted-foreground">
          Controls what {agentName} can do on this page.
        </p>
      </div>
      <label className="flex items-center justify-between gap-3">
        <span>Who can grant agents access</span>
        <NativeSelect
          className="w-44"
          data-workspace-ai-grantor-policy=""
          onChange={(event) =>
            update({ grantorPolicy: event.target.value as AgentGrantorPolicy })
          }
          size="sm"
          value={settings.grantorPolicy}
        >
          {Object.entries(GRANTOR_POLICY_LABELS).map(([value, label]) => (
            <NativeSelectOption key={value} value={value}>
              {label}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      </label>
      <label className="flex items-center justify-between gap-3">
        <span>Max access</span>
        <NativeSelect
          className="w-44"
          data-workspace-ai-max-access=""
          onChange={(event) =>
            update({
              maxAccess: event.target.value as WorkspaceAgentAccessLevel,
            })
          }
          size="sm"
          value={settings.maxAccess}
        >
          {(['read', 'suggest', 'edit'] as const).map((level) => (
            <NativeSelectOption key={level} value={level}>
              {ACCESS_LABELS[level]}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      </label>
      <div className="flex items-center justify-between gap-3">
        <span>Allow scheduled AI runs</span>
        <Switch
          aria-label="Allow scheduled AI runs"
          checked={settings.allowScheduledRuns}
          data-workspace-ai-allow-scheduled=""
          onCheckedChange={(checked) => update({ allowScheduledRuns: checked })}
        />
      </div>
      <div className="flex flex-col gap-1.5 border-t pt-3">
        <span className="text-xs font-medium text-muted-foreground">
          Page grants
        </span>
        {pageGrants.length === 0 && (
          <span className="text-xs text-muted-foreground">No grants yet.</span>
        )}
        {pageGrants.map((item) => {
          const live =
            item.revokedAtMs === undefined && item.expiresAtMs > nowMs;

          return (
            <div
              className="flex items-center justify-between gap-2 text-xs"
              data-workspace-ai-grant={item.grantId}
              data-state={live ? 'active' : 'revoked'}
              key={item.grantId}
            >
              <span
                className={cn(!live && 'text-muted-foreground line-through')}
              >
                {agentName} · {ACCESS_LABELS[item.access]} · until{' '}
                {formatUtcRun(item.expiresAtMs).slice(0, 10)}
              </span>
              {live && (
                <Button onClick={() => revoke(item)} size="xs" variant="ghost">
                  Revoke
                </Button>
              )}
            </div>
          );
        })}
        <div className="flex items-center gap-2 pt-1">
          <NativeSelect
            aria-label="Grant access level"
            onChange={(event) =>
              setRequested(event.target.value as WorkspaceAgentAccessLevel)
            }
            size="sm"
            value={requested}
          >
            {(['read', 'suggest', 'edit'] as const).map((level) => (
              <NativeSelectOption key={level} value={level}>
                {ACCESS_LABELS[level]}
              </NativeSelectOption>
            ))}
          </NativeSelect>
          <Button data-workspace-ai-grant-submit="" onClick={grant} size="sm">
            Grant {agentName}
          </Button>
        </div>
      </div>
      {error && (
        <p
          className="text-xs text-destructive"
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
 * switches while the thread stays open; edits land as tracked suggestions or
 * direct edits only as far as the effective approval mode allows.
 */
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
  editor,
  members,
  onOpenPage,
  onSearchOpenChange,
  policy,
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
  /** Editor of the active page. */
  editor: Editor;
  members: Readonly<Record<string, WorkspaceAiMember>>;
  onOpenPage?: (pageId: string) => void;
  onSearchOpenChange: (open: boolean) => void;
  policy?: WorkspaceAiPolicy;
  respond: WorkspaceAiRespond;
  searchOpen: boolean;
  searchShortcut?: string;
}) {
  const [open, setOpen] = React.useState(defaultOpen);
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
  const [messages, setMessages] = React.useState<Message[]>([]);
  const [draft, setDraft] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [tasks, setTasks] = React.useState(defaultTasks);
  const [plans, setPlans] = React.useState<Record<string, TaskPlan>>({});
  const [taskNotes, setTaskNotes] = React.useState<Record<string, string>>({});
  const [runsToday, setRunsToday] = React.useState<Record<string, number>>({});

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
    pageId: string,
    edits: readonly WorkspaceAiEdit[],
    target: Editor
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
    if (resolution.requiresPreToolApproval) {
      return { edits, kind: 'pending', pageId };
    }

    return {
      count: applyWorkspaceAiEdits(target, edits, {
        authorId: access.agentId,
        mode: resolution.editorAccess,
      }),
      kind: 'applied',
      mode: resolution.editorAccess,
    };
  };

  const send = async (raw: string, extraPageIds: readonly string[] = []) => {
    const query = raw.trim();

    if (!query || busy) return;

    const pageId = activeAttached ? activePageId : null;
    const attached = dedupe([...attachedPageIds, ...extraPageIds]).filter(
      (id) => id !== pageId
    );
    const target = editor;

    setAttachedPageIds(attached);
    setDraft('');
    setMessages((current) => [
      ...current,
      { id: newId(), role: 'user', text: query },
    ]);
    setBusy(true);

    try {
      const context = await compile(pageId, attached, instructionIds, skillIds);
      const reply = await respond({
        context,
        page: pageId ? (pageById(pageId) ?? null) : null,
        query,
        source: 'chat',
      });
      const edits = reply.edits ?? [];
      let outcome: Outcome = { kind: 'answer' };

      if (edits.length > 0) {
        outcome = pageId
          ? applyOrBlock(pageId, edits, target)
          : {
              kind: 'blocked',
              reason: 'Attach the active page to let me edit it.',
            };
      }

      const pagesRead =
        context.attachedPageIds.length +
        context.instructionPageIds.length +
        context.skillPageIds.length;

      setMessages((current) => [
        ...current,
        {
          context: [
            `Read ${plural(pagesRead, 'page')}`,
            context.sanitizedPatterns.length > 0 &&
              `${plural(context.sanitizedPatterns.length, 'directive')} filtered`,
          ]
            .filter(Boolean)
            .join(' · '),
          id: newId(),
          outcome,
          role: 'ai',
          text: reply.text,
        },
      ]);
    } finally {
      setBusy(false);
    }
  };

  const resolvePending = (
    messageId: string,
    pending: Extract<Outcome, { kind: 'pending' }>,
    approve: boolean
  ) => {
    if (approve && pending.pageId !== activePageId) return;

    const outcome: Outcome = approve
      ? {
          count: applyWorkspaceAiEdits(editor, pending.edits, {
            authorId: access.agentId,
            mode: 'suggest',
          }),
          kind: 'applied',
          mode: 'suggest',
        }
      : { kind: 'blocked', reason: 'Skipped.' };

    setMessages((current) =>
      current.map((message) =>
        message.id === messageId && message.role === 'ai'
          ? { ...message, outcome }
          : message
      )
    );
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
    const reply = await respond({
      context,
      page: pageById(task.targetPageId) ?? null,
      query: task.prompt,
      source: 'task',
    });
    const count = applyWorkspaceAiEdits(target, reply.edits ?? [], {
      authorId: access.agentId,
      mode: 'suggest',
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
        <Button
          className="absolute end-4 bottom-4 z-20 rounded-full shadow-lg"
          data-workspace-ai-launcher=""
          onClick={() => setOpen(true)}
        >
          <SparklesIcon />
          {agentName}
        </Button>
      </>
    );
  }

  return (
    <aside
      aria-label={agentName}
      className={cn(
        'flex w-full shrink-0 flex-col border-s bg-muted/20 md:w-[22rem]',
        className
      )}
      data-workspace-ai-drawer=""
    >
      {search}
      <header className="flex items-center gap-2 border-b px-3 py-2">
        <SparklesIcon className="size-4 text-violet-500" />
        <span className="text-sm font-semibold">{agentName}</span>
        <div className="ms-auto flex rounded-md bg-muted p-0.5">
          {(['chat', 'tasks'] as const).map((value) => (
            <button
              aria-pressed={tab === value}
              className={cn(
                'rounded px-2 py-0.5 text-xs capitalize',
                tab === value
                  ? 'bg-background font-medium shadow-xs'
                  : 'text-muted-foreground'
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
        <Button
          aria-label={`Collapse ${agentName}`}
          onClick={() => setOpen(false)}
          size="icon-sm"
          variant="ghost"
        >
          <ChevronRightIcon />
        </Button>
      </header>

      <div className="flex items-center gap-2 border-b px-3 py-2 text-xs">
        <span className="text-muted-foreground">Approval</span>
        <NativeSelect
          aria-label="Approval mode"
          data-workspace-ai-approval-select=""
          onChange={(event) =>
            setApprovalMode(event.target.value as WorkspaceAiApprovalMode)
          }
          size="sm"
          value={approvalMode}
        >
          {APPROVAL_MODES.map((mode) => (
            <NativeSelectOption key={mode} value={mode}>
              {APPROVAL_MODE_LABELS[mode]}
            </NativeSelectOption>
          ))}
        </NativeSelect>
        <span className="ms-auto">
          <CapabilityBadge {...capability} />
        </span>
      </div>
      {capability.reason && (
        <p
          className="border-b bg-amber-500/5 px-3 py-1.5 text-[11px] text-muted-foreground"
          data-workspace-ai-clamp=""
        >
          {capability.reason}
        </p>
      )}

      {tab === 'chat' ? (
        <>
          <div
            className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3"
            data-workspace-ai-thread=""
          >
            {messages.length === 0 && (
              <p className="m-auto max-w-56 text-center text-xs text-muted-foreground">
                Ask about {activePage?.title ?? 'this page'}, or ask for an
                edit. Edits follow your approval mode.
              </p>
            )}
            {messages.map((message) =>
              message.role === 'user' ? (
                <div
                  className="ms-8 self-end rounded-lg bg-primary px-3 py-2 text-sm text-primary-foreground"
                  data-workspace-ai-message="user"
                  key={message.id}
                >
                  {message.text}
                </div>
              ) : (
                <div
                  className="me-4 flex flex-col gap-1.5 rounded-lg border bg-background px-3 py-2 text-sm"
                  data-workspace-ai-message="ai"
                  data-workspace-ai-outcome={message.outcome.kind}
                  key={message.id}
                >
                  <p>{message.text}</p>
                  {message.outcome.kind === 'applied' && (
                    <span className="text-xs font-medium text-emerald-700 dark:text-emerald-300">
                      {message.outcome.mode === 'edit'
                        ? `Edited ${plural(message.outcome.count, 'block')} directly`
                        : `Suggested ${plural(message.outcome.count, 'change')} · review on the page`}
                    </span>
                  )}
                  {message.outcome.kind === 'blocked' && (
                    <span className="text-xs text-muted-foreground">
                      {message.outcome.reason}
                    </span>
                  )}
                  {message.outcome.kind === 'pending' && (
                    <PendingActions
                      activePageId={activePageId}
                      onResolve={(approve) =>
                        message.outcome.kind === 'pending' &&
                        resolvePending(message.id, message.outcome, approve)
                      }
                      pending={message.outcome}
                    />
                  )}
                  <span className="text-[11px] text-muted-foreground">
                    {message.context}
                  </span>
                </div>
              )
            )}
          </div>

          <form
            className="flex flex-col gap-2 border-t bg-background p-3"
            onSubmit={(event) => {
              event.preventDefault();
              void send(draft);
            }}
          >
            <div className="flex flex-wrap items-center gap-1.5">
              {activeAttached && activePage ? (
                <PageChip
                  data-workspace-ai-active-chip=""
                  onRemove={() => setDetachedPageId(activePageId)}
                  removeLabel="Remove active page"
                >
                  Active page: {activePage.title}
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
                        <span className="text-xs">✓</span>
                      )}
                    </button>
                  ))}
                </PopoverContent>
              </Popover>
              <Popover onOpenChange={(next) => !next && setEditingPageId(null)}>
                <PopoverTrigger asChild>
                  <Button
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
                                    group.set(toggleId(group.ids, page.pageId))
                                  }
                                  type="checkbox"
                                />
                                <span className="truncate">
                                  {page.trigger ?? page.title}
                                </span>
                              </label>
                              <Button
                                onClick={() => setEditingPageId(page.pageId)}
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
                          {plural(filteredDirectives, 'control directive')} will
                          be filtered before {agentName} reads these pages.
                        </p>
                      )}
                    </div>
                  )}
                </PopoverContent>
              </Popover>
            </div>
            <div className="flex items-end gap-2">
              <Textarea
                aria-label={`Message ${agentName}`}
                className="max-h-32 min-h-10 flex-1 resize-none text-sm"
                data-workspace-ai-composer=""
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !event.shiftKey) {
                    event.preventDefault();
                    void send(draft);
                  }
                }}
                placeholder="Ask or request an edit…"
                rows={1}
                value={draft}
              />
              <Button
                aria-label="Send"
                data-workspace-ai-send=""
                disabled={busy || !draft.trim()}
                size="icon"
                type="submit"
              >
                <ArrowUpIcon />
              </Button>
            </div>
          </form>
        </>
      ) : (
        <ul
          className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-3"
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
