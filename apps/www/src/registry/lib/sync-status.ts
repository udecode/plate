'use client';

import {
  type Editor,
  getPluginStore,
  hasPlugin,
  type StateStore,
} from 'platejs';
import * as React from 'react';

export type OptionalSyncStatus = Readonly<{
  access?: string;
  connection: string;
  decide?: boolean;
  error?: string | null;
  pending?: number;
  unsent: number;
}>;

type SyncStoreShape = Readonly<{
  access?: string;
  connection?: string;
  decide?: boolean;
  error?: string | null;
  pending?: number;
}>;

type SyncApiLike = Readonly<{
  status: () => OptionalSyncStatus;
  subscribeStatus: (listener: () => void) => () => void;
}>;

const DEFAULT_SYNC_STATUS: OptionalSyncStatus = Object.freeze({
  connection: 'idle',
  unsent: 0,
});

const SYNC_STOPPED_REASONS = new Set([
  'access',
  'bad-writer',
  'expired',
  'out-of-step',
  'replaced',
  'schema-mismatch',
  'too-large',
  'unauthorized',
  'writer-mismatch',
]);

const noopSubscribe = () => () => {};
const getDefaultStatus = () => DEFAULT_SYNC_STATUS;

const readStoreStatus = (
  store: StateStore<SyncStoreShape>
): OptionalSyncStatus => {
  const state = store.get();
  const pending = typeof state.pending === 'number' ? state.pending : 0;

  return {
    ...(typeof state.access === 'string' ? { access: state.access } : {}),
    connection:
      typeof state.connection === 'string' ? state.connection : 'idle',
    ...(typeof state.decide === 'boolean' ? { decide: state.decide } : {}),
    ...(state.error !== undefined ? { error: state.error } : {}),
    pending,
    unsent: pending,
  };
};

/** Resolves the installed sync status store without importing `platejs/sync`. */
export function getOptionalSyncApi(editor?: Editor | null): SyncApiLike | null {
  if (!editor || !hasPlugin(editor, 'sync')) return null;
  const store = getPluginStore(editor, 'sync') as StateStore<SyncStoreShape>;
  let cachedRaw = store.get();
  let cachedStatus = readStoreStatus(store);

  return {
    status: () => {
      const next = store.get();
      if (next !== cachedRaw) {
        cachedRaw = next;
        cachedStatus = readStoreStatus(store);
      }
      return cachedStatus;
    },
    subscribeStatus: (listener) => store.subscribe(() => listener()),
  };
}

/** Subscribes to sync connection and access state when `SyncPlugin` is installed. */
export function useOptionalSyncStatus(
  editor?: Editor | null
): OptionalSyncStatus {
  const api = React.useMemo(() => getOptionalSyncApi(editor), [editor]);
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
  code?: string;
  reason:
    | 'sync-decide-denied'
    | 'sync-opening'
    | 'sync-read-only'
    | 'sync-stopped';
  stoppedReason?: string;
}> {
  if (!value || typeof value !== 'object') return false;
  const { code, reason, stoppedReason } = value as {
    code?: unknown;
    reason?: unknown;
    stoppedReason?: unknown;
  };

  return (
    code === 'sync-decide-denied' ||
    code === 'sync-read-only' ||
    reason === 'sync-opening' ||
    reason === 'sync-read-only' ||
    reason === 'sync-decide-denied' ||
    (reason === 'sync-stopped' &&
      typeof stoppedReason === 'string' &&
      SYNC_STOPPED_REASONS.has(stoppedReason))
  );
}
