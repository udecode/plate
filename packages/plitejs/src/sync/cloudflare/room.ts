import type { AnyEditor, Editor, Value } from '../../interfaces/editor';
import {
  createSyncServer,
  hydrateSyncServerPresenceLeases,
  pruneSyncServerPresenceLeases,
  type SyncConnect,
  type SyncConnection,
  type SyncConnectionSnapshot,
  type SyncServer,
  type SyncServerOptions as InternalSyncServerOptions,
} from '../server/server';
import type { SyncStorage } from '../server/storage';
import {
  parseSyncUpgradeProtocol,
  SYNC_WEBSOCKET_PROTOCOL,
} from '../server/websocket';
import type { SyncPresencePeerState } from '../wire/presence';
import { SYNC_CLOSE, SYNC_PING, SYNC_PONG } from '../wire/protocol';
import {
  type ConnectionStore,
  coreStateJsonOf,
  createConnectionStore,
} from './connections';
import type { RoomSocket, RoomState } from './platform';
import { sqliteStorage } from './storage';

declare const WebSocketPair: new () => { 0: unknown; 1: RoomSocket };
declare const WebSocketRequestResponsePair:
  | (new (
      request: string,
      response: string
    ) => Readonly<{ request: string; response: string }>)
  | undefined;

const PRESENCE_FLUSH_MS = 2000;
const META_SYNC_ALARM = 'sync_alarm';
const META_EXTERNAL_ALARM = 'external_alarm';

type Attachment = Readonly<{
  peer: string;
  version: 2;
}>;

type Held = {
  attached: boolean;
  connection: SyncConnection | null;
  dropped: boolean;
  peer: string | null;
};

const answer = (status: number) => new Response(null, { status });
const ROOM_LEASE_ALARM_HOOKS = new WeakMap<
  object,
  (deadline: number) => void
>();

const roomLeaseHookKeyOf = (server: object): object => {
  const candidate = (server as { setPresence?: unknown }).setPresence;

  return typeof candidate === 'function' ? candidate : server;
};

/**
 * Runs a sync room's connections on a Durable Object's hibernatable sockets.
 * Each socket keeps only a tiny `{ peer, version: 2 }` attachment (`< 128 B`),
 * while durable grant, state, deadline, and presence data live in the private
 * DO SQLite `sync_connections` and `sync_presence_leases` tables.
 */
export class SyncRoomHost<
  TServer extends Readonly<{ connect: SyncConnect }> = SyncServer,
> {
  /** Authoritative room server for calling `broadcast`, `listPeers`, `setPresence`, `updateGrant`, `disconnect`, `run`, `update`, and `resetEpoch`. */
  readonly server: TServer;

  #alarmChain: Promise<void> = Promise.resolve();
  readonly #byPeer = new Map<string, RoomSocket>();
  readonly #connections: ConnectionStore;
  readonly #coreStateByPeer = new Map<string, string>();
  readonly #dirtyPresence = new Map<string, SyncPresencePeerState | null>();
  readonly #held = new Map<RoomSocket, Held>();
  #presenceTimer: ReturnType<typeof setTimeout> | null = null;
  readonly #state: RoomState;

  constructor(state: RoomState, server: TServer) {
    this.server = server;
    this.#state = state;
    this.#connections = createConnectionStore(state.storage);

    if (
      typeof state.setWebSocketAutoResponse === 'function' &&
      typeof WebSocketRequestResponsePair === 'function'
    ) {
      state.setWebSocketAutoResponse(
        new WebSocketRequestResponsePair(SYNC_PING, SYNC_PONG)
      );
    }

    const room = state.id.name;

    ROOM_LEASE_ALARM_HOOKS.set(roomLeaseHookKeyOf(server), (deadline) => {
      void this.#ensureAlarm(deadline);
    });

    const now = Date.now();
    const persistedLeases = room ? this.#connections.loadLeases() : [];

    if (room && persistedLeases.length > 0) {
      hydrateSyncServerPresenceLeases(server, room, persistedLeases);
    }

    const sockets = state.getWebSockets();

    if (sockets.length === 0) {
      this.#connections.clearAll();
      if (room && persistedLeases.length > 0) {
        this.#connections.pruneExpiredLeases(now);
        void pruneSyncServerPresenceLeases(server, room, now);
        const nextLease = this.#connections.nextLeaseDeadline();

        if (nextLease !== null) {
          void this.#ensureAlarm(nextLease);
        }
      }

      return;
    }

    const saved = this.#connections.loadAll();
    const livePeers = new Set<string>();

    for (const socket of sockets) {
      const attachment = socket.deserializeAttachment() as Attachment | null;

      if (
        attachment?.version === 2 &&
        typeof attachment.peer === 'string' &&
        room
      ) {
        const restored = saved.get(attachment.peer);

        if (restored && restored.kind !== 'closed') {
          livePeers.add(attachment.peer);
          this.#coreStateByPeer.set(attachment.peer, coreStateJsonOf(restored));
          this.#hold(socket, room, restored, attachment.peer);
        } else {
          socket.close(1011, 'The room lost this connection.');
        }
      } else {
        socket.close(1011, 'The room lost this connection.');
      }
    }

    if (room && persistedLeases.length > 0) {
      if (persistedLeases.some((lease) => lease.expiresAt <= now)) {
        this.#connections.pruneExpiredLeases(now);
        void pruneSyncServerPresenceLeases(server, room, now);
      }
      const nextLease = this.#connections.nextLeaseDeadline();

      if (nextLease !== null) {
        void this.#ensureAlarm(nextLease);
      }
    }

    const stalePeers: string[] = [];

    for (const peer of saved.keys()) {
      if (!livePeers.has(peer)) stalePeers.push(peer);
    }
    if (stalePeers.length > 0) {
      this.#connections.removeMany(stalePeers);
    }
  }

  /**
   * Enforces pre-hello (`4408`) and grant-expiry (`4401`) deadlines, cleans up
   * orphaned rows lacking a live socket, and schedules the next sync alarm
   * without ever clearing or overwriting an earlier subclass alarm.
   */
  async alarm(): Promise<void> {
    this.#flushDirtyPresence();

    const now = Date.now();
    const dueRows = this.#connections.due(now);
    const orphaned: string[] = [];

    for (const row of dueRows) {
      const socket = this.#byPeer.get(row.peer);
      const held = socket ? this.#held.get(socket) : undefined;

      if (socket && held) {
        const code =
          row.kind === 'pending' ? SYNC_CLOSE.timeout : SYNC_CLOSE.unauthorized;
        const reason =
          row.kind === 'pending' ? 'Hello timed out.' : 'Grant expired.';

        this.#cleanupSocket(socket, held, code, reason);
      } else {
        orphaned.push(row.peer);
      }
    }

    if (orphaned.length > 0) {
      this.#connections.removeMany(orphaned);
      for (const peer of orphaned) {
        this.#coreStateByPeer.delete(peer);
        this.#dirtyPresence.delete(peer);
      }
    }

    this.#connections.pruneExpiredLeases(now);
    const room = this.#state.id.name;

    if (room) {
      await pruneSyncServerPresenceLeases(this.server, room, now);
    }

    await this.#rearmAfterAlarm(now);
  }

  fetch(request: Request): Response {
    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
      return answer(426);
    }
    const room = this.#state.id.name;

    if (!room) return answer(400);

    const parsed = parseSyncUpgradeProtocol(request);

    if (!parsed) return answer(401);

    const { 0: client, 1: socket } = new WebSocketPair();

    this.#state.acceptWebSocket(socket);
    this.#hold(socket, room);

    const init: ResponseInit & { webSocket: unknown } = {
      headers: { 'Sec-WebSocket-Protocol': SYNC_WEBSOCKET_PROTOCOL },
      status: 101,
      webSocket: client,
    };

    return new Response(null, init);
  }

  async webSocketMessage(socket: RoomSocket, data: ArrayBuffer | string) {
    if (typeof data !== 'string') return;

    const held = this.#held.get(socket);

    if (!held?.connection) return;

    await held.connection.receive(data);
  }

  /** Before compatibility date 2026-04-07 the platform does not answer the close itself. */
  webSocketClose(socket: RoomSocket) {
    try {
      socket.close();
    } catch {
      // Ignore already-closed sockets.
    }
    this.#drop(socket);
  }

  webSocketError(socket: RoomSocket) {
    this.#drop(socket);
  }

  #hold(
    socket: RoomSocket,
    room: string,
    restored?: SyncConnectionSnapshot,
    restoredPeer?: string
  ) {
    const held: Held = {
      attached: restoredPeer !== undefined,
      connection: null,
      dropped: false,
      peer: restoredPeer ?? null,
    };

    this.#held.set(socket, held);
    if (restoredPeer !== undefined) {
      this.#byPeer.set(restoredPeer, socket);
    }

    const connection = this.server.connect(
      {
        close: (code, reason) => {
          try {
            socket.close(code, reason);
          } catch {
            // Ignore close throws from already-closed sockets.
          }
          this.#removeHeld(socket, held);
        },
        onSnapshot: (snapshot) => {
          this.#onSnapshot(socket, held, snapshot);
        },
        send: (data) => socket.send(data),
      },
      { room },
      restored
    );

    held.connection = connection;
    if (held.dropped) {
      connection.close();
    }
  }

  #removeHeld(socket: RoomSocket, held: Held) {
    this.#held.delete(socket);
    if (held.peer !== null) {
      if (this.#byPeer.get(held.peer) === socket) {
        this.#byPeer.delete(held.peer);
      }
      this.#coreStateByPeer.delete(held.peer);
      this.#dirtyPresence.delete(held.peer);
    }
  }

  #cleanupSocket(
    socket: RoomSocket,
    held: Held,
    code?: number,
    reason?: string
  ) {
    const { peer } = held;

    this.#removeHeld(socket, held);
    held.dropped = true;
    try {
      held.connection?.close();
    } catch {
      // Ignore close errors during alarm cleanup.
    }
    try {
      socket.close(code, reason);
    } catch {
      // Ignore already-closed sockets.
    }
    if (peer !== null) {
      this.#connections.remove(peer);
    }
  }

  #drop(socket: RoomSocket) {
    const held = this.#held.get(socket);

    if (!held) return;
    const { peer } = held;

    held.dropped = true;
    this.#removeHeld(socket, held);
    held.connection?.close();
    if (peer !== null) {
      this.#connections.remove(peer);
    }
  }

  #onSnapshot(
    socket: RoomSocket,
    held: Held,
    snapshot: SyncConnectionSnapshot
  ) {
    if (snapshot.kind === 'closed') {
      if (held.peer !== null) {
        const { peer } = held;

        this.#dirtyPresence.delete(peer);
        this.#coreStateByPeer.delete(peer);
        this.#connections.remove(peer);
      }

      return;
    }

    const { peer } = snapshot;

    if (held.peer !== peer) {
      if (held.peer !== null && this.#byPeer.get(held.peer) === socket) {
        this.#byPeer.delete(held.peer);
      }
      held.peer = peer;
      this.#byPeer.set(peer, socket);
    }

    if (!held.attached) {
      const attachment: Attachment = { peer, version: 2 };

      try {
        socket.serializeAttachment(attachment);
        held.attached = true;
      } catch {
        socket.close(1009, 'The connection outgrew what the room can keep.');
        this.#drop(socket);

        return;
      }
    }

    const nextCoreJson = coreStateJsonOf(snapshot);
    const prevCoreJson = this.#coreStateByPeer.get(peer);

    if (prevCoreJson !== nextCoreJson) {
      let deadline: number | null;

      try {
        deadline = this.#connections.putState(snapshot);
      } catch (error) {
        try {
          socket.close(1011, 'The room failed to persist connection state.');
        } catch {
          // Ignore close throws on already-closed sockets.
        }
        this.#drop(socket);
        throw error;
      }

      this.#coreStateByPeer.set(peer, nextCoreJson);
      this.#dirtyPresence.delete(peer);

      if (deadline !== null) {
        void this.#ensureAlarm(deadline);
      }

      return;
    }

    // Core grant/state is unchanged: trail presence-only updates by 2 s in one transaction.
    this.#dirtyPresence.set(
      peer,
      snapshot.kind === 'joined' ? snapshot.presence : null
    );
    this.#schedulePresenceFlush();
  }

  #schedulePresenceFlush() {
    if (this.#presenceTimer !== null) return;
    this.#presenceTimer = setTimeout(() => {
      this.#presenceTimer = null;
      this.#flushDirtyPresence();
    }, PRESENCE_FLUSH_MS);
  }

  #flushDirtyPresence() {
    if (this.#presenceTimer !== null) {
      clearTimeout(this.#presenceTimer);
      this.#presenceTimer = null;
    }
    if (this.#dirtyPresence.size === 0) return;

    const batch = new Map(this.#dirtyPresence);

    this.#dirtyPresence.clear();
    this.#connections.putPresenceBatch(batch);
  }

  #runAlarmStep(step: () => Promise<void>): Promise<void> {
    const next = this.#alarmChain.then(step, step);

    this.#alarmChain = next.catch(() => {});

    return next;
  }

  #ensureAlarm(deadline: number): Promise<void> {
    if (typeof this.#state.storage.setAlarm !== 'function') {
      return Promise.resolve();
    }

    return this.#runAlarmStep(async () => {
      try {
        const current = await this.#state.storage.getAlarm?.();
        const lastSyncAlarm = this.#connections.getMeta(META_SYNC_ALARM);

        if (
          current !== null &&
          current !== undefined &&
          current !== lastSyncAlarm
        ) {
          // A subclass calling `setAlarm()` replaces its own previous alarm slot.
          this.#connections.setMeta(META_EXTERNAL_ALARM, current);
        }
        if (current === null || current === undefined || deadline < current) {
          await this.#state.storage.setAlarm?.(deadline);
          this.#connections.setMeta(META_SYNC_ALARM, deadline);
        }
      } catch {
        // Best-effort alarm scheduling; never crash a socket message turn.
      }
    });
  }

  #rearmAfterAlarm(now: number): Promise<void> {
    if (typeof this.#state.storage.setAlarm !== 'function') {
      return Promise.resolve();
    }

    return this.#runAlarmStep(async () => {
      try {
        const nextConnection = this.#connections.nextDeadline();
        const nextLease = this.#connections.nextLeaseDeadline();
        const nextSync =
          nextConnection === null
            ? nextLease
            : nextLease === null
              ? nextConnection
              : Math.min(nextConnection, nextLease);
        const lastSyncAlarm = this.#connections.getMeta(META_SYNC_ALARM);
        const savedExternal = this.#connections.getMeta(META_EXTERNAL_ALARM);
        const current = await this.#state.storage.getAlarm?.();
        let futureExternal: number | null = null;

        if (savedExternal !== null && savedExternal > now) {
          futureExternal = savedExternal;
        }
        if (
          current !== null &&
          current !== undefined &&
          current > now &&
          current !== lastSyncAlarm
        ) {
          futureExternal = current;
        }

        if (
          nextSync !== null &&
          (futureExternal === null || nextSync <= futureExternal)
        ) {
          this.#connections.setMeta(META_EXTERNAL_ALARM, futureExternal);
          await this.#state.storage.setAlarm?.(nextSync);
          this.#connections.setMeta(META_SYNC_ALARM, nextSync);
        } else if (futureExternal !== null) {
          await this.#state.storage.setAlarm?.(futureExternal);
          this.#connections.setMeta(META_EXTERNAL_ALARM, null);
          this.#connections.setMeta(META_SYNC_ALARM, null);
        } else {
          this.#connections.setMeta(META_EXTERNAL_ALARM, null);
          this.#connections.setMeta(META_SYNC_ALARM, null);
        }
      } catch {
        // Best-effort alarm scheduling; never crash an alarm turn.
      }
    });
  }
}

export type InternalSyncRoomOptions<
  V extends Value = Value,
  TPlugins extends readonly unknown[] = readonly [],
  TEditor extends AnyEditor = Editor<V, TPlugins>,
> = Omit<
  InternalSyncServerOptions<V, TPlugins, TEditor>,
  'presenceLeaseHost' | 'storage' | 'unload'
>;

export const roomServer = <
  V extends Value = Value,
  TPlugins extends readonly unknown[] = readonly [],
  TEditor extends AnyEditor = Editor<V, TPlugins>,
>(
  state: RoomState,
  options: InternalSyncRoomOptions<V, TPlugins, TEditor>,
  storage: (real: SyncStorage) => SyncStorage = (real) => real
): SyncServer<TEditor> => {
  const connections = createConnectionStore(state.storage);
  let serverKey: object | null = null;
  const server = createSyncServer({
    ...options,
    presenceLeaseHost: {
      clearRoom: () => {
        connections.clearLeases();
      },
      put: (_room, lease) => {
        connections.putLease(lease);
        if (serverKey) {
          ROOM_LEASE_ALARM_HOOKS.get(serverKey)?.(lease.expiresAt);
        }
      },
      remove: (_room, peer) => {
        connections.removeLease(peer);
      },
    },
    storage: storage(sqliteStorage(state.id.name ?? '', state.storage)),
    unload: 'host',
  });

  serverKey = roomLeaseHookKeyOf(server);

  return server;
};

/**
 * A Durable Object class that holds one sync room, named by the object's
 * name, in the object's SQLite storage.
 */
export const syncRoom = <
  V extends Value = Value,
  TPlugins extends readonly unknown[] = readonly [],
  TEditor extends AnyEditor = Editor<V, TPlugins>,
>(
  options: InternalSyncRoomOptions<V, TPlugins, TEditor>
): new (state: RoomState, env: unknown) => SyncRoomHost<SyncServer<TEditor>> =>
  class SyncRoom extends SyncRoomHost<SyncServer<TEditor>> {
    constructor(state: RoomState, _env: unknown) {
      super(state, roomServer(state, options));
    }
  };
