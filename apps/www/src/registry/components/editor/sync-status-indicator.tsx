'use client';

import { cn } from 'cn';
import { Loader2Icon, RefreshCwIcon, TriangleAlertIcon } from 'lucide-react';
import { EditorContent, useEditor, useOptionalEditor } from 'platejs/react';
import { useSyncApi, useSyncStatus } from 'platejs/sync/react';
import * as React from 'react';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';

export type ArtifactStatusTone = 'danger' | 'neutral' | 'success' | 'warning';

const statusPillTone: Record<ArtifactStatusTone, string> = {
  danger: 'border-destructive/40 bg-destructive/10 text-destructive',
  neutral: 'border-border bg-background text-muted-foreground',
  success: 'border-border bg-background text-muted-foreground',
  warning:
    'border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-200',
};

const statusDotTone: Record<ArtifactStatusTone, string> = {
  danger: 'bg-destructive',
  neutral: 'bg-muted-foreground/60',
  success: 'bg-emerald-500',
  warning: 'bg-amber-500',
};

/**
 * Outlined status pill classes. With `compactOnMobile`, the pill collapses to
 * a 24px circle below `md` so only its state dot shows.
 */
export function getArtifactStatusPillClassName({
  className,
  compactOnMobile = true,
  interactive = false,
  tone = 'neutral',
}: {
  className?: string;
  compactOnMobile?: boolean;
  interactive?: boolean;
  tone?: ArtifactStatusTone;
} = {}) {
  return cn(
    'inline-flex h-6 shrink-0 items-center gap-1.5 rounded-full border px-2 text-xs font-medium whitespace-nowrap select-none',
    compactOnMobile &&
      'size-6 justify-center p-0 md:h-6 md:w-auto md:gap-1.5 md:px-2',
    statusPillTone[tone],
    interactive &&
      'extend-touch-target cursor-pointer transition-colors outline-none hover:bg-accent hover:text-accent-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50',
    className
  );
}

export function ArtifactStatusDot({
  compactOnMobile = true,
  tone = 'neutral',
}: {
  compactOnMobile?: boolean;
  tone?: ArtifactStatusTone;
}) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        'shrink-0 rounded-full',
        compactOnMobile ? 'size-2 md:size-1.5' : 'size-1.5',
        statusDotTone[tone]
      )}
      data-slot="artifact-status-dot"
    />
  );
}

export type ArtifactStatusPillProps = Omit<
  React.ComponentPropsWithoutRef<'span'>,
  'children' | 'title'
> &
  Readonly<{
    ariaLabel?: string;
    label: string;
    /** Short label kept visible below `md`; omit to collapse to a dot. */
    mobileLabel?: string;
    tone?: ArtifactStatusTone;
    tooltip?: string;
  }>;

/**
 * Outlined status pill with a state dot. Below `md` it collapses to a dot
 * unless `mobileLabel` is set.
 */
export function ArtifactStatusPill({
  ariaLabel,
  className,
  label,
  mobileLabel,
  tone = 'neutral',
  tooltip,
  ...props
}: ArtifactStatusPillProps) {
  const compactOnMobile = mobileLabel === undefined;

  return (
    <span
      aria-label={ariaLabel ?? label}
      className={getArtifactStatusPillClassName({
        className,
        compactOnMobile,
        tone,
      })}
      data-slot="artifact-status-pill"
      data-tone={tone}
      title={tooltip ?? label}
      {...props}
    >
      <ArtifactStatusDot compactOnMobile={compactOnMobile} tone={tone} />
      {compactOnMobile ? null : (
        <span className="md:hidden">{mobileLabel}</span>
      )}
      <span className="hidden md:inline">{label}</span>
    </span>
  );
}

type SyncStatusEditor = Parameters<typeof useSyncStatus>[0];

export type SyncStatusIndicatorProps = Readonly<{
  className?: string;
  editor?: SyncStatusEditor;
  showRecover?: boolean;
}>;

/**
 * Compact status indicator for a synced Plate editor showing connection state,
 * unsent queue depth, active grant restrictions, and inline recovery when stopped.
 */
export function SyncStatusIndicator({
  className,
  editor,
  showRecover = true,
}: SyncStatusIndicatorProps) {
  const contextEditor = useOptionalEditor();
  const resolvedEditor = editor ?? contextEditor ?? undefined;
  const syncApi = useSyncApi(resolvedEditor);
  const status = useSyncStatus(syncApi ? (resolvedEditor ?? null) : null);
  const [recovering, setRecovering] = React.useState(false);

  if (!syncApi) return null;

  const connected = status.connection === 'connected';
  const stopped = status.connection === 'stopped';
  const isProtocolStop = stopped && status.stoppedReason === 'protocol';
  const isUnservableStop = stopped && status.stoppedReason === 'unservable';
  const destructive =
    (stopped && !isProtocolStop) ||
    status.connection === 'offline' ||
    (connected && status.stalled);
  const statusLabel =
    status.connection === 'connected'
      ? status.stalled
        ? 'Stalled'
        : status.unsent > 0
          ? `Syncing (${status.unsent})`
          : 'Synced'
      : status.connection === 'offline'
        ? 'Offline'
        : status.connection === 'opening'
          ? 'Opening'
          : status.connection === 'stopped'
            ? isProtocolStop
              ? 'Update available'
              : isUnservableStop
                ? 'Read-only'
                : `Stopped (${status.stoppedReason})`
            : 'Connecting';
  const accessLabel =
    status.access === 'read'
      ? 'View only'
      : status.access === 'suggest'
        ? 'Suggest only'
        : null;

  const handleRecover = async () => {
    if (recovering) return;
    setRecovering(true);
    try {
      await syncApi.recover();
    } finally {
      setRecovering(false);
    }
  };

  return (
    <div
      className={cn('inline-flex flex-wrap items-center gap-1.5', className)}
      data-slot="sync-status-indicator"
      data-state={status.connection}
    >
      <ArtifactStatusPill
        data-peer-status={status.connection}
        label={statusLabel}
        tone={
          destructive
            ? 'danger'
            : isProtocolStop || isUnservableStop
              ? 'warning'
              : connected && status.unsent === 0
                ? 'success'
                : 'neutral'
        }
      />
      {accessLabel && (
        <Badge data-sync-access={status.access} variant="outline">
          {accessLabel}
        </Badge>
      )}
      {showRecover && stopped && isProtocolStop && (
        <Button
          data-sync-action="refresh"
          onClick={() => {
            if (typeof window !== 'undefined') {
              window.location.reload();
            }
          }}
          size="xs"
          type="button"
          variant="outline"
        >
          <RefreshCwIcon data-icon="inline-start" />
          Refresh
        </Button>
      )}
      {showRecover && stopped && !isProtocolStop && !isUnservableStop && (
        <Button
          data-sync-action="recover"
          disabled={recovering}
          onClick={() => {
            void handleRecover();
          }}
          size="xs"
          type="button"
          variant="outline"
        >
          <RefreshCwIcon data-icon="inline-start" />
          {recovering ? 'Recovering…' : 'Recover'}
        </Button>
      )}
    </div>
  );
}

export type SyncCanvasViewportProps = Readonly<{
  ariaLabel: string;
  cardClassName?: string;
  className?: string;
  connectingLabel: string;
  connectingSlot: string;
  contentClassName?: string;
  hasContent: boolean;
  messages: Readonly<Record<string, string>>;
  pausedTitle: string;
  recoverySlot: string;
  syncEnabled: boolean;
}>;

/**
 * Shared synced-workspace canvas viewport: shows connecting spinner until the
 * room snapshot lands, calm refresh/recover cards on recoverable stops, and a
 * non-blocking banner over a visible read-only canvas on `'unservable'` stops
 * so users can copy or export their content.
 */
export function SyncCanvasViewport({
  ariaLabel,
  cardClassName,
  className,
  connectingLabel,
  connectingSlot,
  contentClassName,
  hasContent,
  messages,
  pausedTitle,
  recoverySlot,
  syncEnabled,
}: SyncCanvasViewportProps) {
  const editor = useEditor();
  const syncApi = useSyncApi(editor);
  const status = useSyncStatus(syncApi ? editor : null);
  const [recovering, setRecovering] = React.useState(false);

  const isStopped = Boolean(
    syncEnabled && syncApi && status.connection === 'stopped'
  );
  const isUnservable = isStopped && status.stoppedReason === 'unservable';
  const isBlockingStop = isStopped && !isUnservable;
  const isWaiting = Boolean(
    syncEnabled && syncApi && !isStopped && !hasContent
  );

  const handleRecover = async () => {
    if (!syncApi || recovering) return;
    setRecovering(true);
    try {
      await syncApi.recover();
    } finally {
      setRecovering(false);
    }
  };

  const message =
    messages[status.stoppedReason ?? ''] ??
    'Live sync stopped unexpectedly. Recover to reconnect.';

  return (
    <div
      className={cn(
        'flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto overscroll-contain',
        className
      )}
    >
      {isUnservable ? (
        <div
          className="mx-4 mt-3 flex flex-wrap items-center gap-2 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-foreground sm:mx-5"
          data-slot={recoverySlot}
          data-sync-stopped="unservable"
          role="status"
        >
          <TriangleAlertIcon className="size-3.5 shrink-0 text-destructive" />
          <span className="font-medium">{pausedTitle}:</span>
          <span className="text-muted-foreground">{message}</span>
        </div>
      ) : isBlockingStop ? (
        <div
          className={cn(
            'flex min-h-[360px] flex-1 items-center justify-center rounded-xl border border-dashed bg-muted/15 p-6',
            cardClassName
          )}
          data-slot={recoverySlot}
          data-sync-stopped={status.stoppedReason}
          role="status"
        >
          <div className="flex w-full max-w-sm flex-col items-center gap-3 rounded-xl border bg-card p-6 text-center shadow-xs">
            <div className="flex size-10 items-center justify-center rounded-full border bg-muted text-foreground">
              <TriangleAlertIcon className="size-4" />
            </div>
            <div className="space-y-1">
              <p className="text-sm font-medium text-foreground">
                {pausedTitle}
              </p>
              <p className="text-xs text-pretty text-muted-foreground">
                {message}
              </p>
            </div>
            {status.stoppedReason === 'protocol' ? (
              <Button
                className="extend-touch-target gap-1.5"
                data-sync-action="canvas-refresh"
                onClick={() => {
                  if (typeof window !== 'undefined') {
                    window.location.reload();
                  }
                }}
                size="sm"
                type="button"
              >
                <RefreshCwIcon className="size-3.5" />
                Refresh
              </Button>
            ) : (
              <Button
                className="extend-touch-target gap-1.5"
                data-sync-action="canvas-recover"
                disabled={recovering}
                onClick={() => {
                  void handleRecover();
                }}
                size="sm"
                type="button"
              >
                <RefreshCwIcon className="size-3.5" />
                {recovering ? 'Recovering…' : 'Recover'}
              </Button>
            )}
          </div>
        </div>
      ) : isWaiting ? (
        <div
          className={cn(
            'flex min-h-[360px] flex-1 items-center justify-center rounded-xl border bg-muted/15 p-6 text-xs text-muted-foreground',
            cardClassName
          )}
          data-slot={connectingSlot}
          role="status"
        >
          <div className="inline-flex items-center gap-2">
            <Loader2Icon className="size-4 animate-spin" />
            <span>{connectingLabel}</span>
          </div>
        </div>
      ) : null}
      <EditorContent
        aria-label={ariaLabel}
        className={cn(
          contentClassName,
          (isBlockingStop || isWaiting) && 'sr-only'
        )}
        readOnly={isUnservable || undefined}
      />
    </div>
  );
}
