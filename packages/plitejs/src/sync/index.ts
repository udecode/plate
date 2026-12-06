import {
  webSocketTransport as internalWebSocketTransport,
  type WebSocketTransportOptions,
} from './client/websocket';
import type { SyncTransport } from './wire/transport';

/**
 * Connects a sync client over a browser or standard WebSocket using the
 * `editor-sync.1` subprotocol, delivering auth tokens inside protocol v2
 * `hello` and `reauth` frames.
 */
export const webSocketTransport = (
  options: WebSocketTransportOptions
): SyncTransport => internalWebSocketTransport(options);

export type { SyncAccess } from '../core/authored-runtime';
export type { DocumentChangeJson } from '../core/change/document-change';
export type { SyncLocks } from './client/claim';
export type { SyncKeptItem } from './client/client';
export type { KeptReason } from './client/outbox';
export type { SyncRemoteCursor, SyncRemotePointer } from './client/presence';
export type {
  SyncKeptAction,
  SyncKeptRefusal,
  SyncKeptResult,
} from './client/recovery';
export { createWebLocks } from './client/storage-outbox';
export type { WebSocketTransportOptions } from './client/websocket';
export {
  isSyncRefusal,
  sync,
  type SyncApi,
  type SyncConnectionState,
  type SyncDelegatedActorMatcher,
  type SyncPlugin,
  type SyncPluginOptions,
  type SyncRefusal,
  type SyncStatus,
  type SyncStoppedReason,
} from './plugin';
export {
  SYNC_MAX_PRESENCE_META_BYTES,
  SYNC_MAX_PRESENCE_SURFACE_LENGTH,
  type SyncPresenceMeta,
  type SyncPresencePointer,
} from './wire/presence';
export type { SyncDocumentSnapshot, SyncRoomEvent } from './wire/protocol';
export type { StorageAdapter } from './wire/storage-adapter';
export type { SyncTokenResult, SyncTransport } from './wire/transport';
