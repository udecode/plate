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
export {
  evaluateMutationBudget,
  measureMutationBudget,
  mutationBudgetRefusalCode,
  tightestMutationBudget,
  validateMutationBudget,
  type MeasureMutationBudgetOptions,
  type MutationBudget,
  type MutationBudgetLimit,
  type MutationBudgetResult,
  type MutationBudgetSchema,
  type MutationBudgetUsage,
  type MutationBudgetViolation,
} from '../core/mutation-budget';
export type { SyncLocks } from './client/claim';
export type { SyncKeptItem } from './client/client';
export {
  coordinatedSyncTransport,
  type CoordinatedSyncTransportOptions,
} from './client/coordinated-transport';
export type { KeptReason } from './client/outbox';
export type {
  SyncRemoteCursor,
  SyncRemotePointer,
  SyncRemoteRecordSelection,
  SyncRemoteReservation,
  SyncRemoteViewport,
} from './client/presence';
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
  SYNC_MAX_LEASE_BLOCKS,
  SYNC_MAX_LEASE_RANGES,
  SYNC_MAX_LEASE_RESERVATION_BYTES,
  SYNC_MAX_PRESENCE_BYTES,
  SYNC_MAX_PRESENCE_ID_LENGTH,
  SYNC_MAX_PRESENCE_META_BYTES,
  SYNC_MAX_PRESENCE_PEER_ID_LENGTH,
  SYNC_MAX_PRESENCE_RECORD_IDS,
  SYNC_MAX_PRESENCE_RECORD_SELECTION_BYTES,
  SYNC_MAX_PRESENCE_SURFACE_LENGTH,
  type SyncLeaseConflict,
  type SyncLeaseMode,
  type SyncLeaseRange,
  type SyncLeaseReservation,
  type SyncPresenceMeta,
  type SyncPresencePointer,
  type SyncPresenceViewport,
  type SyncWireRecordSelection,
} from './wire/presence';
export { createMemoryLocks } from './wire/locks';
export {
  createMemoryMultiTabHub,
  createMultiTabCoordinator,
  createMultiTabWorkerHost,
} from './wire/multi-tab-coordinator';
export {
  mountMultiTabSocket,
  type MountMultiTabSocketOptions,
  SYNC_MAX_MUX_CHANNELS,
  SYNC_MUX_PREFIX,
  webSocketMuxDial,
} from './wire/multi-tab-mux';
export {
  type CreateMultiTabCoordinatorOptions,
  type CreateMultiTabWorkerHostOptions,
  type MemoryMultiTabHub,
  type MessagePortEventLike,
  type MessagePortLike,
  type MultiTabChannel,
  type MultiTabCoordinator,
  MultiTabCoordinatorError,
  type MultiTabCoordinatorErrorCode,
  type MultiTabCoordinatorStatus,
  type MultiTabEpochCounter,
  type MultiTabMessage,
  type MultiTabMode,
  type MultiTabMuxDial,
  type MultiTabMuxSocket,
  type MultiTabPeerEntry,
  type MultiTabResourceHost,
  type MultiTabRole,
  type MultiTabWorkerHost,
  type SharedWorkerLike,
} from './wire/multi-tab-types';
export type { SyncDocumentSnapshot, SyncRoomEvent } from './wire/protocol';
export {
  type DocumentBlockBatch,
  type DocumentBlockQuery,
  type DocumentBlockRange,
  type DocumentSkeleton,
  type DocumentSkeletonBlock,
  type ExtractDocumentSkeletonOptions,
  extractDocumentSkeleton,
  type HydratedDocumentBlock,
} from './wire/skeleton';
export type { StorageAdapter } from './wire/storage-adapter';
export type {
  SyncClock,
  SyncTokenResult,
  SyncTransport,
} from './wire/transport';
