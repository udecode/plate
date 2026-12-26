'use client';

import { type Editor, SyncApiPort, SyncApiResolverPort } from 'platejs';
import * as React from 'react';

export type OptionalSyncStatus = Readonly<{
  access?: string;
  connection: string;
  decide?: boolean;
  unsent: number;
}>;

type SyncApiLike = Readonly<{
  status: () => OptionalSyncStatus;
  subscribeStatus: (listener: () => void) => () => void;
}>;

const DEFAULT_SYNC_STATUS: OptionalSyncStatus = Object.freeze({
  connection: 'idle',
  unsent: 0,
});

const SYNC_STOPPED_REASONS = new Set(
  'access-revoked ahead auth closed epoch error invalid manual open-failed protocol protocol-mismatch room room-deleted size unservable'.split(
    ' '
  )
);

const noopSubscribe = () => () => {};
const getDefaultStatus = () => DEFAULT_SYNC_STATUS;

/** Resolves the installed sync API via core ports without importing `platejs/sync`. */
export function getOptionalSyncApi(editor?: Editor | null): SyncApiLike | null {
  if (!editor) return null;
  const resolved =
    editor.getPort?.(SyncApiResolverPort)?.(editor) ??
    editor.getPort?.(SyncApiPort) ??
    null;

  return resolved &&
    typeof resolved === 'object' &&
    'status' in resolved &&
    typeof (resolved as SyncApiLike).status === 'function' &&
    'subscribeStatus' in resolved &&
    typeof (resolved as SyncApiLike).subscribeStatus === 'function'
    ? (resolved as SyncApiLike)
    : null;
}

/** Subscribes to sync connection and access state when `SyncPlugin` is installed. */
export function useOptionalSyncStatus(
  editor?: Editor | null
): OptionalSyncStatus {
  const api = getOptionalSyncApi(editor);
  const subscribe = React.useCallback(
    (listener: () => void) =>
      api ? api.subscribeStatus(listener) : noopSubscribe(),
    [api]
  );
  const getSnapshot = React.useCallback(
    () => (api ? api.status() : DEFAULT_SYNC_STATUS),
    [api]
  );

  return React.useSyncExternalStore(subscribe, getSnapshot, getDefaultStatus);
}

/** Structural check for sync commit refusals without importing `platejs/sync`. */
export function isSyncRefusal(value: unknown): value is Readonly<{
  reason:
    | 'sync-decide-denied'
    | 'sync-opening'
    | 'sync-read-only'
    | 'sync-stopped';
  stoppedReason?: string;
}> {
  if (!value || typeof value !== 'object') return false;
  const { reason, stoppedReason } = value as {
    reason?: unknown;
    stoppedReason?: unknown;
  };

  return (
    reason === 'sync-opening' ||
    reason === 'sync-read-only' ||
    reason === 'sync-decide-denied' ||
    (reason === 'sync-stopped' &&
      typeof stoppedReason === 'string' &&
      SYNC_STOPPED_REASONS.has(stoppedReason))
  );
}
