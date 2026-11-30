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
export type { SyncPersistenceMode } from './client/browser';
export { clearSyncCache } from './client/cache';
export type { SyncKeptItem } from './client/client';
export type { KeptReason } from './client/outbox';
export type { SyncRemoteCursor } from './client/presence';
export type {
  SyncKeptAction,
  SyncKeptRefusal,
  SyncKeptResult,
} from './client/recovery';
export type { WebSocketTransportOptions } from './client/websocket';
export {
  sync,
  type SyncApi,
  type SyncConnectionState,
  type SyncPlugin,
  type SyncPluginOptions,
  type SyncStatus,
  type SyncStoppedReason,
} from './plugin';
export {
  SYNC_MAX_PRESENCE_META_BYTES,
  type SyncPresenceMeta,
} from './wire/presence';
export type { SyncDocumentSnapshot, SyncRoomEvent } from './wire/protocol';
export type { SyncTokenResult, SyncTransport } from './wire/transport';
