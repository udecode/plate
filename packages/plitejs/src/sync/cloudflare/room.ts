import type { AnyEditor, Editor, Value } from '../../interfaces/editor';
import {
  createSyncServer,
  type SyncConnect,
  type SyncConnection,
  type SyncConnectionSnapshot,
  type SyncServer,
  type SyncServerHostHooks,
  type SyncServerOptions as InternalSyncServerOptions,
} from '../server/server';
import type { SyncStorage } from '../server/storage';
import {
  parseSyncUpgradeProtocol,
  SYNC_WEBSOCKET_PROTOCOL,
} from '../server/websocket';
import type { SyncPresencePeerState } from '../wire/presence';
import { SYNC_CLOSE, SYNC_PING, SYNC_PONG } from '../wire/protocol';
import { type AlarmScheduler, createAlarmScheduler } from './alarm';
import {
  type ConnectionStore,
  coreStateJsonOf,
  createConnectionStore,
} from './connections';
import type { RoomSocket, RoomState } from './platform';
import {
  hasSqliteWakeWork,
  readSqliteOutboxPending,
  sqliteStorage,
} from './storage';

declare const WebSocketPair: new () => { 0: unknown; 1: RoomSocket };
declare const WebSocketRequestResponsePair:
  | (new (
      request: string,
      response: string
    ) => Readonly<{ request: string; response: string }>)
  | undefined;

const PRESENCE_FLUSH_MS = 2000;
const META_SYNC_ALARM = 'sync_alarm';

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

/** Options for `SyncRoomHost` alarm-driven outbox draining. */
export type SyncRoomHostOptions<TServer> = Readonly<{
  onOutboxPending?: (
    context: Readonly<{ room: string; server: TServer }>
  ) => Promise<void> | void;
}>;

type SyncRoomServerFactory<TServer> = (
  hooks: SyncServerHostHooks
) => Readonly<{ server: TServer; storage: SyncStorage }>;

/**
 * Runs a sync room's connections on a Durable Object's hibernatable sockets.
 * Each socket keeps only a tiny `{ peer, version: 2 }` attachment (`< 128 B`),
 * while durable grant/connection state lives in `sync_connections` and durable
 * actor leases, outbox intents, and projection cursors live in `sqliteStorage`.
 */
export class SyncRoomHost<
  TServer extends Readonly<{ connect: SyncConnect }> = SyncServer,
> {
  /** Authoritative room server for calling `broadcast`, `listPeers`, `setPresence`, `listActorLeases`, `claimOutbox`, `ackOutbox`, `readProjectionDelta`, `commitProjectionCursor`, `updateGrant`, `disconnect`, `run`, `update`, and `resetEpoch`. */
  readonly server: TServer;

  readonly #alarms: AlarmScheduler;
  readonly #byPeer = new Map<string, RoomSocket>();
  readonly #connections: ConnectionStore;
  readonly #coreStateByPeer = new Map<string, string>();
  readonly #coreSnapshotByPeer = new Map<
    string,
    Exclude<SyncConnectionSnapshot, { kind: 'closed' }>
  >();
  readonly #dirtyPresence = new Map<string, SyncPresencePeerState | null>();
  readonly #held = new Map<RoomSocket, Held>();
  readonly #onOutboxPending?: (
    context: Readonly<{ room: string; server: TServer }>
  ) => Promise<void> | void;
  #outboxConsecutiveStalls = 0;
  #outboxDirty = false;
  #presenceTimer: ReturnType<typeof setTimeout> | null = null;
  #pruneLeases: ((room: string, now: number) => Promise<void>) | null = null;
  readonly #state: RoomState;
  readonly #storage: SyncStorage | null;

  constructor(
    state: RoomState,
    serverOrFactory: TServer | SyncRoomServerFactory<TServer>,
    hostOptions?: SyncRoomHostOptions<TServer>
  ) {
    this.#state = state;
    this.#connections = createConnectionStore(state.storage);
    this.#alarms = createAlarmScheduler(
      state.storage,
      this.#connections,
      META_SYNC_ALARM
    );
    this.#onOutboxPending = hostOptions?.onOutboxPending;

    if (typeof serverOrFactory === 'function') {
      const created = serverOrFactory({
        onLeaseDeadline: (_room, deadline) => {
          void this.#alarms.ensureAlarm(deadline);
        },
        onOutboxDeadline: (_room, deadline) =>
          this.#onOutboxPending
            ? this.#alarms.ensureAlarm(deadline)
            : undefined,
        onOutboxPending: () => {
          if (!this.#onOutboxPending) return undefined;
          this.#outboxConsecutiveStalls = 0;
          this.#outboxDirty = true;

          return this.#alarms.ensureAlarm(Date.now());
        },
        registerPruner: (prune) => {
          this.#pruneLeases = prune;
        },
      });

      this.server = created.server;
      this.#storage = created.storage;
    } else {
      this.server = serverOrFactory;
      this.#storage = null;
    }

    if (
      typeof state.setWebSocketAutoResponse === 'function' &&
      typeof WebSocketRequestResponsePair === 'function'
    ) {
      state.setWebSocketAutoResponse(
        new WebSocketRequestResponsePair(SYNC_PING, SYNC_PONG)
      );
    }

    const room = state.id.name;
    const now = Date.now();
    const sockets = state.getWebSockets();
    const scheduleWakeReconcile = () => {
      const nextConnectionDeadline =
        sockets.length > 0 ? this.#connections.nextDeadline() : null;
      const needsStorageWake =
        Boolean(room && this.#storage) && hasSqliteWakeWork(state.storage);

      if (!needsStorageWake && nextConnectionDeadline === null) return;

      const reconcile = () =>
        this.#reconcileOnWake(
          room,
          now,
          needsStorageWake,
          nextConnectionDeadline
        );

      if (state.blockConcurrencyWhile) {
        void state.blockConcurrencyWhile(reconcile);
      } else {
        void reconcile();
      }
    };

    if (sockets.length === 0) {
      this.#connections.clearAll();
      scheduleWakeReconcile();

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
          const displaced = this.#byPeer.get(attachment.peer);

          if (displaced && displaced !== socket) {
            const displacedHeld = this.#held.get(displaced);

            if (displacedHeld) {
              this.#removeHeld(displaced, displacedHeld);
              // Keep the shared `sync_connections` row intact for the surviving socket.
              displacedHeld.peer = null;
              displacedHeld.dropped = true;
              try {
                displacedHeld.connection?.close();
              } catch {
                // Ignore close errors during displacement.
              }
            }
            try {
              displaced.close(1011, 'Superseded connection.');
            } catch {
              // Ignore already-closed sockets.
            }
          }
          this.#coreStateByPeer.set(attachment.peer, coreStateJsonOf(restored));
          this.#coreSnapshotByPeer.set(attachment.peer, restored);
          this.#hold(socket, room, restored, attachment.peer);
          if (this.#byPeer.get(attachment.peer) === socket) {
            livePeers.add(attachment.peer);
          }
        } else {
          socket.close(1011, 'The room lost this connection.');
        }
      } else {
        socket.close(1011, 'The room lost this connection.');
      }
    }

    const stalePeers: string[] = [];

    for (const peer of saved.keys()) {
      if (!livePeers.has(peer)) stalePeers.push(peer);
    }
    if (stalePeers.length > 0) {
      this.#connections.removeMany(stalePeers);
    }

    scheduleWakeReconcile();
  }

  /**
   * Enforces pre-hello (`4408`) and grant-expiry (`4401`) deadlines, prunes
   * expired durable actor leases, invokes `onOutboxPending` when pending outbox
   * intents exist, cleans up orphaned rows lacking a live socket, and schedules
   * the next sync alarm without clobbering an earlier subclass alarm.
   */
  async alarm(): Promise<void> {
    const scanStartEpoch = this.#alarms.epoch();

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
        this.#coreSnapshotByPeer.delete(peer);
        this.#dirtyPresence.delete(peer);
      }
    }

    const room = this.#state.id.name;
    let outboxRan = false;
    let outboxMadeProgress = false;
    let alarmErrored = false;

    try {
      if (room) {
        if (this.#pruneLeases) {
          await this.#pruneLeases(room, now);
        } else if (this.#storage) {
          await this.#storage.pruneActorLeases(room, now);
        }

        if (this.#onOutboxPending && this.#storage) {
          // Quarantine expired exhausted leases before counting claimable work.
          await this.#storage.claimOutbox(room, {
            consumer: 'sync-room-alarm-quarantine',
            limit: 1,
            now,
            topics: [],
          });

          const before = readSqliteOutboxPending(this.#state.storage, now);

          if (before && before.claimable > 0) {
            outboxRan = true;
            this.#outboxDirty = false;
            await this.#onOutboxPending({ room, server: this.server });
            const afterNow = Date.now();
            let after = readSqliteOutboxPending(this.#state.storage, afterNow);

            if (after && after.claimable > 0) {
              await this.#storage.claimOutbox(room, {
                consumer: 'sync-room-alarm-quarantine',
                limit: 1,
                now: afterNow,
                topics: [],
              });
              after = readSqliteOutboxPending(this.#state.storage, Date.now());
            }

            const afterClaimable = after?.claimable ?? 0;

            outboxMadeProgress =
              afterClaimable < before.claimable ||
              (after?.oldestDueAt ?? null) !== before.oldestDueAt;
            if (outboxMadeProgress || afterClaimable === 0) {
              this.#outboxConsecutiveStalls = 0;
            }
          }
        }
      }
    } catch (error) {
      alarmErrored = true;
      throw error;
    } finally {
      await this.#alarms.rearmAfterAlarm(
        now,
        async () => {
          const nextConnection = this.#connections.nextDeadline();
          const nextLease =
            room && this.#storage
              ? await this.#storage.nextLeaseDeadline(room)
              : null;
          const nextOutbox = await this.#nextOutboxAlarmDeadline(
            room,
            Date.now(),
            { alarmErrored, outboxMadeProgress, outboxRan }
          );
          const candidates = [nextConnection, nextLease, nextOutbox].filter(
            (value): value is number => value !== null
          );

          return candidates.length === 0 ? null : Math.min(...candidates);
        },
        scanStartEpoch
      );
    }
  }

  fetch(request: Request): Response | Promise<Response> {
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

  async #reconcileOnWake(
    room: string | undefined,
    now: number,
    needsStorageWake: boolean,
    nextConnectionDeadline: number | null
  ): Promise<void> {
    try {
      if (nextConnectionDeadline !== null) {
        await this.#alarms.ensureAlarm(nextConnectionDeadline);
      }
      if (!needsStorageWake || !room || !this.#storage) return;

      if (this.#pruneLeases) {
        await this.#pruneLeases(room, now);
      } else {
        await this.#storage.pruneActorLeases(room, now);
      }
      const nextLease = await this.#storage.nextLeaseDeadline(room);

      if (nextLease !== null) {
        await this.#alarms.ensureAlarm(nextLease);
      }
      if (this.#onOutboxPending) {
        const nextOutbox = await this.#nextOutboxAlarmDeadline(room, now);

        if (nextOutbox !== null) {
          await this.#alarms.ensureAlarm(nextOutbox);
        }
      }
    } catch {
      // Best-effort wake reconciliation; never crash DO construction.
    }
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
      this.#coreSnapshotByPeer.delete(held.peer);
      this.#dirtyPresence.delete(held.peer);
    }
  }

  #cleanupSocket(
    socket: RoomSocket,
    held: Held,
    code?: number,
    reason?: string
  ) {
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
    if (held.peer !== null) {
      this.#connections.remove(held.peer);
      held.peer = null;
    }
  }

  #drop(socket: RoomSocket) {
    const held = this.#held.get(socket);

    if (!held) return;

    held.dropped = true;
    this.#removeHeld(socket, held);
    held.connection?.close();
    if (held.peer !== null) {
      this.#connections.remove(held.peer);
      held.peer = null;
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

        held.peer = null;
        if (this.#byPeer.get(peer) === socket) {
          this.#byPeer.delete(peer);
        }
        this.#dirtyPresence.delete(peer);
        this.#coreStateByPeer.delete(peer);
        this.#coreSnapshotByPeer.delete(peer);
        this.#connections.remove(peer);
      }

      return;
    }

    const { peer } = snapshot;

    if (held.peer !== peer) {
      if (held.peer !== null) {
        if (this.#byPeer.get(held.peer) === socket) {
          this.#byPeer.delete(held.peer);
        }
        this.#coreStateByPeer.delete(held.peer);
        this.#coreSnapshotByPeer.delete(held.peer);
        this.#dirtyPresence.delete(held.peer);
        this.#connections.remove(held.peer);
      }
      held.peer = peer;
      held.attached = false;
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

    const prevSnapshot = this.#coreSnapshotByPeer.get(peer);
    const sameCoreFastPath =
      prevSnapshot !== undefined &&
      prevSnapshot.kind === 'joined' &&
      snapshot.kind === 'joined' &&
      prevSnapshot.admittedForSchema === snapshot.admittedForSchema &&
      prevSnapshot.epoch === snapshot.epoch &&
      prevSnapshot.grant === snapshot.grant &&
      prevSnapshot.installing === snapshot.installing &&
      prevSnapshot.protocol === snapshot.protocol &&
      prevSnapshot.refused === snapshot.refused &&
      prevSnapshot.schema === snapshot.schema &&
      prevSnapshot.lensCursor === undefined &&
      snapshot.lensCursor === undefined;

    if (!sameCoreFastPath) {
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
        this.#coreSnapshotByPeer.set(peer, snapshot);
        this.#dirtyPresence.delete(peer);

        if (deadline !== null) {
          void this.#alarms.ensureAlarm(deadline);
        }

        return;
      }

      this.#coreSnapshotByPeer.set(peer, snapshot);
    }

    if (snapshot.kind !== 'joined') return;

    // Core grant/state is unchanged: trail presence-only updates by 2 s in one transaction.
    this.#dirtyPresence.set(peer, snapshot.presence);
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

  async #nextOutboxAlarmDeadline(
    room: string | undefined,
    now: number,
    alarmInfo?: Readonly<{
      alarmErrored: boolean;
      outboxMadeProgress: boolean;
      outboxRan: boolean;
    }>
  ): Promise<number | null> {
    if (!room || !this.#onOutboxPending || !this.#storage) return null;

    const dirty = this.#outboxDirty;

    this.#outboxDirty = false;

    const snap = readSqliteOutboxPending(this.#state.storage, now);
    const futureDeadline = await this.#storage.nextOutboxDeadline(room, now);
    let next: number | null =
      futureDeadline !== null && futureDeadline > now ? futureDeadline : null;

    if (snap && snap.claimable > 0) {
      let retryAt = now;

      if (!dirty && (alarmInfo?.outboxRan || alarmInfo?.alarmErrored)) {
        if (alarmInfo.outboxMadeProgress && !alarmInfo.alarmErrored) {
          this.#outboxConsecutiveStalls = 0;
          retryAt = now + 50;
        } else {
          const backoffMs = Math.min(
            60_000,
            1000 * 2 ** Math.min(this.#outboxConsecutiveStalls, 6)
          );

          this.#outboxConsecutiveStalls += 1;
          retryAt = now + backoffMs;
        }
      }

      next = next === null ? retryAt : Math.min(next, retryAt);
    }

    return next;
  }
}

export type InternalSyncRoomOptions<
  V extends Value = Value,
  TPlugins extends readonly unknown[] = readonly [],
  TEditor extends AnyEditor = Editor<V, TPlugins>,
> = Omit<
  InternalSyncServerOptions<V, TPlugins, TEditor>,
  'storage' | 'unload'
> &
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
  options: InternalSyncRoomOptions<V, TPlugins, TEditor>
): new (
  state: RoomState,
  env: unknown
) => SyncRoomHost<SyncServer<TEditor>> => {
  const { onOutboxPending, ...serverOptions } = options;

  return class SyncRoom extends SyncRoomHost<SyncServer<TEditor>> {
    constructor(state: RoomState) {
      super(
        state,
        (hostHooks) => {
          const storage = sqliteStorage(state.id.name ?? '', state.storage);

          return {
            server: createSyncServer({
              ...serverOptions,
              hostHooks,
              storage,
              unload: 'host',
            }),
            storage,
          };
        },
        onOutboxPending ? { onOutboxPending } : undefined
      );
    }
  };
};
