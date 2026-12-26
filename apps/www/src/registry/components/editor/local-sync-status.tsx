'use client';

import { cn } from 'cn';
import {
  ArrowUpToLineIcon,
  CheckIcon,
  FoldVerticalIcon,
  GitCompareArrowsIcon,
  Loader2Icon,
  LockIcon,
  MoreHorizontalIcon,
  TriangleAlertIcon,
  UnplugIcon,
} from 'lucide-react';
import type {
  Editor,
  EditorBranchConflict,
  EditorBranchConflictChoice,
  EditorBranchConflictKind,
} from 'platejs';
import { useOptionalEditor } from 'platejs/react';
import {
  LOCAL_SYNC_INTERNAL_PORT,
  type LocalSyncApi,
  type LocalSyncStatus,
} from 'platejs/sync/local';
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

export type LocalSyncStatusBarProps = Readonly<{
  className?: string;
  editor?: LocalSyncStatusEditor | null;
  epochSeq?: number;
  externalNotice?: LocalSyncNotice | null;
  incomingLabel?: string;
  incomingName?: string;
  localLabel?: string;
  localName?: string;
  localSync?: LocalSyncApi | null;
  offline?: boolean;
  onAction?: (action: LocalSyncAction) => void;
  /** Replaces "Saved" while another device reviews an edit from this one. */
  peerReviewLabel?: string;
  /** Replaces "Saved" while settled (for example, showing which device won a conflict). */
  savedLabel?: string;
  showActions?: boolean;
  /** Set to `false` to render `<LocalSyncConflicts>` elsewhere. */
  showConflicts?: boolean;
}>;

export type LocalSyncResolvedConflict = Readonly<{
  choice: EditorBranchConflictChoice;
  conflict: EditorBranchConflict;
  discardedText: string | null;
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
    | 'localSync'
    | 'onAction'
  > & {
    /** Renders without its own outer border and fill when nested inside a parent surface. */
    embedded?: boolean;
    onResolved?: (resolved: readonly LocalSyncResolvedConflict[]) => void;
  }
>;

type LocalSyncAction = 'compact' | 'flush' | 'resolve';

type LocalSyncSnapshot = Readonly<{
  conflicts: readonly EditorBranchConflict[];
  status: LocalSyncStatus;
}>;

const NO_CONFLICTS: readonly EditorBranchConflict[] = Object.freeze([]);
const NOOP_SUBSCRIBE = () => () => {};

const AMBER_BADGE =
  'border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-300';
const LOCAL_TINT = 'bg-violet-100 dark:bg-violet-500/25';
const INCOMING_TINT = 'bg-blue-100 dark:bg-blue-500/25';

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
  editor: Readonly<{ api?: object }> | null
): LocalSyncApi | null => {
  if (!editor?.api) return null;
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

const wordsOf = (value: unknown): readonly string[] =>
  textOf(value)?.split(/\s+/u).filter(Boolean) ?? [];

type VersionDiff = Readonly<{
  /** Words both versions share before the sentence that differs. */
  before: string;
  changed: string;
  /** Shared start of the sentence that differs. */
  lead: string;
  /** Words both versions share after the difference. */
  after: string;
}>;

const CONTEXT_WORDS = 3;

// Both versions repeat most of the block, so only a few shared words stay
// around the sentence that differs, and that sentence is always complete.
const diffVersions = (conflict: EditorBranchConflict) => {
  const local = wordsOf(conflict.parentValue);
  const incoming = wordsOf(conflict.branchValue);
  const shortest = Math.min(local.length, incoming.length);
  let start = 0;
  let end = 0;

  while (start < shortest && local[start] === incoming[start]) start += 1;
  while (
    end < shortest - start &&
    local.at(-1 - end) === incoming.at(-1 - end)
  ) {
    end += 1;
  }
  let sentence = start;

  while (sentence > 0 && !/[.!?:;]$/u.test(local[sentence - 1])) sentence -= 1;
  const before = local.slice(Math.max(0, sentence - CONTEXT_WORDS), sentence);
  const after = local.slice(local.length - end);
  const toVersion = (words: readonly string[]): VersionDiff | null =>
    words.length === 0
      ? null
      : {
          after: `${after.slice(0, CONTEXT_WORDS).join(' ')}${after.length > CONTEXT_WORDS ? '…' : ''}`,
          before: `${sentence > before.length ? '…' : ''}${before.join(' ')}`,
          changed: words.slice(start, words.length - end).join(' '),
          lead: words.slice(sentence, start).join(' '),
        };

  return { incoming: toVersion(incoming), local: toVersion(local) };
};

const useLocalSync = (
  editor: LocalSyncStatusEditor | null | undefined,
  localSync: LocalSyncApi | null | undefined
) => {
  const contextEditor = useOptionalEditor();
  const api =
    localSync ??
    (editor &&
    'getPort' in editor &&
    typeof (editor as any).getPort === 'function'
      ? (editor as any).getPort(LOCAL_SYNC_INTERNAL_PORT)
      : undefined) ??
    readLocalSyncApi(contextEditor as Readonly<{ api?: object }> | null);
  const getSnapshot = React.useCallback(
    () => (api ? readSnapshot(api) : null),
    [api]
  );
  const snapshot = React.useSyncExternalStore(
    api ? api.subscribe : NOOP_SUBSCRIBE,
    getSnapshot,
    getSnapshot
  );

  return { api, snapshot };
};

/** Live list of the cold-merge conflicts a `LocalSyncPlugin` editor holds. */
export const useLocalSyncConflicts = (
  localSync: LocalSyncApi
): readonly EditorBranchConflict[] =>
  useLocalSync(null, localSync).snapshot?.conflicts ?? NO_CONFLICTS;

/**
 * Live status bar for a `LocalSyncPlugin` editor: hydration, saved and offline
 * state, E2EE key epoch, flush and compact controls, and cold-merge conflict
 * resolution.
 */
export function LocalSyncStatusBar({
  className,
  editor,
  epochSeq,
  externalNotice,
  incomingLabel,
  incomingName,
  localLabel,
  localName,
  localSync,
  offline = false,
  onAction,
  peerReviewLabel,
  savedLabel,
  showActions = true,
  showConflicts = true,
}: LocalSyncStatusBarProps) {
  const { api, snapshot } = useLocalSync(editor, localSync);
  const [notice, setNotice] = React.useState<LocalSyncNotice | null>(null);
  const activeNotice = externalNotice ?? notice;
  const conflicted = Boolean(snapshot?.conflicts.length);
  const [seen, setSeen] = React.useState({ api, conflicted });

  // The conflict card can live outside this bar, so the bar announces the
  // resolution when its own conflict list empties.
  if (seen.api !== api || seen.conflicted !== conflicted) {
    setSeen({ api, conflicted });
    if (seen.api === api && !conflicted) setNotice({ text: 'Resolved' });
  }

  React.useEffect(() => {
    if (!notice) return undefined;
    const timer = setTimeout(() => setNotice(null), 1800);

    return () => clearTimeout(timer);
  }, [notice]);

  if (!api || !snapshot) return null;

  const { status } = snapshot;
  const visualState =
    status.phase === 'error'
      ? 'error'
      : status.phase === 'hydrating'
        ? 'hydrating'
        : status.conflictCount > 0 || status.needsEpochMerge
          ? 'conflict'
          : offline
            ? 'offline'
            : peerReviewLabel
              ? 'review'
              : 'saved';
  const pill = {
    conflict: {
      className: AMBER_BADGE,
      icon: <GitCompareArrowsIcon />,
      label:
        status.conflictCount > 0
          ? `${status.conflictCount} ${status.conflictCount === 1 ? 'conflict' : 'conflicts'}`
          : `${status.headEpochIds.length} concurrent heads`,
      title: undefined,
    },
    error: {
      className:
        'border-destructive/40 bg-destructive/10 text-destructive dark:bg-destructive/20',
      icon: <TriangleAlertIcon />,
      label: 'Sync error',
      title: status.error?.message,
    },
    hydrating: {
      className: 'bg-secondary text-secondary-foreground',
      icon: <Loader2Icon className="animate-spin" />,
      label: 'Hydrating',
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
      label: savedLabel ?? 'Saved',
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
        {status.activeEpochId !== null && (
          <Badge
            className="min-w-0 shrink justify-start font-mono text-muted-foreground"
            data-local-sync-e2ee="active"
            data-local-sync-epoch={status.activeEpochId}
            title={`End-to-end encrypted · Key ${status.activeEpochId}`}
            variant="outline"
          >
            <LockIcon className="shrink-0" />
            <span className="truncate">
              <span className="font-sans">Key </span>
              {epochSeq !== undefined && `${epochSeq} · `}
              {status.activeEpochId.slice(0, 4)}
            </span>
          </Badge>
        )}
        {status.unreadableCount > 0 && (
          <Badge data-local-sync-unreadable="" variant="destructive">
            {status.unreadableCount} unreadable
          </Badge>
        )}
        {status.laggingWriterCount > 0 && (
          <Badge
            className={AMBER_BADGE}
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
          <LocalSyncActionsMenu
            className="ms-auto"
            localSync={api}
            onAction={onAction}
            onNotice={setNotice}
          />
        )}
      </div>
      {showConflicts && (
        <LocalSyncConflicts
          incomingLabel={incomingLabel}
          incomingName={incomingName}
          localLabel={localLabel}
          localName={localName}
          localSync={api}
          onAction={onAction}
        />
      )}
    </div>
  );
}

/** Overflow menu holding local storage actions (`Flush`, `Compact`). */
export function LocalSyncActionsMenu({
  className,
  editor,
  localSync,
  onAction,
  onNotice,
}: {
  className?: string;
  editor?: LocalSyncStatusEditor | null;
  localSync?: LocalSyncApi | null;
  onAction?: (action: LocalSyncAction) => void;
  onNotice?: (notice: LocalSyncNotice) => void;
}) {
  const { api, snapshot } = useLocalSync(editor, localSync);
  const [pending, setPending] = React.useState<LocalSyncAction | null>(null);
  const [menuOpen, setMenuOpen] = React.useState(false);

  if (!api || !snapshot) return null;

  const { status } = snapshot;
  const actions: ReadonlyArray<{
    done: string;
    icon: React.ReactNode;
    id: 'compact' | 'flush';
    label: string;
    task: () => Promise<unknown>;
    title: string;
  }> = [
    {
      done: 'Flushed',
      icon: <ArrowUpToLineIcon data-icon="inline-start" />,
      id: 'flush',
      label: 'Flush',
      task: api.flush,
      title: 'Write pending edits to storage and publish them',
    },
    {
      done: 'Compacted',
      icon: <FoldVerticalIcon data-icon="inline-start" />,
      id: 'compact',
      label: 'Compact',
      task: () => api.compact({ shallow: true }),
      title: 'Fold the oplog into a shallow snapshot',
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
            disabled={pending !== null || status.phase !== 'ready'}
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

/**
 * Cold-merge conflict card: both versions with the words that differ marked,
 * and one button per version. Renders nothing while there is no conflict.
 */
export function LocalSyncConflicts({
  className,
  editor,
  embedded = false,
  incomingLabel,
  incomingName,
  localLabel,
  localName,
  localSync,
  onAction,
  onResolved,
}: LocalSyncConflictsProps) {
  const { api, snapshot } = useLocalSync(editor, localSync);

  if (!api || !snapshot || snapshot.conflicts.length === 0) return null;
  const { conflicts } = snapshot;

  return (
    <ConflictPanel
      className={className}
      conflicts={conflicts}
      embedded={embedded}
      incoming={{
        all: incomingName
          ? `Take all from ${incomingName}`
          : 'Take all incoming',
        label:
          incomingLabel ??
          (incomingName ? `Take ${incomingName}` : 'Take incoming'),
        name: incomingName ?? 'Incoming',
      }}
      key={conflicts.map((conflict) => conflict.id).join('|')}
      local={{
        all: localName ? `Keep all from ${localName}` : 'Keep all local',
        label: localLabel ?? (localName ? `Keep ${localName}` : 'Keep local'),
        name: localName ?? 'Local',
      }}
      onResolve={async (resolutions) => {
        const summary: LocalSyncResolvedConflict[] = conflicts.flatMap(
          (conflict) => {
            const choice = resolutions[conflict.id];

            if (!choice) return [];
            const versions = diffVersions(conflict);
            const loser =
              choice === 'parent' ? versions.incoming : versions.local;
            const discardedText = loser
              ? [loser.lead, loser.changed].filter(Boolean).join(' ')
              : null;

            return [{ choice, conflict, discardedText }];
          }
        );

        await api.resolveConflicts(resolutions);
        await api.flush();
        onResolved?.(summary);
        onAction?.('resolve');
      }}
    />
  );
}

/**
 * Notice for the device whose edit another device is reviewing. `localSync` is
 * the reviewer's API; the notice disappears when the reviewer resolves.
 */
export function LocalSyncPeerReview({
  className,
  embedded = false,
  localSync,
  reviewerName,
}: {
  className?: string;
  embedded?: boolean;
  localSync: LocalSyncApi;
  reviewerName: string;
}) {
  const conflicts = useLocalSyncConflicts(localSync);

  if (conflicts.length === 0) return null;

  return (
    <div
      className={cn(
        'flex cursor-default flex-col gap-2 text-xs',
        !embedded &&
          'rounded-lg border border-amber-500/40 bg-amber-50 px-3 py-2 dark:border-amber-400/30 dark:bg-amber-400/10',
        className
      )}
      data-slot="local-sync-review"
    >
      <p className="flex items-center gap-1.5 font-medium text-amber-900 dark:text-amber-200">
        <GitCompareArrowsIcon className="size-3 shrink-0" />
        Your edit is waiting for {reviewerName}
      </p>
      {conflicts.map((conflict) => (
        <div
          className="rounded-md border border-border bg-background px-2 py-1.5"
          key={conflict.id}
        >
          <span className="mb-0.5 block font-medium text-foreground">
            Your edit
          </span>
          <VersionText
            tint={INCOMING_TINT}
            version={diffVersions(conflict).incoming}
          />
        </div>
      ))}
      <p className="flex min-h-10 items-center text-muted-foreground sm:min-h-8">
        {reviewerName}&apos;s version shows above until the conflict is
        resolved.
      </p>
    </div>
  );
}

type ConflictSide = Readonly<{ all: string; label: string; name: string }>;

function ConflictPanel({
  className,
  conflicts,
  embedded = false,
  incoming,
  local,
  onResolve,
}: {
  className?: string;
  conflicts: readonly EditorBranchConflict[];
  embedded?: boolean;
  incoming: ConflictSide;
  local: ConflictSide;
  onResolve: (
    resolutions: Readonly<Record<string, EditorBranchConflictChoice>>
  ) => Promise<void>;
}) {
  const [busy, setBusy] = React.useState(false);
  const [failed, setFailed] = React.useState(false);
  const [choices, setChoices] = React.useState<
    Readonly<Record<string, EditorBranchConflictChoice>>
  >({});
  const single = conflicts.length === 1;
  const allChosen = conflicts.every((conflict) => conflict.id in choices);
  const sides = [
    { ...local, choice: 'parent', tint: LOCAL_TINT },
    { ...incoming, choice: 'branch', tint: INCOMING_TINT },
  ] as const;
  const resolve = (
    resolutions: Readonly<Record<string, EditorBranchConflictChoice>>
  ) => {
    setBusy(true);
    setFailed(false);
    void onResolve(resolutions)
      .catch(() => setFailed(true))
      .finally(() => setBusy(false));
  };

  return (
    <div
      className={cn(
        'cursor-default text-xs',
        !embedded &&
          'overflow-hidden rounded-lg border border-amber-500/40 bg-amber-50 dark:border-amber-400/30 dark:bg-amber-400/10',
        className
      )}
      data-slot="local-sync-conflicts"
    >
      <ul className="divide-y divide-amber-500/20">
        {conflicts.map((conflict) => {
          const versions = diffVersions(conflict);

          return (
            <li
              className={cn(
                'flex flex-col gap-2',
                embedded ? 'p-0' : 'px-2.5 py-2'
              )}
              data-local-sync-conflict={conflict.id}
              key={conflict.id}
            >
              <p className="flex items-center gap-1.5 font-medium text-amber-900 dark:text-amber-200">
                <GitCompareArrowsIcon className="size-3 shrink-0" />
                {conflict.kind === 'text-overlap'
                  ? `${incoming.name} edited this too. Pick a version.`
                  : `${KIND_LABEL[conflict.kind]} · ${conflict.reason}`}
              </p>
              {embedded ? (
                <>
                  <div className="rounded-md border border-border bg-background px-2 py-1.5">
                    <span className="mb-0.5 block font-medium text-foreground">
                      {incoming.name}
                    </span>
                    <VersionText
                      tint={INCOMING_TINT}
                      version={versions.incoming}
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    {sides.map(({ choice, label }) => {
                      const picked = choices[conflict.id] === choice;

                      return (
                        <Button
                          aria-pressed={single ? undefined : picked}
                          className={cn(
                            'h-10 w-full text-sm sm:h-8 sm:text-xs',
                            !single &&
                              !picked &&
                              'border-foreground/25 text-foreground hover:border-foreground hover:bg-foreground hover:text-background dark:border-foreground/30 dark:hover:bg-foreground'
                          )}
                          data-local-sync-resolve={choice}
                          disabled={busy}
                          key={choice}
                          onClick={() =>
                            single
                              ? resolve({ [conflict.id]: choice })
                              : setChoices((prev) => ({
                                  ...prev,
                                  [conflict.id]: choice,
                                }))
                          }
                          size="sm"
                          type="button"
                          variant={single || picked ? 'default' : 'outline'}
                        >
                          {picked && <CheckIcon data-icon="inline-start" />}
                          {label}
                        </Button>
                      );
                    })}
                  </div>
                </>
              ) : (
                <div className="grid gap-2 sm:grid-cols-2">
                  {sides.map(({ choice, label, name, tint }) => {
                    const picked = choices[conflict.id] === choice;

                    return (
                      <div
                        className="flex min-w-0 flex-col gap-1.5 rounded-md border border-border bg-background p-2"
                        key={choice}
                      >
                        <span className="min-w-0 truncate font-medium text-foreground">
                          {name}
                        </span>
                        <VersionText
                          tint={tint}
                          version={
                            choice === 'parent'
                              ? versions.local
                              : versions.incoming
                          }
                        />
                        <Button
                          aria-pressed={single ? undefined : picked}
                          className={cn(
                            'mt-auto h-10 w-full text-sm sm:h-8 sm:text-xs',
                            !single &&
                              !picked &&
                              'border-foreground/25 text-foreground hover:border-foreground hover:bg-foreground hover:text-background dark:border-foreground/30 dark:hover:bg-foreground'
                          )}
                          data-local-sync-resolve={choice}
                          disabled={busy}
                          onClick={() =>
                            single
                              ? resolve({ [conflict.id]: choice })
                              : setChoices((prev) => ({
                                  ...prev,
                                  [conflict.id]: choice,
                                }))
                          }
                          size="sm"
                          type="button"
                          variant={single || picked ? 'default' : 'outline'}
                        >
                          {picked && <CheckIcon data-icon="inline-start" />}
                          {label}
                        </Button>
                      </div>
                    );
                  })}
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {failed && (
        <p className="px-2.5 pb-2 text-destructive" role="alert">
          Resolve failed. Try again.
        </p>
      )}
      {!single && (
        <div className="flex flex-wrap items-center gap-1.5 border-t border-amber-500/20 bg-amber-500/5 px-2.5 py-2">
          {sides.map(({ all, choice }) => (
            <Button
              className="text-foreground"
              data-local-sync-resolve-all={choice}
              disabled={busy}
              key={choice}
              onClick={() =>
                resolve(
                  Object.fromEntries(conflicts.map(({ id }) => [id, choice]))
                )
              }
              size="xs"
              type="button"
              variant="ghost"
            >
              {all}
            </Button>
          ))}
          <Button
            className="ms-auto"
            data-local-sync-action="resolve"
            disabled={busy || !allChosen}
            onClick={() => resolve(choices)}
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

function VersionText({
  tint,
  version,
}: {
  tint: string;
  version: VersionDiff | null;
}) {
  if (!version) return <p className="text-muted-foreground italic">Removed</p>;

  return (
    <p className="max-h-40 overflow-y-auto break-words text-foreground">
      {version.before && (
        <span className="text-muted-foreground">{version.before} </span>
      )}
      {version.lead && `${version.lead} `}
      {version.changed && (
        <mark
          className={cn(
            'rounded-xs box-decoration-clone px-0.5 text-foreground',
            tint
          )}
        >
          {version.changed}
        </mark>
      )}
      {version.after && (
        <span className="text-muted-foreground"> {version.after}</span>
      )}
    </p>
  );
}
