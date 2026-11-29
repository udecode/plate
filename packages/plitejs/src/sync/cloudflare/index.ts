import type { Value } from '../../interfaces/editor';
import type { SyncServerOptions } from '../server/index';
import type { RoomSocket, RoomState, RoomStorage, SqlValue } from './platform';
import { SyncRoomHost, syncRoom as createSyncRoom } from './room';
import { sqliteStorage } from './storage';

/** Public options for `syncRoom`. */
export type SyncRoomOptions<
  V extends Value,
  TPlugins extends readonly unknown[],
> = Omit<SyncServerOptions<V, TPlugins>, 'storage'>;

/**
 * Creates a Cloudflare Durable Object class backed by SQLite storage and
 * hibernatable WebSockets for one collaborative sync room.
 */
export const syncRoom = <V extends Value, TPlugins extends readonly unknown[]>(
  options: SyncRoomOptions<V, TPlugins>
): new (state: RoomState, env: unknown) => SyncRoomHost =>
  createSyncRoom(options);

export { sqliteStorage, SyncRoomHost };
export type { RoomSocket, RoomState, RoomStorage, SqlValue };
