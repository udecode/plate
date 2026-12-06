import type { AnyEditor, Editor, Value } from '../../interfaces/editor';
import type { SyncServer, SyncServerOptions } from '../server/index';
import type { RoomSocket, RoomState, RoomStorage, SqlValue } from './platform';
import {
  SyncRoomHost,
  type SyncRoomHostOptions,
  syncRoom as createSyncRoom,
} from './room';
import { sqliteStorage } from './storage';

/** Public options for `syncRoom`, derived from public `SyncServerOptions`. */
export type SyncRoomOptions<
  V extends Value = Value,
  TPlugins extends readonly unknown[] = readonly [],
  TEditor extends AnyEditor = Editor<V, TPlugins>,
> = Omit<SyncServerOptions<V, TPlugins, TEditor>, 'storage' | 'unload'> &
  SyncRoomHostOptions<SyncServer<TEditor>>;

/**
 * Creates a Cloudflare Durable Object class backed by SQLite storage and
 * hibernatable WebSockets for one collaborative sync room.
 */
export const syncRoom = <
  V extends Value = Value,
  TPlugins extends readonly unknown[] = readonly [],
  TEditor extends AnyEditor = Editor<V, TPlugins>,
>(
  options: SyncRoomOptions<V, TPlugins, TEditor>
): new (state: RoomState, env: unknown) => SyncRoomHost<SyncServer<TEditor>> =>
  createSyncRoom(options);

export {
  type AppendOnlySqliteStorageOptions,
  appendOnlySqliteStorage,
  BLIND_RELAY_PROTOCOL,
  type BlindRelayAuthorizeContext,
  type BlindRelayAuthorizedSession,
  blindRelayRoom,
  BlindRelayRoomHost,
  type BlindRelayRoomHostOptions,
  type BlindRelayRoomOptions,
  type BlindRelaySocketAttachment,
} from './blind-relay';
export { sqliteStorage, SyncRoomHost };
export type {
  RoomSocket,
  RoomState,
  RoomStorage,
  SqlValue,
  SyncRoomHostOptions,
};
