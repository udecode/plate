import type { AnyEditor, Editor, Value } from '../../interfaces/editor';
import { loopbackTransport } from './loopback';
import { memoryStorage } from './memory-storage';
import {
  createSyncServer as createInternalSyncServer,
  type SyncAccess,
  type SyncConnect,
  type SyncConnection,
  type SyncConnectionSnapshot,
  type SyncConnectRequest,
  type SyncGrant,
  type SyncMigrateContext,
  type SyncPeerMatch,
  type SyncRequest,
  type SyncServer,
  type SyncServerEditorView,
  type SyncServerOptions as InternalSyncServerOptions,
  type SyncServerRunResult,
} from './server';
import type {
  Checkpoint,
  CheckpointMeta,
  DeletedIdRecord,
  ReceiptKey,
  ScopeRecord,
  Settlement,
  StoredEntry,
  StoredReceipt,
  StoredRoom,
  StoredSnapshot,
  SyncRoomUpdateResult,
  SyncSchemaUpdate,
  SyncSettleResult,
  SyncStorage,
  SyncStorageConflict,
  SyncStorageExpected,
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
  V extends Value = Value,
  TPlugins extends readonly unknown[] = readonly [],
  TEditor extends AnyEditor = Editor<V, TPlugins>,
> = Omit<InternalSyncServerOptions<V, TPlugins, TEditor>, 'authored'>;

/**
 * Creates the server authority for collaborative sync rooms. Auto-discovers
 * `authored()` capability from the room editor when installed.
 */
export const createSyncServer = <TEditor extends AnyEditor = Editor>(
  options: SyncServerOptions<Value, readonly [], TEditor>
): SyncServer<TEditor> => createInternalSyncServer(options);

export {
  loopbackTransport,
  memoryStorage,
  parseSyncUpgradeProtocol,
  SYNC_WEBSOCKET_PROTOCOL,
  webSocketHandler,
};

export type {
  Checkpoint,
  CheckpointMeta,
  DeletedIdRecord,
  ReceiptKey,
  ScopeRecord,
  Settlement,
  StoredEntry,
  StoredReceipt,
  StoredRoom,
  StoredSnapshot,
  SyncAccess,
  SyncConnect,
  SyncConnection,
  SyncConnectionSnapshot,
  SyncConnectRequest,
  SyncGrant,
  SyncMigrateContext,
  SyncPeerMatch,
  SyncRequest,
  SyncRoomUpdateResult,
  SyncSchemaUpdate,
  SyncServer,
  SyncServerEditorView,
  SyncServerRunResult,
  SyncSettleResult,
  SyncStorage,
  SyncStorageConflict,
  SyncStorageExpected,
  SyncStorageInit,
  SyncStorageLimits,
  SyncUpgradeProtocol,
  SyncWebSocketLike,
  WriterMark,
};
