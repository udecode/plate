'use client';

import { cn } from 'cn';
import { RefreshCwIcon } from 'lucide-react';
import { useOptionalEditor } from 'platejs/react';
import { useSyncApi, useSyncStatus } from 'platejs/sync/react';
import * as React from 'react';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';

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
  const destructive =
    stopped || status.connection === 'offline' || (connected && status.stalled);
  const isProtocolStop = stopped && status.stoppedReason === 'protocol';
  const isUnservableStop = stopped && status.stoppedReason === 'unservable';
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
      <Badge
        data-peer-status={status.connection}
        variant={destructive ? 'destructive' : 'secondary'}
      >
        {statusLabel}
      </Badge>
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
