import type { DocumentValue } from '../../core';
import {
  parseSyncUpgradeProtocol,
  type ServerAdmissionResult,
  type SyncAccess,
  type SyncAdmitCallOptions,
  type SyncGrant,
  type SyncServer,
  type SyncServerCallOptions,
  SyncServerRoom,
  type SyncServerRoomOptions,
  type SyncStorage,
} from '../server';
import type { WireEnvelopeV4 } from '../wire';
import {
  assertValidRoomName,
  type RoomSocket,
  type RoomState,
  type SqliteRoomStorage,
  sqliteStorage,
} from './sqlite';

export * from './blind-relay';
export {
  CloudflareSyncRoomAdapter,
  type DurableStorageLike,
} from './kv-adapter';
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

declare const WebSocketPair:
  | (new () => { 0: unknown; 1: RoomSocket })
  | undefined;
declare const WebSocketRequestResponsePair:
  | (new (
      request: string,
      response: string
    ) => Readonly<{ request: string; response: string }>)
  | undefined;

/** Options for `SyncRoomHost` alarm-driven outbox draining. */
export interface SyncRoomHostOptions<TServer = SyncServer> {
  readonly onOutboxPending?: (
    context: Readonly<{ room: string; server: TServer }>
  ) => Promise<void> | void;
}

type SyncRoomServerFactory<TServer> = (
  hooks: Readonly<Record<string, unknown>>
) => Readonly<{ server: TServer; storage?: SyncStorage }>;

interface SyncSocketAttachment {
  readonly actorId?: string;
  readonly peer: string;
  readonly role?: SyncAccess;
  readonly room: string;
  readonly version: 3;
}

interface SocketAuthState {
  readonly actorId?: string;
  readonly grant?: SyncGrant;
  readonly peerId: string;
  readonly role?: SyncAccess;
  readonly room: string;
  readonly token?: string;
}

function createUniquePeerId(): string {
  const cryptoObj = globalThis.crypto as
    | { randomUUID?: () => string }
    | undefined;
  if (typeof cryptoObj?.randomUUID === 'function') {
    return `peer_${cryptoObj.randomUUID()}`;
  }
  return `peer_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
}

function isValidRole(value: unknown): value is SyncAccess {
  return value === 'edit' || value === 'read' || value === 'suggest';
}

/**
 * Runtime Durable Object base host for collaborative sync rooms.
 * Subclassed directly by Space/Paper (`class DocumentRoom extends SyncRoomHost<SyncServer<...>>`).
 */
export class SyncRoomHost<
  TServer extends Readonly<{
    admit?: SyncServer['admit'];
    connect?: SyncServer['connect'];
    disconnect?: SyncServer['disconnect'];
    getRoom?: SyncServer['getRoom'];
    listPeers?: SyncServer['listPeers'];
  }> = SyncServer,
> {
  readonly server: TServer;

  readonly #authBySocket = new Map<RoomSocket, SocketAuthState>();
  readonly #disconnectBySocket = new Map<RoomSocket, () => void>();
  readonly #onOutboxPending?: SyncRoomHostOptions<TServer>['onOutboxPending'];
  readonly #peerIdBySocket = new Map<RoomSocket, string>();
  readonly #state: RoomState;

  constructor(
    state: RoomState,
    serverOrFactory: TServer | SyncRoomServerFactory<TServer>,
    hostOptions?: SyncRoomHostOptions<TServer>
  ) {
    this.#state = state;
    this.#onOutboxPending = hostOptions?.onOutboxPending;

    if (typeof serverOrFactory === 'function') {
      const created = serverOrFactory({});
      this.server = created.server;
    } else {
      this.server = serverOrFactory;
    }

    if (
      typeof state?.setWebSocketAutoResponse === 'function' &&
      typeof WebSocketRequestResponsePair === 'function'
    ) {
      state.setWebSocketAutoResponse(
        new WebSocketRequestResponsePair('ping', 'pong')
      );
    }

    const room = state?.id?.name ?? '';
    const existingSockets =
      typeof state?.getWebSockets === 'function' ? state.getWebSockets() : [];
    for (const socket of existingSockets) {
      const restored = this.#readSocketAuth(socket, room);
      if (room && restored) {
        this.#attachSocket(socket, restored);
      }
    }
  }

  #persistAttachment(socket: RoomSocket, auth: SocketAuthState): void {
    const payload: SyncSocketAttachment = {
      ...(auth.actorId !== undefined ? { actorId: auth.actorId } : {}),
      peer: auth.peerId,
      ...(auth.role !== undefined ? { role: auth.role } : {}),
      room: auth.room,
      version: 3,
    };
    socket.serializeAttachment(payload);
  }

  #readSocketAuth(
    socket: RoomSocket,
    expectedRoom: string
  ): SocketAuthState | null {
    const cached = this.#authBySocket.get(socket);
    if (cached) {
      return cached.room === expectedRoom ? cached : null;
    }
    const raw = socket.deserializeAttachment?.() as
      | Readonly<Record<string, unknown>>
      | null
      | undefined;
    if (
      !raw ||
      typeof raw !== 'object' ||
      typeof raw.peer !== 'string' ||
      raw.peer.length === 0
    ) {
      return null;
    }
    if (
      typeof raw.room === 'string' &&
      raw.room.length > 0 &&
      raw.room !== expectedRoom
    ) {
      return null;
    }
    const actorId =
      typeof raw.actorId === 'string' && raw.actorId.length > 0
        ? raw.actorId
        : undefined;
    const role = isValidRole(raw.role) ? raw.role : undefined;
    const restored: SocketAuthState = {
      ...(actorId !== undefined ? { actorId } : {}),
      ...(actorId !== undefined && role !== undefined
        ? { grant: { access: role, actor: actorId, room: expectedRoom } }
        : {}),
      peerId: raw.peer,
      ...(role !== undefined ? { role } : {}),
      room: expectedRoom,
    };
    this.#authBySocket.set(socket, restored);
    return restored;
  }

  #attachSocket(socket: RoomSocket, auth: SocketAuthState): void {
    this.#peerIdBySocket.set(socket, auth.peerId);
    this.#authBySocket.set(socket, auth);
    if (typeof this.server?.connect !== 'function') return;
    const disconnect = this.server.connect({
      close: () => {
        this.#authBySocket.delete(socket);
        this.#disconnectBySocket.delete(socket);
        this.#peerIdBySocket.delete(socket);
        try {
          socket.close();
        } catch {
          // Ignore already-closed sockets.
        }
      },
      ...(auth.grant ? { grant: auth.grant } : {}),
      id: auth.peerId,
      room: auth.room,
      send: (msg) => {
        try {
          socket.send(typeof msg === 'string' ? msg : JSON.stringify(msg));
        } catch {
          this.#dropSocket(socket);
        }
      },
      ...(auth.token ? { token: auth.token } : {}),
    });
    this.#disconnectBySocket.set(socket, disconnect);
  }

  #dropSocket(socket: RoomSocket): void {
    const disconnect = this.#disconnectBySocket.get(socket);
    this.#authBySocket.delete(socket);
    this.#disconnectBySocket.delete(socket);
    this.#peerIdBySocket.delete(socket);
    if (disconnect) {
      try {
        disconnect();
      } catch {
        // Ignore disconnect callback errors.
      }
    }
  }

  async alarm(): Promise<void> {
    const room = this.#state?.id?.name;
    if (room && this.#onOutboxPending) {
      await this.#onOutboxPending({ room, server: this.server });
    }
  }

  fetch(request: Request): Response | Promise<Response> {
    if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket') {
      return new Response(null, { status: 426 });
    }
    const room = this.#state?.id?.name;
    if (!room) {
      return new Response(null, { status: 400 });
    }

    const parsed = parseSyncUpgradeProtocol(
      request.headers.get('sec-websocket-protocol')
    );
    const authHeader = request.headers.get('authorization');
    const token =
      parsed.token ??
      (authHeader?.startsWith('Bearer ')
        ? authHeader.slice('Bearer '.length).trim() || null
        : null);
    if (typeof WebSocketPair !== 'function') {
      return new Response('WebSocketPair unavailable', { status: 501 });
    }

    const pair = new WebSocketPair();
    const client = pair[0];
    const socket = pair[1];
    const peerId = createUniquePeerId();

    const auth: SocketAuthState = {
      peerId,
      room,
      ...(token ? { token } : {}),
    };

    try {
      this.#state.acceptWebSocket(socket);
      this.#persistAttachment(socket, auth);
    } catch {
      this.#dropSocket(socket);
      try {
        socket.close(1011, 'Attachment persistence failed.');
      } catch {
        // Ignore close errors.
      }
      return new Response('Attachment persistence failed', { status: 500 });
    }

    this.#attachSocket(socket, auth);

    const headers: Record<string, string> = {};
    if (parsed.protocol) {
      headers['Sec-WebSocket-Protocol'] = parsed.protocol;
    }
    const init: ResponseInit & { webSocket: unknown } = {
      headers,
      status: 101,
      webSocket: client,
    };
    return new Response(null, init);
  }

  async webSocketMessage(
    socket: RoomSocket,
    data: ArrayBuffer | string
  ): Promise<void> {
    if (typeof data !== 'string') return;
    if (data === 'ping') {
      socket.send('pong');
      return;
    }
    const room = this.#state?.id?.name;
    if (!room || typeof this.server?.admit !== 'function') return;

    const auth = this.#readSocketAuth(socket, room);
    if (!auth) {
      try {
        socket.close(4003, 'Unauthorized socket.');
      } catch {
        // Ignore close errors.
      }
      return;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(data);
    } catch {
      return;
    }
    if (!parsed || typeof parsed !== 'object') return;
    const msg = parsed as Record<string, unknown>;
    if (msg.version === 4 && typeof msg.actorId === 'string') {
      const boundActorId = auth.actorId ?? auth.grant?.actor;
      if (boundActorId !== undefined && msg.actorId !== boundActorId) {
        const currentRev =
          typeof this.server.getRoom === 'function'
            ? this.server.getRoom(room).getRevision()
            : 0;
        socket.send(
          JSON.stringify({
            result: {
              accepted: false,
              reason: 'actor-mismatch',
              revision: currentRev,
            },
            type: 'ack',
          })
        );
        return;
      }

      const callOpts: SyncServerCallOptions = {
        ...(boundActorId !== undefined ? { actorId: boundActorId } : {}),
        ...(auth.grant !== undefined ? { grant: auth.grant } : {}),
        room,
        ...(auth.token !== undefined ? { token: auth.token } : {}),
      };
      const res = await this.server.admit(
        room,
        msg as unknown as WireEnvelopeV4,
        callOpts
      );
      socket.send(JSON.stringify({ result: res, type: 'ack' }));
    }
  }

  webSocketClose(socket: RoomSocket): void {
    try {
      socket.close();
    } catch {
      // Ignore already-closed sockets.
    }
    this.#dropSocket(socket);
  }

  webSocketError(socket: RoomSocket): void {
    this.#dropSocket(socket);
  }
}

/** Options accepted by `syncRoom` for a Cloudflare Durable Object room controller. */
export interface SyncRoomOptions extends SyncServerRoomOptions {
  readonly initialDocument?: DocumentValue;
  readonly roomName?: string;
  readonly state: RoomState;
  readonly storage?: SqliteRoomStorage;
}

/** Durable Object room facade binding `SyncServerRoom` to `sqliteStorage`. */
export interface SyncRoomHandle {
  readonly admit: (
    envelope: WireEnvelopeV4,
    options?: SyncAdmitCallOptions
  ) => Promise<ServerAdmissionResult>;
  readonly getSnapshot: (
    options?: SyncAdmitCallOptions
  ) => Promise<{ readonly revision: number; readonly value: DocumentValue }>;
  readonly roomName: string;
  readonly saveCheckpoint: () => Promise<void>;
  readonly storage: SqliteRoomStorage;
}

/** Creates a Cloudflare Durable Object sync room backed by `SyncServerRoom` and `sqliteStorage`. */
export function syncRoom(options: SyncRoomOptions): SyncRoomHandle {
  const roomName = options.roomName ?? options.state.id.name ?? '';
  assertValidRoomName(roomName);
  const store =
    options.storage ?? sqliteStorage(roomName, options.state.storage);
  const fallback: DocumentValue = options.initialDocument ?? { children: [] };
  let room: SyncServerRoom | null = null;
  let queue: Promise<unknown> = Promise.resolve();

  const enqueue = <T>(fn: () => Promise<T>): Promise<T> => {
    const task = queue.then(fn);
    queue = task.then(
      () => undefined,
      () => undefined
    );
    return task;
  };

  const ensureLoaded = async (): Promise<SyncServerRoom> => {
    if (room) return room;
    const cp = await store.loadCheckpoint(roomName);
    const tail = await store.loadStepsSince(roomName, cp?.version ?? 0);
    room = new SyncServerRoom(cp?.document ?? fallback, {
      ...options,
      initialLog: tail,
      initialRevision: cp?.version ?? 0,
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
