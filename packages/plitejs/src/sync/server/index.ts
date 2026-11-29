import type { Value } from '../../interfaces/editor';
import { loopbackTransport } from './loopback';
import { memoryStorage } from './memory-storage';
import {
  createSyncServer as createInternalSyncServer,
  type SyncConnect,
  type SyncConnection,
  type SyncConnectionSnapshot,
  type SyncGrant,
  type SyncRequest,
  type SyncServerOptions as InternalSyncServerOptions,
} from './server';
import type {
  Checkpoint,
  DeletedIdRecord,
  ReceiptKey,
  ScopeRecord,
  Settlement,
  StoredEntry,
  StoredReceipt,
  StoredRoom,
  SyncStorage,
  SyncStorageInit,
  SyncStorageLimits,
  WriterMark,
} from './storage';
import {
  parseSyncUpgradeProtocol,
  SYNC_WEBSOCKET_PROTOCOL,
  type SyncUpgradeProtocol,
  type SyncWebSocketLike,
  webSocketHandler,
} from './websocket';

/** Public options for `createSyncServer`. */
export type SyncServerOptions<
  V extends Value,
  TPlugins extends readonly unknown[],
> = Omit<
  InternalSyncServerOptions<V, TPlugins>,
  'authored' | 'checkpointEvery' | 'unload'
>;

/**
 * Creates the server authority for collaborative sync rooms. Auto-discovers
 * `authored()` capability from the room editor when installed.
 */
export const createSyncServer = <
  V extends Value,
  TPlugins extends readonly unknown[],
>(
  options: SyncServerOptions<V, TPlugins>
) => createInternalSyncServer(options);

export {
  loopbackTransport,
  memoryStorage,
  parseSyncUpgradeProtocol,
  SYNC_WEBSOCKET_PROTOCOL,
  webSocketHandler,
};

export type {
  Checkpoint,
  DeletedIdRecord,
  ReceiptKey,
  ScopeRecord,
  Settlement,
  StoredEntry,
  StoredReceipt,
  StoredRoom,
  SyncConnect,
  SyncConnection,
  SyncConnectionSnapshot,
  SyncGrant,
  SyncRequest,
  SyncStorage,
  SyncStorageInit,
  SyncStorageLimits,
  SyncUpgradeProtocol,
  SyncWebSocketLike,
  WriterMark,
};
