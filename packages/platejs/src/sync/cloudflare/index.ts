import type { DocumentValue } from '../../core';
import { trustSyncRoomGrant } from '../server/room';
import {
  createSyncServer,
  parseSyncUpgradeProtocol,
  resolveDelegatedActorGrant,
  type SyncAccess,
  type SyncAdmitCallOptions,
  type SyncAdmitResult,
  type SyncGrant,
  type SyncPeerConnection,
  type SyncServerConnection,
  type SyncServer,
  type SyncServerCallOptions,
  type SyncServerOptions,
  SyncServerRoom,
  type SyncServerRoomOptions,
  type SyncStorage,
} from '../server/runtime';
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
const PEER_GRANTS_TABLE = '_sync_host_peer_grants';
const ATTACHMENT_PERSISTED_GRANT_KEYS = new Set([
  'access',
  'actor',
  'decide',
  'expiresAt',
  'room',
]);

function assertStrictJsonSerializable(
  value: unknown,
  path: string,
  seen = new Set<object>()
): void {
  if (
    value === null ||
    typeof value === 'boolean' ||
    typeof value === 'string'
  ) {
    return;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new TypeError(
        `SyncRoomHost grant field "${path}" contains non-finite number.`
      );
    }
    return;
  }
  if (typeof value !== 'object') {
    throw new TypeError(
      `SyncRoomHost grant field "${path}" contains non-JSON value (${typeof value}).`
    );
  }
  if (seen.has(value)) {
    throw new TypeError(
      `SyncRoomHost grant field "${path}" contains a circular reference.`
    );
  }
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      for (let i = 0; i < value.length; i += 1) {
        if (value[i] === undefined) {
          throw new TypeError(
            `SyncRoomHost grant field "${path}[${i}]" contains undefined array element.`
          );
        }
        assertStrictJsonSerializable(value[i], `${path}[${i}]`, seen);
      }
      return;
    }
    const proto = Object.getPrototypeOf(value) as unknown;
    if (proto !== Object.prototype && proto !== null) {
      throw new TypeError(
        `SyncRoomHost grant field "${path}" contains non-plain object.`
      );
    }
    if (Object.getOwnPropertySymbols(value).length > 0) {
      throw new TypeError(
        `SyncRoomHost grant field "${path}" contains symbol keys.`
      );
    }
    const record = value as Record<string, unknown>;
    if (typeof record.toJSON === 'function') {
      throw new TypeError(
        `SyncRoomHost grant field "${path}" defines a custom toJSON serializer.`
      );
    }
    for (const [key, propVal] of Object.entries(record)) {
      if (propVal === undefined) continue;
      assertStrictJsonSerializable(propVal, `${path}.${key}`, seen);
    }
  } finally {
    seen.delete(value);
  }
}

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
  readonly grantStored?: true;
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

function isLoopbackHostname(hostname: string): boolean {
  const normalized = hostname.toLowerCase();
  return (
    normalized === '127.0.0.1' ||
    normalized === 'localhost' ||
    normalized === '::1' ||
    normalized === '[::1]'
  );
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
    const reqUrl = new URL(request.url);
    if (origin === reqUrl.origin) return true;
    const originUrl = new URL(origin);
    return (
      (originUrl.protocol === 'http:' || originUrl.protocol === 'https:') &&
      isLoopbackHostname(originUrl.hostname) &&
      isLoopbackHostname(reqUrl.hostname)
    );
  } catch {
    return false;
  }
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
    getSnapshot?: SyncServer['getSnapshot'];
    getSnapshotAsync?: SyncServer['getSnapshotAsync'];
    listPeers?: SyncServer['listPeers'];
  }> = SyncServer,
> {
  readonly server: TServer;

  readonly #allowedOrigins?: SyncRoomHostOptions<TServer>['allowedOrigins'];
  readonly #authBySocket = new Map<RoomSocket, SocketAuthState>();
  readonly #closedSockets = new WeakSet<RoomSocket>();
  readonly #connectionBySocket = new Map<RoomSocket, SyncServerConnection>();
  readonly #maxMessageBytes: number;
  readonly #onOutboxPending?: SyncRoomHostOptions<TServer>['onOutboxPending'];
  readonly #peerIdBySocket = new Map<RoomSocket, string>();
  #peerGrantsTableReady = false;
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
    const activePeerIds = new Set<string>();
    for (const socket of existingSockets) {
      const restored = room ? this.#readSocketAuth(socket, room) : null;
      if (!restored || (requiresAuth && !restored.grant)) {
        this.#closeSocket(socket, 4001, 'Unauthorized socket.');
        continue;
      }
      activePeerIds.add(restored.peerId);
      this.#attachSocket(socket, restored);
    }
    if (room) {
      this.#pruneOrphanedPeerGrants(room, activePeerIds);
    }
  }

  #hasSqlStorage(): boolean {
    return typeof this.#state?.storage?.sql?.exec === 'function';
  }

  #ensurePeerGrantsTable(): void {
    if (this.#peerGrantsTableReady || !this.#hasSqlStorage()) return;
    this.#state.storage.sql.exec(
      `CREATE TABLE IF NOT EXISTS "${PEER_GRANTS_TABLE}" (room_name TEXT NOT NULL, peer_id TEXT NOT NULL, grant_json TEXT NOT NULL, PRIMARY KEY (room_name, peer_id))`
    );
    this.#peerGrantsTableReady = true;
  }

  #savePeerGrant(room: string, peerId: string, grant: SyncGrant): void {
    this.#ensurePeerGrantsTable();
    this.#state.storage.sql.exec(
      `INSERT OR REPLACE INTO "${PEER_GRANTS_TABLE}" (room_name, peer_id, grant_json) VALUES (?, ?, ?)`,
      room,
      peerId,
      JSON.stringify(grant)
    );
  }

  #loadPeerGrant(room: string, peerId: string): SyncGrant | null {
    if (!this.#hasSqlStorage()) return null;
    try {
      this.#ensurePeerGrantsTable();
      const row = this.#state.storage.sql
        .exec(
          `SELECT grant_json FROM "${PEER_GRANTS_TABLE}" WHERE room_name = ? AND peer_id = ? LIMIT 1`,
          room,
          peerId
        )
        .toArray()[0];
      if (!row || typeof row.grant_json !== 'string') return null;
      const parsed = JSON.parse(row.grant_json) as Record<string, unknown>;
      if (
        !parsed ||
        typeof parsed !== 'object' ||
        Array.isArray(parsed) ||
        typeof parsed.actor !== 'string' ||
        parsed.actor.length === 0 ||
        !isValidRole(parsed.access)
      ) {
        return null;
      }
      if (parsed.room !== undefined && parsed.room !== room) return null;
      if (parsed.decide !== undefined && typeof parsed.decide !== 'boolean') {
        return null;
      }
      if (
        parsed.expiresAt !== undefined &&
        (typeof parsed.expiresAt !== 'number' ||
          !Number.isFinite(parsed.expiresAt) ||
          Date.now() >= parsed.expiresAt)
      ) {
        return null;
      }
      return trustSyncRoomGrant({
        ...(parsed as unknown as SyncGrant),
        room,
      });
    } catch {
      return null;
    }
  }

  #deletePeerGrant(room: string | undefined, peerId: string | undefined): void {
    if (!room || !peerId || !this.#hasSqlStorage()) return;
    try {
      this.#ensurePeerGrantsTable();
      this.#state.storage.sql.exec(
        `DELETE FROM "${PEER_GRANTS_TABLE}" WHERE room_name = ? AND peer_id = ?`,
        room,
        peerId
      );
    } catch {
      // Ignore cleanup errors on closing sockets.
    }
  }

  #pruneOrphanedPeerGrants(
    room: string,
    activePeerIds: ReadonlySet<string>
  ): void {
    if (!room || !this.#hasSqlStorage()) return;
    try {
      const exists = this.#state.storage.sql
        .exec(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ? LIMIT 1",
          PEER_GRANTS_TABLE
        )
        .toArray();
      if (exists.length === 0) return;
      this.#peerGrantsTableReady = true;
      if (activePeerIds.size === 0) {
        this.#state.storage.sql.exec(
          `DELETE FROM "${PEER_GRANTS_TABLE}" WHERE room_name = ?`,
          room
        );
        return;
      }
      const rows = this.#state.storage.sql
        .exec(
          `SELECT peer_id FROM "${PEER_GRANTS_TABLE}" WHERE room_name = ?`,
          room
        )
        .toArray();
      for (const row of rows) {
        if (
          typeof row.peer_id === 'string' &&
          !activePeerIds.has(row.peer_id)
        ) {
          this.#state.storage.sql.exec(
            `DELETE FROM "${PEER_GRANTS_TABLE}" WHERE room_name = ? AND peer_id = ?`,
            room,
            row.peer_id
          );
        }
      }
    } catch {
      // Ignore orphan cleanup errors during wake.
    }
  }

  #persistAttachment(socket: RoomSocket, auth: SocketAuthState): void {
    let grantStored = false;
    if (auth.grant) {
      assertStrictJsonSerializable(auth.grant, 'grant');
      if (this.#hasSqlStorage()) {
        this.#savePeerGrant(auth.room, auth.peerId, auth.grant);
        grantStored = true;
      } else {
        for (const [key, val] of Object.entries(auth.grant)) {
          if (val !== undefined && !ATTACHMENT_PERSISTED_GRANT_KEYS.has(key)) {
            throw new Error(
              `SyncRoomHost requires Durable Object SQLite storage to persist grant.${key} without stripping.`
            );
          }
        }
      }
    }
    const payload: SyncSocketAttachment = {
      ...(auth.actorId !== undefined ? { actorId: auth.actorId } : {}),
      ...(auth.grant?.decide !== undefined
        ? { decide: auth.grant.decide }
        : {}),
      ...(auth.grant?.expiresAt !== undefined
        ? { expiresAt: auth.grant.expiresAt }
        : {}),
      ...(grantStored ? { grantStored: true as const } : {}),
      peer: auth.peerId,
      ...(auth.role !== undefined ? { role: auth.role } : {}),
      room: auth.room,
      version: 3,
    };
    try {
      socket.serializeAttachment(payload);
    } catch (error) {
      if (grantStored) {
        this.#deletePeerGrant(auth.room, auth.peerId);
      }
      throw error;
    }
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
    this.#dropSocket(socket);
    this.#clearAttachment(socket);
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
      raw.version !== 3 ||
      typeof raw.room !== 'string' ||
      raw.room !== expectedRoom ||
      typeof raw.peer !== 'string' ||
      raw.peer.length === 0
    ) {
      return null;
    }
    if (
      raw.expiresAt !== undefined &&
      (typeof raw.expiresAt !== 'number' ||
        !Number.isFinite(raw.expiresAt) ||
        Date.now() >= raw.expiresAt)
    ) {
      return null;
    }
    if (raw.decide !== undefined && typeof raw.decide !== 'boolean') {
      return null;
    }
    const expiresAt =
      typeof raw.expiresAt === 'number' ? raw.expiresAt : undefined;
    const actorId =
      typeof raw.actorId === 'string' && raw.actorId.length > 0
        ? raw.actorId
        : undefined;
    const role = isValidRole(raw.role) ? raw.role : undefined;

    let grant: SyncGrant | undefined;
    if (raw.grantStored === true) {
      const loaded = this.#loadPeerGrant(expectedRoom, raw.peer);
      if (!loaded) return null;
      if (
        (actorId !== undefined && loaded.actor !== actorId) ||
        (role !== undefined && loaded.access !== role)
      ) {
        return null;
      }
      grant = loaded;
    } else if (actorId !== undefined && role !== undefined) {
      grant = trustSyncRoomGrant({
        access: role,
        actor: actorId,
        ...(typeof raw.decide === 'boolean' ? { decide: raw.decide } : {}),
        ...(expiresAt !== undefined ? { expiresAt } : {}),
        room: expectedRoom,
      });
    }

    const restored: SocketAuthState = {
      ...(grant
        ? { actorId: grant.actor, grant, role: grant.access }
        : {
            ...(actorId !== undefined ? { actorId } : {}),
            ...(role !== undefined ? { role } : {}),
          }),
      peerId: raw.peer,
      room: expectedRoom,
    };
    this.#authBySocket.set(socket, restored);
    return restored;
  }

  #attachSocket(socket: RoomSocket, auth: SocketAuthState): void {
    this.#peerIdBySocket.set(socket, auth.peerId);
    this.#authBySocket.set(socket, auth);
    if (typeof this.server?.connect !== 'function') return;
    const peer: SyncPeerConnection = {
      close: () => {
        this.#closedSockets.add(socket);
        this.#deletePeerGrant(auth.room, auth.peerId);
        this.#clearAttachment(socket);
        this.#authBySocket.delete(socket);
        this.#connectionBySocket.delete(socket);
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
          this.#closeSocket(socket, 1011, 'Grant persistence failed.');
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
    };
    const connection = this.server.connect(peer, {
      grant: auth.grant,
      peerId: auth.peerId,
      room: auth.room,
    });
    this.#connectionBySocket.set(socket, connection);
  }

  #broadcastRawToOtherSockets(
    sender: RoomSocket,
    room: string,
    frame: string
  ): void {
    const targets = new Set<RoomSocket>(this.#authBySocket.keys());
    if (typeof this.#state?.getWebSockets === 'function') {
      for (const ws of this.#state.getWebSockets()) {
        targets.add(ws);
      }
    }
    const requiresAuth = typeof this.server?.authorize === 'function';
    for (const target of targets) {
      if (target === sender || this.#closedSockets.has(target)) continue;
      const targetAuth = this.#readSocketAuth(target, room);
      if (!targetAuth || (requiresAuth && !targetAuth.grant)) continue;
      try {
        target.send(frame);
      } catch {
        this.#closeSocket(target);
      }
    }
  }

  #dropSocket(socket: RoomSocket): void {
    this.#closedSockets.add(socket);
    const connection = this.#connectionBySocket.get(socket);
    const cachedAuth = this.#authBySocket.get(socket);
    let peerId = this.#peerIdBySocket.get(socket) ?? cachedAuth?.peerId;
    let room = cachedAuth?.room ?? this.#state?.id?.name;
    if (!peerId) {
      try {
        const raw = socket.deserializeAttachment?.() as
          | Readonly<Record<string, unknown>>
          | null
          | undefined;
        if (raw && typeof raw === 'object') {
          if (typeof raw.peer === 'string' && raw.peer.length > 0) {
            peerId = raw.peer;
          }
          if (!room && typeof raw.room === 'string' && raw.room.length > 0) {
            ({ room } = raw);
          }
        }
      } catch {
        // Ignore attachment read errors during teardown.
      }
    }
    this.#deletePeerGrant(room, peerId);
    this.#authBySocket.delete(socket);
    this.#connectionBySocket.delete(socket);
    this.#peerIdBySocket.delete(socket);
    if (!connection && room && peerId) {
      this.#broadcastRawToOtherSockets(
        socket,
        room,
        `p:${JSON.stringify({ kind: 'peer:leave', peer: peerId, selection: null })}`
      );
    }
    if (connection) {
      try {
        connection.close();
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

  fetch(request: Request): Promise<Response> | Response {
    return this.#fetchAsync(request);
  }

  async #fetchAsync(request: Request): Promise<Response> {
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

    const rawWsProto = request.headers.get('sec-websocket-protocol');
    const parsed = parseSyncUpgradeProtocol(rawWsProto);
    const bearerProtoPart = rawWsProto
      ?.split(',')
      .map((p) => p.trim())
      .find((p) => p.toLowerCase().startsWith('bearer.'));
    const fallbackProtoToken = bearerProtoPart
      ? bearerProtoPart.slice('bearer.'.length).trim() || null
      : null;
    const authHeader = request.headers.get('authorization');
    const token =
      parsed?.token ??
      fallbackProtoToken ??
      (authHeader && /^bearer\s+/i.test(authHeader)
        ? authHeader.replace(/^bearer\s+/i, '').trim() || null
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
    if (
      parsed?.protocol &&
      !parsed.protocol.toLowerCase().startsWith('bearer.') &&
      !parsed.protocol.toLowerCase().startsWith('relay-auth.')
    ) {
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
    if (typeof data !== 'string') {
      this.#closeSocket(socket, 1003, 'Binary frames are not supported');
      return;
    }
    if (data === 'ping') {
      socket.send('pong');
      return;
    }
    const room = this.#state?.id?.name;
    if (!room) return;

    const hasKnownPeer = this.#peerIdBySocket.has(socket);
    let rawAttachment: unknown = undefined;
    let attachmentReadFailed = false;
    if (!hasKnownPeer && typeof socket.deserializeAttachment === 'function') {
      try {
        rawAttachment = socket.deserializeAttachment();
      } catch {
        attachmentReadFailed = true;
      }
    }
    if (!hasKnownPeer && !attachmentReadFailed && rawAttachment == null) {
      return;
    }
    const auth = this.#readSocketAuth(socket, room);
    if (!auth || (typeof this.server.authorize === 'function' && !auth.grant)) {
      this.#closeSocket(socket, 4003, 'Unauthorized socket.');
      return;
    }
    if (!this.#peerIdBySocket.has(socket)) {
      this.#attachSocket(socket, auth);
    }

    if (data.startsWith('p:')) {
      await this.#connectionBySocket.get(socket)?.receive(data);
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

    const buildCallOpts = (): SyncServerCallOptions => {
      const boundActorId = auth.actorId ?? auth.grant?.actor;
      return {
        ...(boundActorId !== undefined ? { actorId: boundActorId } : {}),
        ...(auth.grant !== undefined ? { grant: auth.grant } : {}),
        ...(typeof this.server.connect === 'function'
          ? { peerId: auth.peerId }
          : {}),
        room,
      };
    };

    if (msg.type === 'hello') {
      const callOpts = buildCallOpts();
      const snap =
        typeof this.server.getSnapshotAsync === 'function'
          ? await this.server.getSnapshotAsync(room, callOpts)
          : typeof this.server.getSnapshot === 'function'
            ? await this.server.getSnapshot(room, callOpts)
            : null;
      if (this.#closedSockets.has(socket)) return;
      const serverRoom =
        typeof this.server.getRoom === 'function'
          ? this.server.getRoom(room)
          : null;
      const currentRev = snap?.revision ?? serverRoom?.getRevision() ?? 0;
      const clientVersion =
        typeof msg.version === 'number' &&
        Number.isSafeInteger(msg.version) &&
        msg.version >= 0
          ? msg.version
          : null;
      const sinceRev = clientVersion ?? 0;
      const missed =
        serverRoom && currentRev > sinceRev
          ? serverRoom.getEnvelopesSince(sinceRev, callOpts)
          : [];
      const isEncryptedCatchup = missed.some(
        (env) => 'ciphertext' in env || env.encryptedPayload !== undefined
      );
      const hasCompleteCatchup =
        currentRev > sinceRev &&
        missed.length > 0 &&
        (missed[0].revision ?? 0) === sinceRev + 1;
      const shouldSendSnapshot =
        snap !== null &&
        !isEncryptedCatchup &&
        (clientVersion === null ||
          (currentRev > sinceRev && !hasCompleteCatchup) ||
          clientVersion > currentRev);
      const hasCatchup = !shouldSendSnapshot && hasCompleteCatchup;
      const actor = auth.grant?.actor ?? auth.actorId;
      socket.send(
        JSON.stringify({
          ...(auth.grant?.access ? { access: auth.grant.access } : {}),
          ...(actor ? { actor } : {}),
          ...(auth.grant?.decide !== undefined
            ? { decide: auth.grant.decide }
            : {}),
          ...(auth.grant ? { grant: auth.grant } : {}),
          ...(hasCatchup ? { hasCatchup: true } : {}),
          ...(shouldSendSnapshot ? { hasSnapshot: true } : {}),
          peer: auth.peerId,
          revision: currentRev,
          room,
          schema: 'vnext',
          type: 'welcome',
          version: currentRev,
        })
      );
      if (shouldSendSnapshot) {
        socket.send(
          JSON.stringify({
            document: snap.value,
            revision: currentRev,
            room,
            schema: 'vnext',
            type: 'snapshot',
            version: currentRev,
          })
        );
      } else if (hasCatchup) {
        socket.send(
          JSON.stringify({
            envelopes: missed,
            revision: currentRev,
            room,
            type: 'batch',
            version: currentRev,
          })
        );
      }
      return;
    }

    if (msg.type === 'pull') {
      const callOpts = buildCallOpts();
      if (typeof this.server.getSnapshotAsync === 'function') {
        await this.server.getSnapshotAsync(room, callOpts);
      }
      if (this.#closedSockets.has(socket)) return;
      const serverRoom =
        typeof this.server.getRoom === 'function'
          ? this.server.getRoom(room)
          : null;
      const since =
        typeof msg.since === 'number' &&
        Number.isSafeInteger(msg.since) &&
        msg.since >= 0
          ? msg.since
          : 0;
      const envelopes = serverRoom
        ? serverRoom.getEnvelopesSince(since, callOpts)
        : [];
      const currentRev = serverRoom?.getRevision() ?? 0;
      socket.send(
        JSON.stringify({
          envelopes,
          revision: currentRev,
          room,
          type: 'batch',
          version: currentRev,
        })
      );
      return;
    }

    if (msg.type === 'submit') {
      if (typeof this.server?.admit !== 'function') return;
      const changeObj =
        msg.change && typeof msg.change === 'object'
          ? (msg.change as Record<string, unknown>)
          : null;
      const rawSteps = Array.isArray(changeObj?.steps)
        ? (changeObj.steps as WireEnvelopeV4['steps'])
        : [];
      const seqNum =
        typeof msg.seq === 'number' && Number.isSafeInteger(msg.seq)
          ? msg.seq
          : 1;
      const baseRev =
        typeof msg.base === 'number' && Number.isSafeInteger(msg.base)
          ? msg.base
          : 0;
      const boundActorId = auth.actorId ?? auth.grant?.actor;
      const claimedActor =
        typeof msg.actor === 'string' && msg.actor.length > 0
          ? msg.actor
          : undefined;
      const actorId =
        claimedActor ??
        boundActorId ??
        (typeof msg.writer === 'string' && msg.writer.length > 0
          ? msg.writer
          : auth.peerId);
      const delegatedAllowed =
        auth.grant !== undefined &&
        resolveDelegatedActorGrant(auth.grant, actorId).allowed;
      if (
        boundActorId !== undefined &&
        actorId !== boundActorId &&
        !delegatedAllowed
      ) {
        const currentRev =
          typeof this.server.getRoom === 'function'
            ? this.server.getRoom(room).getRevision()
            : 0;
        socket.send(
          JSON.stringify({
            ok: false,
            reason: 'actor-mismatch',
            result: {
              accepted: false,
              reason: 'actor-mismatch',
              revision: currentRev,
            },
            seq: seqNum,
            status: 'refused',
            type: 'receipt',
          })
        );
        return;
      }

      const env: WireEnvelopeV4 = {
        actorId,
        baseRevision: baseRev,
        clientSeq: seqNum,
        steps: rawSteps,
        timestamp: Date.now(),
        version: 4,
      };
      let res: SyncAdmitResult;
      try {
        res = await this.server.admit(room, env, buildCallOpts());
      } catch (error) {
        const currentRev =
          typeof this.server.getRoom === 'function'
            ? this.server.getRoom(room).getRevision()
            : 0;
        res = {
          accepted: false,
          reason: error instanceof Error ? error.message : 'admit-failed',
          revision: currentRev,
        };
      }
      if (!this.#closedSockets.has(socket)) {
        socket.send(
          JSON.stringify({
            ...(res.accepted
              ? { version: res.revision }
              : {
                  ...(res.code ? { code: res.code } : {}),
                  reason: res.reason ?? 'refused',
                }),
            ok: res.accepted,
            result: res,
            seq: seqNum,
            status: res.accepted ? 'accepted' : 'refused',
            type: 'receipt',
          })
        );
      }
      return;
    }

    if (msg.version === 4 && typeof msg.actorId === 'string') {
      if (typeof this.server?.admit !== 'function') return;
      const boundActorId = auth.actorId ?? auth.grant?.actor;
      const delegatedAllowed =
        auth.grant !== undefined &&
        resolveDelegatedActorGrant(auth.grant, msg.actorId).allowed;
      if (
        boundActorId !== undefined &&
        msg.actorId !== boundActorId &&
        !delegatedAllowed
      ) {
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

      let res: SyncAdmitResult;
      try {
        res = await this.server.admit(
          room,
          msg as unknown as WireEnvelopeV4,
          buildCallOpts()
        );
      } catch (error) {
        const currentRev =
          typeof this.server.getRoom === 'function'
            ? this.server.getRoom(room).getRevision()
            : 0;
        res = {
          accepted: false,
          reason: error instanceof Error ? error.message : 'admit-failed',
          revision: currentRev,
        };
      }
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
            ...(allowedOrigins !== undefined ? { allowedOrigins } : {}),
            ...(maxMessageBytes !== undefined ? { maxMessageBytes } : {}),
            ...(onOutboxPending !== undefined ? { onOutboxPending } : {}),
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
