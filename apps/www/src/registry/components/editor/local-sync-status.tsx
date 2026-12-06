'use client';

import { cn } from 'cn';
import {
  ArchiveIcon,
  ArrowUpToLineIcon,
  CheckIcon,
  GitCompareArrowsIcon,
  Loader2Icon,
  LockIcon,
  ShieldCheckIcon,
  TriangleAlertIcon,
  UnplugIcon,
} from 'lucide-react';
import type {
  EditorBranchConflict,
  EditorBranchConflictChoice,
  EditorBranchConflictKind,
} from 'platejs';
import { useOptionalEditor } from 'platejs/react';
import type { LocalSyncApi, LocalSyncStatus } from 'platejs/sync/local';
import * as React from 'react';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';

export type LocalSyncStatusEditor = Readonly<{
  api: Readonly<{ localSync: LocalSyncApi }>;
}>;

export type LocalSyncStatusBarProps = Readonly<{
  className?: string;
  editor?: LocalSyncStatusEditor | null;
  epochSeq?: number;
  incomingLabel?: string;
  localLabel?: string;
  localSync?: LocalSyncApi | null;
  offline?: boolean;
  onAction?: (action: LocalSyncAction) => void;
  showActions?: boolean;
  showConflicts?: boolean;
}>;

type LocalSyncAction = 'compact' | 'flush' | 'resolve';

type LocalSyncSnapshot = Readonly<{
  conflicts: readonly EditorBranchConflict[];
  status: LocalSyncStatus;
}>;

const NO_CONFLICTS: readonly EditorBranchConflict[] = Object.freeze([]);
const NOOP_SUBSCRIBE = () => () => {};

const NOTICE: Record<LocalSyncAction, readonly [done: string, failed: string]> =
  {
    compact: ['Compacted', 'Compact failed'],
    flush: ['Flushed', 'Flush failed'],
    resolve: ['Resolved', 'Resolve failed'],
  };

const KIND_LABEL: Record<EditorBranchConflictKind, string> = {
  property: 'Property',
  record: 'Record',
  root: 'Root',
  structure: 'Structure',
  'text-overlap': 'Text overlap',
};

// `status()` is referentially stable, so caching per status keeps the conflict
// list in the external store instead of re-reading it during render.
const snapshots = new WeakMap<LocalSyncStatus, LocalSyncSnapshot>();

const readSnapshot = (api: LocalSyncApi): LocalSyncSnapshot => {
  const status = api.status();
  const cached = snapshots.get(status);

  if (cached) return cached;

  const snapshot = {
    conflicts: status.conflictCount > 0 ? api.conflicts() : NO_CONFLICTS,
    status,
  };

  snapshots.set(status, snapshot);

  return snapshot;
};

const readLocalSyncApi = (
  editor: Readonly<{ api: object }> | null
): LocalSyncApi | null => {
  if (!editor) return null;
  const candidate = Reflect.get(editor.api, 'localSync');

  if (
    typeof candidate === 'object' &&
    candidate !== null &&
    'status' in candidate &&
    'subscribe' in candidate &&
    typeof candidate.status === 'function' &&
    typeof candidate.subscribe === 'function'
  ) {
    return candidate as LocalSyncApi;
  }

  return null;
};

const isNodeRecord = (
  value: unknown
): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const textOf = (value: unknown): string | null => {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  if (Array.isArray(value)) {
    const parts = value.map(textOf).filter((part) => part !== null);

    return parts.length > 0 ? parts.join(' ') : null;
  }
  if (!isNodeRecord(value)) return null;
  if (typeof value.text === 'string') return value.text;
  if (Array.isArray(value.children)) {
    return value.children.map((child) => textOf(child) ?? '').join('');
  }

  return null;
};

const previewOf = (value: unknown): string | null => {
  const text = textOf(value)?.replaceAll(/\s+/gu, ' ').trim();

  if (!text) return null;

  return text.length > 140 ? `${text.slice(0, 139)}…` : text;
};

/**
 * Live status bar for a `LocalSyncPlugin` editor: hydration, saved and offline
 * state, E2EE key epoch, flush and compact controls, and cold-merge conflict
 * resolution.
 */
export function LocalSyncStatusBar({
  className,
  editor,
  epochSeq,
  incomingLabel,
  localLabel,
  localSync,
  offline = false,
  onAction,
  showActions = true,
  showConflicts = true,
}: LocalSyncStatusBarProps) {
  const contextEditor = useOptionalEditor();
  const api =
    localSync ?? editor?.api.localSync ?? readLocalSyncApi(contextEditor);
  const subscribe = api ? api.subscribe : NOOP_SUBSCRIBE;
  const getSnapshot = React.useCallback(
    () => (api ? readSnapshot(api) : null),
    [api]
  );
  const snapshot = React.useSyncExternalStore(
    subscribe,
    getSnapshot,
    getSnapshot
  );
  const [pending, setPending] = React.useState<LocalSyncAction | null>(null);
  const [notice, setNotice] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (!notice) return undefined;
    const timer = setTimeout(() => setNotice(null), 1800);

    return () => clearTimeout(timer);
  }, [notice]);

  if (!api || !snapshot) return null;

  const { conflicts, status } = snapshot;
  const visualState =
    status.phase === 'error'
      ? 'error'
      : status.phase === 'hydrating'
        ? 'hydrating'
        : status.conflictCount > 0 || status.needsEpochMerge
          ? 'conflict'
          : offline
            ? 'offline'
            : 'saved';

  const run = async (action: LocalSyncAction, task: () => Promise<unknown>) => {
    if (pending) return;
    setPending(action);
    try {
      await task();
      setNotice(NOTICE[action][0]);
      onAction?.(action);
    } catch {
      setNotice(NOTICE[action][1]);
    } finally {
      setPending(null);
    }
  };

  const resolve = (
    resolutions: Readonly<Record<string, EditorBranchConflictChoice>>
  ) =>
    run('resolve', async () => {
      await api.resolveConflicts(resolutions);
      await api.flush();
    });

  return (
    <div
      className={cn('flex min-w-0 flex-col gap-2', className)}
      data-slot="local-sync-status"
      data-state={visualState}
    >
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        {visualState === 'hydrating' && (
          <Badge variant="secondary">
            <Loader2Icon className="animate-spin" />
            Hydrating
          </Badge>
        )}
        {visualState === 'error' && (
          <Badge title={status.error?.message} variant="destructive">
            <TriangleAlertIcon />
            Sync error
          </Badge>
        )}
        {visualState === 'conflict' && (
          <Badge
            className="border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-300"
            variant="outline"
          >
            <GitCompareArrowsIcon />
            {status.conflictCount > 0
              ? `${status.conflictCount} ${status.conflictCount === 1 ? 'conflict' : 'conflicts'}`
              : `${status.headEpochIds.length} concurrent heads`}
          </Badge>
        )}
        {visualState === 'offline' && (
          <Badge
            className="text-muted-foreground"
            title="Edits are saved to this device and publish on reconnect"
            variant="outline"
          >
            <UnplugIcon />
            Offline
            <span className="size-1.5 rounded-full bg-amber-500" />
          </Badge>
        )}
        {visualState === 'saved' && (
          <Badge className="text-muted-foreground" variant="outline">
            <span className="size-1.5 rounded-full bg-emerald-500" />
            Saved
          </Badge>
        )}
        {status.activeEpochId !== null && (
          <>
            <Badge
              className="border-emerald-500/30 bg-emerald-500/10 text-emerald-800 dark:text-emerald-300"
              data-local-sync-e2ee="active"
              variant="outline"
            >
              <LockIcon />
              E2EE
            </Badge>
            <Badge
              className="font-mono text-muted-foreground"
              data-local-sync-epoch={status.activeEpochId}
              title={status.activeEpochId}
              variant="outline"
            >
              <ShieldCheckIcon />
              {epochSeq === undefined
                ? `Epoch ${status.activeEpochId.slice(0, 8)}`
                : `Epoch ${epochSeq} · ${status.activeEpochId.slice(0, 8)}`}
            </Badge>
          </>
        )}
        {status.unreadableCount > 0 && (
          <Badge data-local-sync-unreadable="" variant="destructive">
            {status.unreadableCount} unreadable
          </Badge>
        )}
        {status.laggingWriterCount > 0 && (
          <Badge
            className="border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-300"
            data-local-sync-lagging=""
            variant="outline"
          >
            {status.laggingWriterCount} lagging
          </Badge>
        )}
        {status.pendingDepsCount > 0 && (
          <Badge className="text-muted-foreground" variant="outline">
            {status.pendingDepsCount} awaiting deps
          </Badge>
        )}
        {showActions && (
          <div className="ms-auto flex items-center gap-0.5">
            {notice && (
              <span
                className="px-1 text-xs text-muted-foreground"
                data-local-sync-notice=""
                role="status"
              >
                {notice}
              </span>
            )}
            <Button
              data-local-sync-action="flush"
              disabled={pending !== null || status.phase !== 'ready'}
              onClick={() => void run('flush', api.flush)}
              size="xs"
              title="Write pending edits to storage and publish them"
              type="button"
              variant="ghost"
            >
              {pending === 'flush' ? (
                <Loader2Icon
                  className="animate-spin"
                  data-icon="inline-start"
                />
              ) : (
                <ArrowUpToLineIcon data-icon="inline-start" />
              )}
              Flush
            </Button>
            <Button
              data-local-sync-action="compact"
              disabled={pending !== null || status.phase !== 'ready'}
              onClick={() =>
                void run('compact', () => api.compact({ shallow: true }))
              }
              size="xs"
              title="Fold the oplog into a shallow snapshot"
              type="button"
              variant="ghost"
            >
              {pending === 'compact' ? (
                <Loader2Icon
                  className="animate-spin"
                  data-icon="inline-start"
                />
              ) : (
                <ArchiveIcon data-icon="inline-start" />
              )}
              Compact
            </Button>
          </div>
        )}
      </div>
      {showConflicts && conflicts.length > 0 && (
        <ConflictPanel
          busy={pending === 'resolve'}
          conflicts={conflicts}
          incomingLabel={incomingLabel ?? 'Take incoming'}
          key={conflicts.map((conflict) => conflict.id).join('|')}
          localLabel={localLabel ?? 'Keep local'}
          onResolve={resolve}
        />
      )}
    </div>
  );
}

function ConflictPanel({
  busy,
  conflicts,
  incomingLabel,
  localLabel,
  onResolve,
}: {
  busy: boolean;
  conflicts: readonly EditorBranchConflict[];
  incomingLabel: string;
  localLabel: string;
  onResolve: (
    resolutions: Readonly<Record<string, EditorBranchConflictChoice>>
  ) => Promise<void>;
}) {
  const [choices, setChoices] = React.useState<
    Readonly<Record<string, EditorBranchConflictChoice>>
  >({});
  const single = conflicts.length === 1;
  const allChosen = conflicts.every((conflict) => conflict.id in choices);
  const resolveAll = (choice: EditorBranchConflictChoice) =>
    void onResolve(
      Object.fromEntries(conflicts.map((conflict) => [conflict.id, choice]))
    );

  return (
    <div
      className="overflow-hidden rounded-lg border border-amber-500/30 bg-amber-50/70 text-xs dark:border-amber-400/20 dark:bg-amber-400/5"
      data-slot="local-sync-conflicts"
    >
      <ul className="divide-y divide-amber-500/20">
        {conflicts.map((conflict) => {
          const local = previewOf(conflict.parentValue);
          const incoming = previewOf(conflict.branchValue);
          const choice = choices[conflict.id];
          const pick = (side: EditorBranchConflictChoice) =>
            single
              ? void onResolve({ [conflict.id]: side })
              : setChoices((prev) => ({ ...prev, [conflict.id]: side }));

          return (
            <li
              className="flex flex-col gap-2 px-3 py-2.5"
              data-local-sync-conflict={conflict.id}
              key={conflict.id}
            >
              <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
                <span className="font-medium text-amber-900 dark:text-amber-200">
                  {KIND_LABEL[conflict.kind]}
                </span>
                <span className="min-w-0 text-muted-foreground">
                  {conflict.reason}
                </span>
              </div>
              {(local || incoming) && (
                <div className="grid gap-1.5 sm:grid-cols-2">
                  <ConflictSide label="Local" text={local} />
                  <ConflictSide label="Incoming" text={incoming} />
                </div>
              )}
              <div className="flex flex-wrap gap-1.5">
                <Button
                  aria-pressed={single ? undefined : choice === 'parent'}
                  data-local-sync-resolve="parent"
                  disabled={busy}
                  onClick={() => pick('parent')}
                  size="xs"
                  type="button"
                  variant={choice === 'parent' ? 'default' : 'outline'}
                >
                  {choice === 'parent' && (
                    <CheckIcon data-icon="inline-start" />
                  )}
                  {localLabel}
                </Button>
                <Button
                  aria-pressed={single ? undefined : choice === 'branch'}
                  data-local-sync-resolve="branch"
                  disabled={busy}
                  onClick={() => pick('branch')}
                  size="xs"
                  type="button"
                  variant={choice === 'branch' ? 'default' : 'outline'}
                >
                  {choice === 'branch' && (
                    <CheckIcon data-icon="inline-start" />
                  )}
                  {incomingLabel}
                </Button>
              </div>
            </li>
          );
        })}
      </ul>
      {!single && (
        <div className="flex flex-wrap items-center gap-1.5 border-t border-amber-500/20 bg-amber-500/5 px-3 py-2">
          <Button
            data-local-sync-resolve-all="parent"
            disabled={busy}
            onClick={() => resolveAll('parent')}
            size="xs"
            type="button"
            variant="ghost"
          >
            Keep all local
          </Button>
          <Button
            data-local-sync-resolve-all="branch"
            disabled={busy}
            onClick={() => resolveAll('branch')}
            size="xs"
            type="button"
            variant="ghost"
          >
            Take all incoming
          </Button>
          <Button
            className="ms-auto"
            data-local-sync-action="resolve"
            disabled={busy || !allChosen}
            onClick={() => void onResolve(choices)}
            size="xs"
            type="button"
          >
            {busy && (
              <Loader2Icon className="animate-spin" data-icon="inline-start" />
            )}
            Apply
          </Button>
        </div>
      )}
    </div>
  );
}

function ConflictSide({ label, text }: { label: string; text: string | null }) {
  return (
    <div className="min-w-0 rounded-md border border-border bg-background px-2 py-1.5">
      <div className="text-[10px] font-medium tracking-wide text-muted-foreground uppercase">
        {label}
      </div>
      <p className="line-clamp-2 break-words text-foreground">
        {text ?? <span className="text-muted-foreground italic">Removed</span>}
      </p>
    </div>
  );
}
