import type { AnyEditor, Editor, Value } from '../../interfaces/editor';
import {
  SYNC_MAX_PRESENCE_META_BYTES,
  type SyncPresenceMeta,
  type SyncWirePoint,
  type SyncWireSelection,
} from '../wire/presence';
import {
  SYNC_MAX_EVENT_BYTES,
  type SyncDocumentSnapshot,
  type SyncJoinRefusal,
  type SyncReceipt,
  type SyncRoomEvent,
  type SyncSubmitRefusal,
} from '../wire/protocol';
import { SYNC_MAX_ENTRY_META_BYTES } from './grant';
import { loopbackTransport } from './loopback';
import { memoryStorage } from './memory-storage';
import {
  createSyncServer as createInternalSyncServer,
  type SyncAccess,
  type SyncAdmitContext,
  type SyncAdmitDecision,
  type SyncBeforeCompactContext,
  type SyncBroadcastMatch,
  type SyncConnect,
  type SyncConnectedPeer,
  type SyncConnection,
  type SyncConnectionSnapshot,
  type SyncConnectRequest,
  type SyncDelegatedActor,
  type SyncGetDocumentOptions,
  type SyncGrant,
  type SyncLensContext,
  type SyncMigrateContext,
  type SyncPeerMatch,
  type SyncProjectedConnectionCursor,
  type SyncRefusedEvent,
  type SyncRequest,
  type SyncServer,
  type SyncServerEditorView,
  type SyncServerOptions as InternalSyncServerOptions,
  type SyncServerPresenceInput,
  type SyncServerPresenceOptions,
  type SyncServerRunResult,
  type SyncServerTurnOptions,
  type SyncSettledEvent,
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
> = Omit<
  InternalSyncServerOptions<V, TPlugins, TEditor>,
  'authored' | 'presenceLeaseHost'
>;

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
  SYNC_MAX_ENTRY_META_BYTES,
  SYNC_MAX_EVENT_BYTES,
  SYNC_MAX_PRESENCE_META_BYTES,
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
  SyncAdmitContext,
  SyncAdmitDecision,
  SyncBeforeCompactContext,
  SyncBroadcastMatch,
  SyncConnect,
  SyncConnectedPeer,
  SyncConnection,
  SyncConnectionSnapshot,
  SyncConnectRequest,
  SyncDelegatedActor,
  SyncDocumentSnapshot,
  SyncGetDocumentOptions,
  SyncGrant,
  SyncJoinRefusal,
  SyncLensContext,
  SyncMigrateContext,
  SyncPeerMatch,
  SyncPresenceMeta,
  SyncProjectedConnectionCursor,
  SyncReceipt,
  SyncRefusedEvent,
  SyncRequest,
  SyncRoomEvent,
  SyncRoomUpdateResult,
  SyncSchemaUpdate,
  SyncServer,
  SyncServerEditorView,
  SyncServerPresenceInput,
  SyncServerPresenceOptions,
  SyncServerRunResult,
  SyncServerTurnOptions,
  SyncSettledEvent,
  SyncSettleResult,
  SyncStorage,
  SyncStorageConflict,
  SyncStorageExpected,
  SyncStorageInit,
  SyncStorageLimits,
  SyncSubmitRefusal,
  SyncUpgradeProtocol,
  SyncWebSocketLike,
  SyncWirePoint,
  SyncWireSelection,
  WriterMark,
};
