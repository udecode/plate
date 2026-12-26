import type { DocumentValue } from '../../core';
import { createAsyncQueue } from '../e2ee/utf8';
import {
  createSyncServer,
  type SyncAdmitCallOptions,
  type SyncAdmitResult,
  type SyncServer,
  type SyncServerOptions,
  SyncServerRoom,
  type SyncServerRoomOptions,
} from '../server/runtime';
import type { WireEnvelopeV4 } from '../wire';
import {
  type RoomState,
  type SqliteRoomStorage,
  sqliteStorage,
} from './sqlite';
import { assertValidRoomName } from './sqlite-schema';
import { SyncRoomHost, type SyncRoomHostOptions } from './sync-room-host';

export {
  BLIND_RELAY_PROTOCOL,
  type BlindRelayAuthorizeContext,
  type BlindRelayAuthorizedSession,
  BlindRelayRoomHost,
  type BlindRelayRoomHostOptions,
  type BlindRelaySocketAttachment,
  type BlindRelaySocketLike,
} from './blind-relay';
export {
  appendOnlySqliteStorage,
  type AppendOnlySqliteStorageOptions,
  type DurableStorageLike,
} from './blind-relay-storage';
export {
  type RoomCheckpoint,
  type RoomSocket,
  type RoomState,
  type RoomStorage,
  type SqliteRoomLogEntry,
  type SqliteRoomStorage,
  sqliteStorage,
  type SqlValue,
} from './sqlite';
export { SyncRoomHost, type SyncRoomHostOptions } from './sync-room-host';

/** Options accepted by `syncRoom` for a Cloudflare Durable Object room controller. */
export interface SyncRoomOptions extends SyncServerRoomOptions {
  readonly initialDocument?: DocumentValue;
  readonly roomName?: string;
  readonly state: RoomState;
  readonly storage?: SqliteRoomStorage;
}

/** Options accepted by class-factory `syncRoom(options)` returning a Durable Object constructor. */
export type SyncRoomClassOptions<TEditor = unknown> = Omit<
  SyncServerOptions,
  'storage' | 'unload'
> &
  SyncRoomHostOptions<SyncServer<TEditor>> & {
    readonly state?: undefined;
  };

/** Durable Object room facade binding `SyncServerRoom` to `sqliteStorage`. */
export interface SyncRoomHandle {
  readonly admit: (
    envelope: WireEnvelopeV4,
    options?: SyncAdmitCallOptions
  ) => Promise<SyncAdmitResult>;
  readonly getSnapshot: (
    options?: SyncAdmitCallOptions
  ) => Promise<{ readonly revision: number; readonly value: DocumentValue }>;
  readonly roomName: string;
  readonly saveCheckpoint: () => Promise<void>;
  readonly storage: SqliteRoomStorage;
}

/** Creates a Cloudflare Durable Object sync room handle (with `state`) or Durable Object class (without `state`). */
export function syncRoom(options: SyncRoomOptions): SyncRoomHandle;
export function syncRoom<TEditor = unknown>(
  options: SyncRoomClassOptions<TEditor>
): new (state: RoomState, env?: unknown) => SyncRoomHost<SyncServer<TEditor>>;
export function syncRoom<TEditor = unknown>(
  options: SyncRoomClassOptions<TEditor> | SyncRoomOptions
):
  | SyncRoomHandle
  | (new (
      state: RoomState,
      env?: unknown
    ) => SyncRoomHost<SyncServer<TEditor>>) {
  if (!('state' in options) || options.state === undefined) {
    const {
      allowedOrigins,
      maxMessageBytes,
      onOutboxPending,
      ...serverOptions
    } = options;
    const hostOptions: SyncRoomHostOptions<SyncServer<TEditor>> | undefined =
      allowedOrigins !== undefined ||
      maxMessageBytes !== undefined ||
      onOutboxPending !== undefined
        ? {
            ...(allowedOrigins !== undefined && { allowedOrigins }),
            ...(maxMessageBytes !== undefined && { maxMessageBytes }),
            ...(onOutboxPending !== undefined && { onOutboxPending }),
          }
        : undefined;
    return class SyncRoom extends SyncRoomHost<SyncServer<TEditor>> {
      constructor(state: RoomState, _env?: unknown) {
        super(
          state,
          () => {
            const roomName = state.id.name ?? 'default';
            const storage = sqliteStorage(roomName, state.storage);
            return {
              server: createSyncServer<TEditor>({
                ...serverOptions,
                room: roomName,
                storage,
                unload: 'host',
              }),
              storage,
            };
          },
          hostOptions
        );
      }
    };
  }

  const roomName = options.roomName ?? options.state.id.name ?? '';
  assertValidRoomName(roomName);
  const store =
    options.storage ?? sqliteStorage(roomName, options.state.storage);
  const fallback: DocumentValue = options.initialDocument ?? { children: [] };
  let room: SyncServerRoom | null = null;
  const enqueue = createAsyncQueue();

  const ensureLoaded = async (): Promise<SyncServerRoom> => {
    if (room) return room;
    const [cp, stored] = await Promise.all([
      store.loadCheckpoint(roomName),
      store.loadRoom(roomName),
    ]);
    const baseDoc =
      cp !== null || (stored !== null && stored.revision > 0)
        ? (stored?.document ?? fallback)
        : fallback;
    room = new SyncServerRoom(baseDoc, {
      ...options,
      ...(stored?.epoch && { epoch: stored.epoch }),
      initialLog: stored?.log ?? [],
      initialRevision: stored?.revision ?? 0,
      room: roomName,
    });
    return room;
  };

  return {
    admit: (envelope, callOptions) =>
      enqueue(async () => {
        const active = await ensureLoaded();
        const prevRev = active.getRevision();
        const res = await active.admitAsync(envelope, callOptions);
        if (res.accepted && res.committed && active.getRevision() !== prevRev) {
          try {
            await store.appendSteps(roomName, [res.committed]);
          } catch (error) {
            room = null;
            throw error;
          }
        }
        return res;
      }),
    getSnapshot: (callOptions) =>
      enqueue(async () => {
        const active = await ensureLoaded();
        return active.getSnapshot(callOptions);
      }),
    roomName,
    saveCheckpoint: () =>
      enqueue(async () => {
        const active = await ensureLoaded();
        const persisted = active.getPersistedState();
        await store.saveCheckpoint(roomName, {
          at: Date.now(),
          document: persisted.value,
          version: persisted.revision,
        });
      }),
    storage: store,
  };
}
