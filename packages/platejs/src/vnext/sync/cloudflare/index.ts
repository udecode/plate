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
import { trustSyncRoomGrant } from '../server/room';
import type { WireEnvelopeV4 } from '../wire';
import {
  assertValidRoomName,
  type RoomSocket,
  type RoomState,
  type SqliteRoomStorage,
  sqliteStorage,
  utf8ByteLength,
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

const DEFAULT_MAX_MESSAGE_BYTES = 1024 * 1024;
const MAX_ATTACHMENT_SCOPE_BYTES = 1024;

/** Options for `SyncRoomHost` origin validation, payload caps, and alarm-driven outbox draining. */
export interface SyncRoomHostOptions<TServer = SyncServer> {
  readonly allowedOrigins?:
    | readonly string[]
    | ((origin: string, request: Request) => boolean);
  readonly maxMessageBytes?: number;
  readonly onOutboxPending?: (
    context: Readonly<{ room: string; server: TServer }>
  ) => Promise<void> | void;
}

type SyncRoomServerFactory<TServer> = (
  hooks: Readonly<Record<string, unknown>>
) => Readonly<{ server: TServer; storage?: SyncStorage }>;

interface SyncSocketAttachment {
  readonly actorId?: string;
  readonly decide?: boolean;
  readonly expiresAt?: number;
  readonly peer: string;
  readonly role?: SyncAccess;
  readonly room: string;
  readonly scope?: Readonly<Record<string, unknown>>;
  readonly version: 3;
}

interface SocketAuthState {
  readonly actorId?: string;
  readonly grant?: SyncGrant;
  readonly peerId: string;
  readonly role?: SyncAccess;
  readonly room: string;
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

function isOriginAllowed(
  origin: string,
  request: Request,
  allowedOrigins: SyncRoomHostOptions['allowedOrigins']
): boolean {
  if (allowedOrigins) {
    return typeof allowedOrigins === 'function'
      ? Boolean(allowedOrigins(origin, request))
      : allowedOrigins.includes(origin);
  }
  try {
    return origin === new URL(request.url).origin;
  } catch {
    return false;
  }
}

function boundScope(
  scope: unknown
): Readonly<Record<string, unknown>> | undefined {
  if (!scope || typeof scope !== 'object' || Array.isArray(scope)) {
    return undefined;
  }
  try {
    if (utf8ByteLength(JSON.stringify(scope)) <= MAX_ATTACHMENT_SCOPE_BYTES) {
      return scope as Readonly<Record<string, unknown>>;
    }
  } catch {
    // Ignore unserializable scope
  }
  return undefined;
}

function collectHeaders(request: Request): Record<string, string> {
  const out: Record<string, string> = {};
  request.headers.forEach((value, key) => {
    out[key] = value;
  });
  return out;
}

/**
 * Runtime Durable Object base host for collaborative sync rooms.
 * Subclassed directly by Space/Paper (`class DocumentRoom extends SyncRoomHost<SyncServer<...>>`).
 */
export class SyncRoomHost<
  TServer extends Readonly<{
    admit?: SyncServer['admit'];
    authorize?: SyncServer['authorize'];
    connect?: SyncServer['connect'];
    disconnect?: SyncServer['disconnect'];
    getRoom?: SyncServer['getRoom'];
    listPeers?: SyncServer['listPeers'];
  }> = SyncServer,
> {
  readonly server: TServer;

  readonly #allowedOrigins?: SyncRoomHostOptions<TServer>['allowedOrigins'];
  readonly #authBySocket = new Map<RoomSocket, SocketAuthState>();
  readonly #closedSockets = new WeakSet<RoomSocket>();
  readonly #disconnectBySocket = new Map<RoomSocket, () => void>();
  readonly #maxMessageBytes: number;
  readonly #onOutboxPending?: SyncRoomHostOptions<TServer>['onOutboxPending'];
  readonly #peerIdBySocket = new Map<RoomSocket, string>();
  readonly #state: RoomState;

  constructor(
    state: RoomState,
    serverOrFactory: TServer | SyncRoomServerFactory<TServer>,
    hostOptions?: SyncRoomHostOptions<TServer>
  ) {
    this.#state = state;
    this.#allowedOrigins = hostOptions?.allowedOrigins;
    this.#onOutboxPending = hostOptions?.onOutboxPending;
    this.#maxMessageBytes =
      hostOptions?.maxMessageBytes !== undefined &&
      Number.isFinite(hostOptions.maxMessageBytes)
        ? Math.max(1, Math.floor(hostOptions.maxMessageBytes))
        : DEFAULT_MAX_MESSAGE_BYTES;

    this.server =
      typeof serverOrFactory === 'function'
        ? serverOrFactory({}).server
        : serverOrFactory;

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
    const requiresAuth = typeof this.server?.authorize === 'function';
    for (const socket of existingSockets) {
      const restored = room ? this.#readSocketAuth(socket, room) : null;
      if (!restored || (requiresAuth && !restored.grant)) {
        this.#closeSocket(socket, 4001, 'Unauthorized socket.');
        continue;
      }
      this.#attachSocket(socket, restored);
    }
  }

  #persistAttachment(socket: RoomSocket, auth: SocketAuthState): void {
    const scope = boundScope(auth.grant?.scope);
    const payload: SyncSocketAttachment = {
      ...(auth.actorId !== undefined ? { actorId: auth.actorId } : {}),
      ...(auth.grant?.decide !== undefined
        ? { decide: auth.grant.decide }
        : {}),
      ...(auth.grant?.expiresAt !== undefined
        ? { expiresAt: auth.grant.expiresAt }
        : {}),
      peer: auth.peerId,
      ...(auth.role !== undefined ? { role: auth.role } : {}),
      room: auth.room,
      ...(scope !== undefined ? { scope } : {}),
      version: 3,
    };
    socket.serializeAttachment(payload);
  }

  #clearAttachment(socket: RoomSocket): void {
    try {
      socket.serializeAttachment(null);
    } catch {
      // Ignore already-closed socket attachment clear errors.
    }
  }

  #closeSocket(socket: RoomSocket, code?: number, reason?: string): void {
    this.#closedSockets.add(socket);
    this.#clearAttachment(socket);
    this.#dropSocket(socket);
    try {
      socket.close(code, reason);
    } catch {
      // Ignore already-closed sockets.
    }
  }

  #readSocketAuth(
    socket: RoomSocket,
    expectedRoom: string
  ): SocketAuthState | null {
    if (this.#closedSockets.has(socket)) return null;
    const cached = this.#authBySocket.get(socket);
    if (cached) {
      if (cached.room !== expectedRoom) return null;
      if (
        cached.grant?.expiresAt !== undefined &&
        (!Number.isFinite(cached.grant.expiresAt) ||
          Date.now() >= cached.grant.expiresAt)
      ) {
        return null;
      }
      return cached;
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
    const expiresAt =
      typeof raw.expiresAt === 'number' && Number.isFinite(raw.expiresAt)
        ? raw.expiresAt
        : undefined;
    if (expiresAt !== undefined && Date.now() >= expiresAt) {
      return null;
    }
    const actorId =
      typeof raw.actorId === 'string' && raw.actorId.length > 0
        ? raw.actorId
        : undefined;
    const role = isValidRole(raw.role) ? raw.role : undefined;
    const scope = boundScope(raw.scope);
    const grant: SyncGrant | undefined =
      actorId !== undefined && role !== undefined
        ? trustSyncRoomGrant({
            access: role,
            actor: actorId,
            ...(typeof raw.decide === 'boolean' ? { decide: raw.decide } : {}),
            ...(expiresAt !== undefined ? { expiresAt } : {}),
            room: expectedRoom,
            ...(scope !== undefined ? { scope } : {}),
          })
        : undefined;

    const restored: SocketAuthState = {
      ...(actorId !== undefined ? { actorId } : {}),
      ...(grant !== undefined ? { grant } : {}),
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
        this.#closedSockets.add(socket);
        this.#clearAttachment(socket);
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
      onGrantUpdate: (nextGrant) => {
        if (this.#closedSockets.has(socket)) return;
        const trusted = trustSyncRoomGrant({
          ...nextGrant,
          room: nextGrant.room ?? auth.room,
        });
        const nextAuth: SocketAuthState = {
          actorId: trusted.actor,
          grant: trusted,
          peerId: auth.peerId,
          role: trusted.access,
          room: auth.room,
        };
        this.#authBySocket.set(socket, nextAuth);
        try {
          this.#persistAttachment(socket, nextAuth);
        } catch {
          // Ignore attachment persistence errors on closing sockets.
        }
      },
      room: auth.room,
      send: (msg) => {
        try {
          socket.send(typeof msg === 'string' ? msg : JSON.stringify(msg));
        } catch {
          this.#closeSocket(socket);
        }
      },
    });
    this.#disconnectBySocket.set(socket, disconnect);
  }

  #dropSocket(socket: RoomSocket): void {
    this.#closedSockets.add(socket);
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

  async fetch(request: Request): Promise<Response> {
    if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket') {
      return new Response(null, { status: 426 });
    }
    const room = this.#state?.id?.name;
    if (!room) {
      return new Response(null, { status: 400 });
    }

    const origin = request.headers.get('origin');
    if (origin && !isOriginAllowed(origin, request, this.#allowedOrigins)) {
      return new Response('Origin forbidden', { status: 403 });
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

    let verifiedGrant: SyncGrant | undefined;
    if (typeof this.server?.authorize === 'function') {
      let resolved: SyncGrant | null = null;
      try {
        resolved = await this.server.authorize({
          headers: collectHeaders(request),
          room,
          ...(token ? { token } : {}),
        });
      } catch {
        resolved = null;
      }
      if (
        !resolved ||
        typeof resolved.actor !== 'string' ||
        resolved.actor.length === 0 ||
        !isValidRole(resolved.access)
      ) {
        return new Response('Unauthorized', { status: 401 });
      }
      if (
        resolved.expiresAt !== undefined &&
        (!Number.isFinite(resolved.expiresAt) ||
          Date.now() >= resolved.expiresAt)
      ) {
        return new Response('Unauthorized', { status: 401 });
      }
      if (resolved.room !== undefined && resolved.room !== room) {
        return new Response('Forbidden', { status: 403 });
      }
      verifiedGrant = trustSyncRoomGrant({ ...resolved, room });
    }

    if (typeof WebSocketPair !== 'function') {
      return new Response('WebSocketPair unavailable', { status: 501 });
    }

    const pair = new WebSocketPair();
    const client = pair[0];
    const socket = pair[1];
    const peerId = createUniquePeerId();

    const auth: SocketAuthState = {
      ...(verifiedGrant ? { actorId: verifiedGrant.actor } : {}),
      ...(verifiedGrant ? { grant: verifiedGrant } : {}),
      peerId,
      ...(verifiedGrant ? { role: verifiedGrant.access } : {}),
      room,
    };

    try {
      this.#state.acceptWebSocket(socket);
      this.#persistAttachment(socket, auth);
    } catch {
      this.#closeSocket(socket, 1011, 'Attachment persistence failed.');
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
    if (this.#closedSockets.has(socket)) return;
    const byteLength =
      typeof data === 'string' ? utf8ByteLength(data) : data.byteLength;
    if (byteLength > this.#maxMessageBytes) {
      this.#closeSocket(socket, 1009, 'Message too large.');
      return;
    }
    if (typeof data !== 'string') return;
    if (data === 'ping') {
      socket.send('pong');
      return;
    }
    const room = this.#state?.id?.name;
    if (!room || typeof this.server?.admit !== 'function') return;

    const auth = this.#readSocketAuth(socket, room);
    if (!auth || (typeof this.server.authorize === 'function' && !auth.grant)) {
      this.#closeSocket(socket, 4003, 'Unauthorized socket.');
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
      };
      const res = await this.server.admit(
        room,
        msg as unknown as WireEnvelopeV4,
        callOpts
      );
      if (!this.#closedSockets.has(socket)) {
        socket.send(JSON.stringify({ result: res, type: 'ack' }));
      }
    }
  }

  webSocketClose(socket: RoomSocket): void {
    this.#closeSocket(socket);
  }

  webSocketError(socket: RoomSocket): void {
    this.#closeSocket(socket);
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
    const stored = await store.loadRoom(roomName);
    room = new SyncServerRoom(stored?.document ?? fallback, {
      ...options,
      ...(stored?.epoch ? { epoch: stored.epoch } : {}),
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
