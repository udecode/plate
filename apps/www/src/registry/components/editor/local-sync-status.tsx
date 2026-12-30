'use client';

import { cn } from 'cn';
import {
  ArrowUpToLineIcon,
  GitCompareArrowsIcon,
  Loader2Icon,
  LockIcon,
  MoreHorizontalIcon,
  RefreshCwIcon,
  TriangleAlertIcon,
  UnplugIcon,
} from 'lucide-react';
import { type Editor, hasPlugin } from 'platejs';
import { useOptionalEditor } from 'platejs/react';
import { SyncPlugin, syncRestart, syncWhenSynced } from 'platejs/sync';
import { useSyncStatus } from 'platejs/sync/react';
import * as React from 'react';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';

export type LocalSyncStatusEditor = Editor;

export type LocalSyncNotice = Readonly<{
  failed?: boolean;
  text: string;
}>;

export type LocalSyncConflict = Readonly<{
  id: string;
  path: readonly number[];
  reason: string;
}>;

export type LocalSyncResolvedConflict = Readonly<{
  choice: 'branch' | 'parent';
  conflict: LocalSyncConflict;
  discardedText: string | null;
}>;

export type LocalSyncStatusBarProps = Readonly<{
  activeEpochId?: string | null;
  className?: string;
  editor?: LocalSyncStatusEditor | null;
  epochSeq?: number;
  externalNotice?: LocalSyncNotice | null;
  incomingLabel?: string;
  incomingName?: string;
  localLabel?: string;
  localName?: string;
  offline?: boolean;
  onAction?: (action: LocalSyncAction) => void;
  peerReviewLabel?: string;
  savedLabel?: string;
  showActions?: boolean;
  showConflicts?: boolean;
}>;

export type LocalSyncConflictsProps = Readonly<
  Pick<
    LocalSyncStatusBarProps,
    | 'className'
    | 'editor'
    | 'incomingLabel'
    | 'incomingName'
    | 'localLabel'
    | 'localName'
    | 'onAction'
  > & {
    embedded?: boolean;
    onResolved?: (resolved: readonly LocalSyncResolvedConflict[]) => void;
  }
>;

type LocalSyncAction = 'flush' | 'reconnect' | 'resolve';

const NO_CONFLICTS: readonly LocalSyncConflict[] = Object.freeze([]);

const AMBER_BADGE =
  'border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-300';

/** Wave 2B sync merges edits continuously in the kernel log with zero cold-merge conflicts. */
export const getLocalSyncConflicts = (
  _editor?: Editor | null
): readonly LocalSyncConflict[] => NO_CONFLICTS;

/**
 * Live status bar for a `SyncPlugin` editor: loading, saved, syncing, offline,
 * error, and optional E2EE key epoch indicator.
 */
export function LocalSyncStatusBar({
  activeEpochId = null,
  className,
  editor: editorProp,
  epochSeq,
  externalNotice,
  offline = false,
  onAction,
  peerReviewLabel,
  savedLabel,
  showActions = true,
}: LocalSyncStatusBarProps) {
  const contextEditor = useOptionalEditor();
  const editor = editorProp ?? contextEditor;
  const hasSync = Boolean(editor && hasPlugin(editor, SyncPlugin));
  const status = useSyncStatus(hasSync && editor ? editor : null);
  const [notice, setNotice] = React.useState<LocalSyncNotice | null>(null);
  const activeNotice = externalNotice ?? notice;

  React.useEffect(() => {
    if (!notice) return undefined;
    const timer = setTimeout(() => setNotice(null), 1800);

    return () => clearTimeout(timer);
  }, [notice]);

  if (!editor || !hasSync) return null;

  const visualState =
    status.connection === 'stopped'
      ? 'error'
      : status.connection === 'loading' || status.connection === 'joining'
        ? 'hydrating'
        : offline || status.connection === 'offline'
          ? 'offline'
          : peerReviewLabel
            ? 'review'
            : 'saved';
  const pill = {
    error: {
      className:
        'border-destructive/40 bg-destructive/10 text-destructive dark:bg-destructive/20',
      icon: <TriangleAlertIcon />,
      label: 'Sync error',
      title: status.error ?? undefined,
    },
    hydrating: {
      className: 'bg-secondary text-secondary-foreground',
      icon: <Loader2Icon className="animate-spin" />,
      label: status.connection === 'loading' ? 'Loading' : 'Joining',
      title: undefined,
    },
    offline: {
      className: 'border-foreground/15 bg-muted text-foreground',
      icon: <UnplugIcon />,
      label: 'Offline',
      title: 'Edits are saved to this device and publish on reconnect',
    },
    review: {
      className: AMBER_BADGE,
      icon: <GitCompareArrowsIcon />,
      label: peerReviewLabel,
      title: 'Another device is reviewing an edit from this one',
    },
    saved: {
      className: activeNotice?.failed
        ? 'border-destructive/40 bg-destructive/10 text-destructive dark:bg-destructive/20'
        : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-800 dark:text-emerald-300',
      icon: (
        <span
          className={cn(
            'size-1.5 rounded-full',
            activeNotice?.failed ? 'bg-destructive' : 'bg-emerald-500'
          )}
        />
      ),
      label:
        status.pending > 0
          ? `Syncing (${status.pending})`
          : (savedLabel ?? 'Saved'),
      title: undefined,
    },
  }[visualState];

  return (
    <div
      className={cn('flex min-w-0 flex-col gap-2', className)}
      data-slot="local-sync-status"
      data-state={visualState}
    >
      <div className="flex min-w-0 items-center gap-1.5">
        <Badge
          className={pill.className}
          role="status"
          title={pill.title}
          variant="outline"
        >
          {pill.icon}
          {activeNotice ? (
            <span data-local-sync-notice="">{activeNotice.text}</span>
          ) : (
            pill.label
          )}
        </Badge>
        {activeEpochId !== null && (
          <Badge
            className="min-w-0 shrink justify-start font-mono text-muted-foreground"
            data-local-sync-e2ee="active"
            data-local-sync-epoch={activeEpochId}
            title={`End-to-end encrypted · Key ${activeEpochId}`}
            variant="outline"
          >
            <LockIcon className="shrink-0" />
            <span className="truncate">
              <span className="font-sans">Key </span>
              {epochSeq !== undefined && `${epochSeq} · `}
              {activeEpochId.slice(0, 4)}
            </span>
          </Badge>
        )}
        {showActions && (
          <LocalSyncActionsMenu
            className="ms-auto"
            editor={editor}
            onAction={onAction}
            onNotice={setNotice}
          />
        )}
      </div>
    </div>
  );
}

/** Overflow menu holding sync flush and reconnect controls. */
export function LocalSyncActionsMenu({
  className,
  editor: editorProp,
  onAction,
  onNotice,
}: {
  className?: string;
  editor?: LocalSyncStatusEditor | null;
  onAction?: (action: LocalSyncAction) => void;
  onNotice?: (notice: LocalSyncNotice) => void;
}) {
  const contextEditor = useOptionalEditor();
  const editor = editorProp ?? contextEditor;
  const hasSync = Boolean(editor && hasPlugin(editor, SyncPlugin));
  const status = useSyncStatus(hasSync && editor ? editor : null);
  const [pending, setPending] = React.useState<LocalSyncAction | null>(null);
  const [menuOpen, setMenuOpen] = React.useState(false);

  if (!editor || !hasSync) return null;

  const actions: ReadonlyArray<{
    done: string;
    icon: React.ReactNode;
    id: 'flush' | 'reconnect';
    label: string;
    task: () => Promise<unknown>;
    title: string;
  }> = [
    {
      done: 'Synced',
      icon: <ArrowUpToLineIcon data-icon="inline-start" />,
      id: 'flush',
      label: 'Sync now',
      task: () => syncWhenSynced(editor),
      title: 'Wait for pending edits to reach the room',
    },
    {
      done: 'Reconnected',
      icon: <RefreshCwIcon data-icon="inline-start" />,
      id: 'reconnect',
      label: 'Reconnect',
      task: async () => {
        await syncRestart(editor);
        await syncWhenSynced(editor);
      },
      title: 'Restart the sync connection',
    },
  ];

  const run = ({ done, id, label, task }: (typeof actions)[number]) => {
    if (pending) return;
    setPending(id);
    void Promise.resolve(task())
      .then(() => {
        onNotice?.({ text: done });
        onAction?.(id);
      })
      .catch(() => onNotice?.({ failed: true, text: `${label} failed` }))
      .finally(() => setPending(null));
  };

  return (
    <Popover onOpenChange={setMenuOpen} open={menuOpen}>
      <PopoverTrigger asChild>
        <Button
          aria-label="Storage actions"
          className={className}
          size="icon-xs"
          type="button"
          variant="ghost"
        >
          {pending ? (
            <Loader2Icon className="animate-spin" />
          ) : (
            <MoreHorizontalIcon />
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        className="grid w-40 p-1"
        data-slot="local-sync-menu"
      >
        {actions.map((action) => (
          <Button
            className="justify-start"
            data-local-sync-action={action.id}
            disabled={pending !== null || status.connection === 'loading'}
            key={action.id}
            onClick={() => {
              setMenuOpen(false);
              run(action);
            }}
            size="sm"
            title={action.title}
            type="button"
            variant="ghost"
          >
            {action.icon}
            {action.label}
          </Button>
        ))}
      </PopoverContent>
    </Popover>
  );
}

/** Retained for callers; Wave 2B sync merges continuously with no manual conflicts. */
export function LocalSyncConflicts(_props: LocalSyncConflictsProps) {
  return null;
}

/** Retained for callers; Wave 2B sync merges continuously with no peer conflict queue. */
export function LocalSyncPeerReview(_props: {
  className?: string;
  embedded?: boolean;
  reviewerName: string;
}) {
  return null;
}
