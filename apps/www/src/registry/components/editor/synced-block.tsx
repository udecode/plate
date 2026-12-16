'use client';

import {
  CheckCheckIcon,
  CheckIcon,
  CircleIcon,
  CopyIcon,
  ExternalLinkIcon,
  Link2Icon,
  ListTodoIcon,
  LockIcon,
  LockOpenIcon,
  PlusIcon,
  RefreshCwIcon,
  SquareSplitHorizontalIcon,
  UnlinkIcon,
  UsersIcon,
  XIcon,
} from 'lucide-react';
import type { Editor, Element, Value } from 'platejs';
import { isComposingKeyEvent } from 'platejs/dom';
import {
  EditorElement,
  type EditorElementProps,
  type LinkPlugin,
  toReactPlugin,
  useEditor,
  useEditorReadOnly,
  useEditorSelector,
  useForeignSurface,
  usePath,
  usePluginStore,
} from 'platejs/react';
import { type DocId, parseDocUrl, type Workspace } from 'platejs/workspace';
import { useWorkspaceTransclusion } from 'platejs/workspace/react';
import {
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
  type UnlinkedMentionCandidate,
  type VoteMutation,
  type VotingTableData,
} from 'platejs/workspace/synced-block';
import {
  createWorkspaceTransclusion,
  mergeTransclusionHosts,
  parseTransclusionRootKey,
  readTransclusionPortal,
  toTransclusionRootKey,
  type TransclusionScope,
} from 'platejs/workspace/transclusion';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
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
  canManageQuorum?: boolean;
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
  const value = React.useMemo<SyncedBlockWorkspaceContextValue>(
    () => ({
      activeActor,
      activeDocumentId,
      canManageQuorum,
      entries,
      onNavigateHost,
      onPublishRoot,
      onStatusTrackerMutate,
      onUnsyncAll,
      onVoteMutate,
      workspace,
    }),
    [
      activeActor,
      activeDocumentId,
      canManageQuorum,
      entries,
      onNavigateHost,
      onPublishRoot,
      onStatusTrackerMutate,
      onUnsyncAll,
      onVoteMutate,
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
  element: Element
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
    badge: 'border-red-500/40 bg-red-500/10 text-red-700 dark:text-red-300',
    label: 'Blocked',
  },
  completed: {
    badge:
      'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
    label: 'Completed',
  },
  in_progress: {
    badge: 'border-blue-500/40 bg-blue-500/10 text-blue-700 dark:text-blue-300',
    label: 'In progress',
  },
  not_started: {
    badge: 'border-border bg-muted text-muted-foreground',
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
  element: Element;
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
      className="rounded-md border border-border bg-card p-3 text-sm"
      data-slot="synced-voting-table"
    >
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <CheckCheckIcon className="size-4 text-foreground" />
          <span className="font-semibold text-foreground">{data.title}</span>
          <span className="rounded-full border border-border bg-muted px-2 py-1 text-xs text-muted-foreground">
            {data.voteMode === 'single'
              ? '1 vote / person'
              : `Up to ${data.maxVotesPerActor} votes`}
          </span>
        </div>
        <div className="flex items-center gap-2 text-xs">
          <span
            className={cn(
              'rounded-full border px-2 py-1 font-medium',
              summary.quorumReached
                ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                : 'border-border bg-muted text-muted-foreground'
            )}
            data-slot="voting-quorum-badge"
          >
            {summary.uniqueVoters.length} / {summary.quorum} voted
            {summary.quorumReached ? ' · Quorum met' : ''}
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

      <div className="mb-3 h-1.5 w-full overflow-hidden rounded-full bg-muted">
        <div
          className={cn(
            'h-full w-full origin-left transition-transform duration-200 ease-out motion-reduce:transition-none',
            summary.quorumReached ? 'bg-emerald-500' : 'bg-primary'
          )}
          style={{ transform: `scaleX(${quorumPct / 100})` }}
        />
      </div>

      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-left text-xs">
          <thead>
            <tr className="border-b border-border text-muted-foreground">
              <th className="py-1.5 pr-2 font-medium">Option</th>
              <th className="py-1.5 pr-2 font-medium">Owner</th>
              <th className="py-1.5 pr-2 font-medium">Voters</th>
              <th className="py-1.5 text-right font-medium">Vote</th>
            </tr>
          </thead>
          <tbody>
            {data.options.map((option) => {
              const optionSummary = summary.options.find(
                (o) => o.id === option.id
              );
              const voters = optionSummary?.voters ?? [];
              const hasVoted = option.votes[activeActor] === 1;
              const isLeading = summary.leadingOptionIds.includes(option.id);

              return (
                <tr
                  className="border-b border-border/60 last:border-b-0"
                  key={option.id}
                >
                  <td className="py-2 pr-2 font-medium text-foreground">
                    <span>{option.label}</span>
                    {isLeading && (
                      <span className="ml-1.5 rounded bg-primary/15 px-1.5 py-1 text-xs font-medium text-foreground">
                        Leading
                      </span>
                    )}
                  </td>
                  <td className="py-2 pr-2 text-muted-foreground">
                    {option.owner ?? 'Team'}
                  </td>
                  <td className="py-2 pr-2 text-muted-foreground">
                    {voters.length > 0 ? (
                      <span
                        className="inline-flex flex-wrap gap-1"
                        title={`Voted: ${voters.join(', ')}`}
                      >
                        {voters.map((voter) => (
                          <span
                            className="rounded-full bg-muted px-1.5 py-1 text-xs text-foreground"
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
                  <td className="py-2 text-right">
                    <Button
                      aria-label={`Vote for ${option.label}`}
                      aria-pressed={hasVoted}
                      className={cn(
                        'h-6 gap-1 px-2 text-xs',
                        hasVoted &&
                          'border-primary/50 bg-primary/15 text-foreground'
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
                      variant="outline"
                    >
                      <CheckIcon className="size-3" />
                      <span>{optionSummary?.count ?? 0}</span>
                    </Button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {!data.closed && (
        <div className="mt-2.5 flex items-center gap-1.5">
          <input
            aria-label="New voting option"
            className="h-7 flex-1 rounded-md border border-input bg-background px-2 text-xs text-foreground placeholder:text-muted-foreground focus:ring-1 focus:ring-ring focus:outline-none"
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
  element: Element;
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
      className="rounded-md border border-border bg-card p-3 text-sm"
      data-slot="synced-status-tracker"
    >
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <ListTodoIcon className="size-4 text-foreground" />
          <span className="font-semibold text-foreground">{data.title}</span>
        </div>
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <span data-slot="tracker-progress-badge">
            {summary.completedCount}/{summary.totalItems} done (
            {summary.completionPercent}%)
          </span>
          {summary.blockedCount > 0 && (
            <span className="rounded-full border border-red-500/40 bg-red-500/10 px-2 py-1 text-xs text-red-700 dark:text-red-300">
              {summary.blockedCount} blocked
            </span>
          )}
        </div>
      </div>

      <div className="mb-3 h-1.5 w-full overflow-hidden rounded-full bg-muted">
        <div
          className="h-full w-full origin-left bg-emerald-500 transition-transform duration-200 ease-out motion-reduce:transition-none"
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
                  <td className="py-2 pr-2 font-medium text-foreground">
                    {item.title}
                  </td>
                  <td className="py-2 pr-2 text-muted-foreground">
                    {item.owner || 'Unassigned'}
                  </td>
                  <td className="py-2 pr-2">
                    <button
                      className={cn(
                        'inline-flex items-center gap-1 rounded-full border px-2 py-1 text-xs font-medium transition-opacity hover:opacity-80',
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
                      ) : (
                        <CircleIcon className="size-3" />
                      )}
                      {style.label}
                    </button>
                  </td>
                  <td className="py-2 text-right text-muted-foreground">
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
          className="h-7 flex-1 rounded-md border border-input bg-background px-2 text-xs text-foreground placeholder:text-muted-foreground focus:ring-1 focus:ring-ring focus:outline-none"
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
    if (editor.read.view.isReadOnly() || isEditorProposing(editor)) return;
    editor.update((tx) => {
      tx.nodes.set({ componentData: nextData }, { at: props.element });
    });
    if (syncedId && currentRootKey && workspace) {
      const updatedRoot = editor.read.value().roots?.[currentRootKey];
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

const TRANSCLUSION_SCOPE_LABELS: Record<TransclusionScope, string> = {
  block: 'Block',
  document: 'Document',
  section: 'Section',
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
  const docUrl = portal?.docUrl;
  const originDocId = portal?.originDocId;
  const effectiveRole = portal?.role;
  const transclusionScope = portal?.scope;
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
      const rootNodes = currentEditor.read.root(bodyKey);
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
  const otherHostCount = Math.max(0, hosts.length - 1);
  const showToolbar = copying || hostsOpen || accessOpen;
  const { attach: attachChromeSurface, surfaceProps: chromeSurfaceProps } =
    useForeignSurface({
      at: props.element,
      exitOnEscape:
        status === 'ready' && (hostsOpen || accessOpen)
          ? 'block'
          : readOnly
            ? false
            : 'block',
      onExit: () => {
        if (hostsOpen || accessOpen) {
          setHostsOpen(false);
          setAccessOpen(false);
          return true;
        }
        return false;
      },
      onFocusChange: (focused) => {
        if (!focused) {
          setHostsOpen(false);
          setAccessOpen(false);
        }
      },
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
    unsyncSyncedBlockPortal(editor, path);
  };

  const handleUnsyncAll = () => {
    if (!syncedId || proposing || editor.read.view.isReadOnly()) return;
    workspace?.onUnsyncAll(syncedId);
    if (path) {
      unsyncSyncedBlockPortal(editor, path);
    }
  };

  return (
    <EditorElement
      {...props}
      attributes={{
        ...props.attributes,
        'data-synced-block-id': syncedId ?? undefined,
        'data-synced-block-status': status,
      }}
      className={cn(
        'mt-4 mb-3',
        status === 'ready' && [
          'group/synced-block relative rounded-md border-2 transition-colors',
          isStructured ? 'p-1.5' : 'px-2.5 py-1.5',
          hostsOpen || accessOpen
            ? 'border-destructive/65 bg-destructive/[0.02]'
            : 'border-amber-800/45 focus-within:border-destructive/65 hover:border-destructive/65 data-[editor-selected=true]:border-destructive/65 data-[editor-selected=true]:bg-destructive/[0.02] dark:border-amber-400/40',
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
              'z-20 transition-opacity duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] select-none motion-reduce:transition-none sm:absolute sm:top-1.5 sm:right-1.5 sm:max-w-[calc(100%-0.75rem)]',
              showToolbar
                ? 'pointer-events-auto opacity-100 max-sm:mb-1.5 max-sm:block'
                : 'pointer-events-none opacity-0 focus-within:pointer-events-auto focus-within:opacity-100 group-hover/synced-block:pointer-events-auto group-hover/synced-block:opacity-100 max-sm:mb-1.5 max-sm:hidden max-sm:group-focus-within/synced-block:pointer-events-auto max-sm:group-focus-within/synced-block:block max-sm:group-focus-within/synced-block:opacity-100 max-sm:group-data-[editor-selected=true]/synced-block:pointer-events-auto max-sm:group-data-[editor-selected=true]/synced-block:block max-sm:group-data-[editor-selected=true]/synced-block:opacity-100 [@media(hover:none),(pointer:coarse)]:group-focus-within/synced-block:pointer-events-auto [@media(hover:none),(pointer:coarse)]:group-focus-within/synced-block:opacity-100 [@media(hover:none),(pointer:coarse)]:group-data-[editor-selected=true]/synced-block:pointer-events-auto [@media(hover:none),(pointer:coarse)]:group-data-[editor-selected=true]/synced-block:opacity-100'
            )}
            role="toolbar"
          >
            <div className="inline-flex max-w-full flex-wrap items-center justify-between gap-1 rounded-sm border border-border/80 bg-popover/95 px-1.5 py-0.5 text-xs text-muted-foreground shadow-xs backdrop-blur-xs max-sm:flex">
              <div className="flex min-w-0 flex-wrap items-center gap-1">
                <RefreshCwIcon
                  aria-hidden="true"
                  className="mr-0.5 size-3 shrink-0 text-destructive"
                />
                {transclusionScope && (
                  <span
                    className="inline-flex shrink-0 items-center rounded-full border border-border bg-muted/70 px-1.5 py-0.5 text-xs font-medium text-foreground"
                    data-slot="synced-scope-badge"
                  >
                    {TRANSCLUSION_SCOPE_LABELS[transclusionScope]}
                  </span>
                )}
                {effectiveRole === 'source' ? (
                  <span
                    className="inline-flex shrink-0 items-center rounded-full bg-destructive/10 px-1.5 py-0.5 text-xs font-medium text-destructive"
                    data-slot="synced-role-badge"
                  >
                    Source
                  </span>
                ) : originDocId ? (
                  <button
                    className="extend-touch-target inline-flex max-w-full min-w-0 items-center gap-1 rounded-full border border-border bg-muted/60 px-2 py-0.5 text-xs font-medium text-foreground transition-colors hover:bg-muted sm:max-w-44"
                    data-slot="synced-transclusion-origin"
                    onClick={() => workspace?.onNavigateHost?.(originDocId)}
                    onPointerDown={(event) => event.preventDefault()}
                    title={`Open source document (${docUrl})`}
                    type="button"
                  >
                    <span className="truncate">From {sourceDocTitle}</span>
                    <ExternalLinkIcon
                      aria-hidden="true"
                      className="size-2.5 shrink-0"
                    />
                  </button>
                ) : null}
                {hosts.length > 0 && (
                  <div className="relative">
                    <Button
                      className="extend-touch-target h-6 gap-1 px-1.5 py-0 text-xs whitespace-nowrap"
                      onClick={() => {
                        setHostsOpen((prev) => !prev);
                        setAccessOpen(false);
                      }}
                      onPointerDown={(event) => event.preventDefault()}
                      size="xs"
                      type="button"
                      variant="ghost"
                    >
                      <Link2Icon className="size-3" />
                      <span className="tabular-nums">
                        {otherHostCount > 0
                          ? `Editing in ${otherHostCount} other ${otherHostCount === 1 ? 'page' : 'pages'}`
                          : 'Synced block'}
                      </span>
                    </Button>
                    {hostsOpen && (
                      <div
                        className="absolute top-full left-0 z-30 mt-1 w-56 max-w-[calc(100vw-2rem)] rounded-md border border-border bg-popover p-1.5 text-xs text-popover-foreground shadow-md sm:right-0 sm:left-auto"
                        data-slot="synced-hosts-popover"
                      >
                        <div className="px-1.5 pt-0.5 pb-1.5 font-medium text-muted-foreground tabular-nums">
                          Active hosts ({hosts.length})
                        </div>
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
                                <span className="shrink-0 rounded-sm bg-destructive/10 px-1 py-0.5 text-xs font-medium tracking-wide text-destructive">
                                  ORIGINAL
                                </span>
                              )}
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </div>
                )}

                {entry?.allowedActors && (
                  <div className="relative">
                    <Button
                      className="extend-touch-target h-6 gap-1 px-1.5 py-0 text-xs whitespace-nowrap"
                      onClick={() => {
                        setAccessOpen((prev) => !prev);
                        setHostsOpen(false);
                      }}
                      onPointerDown={(event) => event.preventDefault()}
                      size="xs"
                      type="button"
                      variant="ghost"
                    >
                      <UsersIcon className="size-3" />
                      <span className="tabular-nums">
                        Access ({entry.allowedActors.length})
                      </span>
                    </Button>
                    {accessOpen && (
                      <div
                        className="absolute top-full left-0 z-30 mt-1 w-48 max-w-[calc(100vw-2rem)] rounded-md border border-border bg-popover p-2 text-xs text-popover-foreground shadow-md sm:right-0 sm:left-auto"
                        data-slot="synced-access-popover"
                      >
                        <div className="mb-1 font-medium text-muted-foreground">
                          Authorized viewers
                        </div>
                        <div className="flex flex-wrap gap-1">
                          {entry.allowedActors.map((actor) => (
                            <span
                              className="rounded-full border border-border bg-muted px-2 py-1 text-xs text-foreground"
                              key={actor}
                            >
                              {actor}
                            </span>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>

              <div className="flex shrink-0 items-center gap-0.5">
                <Button
                  aria-busy={copying || undefined}
                  className="extend-touch-target h-6 gap-1 px-1.5 py-0 text-xs whitespace-nowrap"
                  disabled={copying}
                  onClick={handleCopyAndSync}
                  onPointerDown={(event) => event.preventDefault()}
                  size="xs"
                  type="button"
                  variant="ghost"
                >
                  <CopyIcon className="size-3" />
                  Copy
                </Button>

                <Button
                  className="extend-touch-target h-6 gap-1 px-1.5 py-0 text-xs whitespace-nowrap"
                  disabled={proposing}
                  onClick={handleUnsync}
                  onPointerDown={(event) => event.preventDefault()}
                  size="xs"
                  title={
                    proposing
                      ? 'Unsync is unavailable in suggesting mode'
                      : 'Convert this portal into local editable blocks'
                  }
                  type="button"
                  variant="ghost"
                >
                  <UnlinkIcon className="size-3" />
                  Unsync
                </Button>

                {workspace && syncedId && (
                  <Button
                    className="extend-touch-target h-6 px-1.5 py-0 text-xs whitespace-nowrap text-destructive hover:text-destructive"
                    disabled={proposing}
                    onClick={handleUnsyncAll}
                    onPointerDown={(event) => event.preventDefault()}
                    size="xs"
                    type="button"
                    variant="ghost"
                  >
                    Unsync all
                  </Button>
                )}
              </div>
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
  const [open, setOpen] = React.useState(false);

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
    setOpen(false);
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
    setOpen(false);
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
    setOpen(false);
  };

  return (
    <div className="relative inline-flex" data-slot="synced-block-toolbar">
      <Button
        aria-expanded={open}
        className="h-8 gap-1.5 px-2.5 text-xs"
        onClick={() => setOpen((prev) => !prev)}
        onPointerDown={(event) => event.preventDefault()}
        size="sm"
        type="button"
        variant="ghost"
      >
        <SquareSplitHorizontalIcon className="size-3.5" />
        Synced block
      </Button>
      {open && (
        <div className="absolute top-9 left-0 z-30 flex w-48 flex-col gap-0.5 rounded-md border border-border bg-popover p-1 text-xs shadow-md">
          <Button
            className="h-7 justify-start gap-2 px-2 text-xs"
            onClick={insertPortal}
            size="xs"
            type="button"
            variant="ghost"
          >
            <RefreshCwIcon className="size-3.5 text-destructive" />
            Synced portal
          </Button>
          <Button
            className="h-7 justify-start gap-2 px-2 text-xs"
            onClick={insertVotingTable}
            size="xs"
            type="button"
            variant="ghost"
          >
            <CheckCheckIcon className="size-3.5 text-foreground" />
            Voting table
          </Button>
          <Button
            className="h-7 justify-start gap-2 px-2 text-xs"
            onClick={insertStatusTracker}
            size="xs"
            type="button"
            variant="ghost"
          >
            <ListTodoIcon className="size-3.5 text-emerald-600" />
            Status tracker
          </Button>
        </div>
      )}
    </div>
  );
}

export const SyncedComponentStatePlugin = toReactPlugin(
  BaseSyncedComponentStatePlugin
);
export const SyncedBlockPlugin = toReactPlugin(BaseSyncedBlockPlugin);

export const SyncedBlockKit = [
  SyncedComponentStatePlugin.configure({
    component: SyncedComponentStateElement,
  }),
  SyncedBlockPlugin.configure({
    component: SyncedBlockElement,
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
    className:
      'border-blue-500/30 bg-blue-500/10 text-blue-700 dark:text-blue-300',
    label: 'Alias',
  },
  exact: {
    className:
      'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
    label: 'Exact',
  },
  semantic: {
    className:
      'border-violet-500/30 bg-violet-500/10 text-violet-700 dark:text-violet-300',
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
                            'shrink-0 rounded-full border px-1.5 py-0.5 text-xs font-medium',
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
