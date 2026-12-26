'use client';

import {
  BanIcon,
  CheckCheckIcon,
  CheckIcon,
  CircleDotIcon,
  CircleIcon,
  CopyIcon,
  Link2Icon,
  ListTodoIcon,
  LockIcon,
  LockOpenIcon,
  MoreHorizontalIcon,
  PlusIcon,
  RefreshCwIcon,
  UnlinkIcon,
  UsersIcon,
  XIcon,
} from 'lucide-react';
import type { Editor, ElementNode, Value } from 'platejs';
import { componentFacet, nodesSet, provide, rootGet, valueGet } from 'platejs';
import { isComposingKeyEvent } from 'platejs/dom';
import {
  type DocId,
  parseDocUrl,
  type Workspace,
  applyStatusTrackerMutation,
  applyVoteMutation,
  buildComponentStateRoot,
  createStatusTrackerData,
  createVotingTableData,
  extractComponentStateFromRoot,
  isStatusTrackerData,
  isVotingTableData,
  type StatusTrackerData,
  type StatusTrackerMutation,
  type StatusTrackerStatus,
  summarizeStatusTracker,
  summarizeVotingTable,
  SYNCED_BLOCK_TYPE,
  SYNCED_COMPONENT_STATE_TYPE,
  type UnlinkedMentionCandidate,
  type VoteMutation,
  type VotingTableData,
  createWorkspaceTransclusion,
  mergeTransclusionHosts,
  parseTransclusionRootKey,
  readTransclusionPortal,
  toTransclusionRootKey,
} from 'platejs/labs/workspace';
import { useWorkspaceTransclusion } from 'platejs/labs/workspace/react';
import {
  EditorElement,
  type EditorElementProps,
  type LinkPlugin,
  useEditor,
  useEditorReadOnly,
  useEditorSelector,
  useForeignSurface,
  usePath,
  usePluginStore,
  nodeView,
} from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import { cn } from '@/lib/utils';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/registry/components/editor/dropdown-menu';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';

import {
  attachSyncedBlockPortal,
  BaseSyncedBlockPlugin,
  BaseSyncedComponentStatePlugin,
  convertUnlinkedMentionToLink,
  isEditorProposing,
  scanWorkspaceUnlinkedMentions,
  type SyncedBlockStatus,
  unsyncSyncedBlockPortal,
  writeSyncedBlockSlice,
} from './synced-block-plugin';

export type SyncedBlockHostInfo = Readonly<{
  documentId: string;
  isOriginal?: boolean;
  title: string;
}>;

export type SyncedBlockWorkspaceEntry = Readonly<{
  allowedActors?: readonly string[];
  content: Value;
  detached?: boolean;
  hosts: readonly SyncedBlockHostInfo[];
  revision: number;
  syncedId: string;
}>;

export type SyncedBlockWorkspaceContextValue = Readonly<{
  activeActor: string;
  activeDocumentId?: string;
  activeSyncedId?: string | null;
  canManageQuorum?: boolean;
  entries: ReadonlyMap<string, SyncedBlockWorkspaceEntry>;
  flashingSyncedIds?: ReadonlySet<string>;
  onActiveSyncedIdChange?: (syncedId: string | null) => void;
  onNavigateHost?: (documentId: string) => void;
  onPublishRoot: (
    syncedId: string,
    content: Value,
    sourceDocId?: string
  ) => void;
  onStatusTrackerMutate?: (
    syncedId: string,
    mutation: StatusTrackerMutation
  ) => void;
  onUnsyncAll: (syncedId: string) => void;
  onVoteMutate?: (syncedId: string, mutation: VoteMutation) => void;
  workspace?: Workspace;
}>;

const SyncedBlockWorkspaceContext =
  React.createContext<SyncedBlockWorkspaceContextValue | null>(null);

const LiveRootStackContext = React.createContext<readonly string[]>([]);

export function useSyncedBlockWorkspace(): SyncedBlockWorkspaceContextValue | null {
  return React.useContext(SyncedBlockWorkspaceContext);
}

export type SyncedBlockWorkspaceProviderProps = Readonly<{
  activeActor: string;
  activeDocumentId?: string;
  canManageQuorum?: boolean;
  children: React.ReactNode;
  entries: ReadonlyMap<string, SyncedBlockWorkspaceEntry>;
  onNavigateHost?: (documentId: string) => void;
  onPublishRoot: (
    syncedId: string,
    content: Value,
    sourceDocId?: string
  ) => void;
  onStatusTrackerMutate?: (
    syncedId: string,
    mutation: StatusTrackerMutation
  ) => void;
  onUnsyncAll: (syncedId: string) => void;
  onVoteMutate?: (syncedId: string, mutation: VoteMutation) => void;
  workspace?: Workspace;
}>;

export function SyncedBlockWorkspaceProvider({
  activeActor,
  activeDocumentId,
  canManageQuorum = true,
  children,
  entries,
  onNavigateHost,
  onPublishRoot,
  onStatusTrackerMutate,
  onUnsyncAll,
  onVoteMutate,
  workspace,
}: SyncedBlockWorkspaceProviderProps) {
  const [activeSyncedId, setActiveSyncedId] = React.useState<string | null>(
    null
  );
  const [flashingSyncedIds, setFlashingSyncedIds] = React.useState<
    ReadonlySet<string>
  >(() => new Set());
  const flashTimersRef = React.useRef<
    Map<string, ReturnType<typeof setTimeout>>
  >(new Map());

  React.useEffect(
    () => () => {
      for (const timer of flashTimersRef.current.values()) {
        clearTimeout(timer);
      }
      flashTimersRef.current.clear();
    },
    []
  );

  const triggerFlash = React.useCallback((syncedId: string) => {
    setFlashingSyncedIds((current) => {
      if (current.has(syncedId)) return current;
      const next = new Set(current);
      next.add(syncedId);
      return next;
    });

    const existingTimer = flashTimersRef.current.get(syncedId);
    if (existingTimer) clearTimeout(existingTimer);
    const timer = setTimeout(() => {
      flashTimersRef.current.delete(syncedId);
      setFlashingSyncedIds((current) => {
        if (!current.has(syncedId)) return current;
        const next = new Set(current);
        next.delete(syncedId);
        return next;
      });
    }, 900);
    flashTimersRef.current.set(syncedId, timer);
  }, []);

  const value = React.useMemo<SyncedBlockWorkspaceContextValue>(
    () => ({
      activeActor,
      activeDocumentId,
      activeSyncedId,
      canManageQuorum,
      entries,
      flashingSyncedIds,
      onActiveSyncedIdChange: setActiveSyncedId,
      onNavigateHost,
      onPublishRoot: (syncedId, content, sourceDocId) => {
        triggerFlash(syncedId);
        onPublishRoot(syncedId, content, sourceDocId);
      },
      onStatusTrackerMutate: onStatusTrackerMutate
        ? (syncedId, mutation) => {
            triggerFlash(syncedId);
            onStatusTrackerMutate(syncedId, mutation);
          }
        : undefined,
      onUnsyncAll,
      onVoteMutate: onVoteMutate
        ? (syncedId, mutation) => {
            triggerFlash(syncedId);
            onVoteMutate(syncedId, mutation);
          }
        : undefined,
      workspace,
    }),
    [
      activeActor,
      activeDocumentId,
      activeSyncedId,
      canManageQuorum,
      entries,
      flashingSyncedIds,
      onNavigateHost,
      onPublishRoot,
      onStatusTrackerMutate,
      onUnsyncAll,
      onVoteMutate,
      triggerFlash,
      workspace,
    ]
  );

  return (
    <SyncedBlockWorkspaceContext.Provider value={value}>
      {children}
    </SyncedBlockWorkspaceContext.Provider>
  );
}

const copySyncedBlockToClipboard = async (
  editor: Editor,
  element: ElementNode
): Promise<boolean> => {
  const entries = new Map<string, string>();
  const transfer: Pick<DataTransfer, 'getData' | 'setData'> = {
    getData: (format) => entries.get(format) ?? '',
    setData: (format, value) => {
      entries.set(format, value);
    },
  };

  writeSyncedBlockSlice(editor, transfer, element);
  const plain = transfer.getData('text/plain');
  const html = transfer.getData('text/html');

  if (typeof navigator === 'undefined' || !navigator.clipboard) {
    return false;
  }

  if (
    typeof navigator.clipboard.write === 'function' &&
    typeof ClipboardItem === 'function' &&
    html.length > 0
  ) {
    try {
      const itemData: Record<string, Blob> = {
        'text/html': new Blob([html], { type: 'text/html' }),
        'text/plain': new Blob([plain], { type: 'text/plain' }),
      };
      await navigator.clipboard.write([new ClipboardItem(itemData)]);
      return true;
    } catch {
      // Fall through to plain-text clipboard write when rich clipboard write is denied.
    }
  }

  if (typeof navigator.clipboard.writeText === 'function') {
    await navigator.clipboard.writeText(plain);
    return true;
  }

  return false;
};

const STATUS_STYLE: Record<
  StatusTrackerStatus,
  { badge: string; label: string }
> = {
  blocked: {
    badge:
      'bg-red-500/12 text-red-700 hover:bg-red-500/20 dark:text-red-300 dark:hover:bg-red-500/25',
    label: 'Blocked',
  },
  completed: {
    badge:
      'bg-emerald-500/12 text-emerald-700 hover:bg-emerald-500/20 dark:text-emerald-300 dark:hover:bg-emerald-500/25',
    label: 'Completed',
  },
  in_progress: {
    badge:
      'bg-sky-500/12 text-sky-700 hover:bg-sky-500/20 dark:text-sky-300 dark:hover:bg-sky-500/25',
    label: 'In progress',
  },
  not_started: {
    badge: 'bg-muted text-muted-foreground hover:bg-muted/80',
    label: 'Not started',
  },
};

function VotingTableCard({
  activeActor,
  canManageQuorum,
  data,
  element,
  onMutate,
}: Readonly<{
  activeActor: string;
  canManageQuorum: boolean;
  data: VotingTableData;
  element: ElementNode;
  onMutate: (mutation: VoteMutation) => void;
}>) {
  const readOnly = useEditorReadOnly();
  const { attach: attachSurface, surfaceProps } = useForeignSurface({
    at: element,
    exitOnEscape: readOnly ? false : 'block',
    undo: readOnly ? undefined : { focusPolicy: 'preserve', mode: 'host' },
  });
  const [newLabel, setNewLabel] = React.useState('');
  const [errorText, setErrorText] = React.useState<string | null>(null);
  const summary = summarizeVotingTable(data);
  const quorumPct = Math.min(
    100,
    Math.round(
      (summary.uniqueVoters.length / Math.max(1, summary.quorum)) * 100
    )
  );

  const runMutation = (mutation: VoteMutation) => {
    const check = applyVoteMutation(data, mutation);
    if (!check.ok) {
      setErrorText(
        check.reason === 'vote-limit-exceeded'
          ? `Max ${data.maxVotesPerActor} vote${data.maxVotesPerActor === 1 ? '' : 's'} per person.`
          : check.reason === 'voting-closed'
            ? 'Voting is locked.'
            : `Action blocked (${check.reason}).`
      );
      return;
    }
    setErrorText(null);
    onMutate(mutation);
  };

  const handleAddOption = () => {
    const trimmed = newLabel.trim();
    if (!trimmed) return;
    runMutation({
      actorId: activeActor,
      id: `opt-${Date.now().toString(36)}`,
      label: trimmed,
      owner: activeActor,
      type: 'add_option',
    });
    setNewLabel('');
  };

  return (
    <div
      {...surfaceProps}
      ref={attachSurface}
      className="rounded-lg border border-input bg-card p-2.5 text-sm transition-colors duration-200 group-data-[synced-active=true]/synced-block:border-sky-500/60 group-data-[synced-flash=true]/synced-block:bg-sky-500/[0.04] motion-reduce:transition-none sm:p-3"
      data-slot="synced-voting-table"
    >
      <div className="mb-2 flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <CheckCheckIcon className="size-4 shrink-0 text-muted-foreground" />
          <span className="truncate font-semibold text-foreground">
            {data.title}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1.5 text-xs">
          <span
            aria-label={
              summary.quorumReached
                ? `${summary.uniqueVoters.length} of ${summary.quorum} voted, quorum met`
                : `${summary.uniqueVoters.length} of ${summary.quorum} voted`
            }
            className={cn(
              'rounded-full px-2 py-0.5 font-medium whitespace-nowrap tabular-nums',
              summary.quorumReached
                ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                : 'bg-muted text-foreground'
            )}
            data-slot="voting-quorum-badge"
          >
            {summary.uniqueVoters.length} / {summary.quorum} voted
            {summary.quorumReached && (
              <span className="hidden sm:inline"> · Quorum met</span>
            )}
          </span>
          {canManageQuorum && (
            <Button
              className="h-6 gap-1 px-2 text-xs"
              onClick={() =>
                runMutation({
                  actorId: activeActor,
                  canManageQuorum: true,
                  closed: !data.closed,
                  type: 'set_closed',
                })
              }
              size="xs"
              type="button"
              variant="outline"
            >
              {data.closed ? (
                <>
                  <LockOpenIcon className="size-3" />
                  Reopen
                </>
              ) : (
                <>
                  <LockIcon className="size-3" />
                  Lock vote
                </>
              )}
            </Button>
          )}
        </div>
      </div>

      <div className="mb-2.5 h-1.5 w-full overflow-hidden rounded-full bg-muted">
        <div
          className={cn(
            'h-full w-full origin-left transition-transform duration-200 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none',
            summary.quorumReached ? 'bg-emerald-500' : 'bg-primary'
          )}
          style={{ transform: `scaleX(${quorumPct / 100})` }}
        />
      </div>

      <div className="overflow-x-auto">
        <table className="w-full table-fixed border-collapse text-left text-xs">
          <thead>
            <tr className="border-b border-border text-muted-foreground">
              <th className="py-1.5 pr-2 font-medium">Option</th>
              <th className="hidden w-28 py-1.5 pr-2 font-medium sm:table-cell">
                Voters
              </th>
              <th className="w-24 py-1.5 text-right font-medium">Vote</th>
            </tr>
          </thead>
          <tbody>
            {data.options.map((option) => {
              const optionSummary = summary.options.find(
                (o) => o.id === option.id
              );
              const voters = optionSummary?.voters ?? [];
              const voteCount = optionSummary?.count ?? 0;
              const hasVoted = option.votes[activeActor] === 1;
              const isLeading =
                summary.leadingOptionIds.length === 1 &&
                summary.leadingOptionIds[0] === option.id;

              return (
                <tr
                  className="border-b border-border/60 last:border-b-0"
                  key={option.id}
                >
                  <td className="py-1.5 pr-2 font-medium text-foreground sm:py-2">
                    <div className="flex min-h-5 flex-wrap items-center gap-1.5">
                      <span>{option.label}</span>
                      {isLeading && (
                        <span className="rounded-full bg-muted px-1.5 py-0.5 text-xs leading-none font-medium text-foreground">
                          Leading
                        </span>
                      )}
                    </div>
                    {voters.length > 0 && (
                      <div className="mt-1 flex flex-wrap gap-1 sm:hidden">
                        {voters.map((voter) => (
                          <span
                            className="rounded-full bg-muted px-1.5 py-0.5 text-xs font-normal text-foreground"
                            key={voter}
                          >
                            {voter}
                          </span>
                        ))}
                      </div>
                    )}
                  </td>
                  <td className="hidden py-2 pr-2 text-muted-foreground sm:table-cell">
                    {voters.length > 0 ? (
                      <span
                        className="inline-flex flex-wrap gap-1"
                        title={`Voted: ${voters.join(', ')}`}
                      >
                        {voters.map((voter) => (
                          <span
                            className="rounded-full bg-muted px-1.5 py-0.5 text-xs text-foreground"
                            key={voter}
                          >
                            {voter}
                          </span>
                        ))}
                      </span>
                    ) : (
                      <span className="text-xs text-muted-foreground/70">
                        No votes yet
                      </span>
                    )}
                  </td>
                  <td className="py-1.5 text-right sm:py-2">
                    <Button
                      aria-label={`Vote for ${option.label}`}
                      aria-pressed={hasVoted}
                      className={cn(
                        'h-7 min-w-[5.25rem] justify-center gap-1 px-2.5 text-xs whitespace-nowrap tabular-nums transition-transform duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] active:scale-[0.97]',
                        hasVoted &&
                          'border-transparent bg-primary text-primary-foreground hover:bg-primary hover:text-primary-foreground'
                      )}
                      disabled={data.closed}
                      onClick={() =>
                        runMutation({
                          actorId: activeActor,
                          optionId: option.id,
                          type: 'toggle_vote',
                        })
                      }
                      size="xs"
                      type="button"
                      variant={hasVoted ? 'default' : 'outline'}
                    >
                      {hasVoted && <CheckIcon className="size-3" />}
                      <span>
                        {hasVoted
                          ? `Voted · ${voteCount}`
                          : `Vote · ${voteCount}`}
                      </span>
                    </Button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {!data.closed && (
        <div className="mt-2 flex items-center gap-1.5 sm:mt-2.5">
          <input
            aria-label="New voting option"
            className="h-7 flex-1 rounded-md border border-input bg-background px-2 text-base text-foreground placeholder:text-muted-foreground focus:ring-1 focus:ring-ring focus:outline-none md:text-xs"
            onChange={(event) => setNewLabel(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !isComposingKeyEvent(event)) {
                event.preventDefault();
                handleAddOption();
              }
            }}
            placeholder="Add an option..."
            type="text"
            value={newLabel}
          />
          <Button
            className="h-7 gap-1 px-2 text-xs"
            onClick={handleAddOption}
            size="xs"
            type="button"
            variant="secondary"
          >
            <PlusIcon className="size-3" />
            Add
          </Button>
        </div>
      )}

      {errorText && (
        <p className="mt-1.5 text-xs text-destructive" role="alert">
          {errorText}
        </p>
      )}
    </div>
  );
}

function StatusTrackerCard({
  activeActor,
  data,
  element,
  onMutate,
}: Readonly<{
  activeActor: string;
  data: StatusTrackerData;
  element: ElementNode;
  onMutate: (mutation: StatusTrackerMutation) => void;
}>) {
  const readOnly = useEditorReadOnly();
  const { attach: attachSurface, surfaceProps } = useForeignSurface({
    at: element,
    exitOnEscape: readOnly ? false : 'block',
    undo: readOnly ? undefined : { focusPolicy: 'preserve', mode: 'host' },
  });
  const [newTitle, setNewTitle] = React.useState('');
  const summary = summarizeStatusTracker(data);

  const handleAddItem = () => {
    const trimmed = newTitle.trim();
    if (!trimmed) return;
    onMutate({
      id: `item-${Date.now().toString(36)}`,
      owner: activeActor,
      status: 'not_started',
      title: trimmed,
      type: 'add_item',
    });
    setNewTitle('');
  };

  return (
    <div
      {...surfaceProps}
      ref={attachSurface}
      className="rounded-lg border border-input bg-card p-3 text-sm transition-colors duration-200 group-data-[synced-active=true]/synced-block:border-sky-500/60 group-data-[synced-flash=true]/synced-block:bg-sky-500/[0.04] motion-reduce:transition-none"
      data-slot="synced-status-tracker"
    >
      <div className="mb-2 flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between sm:gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <ListTodoIcon className="size-4 shrink-0 text-muted-foreground" />
          <span className="truncate font-semibold text-foreground">
            {data.title}
          </span>
        </div>
        <div className="flex min-h-5 shrink-0 items-center gap-2 text-xs text-muted-foreground tabular-nums">
          <span data-slot="tracker-progress-badge">
            {summary.completedCount}/{summary.totalItems} done (
            {summary.completionPercent}%)
          </span>
          {summary.blockedCount > 0 && (
            <span className="rounded-full bg-red-500/12 px-2 py-0.5 text-xs font-medium text-red-700 dark:text-red-300">
              {summary.blockedCount} blocked
            </span>
          )}
        </div>
      </div>

      <div className="mb-2.5 h-1.5 w-full overflow-hidden rounded-full bg-muted">
        <div
          className="h-full w-full origin-left bg-emerald-500 transition-transform duration-200 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none"
          style={{ transform: `scaleX(${summary.completionPercent / 100})` }}
        />
      </div>

      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-left text-xs">
          <thead>
            <tr className="border-b border-border text-muted-foreground">
              <th className="py-1.5 pr-2 font-medium">Deliverable</th>
              <th className="py-1.5 pr-2 font-medium">Owner</th>
              <th className="py-1.5 pr-2 font-medium">Status</th>
              <th className="py-1.5 text-right font-medium">Due</th>
            </tr>
          </thead>
          <tbody>
            {data.items.map((item) => {
              const style = STATUS_STYLE[item.status];
              return (
                <tr
                  className="border-b border-border/60 last:border-b-0"
                  key={item.id}
                >
                  <td className="py-1.5 pr-2 font-medium text-foreground sm:py-2">
                    {item.title}
                  </td>
                  <td className="py-2 pr-2 text-muted-foreground">
                    {item.owner || 'Unassigned'}
                  </td>
                  <td className="py-2 pr-2">
                    <button
                      className={cn(
                        'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium whitespace-nowrap transition-colors',
                        style.badge
                      )}
                      onClick={() =>
                        onMutate({ id: item.id, type: 'cycle_status' })
                      }
                      title="Click to cycle status"
                      type="button"
                    >
                      {item.status === 'completed' ? (
                        <CheckIcon className="size-3" />
                      ) : item.status === 'blocked' ? (
                        <BanIcon className="size-3" />
                      ) : item.status === 'in_progress' ? (
                        <CircleDotIcon className="size-3" />
                      ) : (
                        <CircleIcon className="size-3" />
                      )}
                      {style.label}
                    </button>
                  </td>
                  <td className="py-2 text-right whitespace-nowrap text-muted-foreground tabular-nums">
                    {item.dueDate ?? '—'}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <div className="mt-2.5 flex items-center gap-1.5">
        <input
          aria-label="New status tracker item"
          className="h-7 flex-1 rounded-md border border-input bg-background px-2 text-base text-foreground placeholder:text-muted-foreground focus:ring-1 focus:ring-ring focus:outline-none md:text-xs"
          onChange={(event) => setNewTitle(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !isComposingKeyEvent(event)) {
              event.preventDefault();
              handleAddItem();
            }
          }}
          placeholder="Add deliverable..."
          type="text"
          value={newTitle}
        />
        <Button
          className="h-7 gap-1 px-2 text-xs"
          onClick={handleAddItem}
          size="xs"
          type="button"
          variant="secondary"
        >
          <PlusIcon className="size-3" />
          Add
        </Button>
      </div>
    </div>
  );
}

export function SyncedComponentStateElement(
  props: EditorElementProps<typeof BaseSyncedComponentStatePlugin>
) {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const { attach: attachFallbackSurface, surfaceProps: fallbackSurfaceProps } =
    useForeignSurface({
      at: props.element,
      exitOnEscape: readOnly ? false : 'block',
      undo: readOnly ? undefined : { focusPolicy: 'preserve', mode: 'host' },
    });
  const workspace = useSyncedBlockWorkspace();
  const rootStack = React.useContext(LiveRootStackContext);
  const currentRootKey = rootStack.at(-1);
  const syncedId =
    currentRootKey !== undefined
      ? parseTransclusionRootKey(currentRootKey)
      : null;

  const activeActor = workspace?.activeActor ?? 'alice';
  const canManageQuorum = workspace?.canManageQuorum ?? true;
  const kind = (props.element as Record<string, unknown>).componentKind;
  const data = (props.element as Record<string, unknown>).componentData;

  const updateSharedData = (nextData: StatusTrackerData | VotingTableData) => {
    if (editor.state.readOnly || isEditorProposing(editor)) return;
    editor.update((tx) => {
      nodesSet(tx, { componentData: nextData }, { at: props.element });
    });
    if (syncedId && currentRootKey && workspace) {
      const updatedRoot = valueGet(editor).roots?.[currentRootKey];
      if (updatedRoot) {
        workspace.onPublishRoot(
          syncedId,
          updatedRoot,
          workspace.activeDocumentId
        );
      }
    }
  };

  return (
    <EditorElement {...props} data-slot="synced-component-state">
      {kind === 'voting_table' && isVotingTableData(data) ? (
        <VotingTableCard
          activeActor={activeActor}
          canManageQuorum={canManageQuorum}
          data={data}
          element={props.element}
          onMutate={(mutation) => {
            if (syncedId && workspace?.onVoteMutate) {
              workspace.onVoteMutate(syncedId, mutation);
              return;
            }
            const next = applyVoteMutation(data, mutation);
            if (next.ok) updateSharedData(next.data);
          }}
        />
      ) : kind === 'status_tracker' && isStatusTrackerData(data) ? (
        <StatusTrackerCard
          activeActor={activeActor}
          data={data}
          element={props.element}
          onMutate={(mutation) => {
            if (syncedId && workspace?.onStatusTrackerMutate) {
              workspace.onStatusTrackerMutate(syncedId, mutation);
              return;
            }
            const next = applyStatusTrackerMutation(data, mutation);
            if (next.ok) updateSharedData(next.data);
          }}
        />
      ) : (
        <div
          {...fallbackSurfaceProps}
          ref={attachFallbackSurface}
          className="rounded-md border border-border bg-muted/40 px-3 py-2 text-sm text-muted-foreground"
        >
          Synced component unavailable.
        </div>
      )}
      {props.children}
    </EditorElement>
  );
}

const findScrollParent = (el: HTMLElement | null): HTMLElement | null => {
  let current = el?.parentElement ?? null;
  while (current) {
    const { overflowY } = getComputedStyle(current);
    if (overflowY === 'auto' || overflowY === 'scroll') return current;
    current = current.parentElement;
  }
  return null;
};

export function SyncedBlockElement(
  props: EditorElementProps<typeof BaseSyncedBlockPlugin>
) {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const path = usePath();
  const workspace = useSyncedBlockWorkspace();
  const visitedRoots = React.useContext(LiveRootStackContext);

  const getStatus = usePluginStore(BaseSyncedBlockPlugin, 'getStatus');
  const flushBeforeCopy = usePluginStore(
    BaseSyncedBlockPlugin,
    'flushBeforeCopy'
  );
  const onCopied = usePluginStore(BaseSyncedBlockPlugin, 'onCopied');
  const onCopyError = usePluginStore(BaseSyncedBlockPlugin, 'onCopyError');

  const [copying, setCopying] = React.useState(false);
  const [hostsOpen, setHostsOpen] = React.useState(false);
  const [accessOpen, setAccessOpen] = React.useState(false);
  const [moreOpen, setMoreOpen] = React.useState(false);
  const [localActive, setLocalActive] = React.useState(false);
  const [flipBelow, setFlipBelow] = React.useState(false);

  const bodyKey = props.element.childRoots?.body;
  const nextVisitedRoots = React.useMemo(
    () =>
      typeof bodyKey === 'string' ? [...visitedRoots, bodyKey] : visitedRoots,
    [bodyKey, visitedRoots]
  );
  const activeDocumentId = workspace?.activeDocumentId;
  const portal = readTransclusionPortal(props.element, activeDocumentId);
  const syncedId = portal?.id ?? null;
  const entry = syncedId ? workspace?.entries.get(syncedId) : undefined;
  const originDocId = portal?.originDocId;
  const isExternalOrigin = Boolean(
    originDocId && originDocId !== activeDocumentId
  );
  const sourceDocTitle =
    (originDocId && workspace?.workspace
      ? workspace.workspace.doc(originDocId).summary()?.title
      : undefined) ??
    portal?.sourceTitle ??
    originDocId;

  const isGraphCycle = Boolean(
    workspace?.workspace &&
    workspace.activeDocumentId &&
    isExternalOrigin &&
    workspace.workspace.graph.hasCycle(workspace.activeDocumentId as DocId, {
      kind: 'embed',
    })
  );
  const isCycle =
    isGraphCycle ||
    (typeof bodyKey === 'string' && visitedRoots.includes(bodyKey));
  const isAclDenied = Boolean(
    entry?.allowedActors &&
    workspace &&
    !entry.allowedActors.includes(workspace.activeActor)
  );

  const status: SyncedBlockStatus = isCycle
    ? 'cycle'
    : isAclDenied || entry?.detached
      ? 'unavailable'
      : syncedId !== null
        ? getStatus(syncedId)
        : 'ready';

  const proposing = isEditorProposing(editor);
  const isStructured = useEditorSelector(
    (currentEditor) => {
      if (typeof bodyKey !== 'string') return false;
      const rootNodes = rootGet(currentEditor, bodyKey);
      return (
        Array.isArray(rootNodes) &&
        extractComponentStateFromRoot(rootNodes) !== null
      );
    },
    { dependsOn: 'document' }
  );
  const existingHosts = entry?.hosts ?? [];
  const hosts =
    isExternalOrigin || existingHosts.length > 0
      ? mergeTransclusionHosts<string>(existingHosts, {
          ...(activeDocumentId
            ? {
                active: {
                  documentId: activeDocumentId,
                  title: workspace?.workspace
                    ?.doc(activeDocumentId as DocId)
                    .summary()?.title,
                },
              }
            : {}),
          ...(isExternalOrigin && originDocId
            ? {
                origin: {
                  documentId: originDocId,
                  title: sourceDocTitle,
                },
              }
            : {}),
        })
      : existingHosts;
  const showToolbar = copying || hostsOpen || accessOpen || moreOpen;
  const isPeerSyncedActive = Boolean(
    syncedId && workspace?.activeSyncedId === syncedId
  );
  const isSyncedActive = localActive || showToolbar || isPeerSyncedActive;
  const isFlashing = Boolean(
    syncedId && workspace?.flashingSyncedIds?.has(syncedId)
  );

  const activateSync = (target: HTMLElement) => {
    setLocalActive(true);
    if (typeof window !== 'undefined') {
      const scrollParent = findScrollParent(target);
      const topEdge = scrollParent
        ? scrollParent.getBoundingClientRect().top
        : 0;
      setFlipBelow(target.getBoundingClientRect().top - topEdge < 36);
    }
    if (syncedId) workspace?.onActiveSyncedIdChange?.(syncedId);
  };

  const deactivateSync = () => {
    setLocalActive(false);
    if (syncedId && workspace?.activeSyncedId === syncedId) {
      workspace.onActiveSyncedIdChange?.(null);
    }
  };

  const { attach: attachChromeSurface, surfaceProps: chromeSurfaceProps } =
    useForeignSurface({
      at: props.element,
      exitOnEscape:
        status === 'ready' && (hostsOpen || accessOpen || moreOpen)
          ? 'block'
          : readOnly
            ? false
            : 'block',
      onExit: () => {
        if (hostsOpen || accessOpen || moreOpen) {
          setHostsOpen(false);
          setAccessOpen(false);
          setMoreOpen(false);
          return true;
        }
        return false;
      },
      onFocusChange: () => {},
      undo: readOnly ? undefined : { focusPolicy: 'preserve', mode: 'host' },
    });

  const handleCopyAndSync = async () => {
    if (copying || typeof bodyKey !== 'string') return;
    setCopying(true);
    try {
      await flushBeforeCopy?.();
      const copied = await copySyncedBlockToClipboard(editor, props.element);
      if (copied) {
        onCopied?.();
      } else {
        onCopyError?.('Could not copy synced block.');
      }
    } catch {
      onCopyError?.('Could not copy synced block.');
    } finally {
      setCopying(false);
    }
  };

  const handleUnsync = () => {
    if (!path || proposing) return;
    setMoreOpen(false);
    unsyncSyncedBlockPortal(editor, path);
  };

  const handleUnsyncAll = () => {
    if (!syncedId || proposing || editor.state.readOnly) return;
    setMoreOpen(false);
    workspace?.onUnsyncAll(syncedId);
    if (path) {
      unsyncSyncedBlockPortal(editor, path);
    }
  };

  const pageCountLabel =
    hosts.length > 1 ? `Synced in ${hosts.length} pages` : 'Synced block';

  return (
    <EditorElement
      {...props}
      attributes={{
        ...props.attributes,
        'data-synced-active': isSyncedActive ? 'true' : undefined,
        'data-synced-block-id': syncedId ?? undefined,
        'data-synced-block-status': status,
        'data-synced-flash': isFlashing ? 'true' : undefined,
        onBlurCapture: (event: React.FocusEvent<HTMLDivElement>) => {
          props.attributes?.onBlurCapture?.(event);
          if (
            !(event.relatedTarget instanceof Node) ||
            !event.currentTarget.contains(event.relatedTarget)
          ) {
            deactivateSync();
          }
        },
        onFocusCapture: (event: React.FocusEvent<HTMLDivElement>) => {
          props.attributes?.onFocusCapture?.(event);
          activateSync(event.currentTarget);
        },
        onPointerDown: (event: React.PointerEvent<HTMLDivElement>) => {
          props.attributes?.onPointerDown?.(event);
          activateSync(event.currentTarget);
        },
        onPointerEnter: (event: React.PointerEvent<HTMLDivElement>) => {
          props.attributes?.onPointerEnter?.(event);
          if (event.pointerType === 'mouse') {
            activateSync(event.currentTarget);
          }
        },
        onPointerLeave: (event: React.PointerEvent<HTMLDivElement>) => {
          props.attributes?.onPointerLeave?.(event);
          if (
            event.pointerType === 'mouse' &&
            !event.currentTarget.contains(document.activeElement)
          ) {
            deactivateSync();
          }
        },
      }}
      className={cn(
        'mt-2 mb-1.5 sm:mb-2 [&_[contenteditable]]:outline-none',
        isStructured ? 'sm:mt-8' : 'sm:mt-10',
        status === 'ready' && [
          'group/synced-block relative rounded-lg transition-[border-color,background-color,box-shadow] duration-200 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none',
          isStructured
            ? [
                isSyncedActive
                  ? 'ring-2 ring-sky-500/35'
                  : isFlashing
                    ? 'ring-2 ring-sky-500/50'
                    : '',
              ]
            : [
                '-mx-2.5 px-2.5 py-1.5 ring-1',
                isSyncedActive
                  ? 'bg-sky-500/[0.03] ring-2 ring-sky-500/45'
                  : isFlashing
                    ? 'bg-sky-500/[0.06] ring-2 ring-sky-500/50'
                    : 'ring-transparent hover:bg-muted/25 hover:ring-input',
              ],
        ]
      )}
      data-slot="synced-block"
    >
      {status === 'cycle' ? (
        <div
          {...chromeSurfaceProps}
          ref={attachChromeSurface}
          className="flex items-center gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm text-amber-800 select-none dark:text-amber-200"
          data-slot="synced-block-cycle"
        >
          <LockIcon aria-hidden="true" className="size-4 shrink-0" />
          <span>
            Cycle detected in synced component ({syncedId ?? bodyKey}).
          </span>
        </div>
      ) : status === 'loading' ? (
        <div
          {...chromeSurfaceProps}
          ref={attachChromeSurface}
          className="flex items-center gap-2 rounded-md border border-border bg-muted/30 px-3 py-2.5 text-sm text-muted-foreground select-none"
          data-slot="synced-block-loading"
        >
          <RefreshCwIcon aria-hidden="true" className="size-3.5 animate-spin" />
          <span>Loading synced component...</span>
        </div>
      ) : status === 'unavailable' ? (
        <div
          {...chromeSurfaceProps}
          ref={attachChromeSurface}
          className="flex items-center gap-2 rounded-md border border-border bg-muted/40 px-3 py-2.5 text-sm text-muted-foreground select-none"
          data-slot="synced-block-unavailable"
        >
          <UnlinkIcon aria-hidden="true" className="size-4 shrink-0" />
          <span>Synced component unavailable.</span>
        </div>
      ) : (
        <>
          <div
            {...chromeSurfaceProps}
            ref={attachChromeSurface}
            aria-label="Synced block actions"
            className={cn(
              'absolute z-20 transition-opacity duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] select-none motion-reduce:transition-none',
              isStructured ? 'right-0' : 'right-2.5',
              flipBelow
                ? 'top-full mt-1 before:absolute before:inset-x-0 before:bottom-full before:h-2'
                : 'bottom-full mb-1 after:absolute after:inset-x-0 after:top-full after:h-2',
              showToolbar || (localActive && (!syncedId || isPeerSyncedActive))
                ? 'pointer-events-auto opacity-100'
                : 'pointer-events-none opacity-0 focus-within:pointer-events-auto focus-within:opacity-100 group-focus-within/synced-block:pointer-events-auto group-focus-within/synced-block:opacity-100 group-hover/synced-block:pointer-events-auto group-hover/synced-block:opacity-100 group-data-[editor-selected=true]/synced-block:pointer-events-auto group-data-[editor-selected=true]/synced-block:opacity-100'
            )}
            data-placement={flipBelow ? 'bottom' : 'top'}
            role="toolbar"
          >
            <div className="inline-flex h-6 flex-nowrap items-center gap-0.5 rounded-md border border-border bg-popover/95 px-1 text-xs whitespace-nowrap text-muted-foreground shadow-sm backdrop-blur-xs sm:h-7">
              <Popover
                onOpenChange={(nextOpen) => {
                  setHostsOpen(nextOpen);
                  if (nextOpen) {
                    setAccessOpen(false);
                    setMoreOpen(false);
                    if (syncedId) workspace?.onActiveSyncedIdChange?.(syncedId);
                  }
                }}
                open={hostsOpen}
              >
                <PopoverTrigger asChild>
                  <Button
                    aria-label={pageCountLabel}
                    className="h-5 gap-1 px-1.5 py-0 text-xs whitespace-nowrap text-foreground data-[state=open]:bg-accent data-[state=open]:text-accent-foreground sm:h-6"
                    size="xs"
                    type="button"
                    variant="ghost"
                  >
                    <RefreshCwIcon
                      aria-hidden="true"
                      className="size-3 shrink-0 text-sky-600 dark:text-sky-400"
                    />
                    {hosts.length > 1 && (
                      <span className="tabular-nums sm:hidden">
                        {hosts.length}
                      </span>
                    )}
                    <span className="hidden tabular-nums sm:inline">
                      {pageCountLabel}
                    </span>
                  </Button>
                </PopoverTrigger>
                <PopoverContent
                  align="end"
                  className="w-56 p-1.5 text-xs"
                  data-slot="synced-hosts-popover"
                  sideOffset={6}
                >
                  <div className="px-1.5 pt-0.5 pb-1.5 font-medium text-muted-foreground tabular-nums">
                    Active hosts ({hosts.length})
                  </div>
                  {hosts.length > 0 ? (
                    <ul className="space-y-1">
                      {hosts.map((host) => (
                        <li
                          className="flex min-w-0 items-center justify-between gap-2 rounded-sm px-1.5 py-1 hover:bg-muted"
                          key={host.documentId}
                        >
                          <button
                            className="min-w-0 truncate text-left font-medium text-foreground"
                            onClick={() => {
                              workspace?.onNavigateHost?.(host.documentId);
                              setHostsOpen(false);
                            }}
                            type="button"
                          >
                            {host.title}
                          </button>
                          {host.isOriginal && (
                            <span className="shrink-0 rounded-full bg-sky-500/12 px-1.5 py-0.5 text-[10px] font-medium tracking-wide text-sky-700 dark:text-sky-300">
                              ORIGINAL
                            </span>
                          )}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="px-1.5 py-1 text-muted-foreground">
                      Only on this page.
                    </p>
                  )}
                </PopoverContent>
              </Popover>

              {entry?.allowedActors && (
                <Popover
                  onOpenChange={(nextOpen) => {
                    setAccessOpen(nextOpen);
                    if (nextOpen) {
                      setHostsOpen(false);
                      setMoreOpen(false);
                    }
                  }}
                  open={accessOpen}
                >
                  <PopoverTrigger asChild>
                    <Button
                      className="h-6 gap-1 px-1.5 py-0 text-xs whitespace-nowrap"
                      size="xs"
                      type="button"
                      variant="ghost"
                    >
                      <UsersIcon className="size-3" />
                      <span className="tabular-nums">
                        Access ({entry.allowedActors.length})
                      </span>
                    </Button>
                  </PopoverTrigger>
                  <PopoverContent
                    align="end"
                    className="w-48 p-2 text-xs"
                    data-slot="synced-access-popover"
                    sideOffset={6}
                  >
                    <div className="mb-1 font-medium text-muted-foreground">
                      Authorized viewers
                    </div>
                    <div className="flex flex-wrap gap-1">
                      {entry.allowedActors.map((actor) => (
                        <span
                          className="rounded-full bg-muted px-2 py-0.5 text-xs text-foreground"
                          key={actor}
                        >
                          {actor}
                        </span>
                      ))}
                    </div>
                  </PopoverContent>
                </Popover>
              )}

              <Button
                aria-busy={copying || undefined}
                aria-label="Copy synced block"
                className="h-5 gap-1 px-1.5 py-0 text-xs whitespace-nowrap sm:h-6"
                disabled={copying}
                onClick={handleCopyAndSync}
                onPointerDown={(event) => event.preventDefault()}
                size="xs"
                type="button"
                variant="ghost"
              >
                <CopyIcon className="size-3" />
                <span className="hidden sm:inline">Copy</span>
              </Button>

              <DropdownMenu
                onOpenChange={(nextOpen) => {
                  setMoreOpen(nextOpen);
                  if (nextOpen) {
                    setHostsOpen(false);
                    setAccessOpen(false);
                    if (syncedId) workspace?.onActiveSyncedIdChange?.(syncedId);
                  }
                }}
                open={moreOpen}
              >
                <DropdownMenuTrigger>
                  <Button
                    aria-label="More synced block actions"
                    className="size-5 p-0 data-[state=open]:bg-accent data-[state=open]:text-accent-foreground sm:size-6"
                    size="xs"
                    type="button"
                    variant="ghost"
                  >
                    <MoreHorizontalIcon className="size-3.5" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent
                  align="end"
                  className="w-40 text-xs"
                  sideOffset={6}
                >
                  <DropdownMenuItem
                    disabled={proposing}
                    onSelect={handleUnsync}
                  >
                    <UnlinkIcon className="size-3.5 text-muted-foreground" />
                    Unsync
                  </DropdownMenuItem>
                  {workspace && syncedId && (
                    <DropdownMenuItem
                      disabled={proposing}
                      onSelect={handleUnsyncAll}
                      variant="destructive"
                    >
                      <UnlinkIcon className="size-3.5" />
                      Unsync all
                    </DropdownMenuItem>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </div>

          {typeof bodyKey === 'string' ? (
            <LiveRootStackContext.Provider value={nextVisitedRoots}>
              {props.slots.contentRoot(
                'body',
                isStructured
                  ? { ariaLabel: 'Synced component content' }
                  : {
                      ariaLabel: 'Synced component content',
                      placeholder: 'Type shared content...',
                    }
              )}
            </LiveRootStackContext.Provider>
          ) : null}
        </>
      )}
      {props.children}
    </EditorElement>
  );
}

export function SyncedBlockToolbarButton() {
  const editor = useEditor();

  const insertPortal = () => {
    const id = `portal-${Date.now().toString(36)}`;
    attachSyncedBlockPortal(editor, {
      content: [
        {
          children: [
            {
              text: 'Shared synced block. Edit here to mirror across every linked portal.',
            },
          ],
          type: 'paragraph',
        },
      ],
      syncedId: id,
    });
  };

  const insertVotingTable = () => {
    const id = `vote-${Date.now().toString(36)}`;
    const data = createVotingTableData({
      options: [
        { id: 'opt-1', label: 'Ship on Tuesday', owner: 'alice' },
        { id: 'opt-2', label: 'Ship on Thursday', owner: 'bob' },
      ],
      quorum: 2,
      title: 'Team Vote',
    });
    attachSyncedBlockPortal(editor, {
      content: buildComponentStateRoot(
        'voting_table',
        data
      ) as unknown as Value,
      syncedId: id,
    });
  };

  const insertStatusTracker = () => {
    const id = `tracker-${Date.now().toString(36)}`;
    const data = createStatusTrackerData({
      items: [
        {
          dueDate: '2026-12-10',
          id: 't-1',
          owner: 'alice',
          status: 'in_progress',
          title: 'Finalize API docs',
        },
      ],
      title: 'Release Tracker',
    });
    attachSyncedBlockPortal(editor, {
      content: buildComponentStateRoot(
        'status_tracker',
        data
      ) as unknown as Value,
      syncedId: id,
    });
  };

  return (
    <div className="inline-flex" data-slot="synced-block-toolbar">
      <DropdownMenu>
        <DropdownMenuTrigger>
          <Button
            className="h-7 gap-1 px-2 text-xs data-[state=open]:bg-accent data-[state=open]:text-accent-foreground"
            size="xs"
            type="button"
            variant="ghost"
          >
            <PlusIcon className="size-3.5 text-muted-foreground" />
            Insert
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          className="w-44 text-xs"
          sideOffset={6}
        >
          <DropdownMenuItem onSelect={insertPortal}>
            <RefreshCwIcon className="size-3.5 text-muted-foreground" />
            Synced text
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={insertVotingTable}>
            <CheckCheckIcon className="size-3.5 text-muted-foreground" />
            Voting table
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={insertStatusTracker}>
            <ListTodoIcon className="size-3.5 text-muted-foreground" />
            Status tracker
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

export const SyncedComponentStatePlugin = BaseSyncedComponentStatePlugin;
export const SyncedBlockPlugin = BaseSyncedBlockPlugin;

export const SyncedBlockKit = [
  SyncedComponentStatePlugin,
  nodeView({
    component: SyncedComponentStateElement,
    hydrate: 'eager',
    type: SyncedComponentStatePlugin.key,
  }),
  provide(componentFacet, {
    component: SyncedComponentStateElement,
    pluginKey: BaseSyncedComponentStatePlugin.key,
    type: SYNCED_COMPONENT_STATE_TYPE,
  }),
  SyncedBlockPlugin,
  nodeView({
    component: SyncedBlockElement,
    hydrate: 'eager',
    type: SyncedBlockPlugin.key,
  }),
  provide(componentFacet, {
    component: SyncedBlockElement,
    pluginKey: BaseSyncedBlockPlugin.key,
    type: SYNCED_BLOCK_TYPE,
  }),
] as const;

export type WorkspaceSyncedTransclusionState = Readonly<{
  backlinkCount: number;
  convertMention: (candidate: UnlinkedMentionCandidate) => boolean;
  dismissMention: (candidateId: string) => void;
  entries: ReadonlyMap<string, SyncedBlockWorkspaceEntry>;
  mentions: readonly UnlinkedMentionCandidate[];
  publishRoot: (syncedId: string, content: Value, sourceDocId?: string) => void;
  refresh: () => void;
  unsyncAll: (syncedId: string) => void;
}>;

/**
 * React controller binding a `platejs/workspace` instance to live two-way
 * synced transclusion (backed by `createWorkspaceTransclusion` +
 * `useWorkspaceTransclusion`) and reactive unlinked-mention discovery.
 */
export function useWorkspaceSyncedTransclusion(
  workspace: Workspace,
  options?: Readonly<{ destroyOnUnmount?: boolean }>
): WorkspaceSyncedTransclusionState {
  const [controller] = React.useState(() =>
    createWorkspaceTransclusion(workspace)
  );
  const transclusionSnapshot = useWorkspaceTransclusion(controller);
  const [dismissedIds, setDismissedIds] = React.useState<ReadonlySet<string>>(
    () => new Set()
  );
  const [scanVersion, setScanVersion] = React.useState(0);
  const destroyTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(
    null
  );
  const destroyOnUnmount = options?.destroyOnUnmount ?? false;

  React.useEffect(() => {
    if (destroyTimerRef.current !== null) {
      clearTimeout(destroyTimerRef.current);
      destroyTimerRef.current = null;
    }
    const unsubCommit = workspace.subscribe(() => {
      setScanVersion((v) => v + 1);
    });
    const unsubDelta = workspace.subscribeDeltas(() => {
      setScanVersion((v) => v + 1);
    });
    for (const summary of workspace.list()) {
      controller.syncDoc(summary.id);
    }
    return () => {
      unsubCommit();
      unsubDelta();
      if (destroyOnUnmount) {
        destroyTimerRef.current = setTimeout(() => {
          controller.destroy();
          workspace.destroy();
        }, 0);
      }
    };
  }, [controller, destroyOnUnmount, workspace]);

  const entries = React.useMemo(() => {
    const out = new Map<string, SyncedBlockWorkspaceEntry>();
    for (const [id, entry] of transclusionSnapshot.entries) {
      out.set(id, {
        content: entry.content,
        detached: entry.status === 'unavailable',
        hosts: entry.hosts,
        revision: entry.revision,
        syncedId: id,
      });
    }
    return out;
  }, [transclusionSnapshot]);

  const { backlinkCount, mentions } = React.useMemo(() => {
    void scanVersion;
    void transclusionSnapshot.revision;
    const allMentions = scanWorkspaceUnlinkedMentions(workspace);
    const filtered = allMentions.filter((m) => !dismissedIds.has(m.id));
    let count = 0;
    for (const summary of workspace.list()) {
      count += workspace.graph.backlinks(summary.id, { kind: 'link' }).length;
    }
    return { backlinkCount: count, mentions: filtered };
  }, [dismissedIds, scanVersion, transclusionSnapshot.revision, workspace]);

  const refresh = React.useCallback(() => {
    for (const summary of workspace.list()) {
      controller.syncDoc(summary.id);
    }
    setScanVersion((v) => v + 1);
  }, [controller, workspace]);

  const publishRoot = React.useCallback(
    (syncedId: string, content: Value, sourceDocId?: string) => {
      if (sourceDocId) {
        controller.syncRoot(sourceDocId as DocId, syncedId, content);
      } else {
        for (const summary of workspace.list()) {
          controller.syncDoc(summary.id);
        }
      }
      setScanVersion((v) => v + 1);
    },
    [controller, workspace]
  );

  const unsyncAll = React.useCallback(
    (syncedId: string) => {
      controller.detachAll(syncedId);
      setScanVersion((v) => v + 1);
    },
    [controller]
  );

  const convertMention = React.useCallback(
    (candidate: UnlinkedMentionCandidate): boolean => {
      const editor = workspace.doc(candidate.sourceDocId as DocId).editor();
      if (!editor) return false;
      const ok = convertUnlinkedMentionToLink(editor, candidate);
      if (ok) {
        controller.syncDoc(candidate.sourceDocId as DocId);
        setScanVersion((v) => v + 1);
      }
      return ok;
    },
    [controller, workspace]
  );

  const dismissMention = React.useCallback((candidateId: string) => {
    setDismissedIds((prev) => new Set(prev).add(candidateId));
  }, []);

  return {
    backlinkCount,
    convertMention,
    dismissMention,
    entries,
    mentions,
    publishRoot,
    refresh,
    unsyncAll,
  };
}

export type UnlinkedMentionsDrawerProps = Readonly<{
  backlinkCount?: number;
  mentions: readonly UnlinkedMentionCandidate[];
  onConvert: (candidate: UnlinkedMentionCandidate) => void;
  onDismiss?: (candidateId: string) => void;
  onNavigateDoc?: (docId: string) => void;
}>;

const MATCH_KIND_BADGE: Record<
  UnlinkedMentionCandidate['matchKind'],
  { className: string; label: string }
> = {
  alias: {
    className: 'bg-sky-500/12 text-sky-700 dark:text-sky-300',
    label: 'Alias',
  },
  exact: {
    className: 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300',
    label: 'Exact',
  },
  semantic: {
    className: 'bg-violet-500/12 text-violet-700 dark:text-violet-300',
    label: 'Semantic',
  },
};

export function UnlinkedMentionsDrawer({
  backlinkCount = 0,
  mentions,
  onConvert,
  onDismiss,
  onNavigateDoc,
}: UnlinkedMentionsDrawerProps) {
  const [open, setOpen] = React.useState(false);

  React.useEffect(() => {
    if (!open) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open]);

  return (
    <>
      <Button
        aria-expanded={open}
        className="h-7 gap-1.5 px-2.5 text-xs"
        data-slot="unlinked-mentions-trigger"
        onClick={() => setOpen((prev) => !prev)}
        size="xs"
        type="button"
        variant="outline"
      >
        <PlateAiIcon className="size-3.5 text-foreground" />
        <span>Unlinked mentions</span>
        <span
          className={cn(
            'rounded-full px-1.5 py-0.5 font-mono text-xs leading-none font-semibold',
            mentions.length > 0
              ? 'bg-primary/15 text-foreground'
              : 'bg-muted text-muted-foreground'
          )}
          data-slot="unlinked-mentions-count"
        >
          {mentions.length}
        </span>
      </Button>

      {open && (
        <div className="fixed inset-0 z-50 flex justify-end">
          <button
            aria-label="Close unlinked mentions drawer"
            className="fixed inset-0 bg-black/40 backdrop-blur-[1px]"
            onClick={() => setOpen(false)}
            type="button"
          />
          <dialog
            aria-label="Unlinked mentions"
            className="relative z-10 m-0 flex h-full w-full max-w-sm flex-col border-0 border-l border-border bg-background p-0 text-foreground shadow-xl"
            data-slot="unlinked-mentions-drawer"
            open
          >
            <div className="flex items-center justify-between border-b border-border px-4 py-3">
              <div className="flex flex-col gap-0.5">
                <div className="flex items-center gap-2">
                  <PlateAiIcon className="size-4 text-foreground" />
                  <h2 className="text-sm font-semibold text-foreground">
                    Unlinked mentions
                  </h2>
                </div>
                <p className="text-xs text-muted-foreground">
                  {mentions.length} suggested · {backlinkCount} workspace{' '}
                  {backlinkCount === 1 ? 'backlink' : 'backlinks'}
                </p>
              </div>
              <Button
                aria-label="Close drawer"
                className="size-7 p-0"
                onClick={() => setOpen(false)}
                size="xs"
                type="button"
                variant="ghost"
              >
                <XIcon className="size-4" />
              </Button>
            </div>

            <div className="flex-1 space-y-2.5 overflow-y-auto p-3.5">
              {mentions.length === 0 ? (
                <div
                  className="rounded-lg border border-dashed border-border bg-muted/20 px-4 py-8 text-center text-xs text-muted-foreground"
                  data-slot="unlinked-mentions-empty"
                >
                  All plain-text and semantic mentions are linked across the
                  workspace.
                </div>
              ) : (
                mentions.map((candidate) => {
                  const badge = MATCH_KIND_BADGE[candidate.matchKind];
                  const pct = Math.round(candidate.confidence * 100);
                  return (
                    <article
                      className="rounded-lg border border-border bg-card p-3 text-xs shadow-2xs"
                      data-slot="unlinked-mention-card"
                      key={candidate.id}
                    >
                      <div className="mb-1.5 flex items-center justify-between gap-2">
                        <button
                          className="truncate text-left font-semibold text-foreground hover:underline"
                          onClick={() => {
                            onNavigateDoc?.(candidate.sourceDocId);
                          }}
                          type="button"
                        >
                          {candidate.sourceTitle}
                        </button>
                        <span
                          className={cn(
                            'shrink-0 rounded-full px-2 py-0.5 text-xs font-medium',
                            badge.className
                          )}
                        >
                          {badge.label}
                          {candidate.matchKind === 'semantic'
                            ? ` · ${pct}%`
                            : ''}
                        </span>
                      </div>

                      <p className="mb-2 leading-relaxed text-muted-foreground">
                        {candidate.snippet}
                      </p>

                      <div className="mb-2.5 flex items-start gap-1.5 text-xs text-muted-foreground">
                        <Link2Icon className="mt-0.5 size-3 shrink-0 text-foreground" />
                        <span className="min-w-0 break-words">
                          Link{' '}
                          <strong className="font-medium text-foreground">
                            {candidate.matchedText}
                          </strong>{' '}
                          to{' '}
                          <strong className="font-medium text-foreground">
                            {candidate.targetTitle}
                          </strong>
                        </span>
                      </div>

                      <div className="flex items-center justify-end gap-1.5">
                        {onDismiss && (
                          <Button
                            className="h-6 px-2 text-xs"
                            onClick={() => onDismiss(candidate.id)}
                            size="xs"
                            type="button"
                            variant="ghost"
                          >
                            Dismiss
                          </Button>
                        )}
                        <Button
                          className="h-6 gap-1 px-2.5 text-xs"
                          data-slot="convert-mention-button"
                          onClick={() => onConvert(candidate)}
                          size="xs"
                          type="button"
                          variant="default"
                        >
                          <Link2Icon className="size-3" />
                          Convert to link
                        </Button>
                      </div>
                    </article>
                  );
                })
              )}
            </div>
          </dialog>
        </div>
      )}
    </>
  );
}

export function WorkspaceDocLinkElement(
  props: EditorElementProps<typeof LinkPlugin>
) {
  const synced = useSyncedBlockWorkspace();
  const url = typeof props.element.url === 'string' ? props.element.url : '';
  const parsed = parseDocUrl(url);

  return (
    <EditorElement
      {...props}
      as="a"
      attributes={{
        ...props.attributes,
        href: parsed ? `#${parsed.id}` : url,
        onClick: (event: React.MouseEvent<HTMLAnchorElement>) => {
          if (!parsed) return;
          event.preventDefault();
          synced?.onNavigateHost?.(parsed.id);
        },
      }}
      className="cursor-pointer rounded-xs bg-primary/15 px-1 py-0.5 font-medium text-foreground underline decoration-foreground/40 underline-offset-2 transition-colors hover:bg-primary/25 hover:decoration-foreground"
    >
      {props.children}
    </EditorElement>
  );
}

export { toTransclusionRootKey as toSyncedRootKey };
