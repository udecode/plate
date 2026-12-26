import type { DocumentValue } from '../../core';
import {
  isFunction,
  isNumber,
  isObj,
  isPlainObj,
  isString,
  nonEmptyString,
} from '../../core/plugin-utils';
import { isPlainRecord } from '../../core/step-validate';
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
  type SyncServer,
  type SyncServerCallOptions,
  type SyncServerConnection,
  type SyncServerOptions,
  SyncServerRoom,
  type SyncServerRoomOptions,
  type SyncStorage,
} from '../server/runtime';
import {
  analyzeCatchup,
  buildBatchFrame,
  buildReceiptFrame,
  buildSnapshotFrame,
  buildWelcomeFrame,
  createSerialQueue,
  formatLeavePresenceFrame,
  isActiveGrant,
  isExpiredTimestamp,
  isValidAccess,
  isValidGrant,
  nonNegSafeInt,
  parseSubmitFrame,
  sendJson,
  tryIgnore,
} from '../server/server-types';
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
const ATTACHMENT_PERSISTED_GRANT_KEYS = new Set(
  'access actor decide expiresAt room'.split(' ')
);
const LOOPBACK_HOSTS = new Set(['127.0.0.1', '::1', '[::1]', 'localhost']);

function assertStrictJsonSerializable(
  value: unknown,
  path: string,
  seen = new Set<object>()
): void {
  function fail(detail: string): never {
    throw new TypeError(`SyncRoomHost grant field "${path}" ${detail}.`);
  }
  if (value === null || typeof value === 'boolean' || isString(value)) return;
  if (isNumber(value)) {
    if (!Number.isFinite(value)) fail('contains non-finite number');
    return;
  }
  if (typeof value !== 'object') {
    fail(`contains non-JSON value (${typeof value})`);
  }
  if (seen.has(value)) fail('contains a circular reference');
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
    if (!isPlainRecord(value)) fail('contains non-plain object');
    if (Object.getOwnPropertySymbols(value).length > 0) {
      fail('contains symbol keys');
    }
    if (isFunction(value.toJSON)) fail('defines a custom toJSON serializer');
    for (const [key, propVal] of Object.entries(value)) {
      if (propVal !== undefined) {
        assertStrictJsonSerializable(propVal, `${path}.${key}`, seen);
      }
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
  return typeof globalThis.crypto?.randomUUID === 'function'
    ? `peer_${globalThis.crypto.randomUUID()}`
    : `peer_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
}

function isOriginAllowed(
  origin: string,
  request: Request,
  allowedOrigins: SyncRoomHostOptions['allowedOrigins']
): boolean {
  if (allowedOrigins) {
    return isFunction(allowedOrigins)
      ? Boolean(allowedOrigins(origin, request))
      : allowedOrigins.includes(origin);
  }
  try {
    const reqUrl = new URL(request.url);
    if (origin === reqUrl.origin) return true;
    const originUrl = new URL(origin);
    return (
      (originUrl.protocol === 'http:' || originUrl.protocol === 'https:') &&
      LOOPBACK_HOSTS.has(originUrl.hostname.toLowerCase()) &&
      LOOPBACK_HOSTS.has(reqUrl.hostname.toLowerCase())
    );
  } catch {
    return false;
  }
}

function extractUpgradeToken(
  request: Request,
  parsed: ReturnType<typeof parseSyncUpgradeProtocol>
): string | null {
  if (parsed?.token) return parsed.token;
  const rawWsProto = request.headers.get('sec-websocket-protocol');
  const bearerPart = rawWsProto
    ?.split(',')
    .map((p) => p.trim())
    .find((p) => p.toLowerCase().startsWith('bearer.'));
  if (bearerPart) {
    const t = bearerPart.slice('bearer.'.length).trim();
    if (t) return t;
  }
  const authHeader = request.headers.get('authorization');
  return authHeader && /^bearer\s+/i.test(authHeader)
    ? authHeader.replace(/^bearer\s+/i, '').trim() || null
    : null;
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

    this.server = isFunction(serverOrFactory)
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
    const requiresAuth = isFunction(this.server?.authorize);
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
    if (room) this.#pruneOrphanedPeerGrants(room, activePeerIds);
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
      if (!row || !isString(row.grant_json)) return null;
      const parsed: unknown = JSON.parse(row.grant_json);
      if (
        !isPlainObj(parsed) ||
        !isActiveGrant(parsed, room) ||
        (parsed.decide !== undefined && typeof parsed.decide !== 'boolean')
      ) {
        return null;
      }
      return trustSyncRoomGrant({ ...parsed, room });
    } catch {
      return null;
    }
  }

  #deletePeerGrant(room: string | undefined, peerId: string | undefined): void {
    if (!room || !peerId || !this.#hasSqlStorage()) return;
    tryIgnore(() => {
      this.#ensurePeerGrantsTable();
      this.#state.storage.sql.exec(
        `DELETE FROM "${PEER_GRANTS_TABLE}" WHERE room_name = ? AND peer_id = ?`,
        room,
        peerId
      );
    });
  }

  #pruneOrphanedPeerGrants(
    room: string,
    activePeerIds: ReadonlySet<string>
  ): void {
    if (!room || !this.#hasSqlStorage()) return;
    tryIgnore(() => {
      const { sql } = this.#state.storage;
      if (
        !sql
          .exec(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ? LIMIT 1",
            PEER_GRANTS_TABLE
          )
          .toArray().length
      ) {
        return;
      }
      this.#peerGrantsTableReady = true;
      if (!activePeerIds.size) {
        sql.exec(
          `DELETE FROM "${PEER_GRANTS_TABLE}" WHERE room_name = ?`,
          room
        );
        return;
      }
      for (const row of sql
        .exec(
          `SELECT peer_id FROM "${PEER_GRANTS_TABLE}" WHERE room_name = ?`,
          room
        )
        .toArray()) {
        if (isString(row.peer_id) && !activePeerIds.has(row.peer_id)) {
          sql.exec(
            `DELETE FROM "${PEER_GRANTS_TABLE}" WHERE room_name = ? AND peer_id = ?`,
            room,
            row.peer_id
          );
        }
      }
    });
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
      ...(auth.actorId !== undefined && { actorId: auth.actorId }),
      ...(auth.grant?.decide !== undefined && { decide: auth.grant.decide }),
      ...(auth.grant?.expiresAt !== undefined && {
        expiresAt: auth.grant.expiresAt,
      }),
      ...(grantStored && { grantStored: true as const }),
      peer: auth.peerId,
      ...(auth.role !== undefined && { role: auth.role }),
      room: auth.room,
      version: 3,
    };
    try {
      socket.serializeAttachment(payload);
    } catch (error) {
      if (grantStored) this.#deletePeerGrant(auth.room, auth.peerId);
      throw error;
    }
  }

  #clearLocalState(
    socket: RoomSocket,
    room: string | undefined,
    peerId: string | undefined
  ): void {
    this.#closedSockets.add(socket);
    this.#deletePeerGrant(room, peerId);
    this.#authBySocket.delete(socket);
    this.#connectionBySocket.delete(socket);
    this.#peerIdBySocket.delete(socket);
  }

  #closeSocket(socket: RoomSocket, code?: number, reason?: string): void {
    this.#dropSocket(socket);
    tryIgnore(() => socket.serializeAttachment(null));
    tryIgnore(() => socket.close(code, reason));
  }

  #readSocketAuth(
    socket: RoomSocket,
    expectedRoom: string
  ): SocketAuthState | null {
    if (this.#closedSockets.has(socket)) return null;
    const cached = this.#authBySocket.get(socket);
    if (cached) {
      return cached.room === expectedRoom &&
        !isExpiredTimestamp(cached.grant?.expiresAt)
        ? cached
        : null;
    }
    const raw = socket.deserializeAttachment?.();
    const peer = isObj(raw) ? nonEmptyString(raw.peer) : undefined;
    if (
      !isObj(raw) ||
      raw.version !== 3 ||
      raw.room !== expectedRoom ||
      !peer ||
      isExpiredTimestamp(raw.expiresAt) ||
      (raw.decide !== undefined && typeof raw.decide !== 'boolean')
    ) {
      return null;
    }
    const expiresAt = isNumber(raw.expiresAt) ? raw.expiresAt : undefined;
    const actorId = nonEmptyString(raw.actorId);
    const role = isValidAccess(raw.role) ? raw.role : undefined;

    let grant: SyncGrant | undefined;
    if (raw.grantStored === true) {
      const loaded = this.#loadPeerGrant(expectedRoom, peer);
      if (
        !loaded ||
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
        ...(typeof raw.decide === 'boolean' && { decide: raw.decide }),
        ...(expiresAt !== undefined && { expiresAt }),
        room: expectedRoom,
      });
    }

    const restored: SocketAuthState = {
      ...(grant
        ? { actorId: grant.actor, grant, role: grant.access }
        : {
            ...(actorId !== undefined && { actorId }),
            ...(role !== undefined && { role }),
          }),
      peerId: peer,
      room: expectedRoom,
    };
    this.#authBySocket.set(socket, restored);
    return restored;
  }

  #attachSocket(socket: RoomSocket, auth: SocketAuthState): void {
    this.#peerIdBySocket.set(socket, auth.peerId);
    this.#authBySocket.set(socket, auth);
    if (!isFunction(this.server?.connect)) return;
    const peer: SyncPeerConnection = {
      close: () => {
        this.#clearLocalState(socket, auth.room, auth.peerId);
        tryIgnore(() => socket.serializeAttachment(null));
        tryIgnore(() => socket.close());
      },
      ...(auth.grant && { grant: auth.grant }),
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
          socket.send(isString(msg) ? msg : JSON.stringify(msg));
        } catch {
          this.#closeSocket(socket);
        }
      },
    };
    this.#connectionBySocket.set(
      socket,
      this.server.connect(peer, {
        grant: auth.grant,
        peerId: auth.peerId,
        room: auth.room,
      })
    );
  }

  #broadcastRawToOtherSockets(
    sender: RoomSocket,
    room: string,
    frame: string
  ): void {
    const targets = new Set<RoomSocket>(this.#authBySocket.keys());
    if (typeof this.#state?.getWebSockets === 'function') {
      for (const ws of this.#state.getWebSockets()) targets.add(ws);
    }
    const requiresAuth = isFunction(this.server?.authorize);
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
    const connection = this.#connectionBySocket.get(socket);
    const cachedAuth = this.#authBySocket.get(socket);
    let peerId = this.#peerIdBySocket.get(socket) ?? cachedAuth?.peerId;
    let room = cachedAuth?.room ?? this.#state?.id?.name;
    if (!peerId) {
      tryIgnore(() => {
        const raw = socket.deserializeAttachment?.();
        if (isObj(raw)) {
          peerId = nonEmptyString(raw.peer);
          if (!room) room = nonEmptyString(raw.room);
        }
      });
    }
    this.#clearLocalState(socket, room, peerId);
    if (!connection && room && peerId) {
      this.#broadcastRawToOtherSockets(
        socket,
        room,
        formatLeavePresenceFrame(peerId)
      );
    }
    if (connection) tryIgnore(() => connection.close());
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
    if (!room) return new Response(null, { status: 400 });

    const origin = request.headers.get('origin');
    if (origin && !isOriginAllowed(origin, request, this.#allowedOrigins)) {
      return new Response('Origin forbidden', { status: 403 });
    }

    const parsed = parseSyncUpgradeProtocol(
      request.headers.get('sec-websocket-protocol')
    );
    const token = extractUpgradeToken(request, parsed);

    let verifiedGrant: SyncGrant | undefined;
    if (isFunction(this.server?.authorize)) {
      const headers: Record<string, string> = {};
      request.headers.forEach((value, key) => {
        headers[key] = value;
      });
      let resolved: SyncGrant | null = null;
      try {
        resolved = await this.server.authorize({
          headers,
          room,
          ...(token && { token }),
        });
      } catch {
        resolved = null;
      }
      if (!isValidGrant(resolved) || isExpiredTimestamp(resolved.expiresAt)) {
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
    const auth: SocketAuthState = {
      ...(verifiedGrant && {
        actorId: verifiedGrant.actor,
        grant: verifiedGrant,
        role: verifiedGrant.access,
      }),
      peerId: createUniquePeerId(),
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
    const proto = parsed?.protocol;
    if (
      proto &&
      !proto.toLowerCase().startsWith('bearer.') &&
      !proto.toLowerCase().startsWith('relay-auth.')
    ) {
      headers['Sec-WebSocket-Protocol'] = proto;
    }
    return new Response(null, {
      headers,
      status: 101,
      webSocket: client,
    } as ResponseInit & { webSocket: unknown });
  }

  async webSocketMessage(
    socket: RoomSocket,
    data: ArrayBuffer | string
  ): Promise<void> {
    if (this.#closedSockets.has(socket)) return;
    const byteLength = isString(data) ? utf8ByteLength(data) : data.byteLength;
    if (byteLength > this.#maxMessageBytes) {
      this.#closeSocket(socket, 1009, 'Message too large.');
      return;
    }
    if (!isString(data)) {
      this.#closeSocket(socket, 1003, 'Binary frames are not supported');
      return;
    }
    if (data === 'ping') {
      socket.send('pong');
      return;
    }
    const room = this.#state?.id?.name;
    if (!room) return;

    if (
      !this.#peerIdBySocket.has(socket) &&
      typeof socket.deserializeAttachment === 'function'
    ) {
      try {
        if (socket.deserializeAttachment() == null) return;
      } catch {
        // Proceed to #readSocketAuth so malformed attachments fail closed with 4003.
      }
    }
    const auth = this.#readSocketAuth(socket, room);
    if (!auth || (isFunction(this.server.authorize) && !auth.grant)) {
      this.#closeSocket(socket, 4003, 'Unauthorized socket.');
      return;
    }
    if (!this.#peerIdBySocket.has(socket)) this.#attachSocket(socket, auth);

    if (data.startsWith('p:')) {
      await this.#connectionBySocket.get(socket)?.receive(data);
      return;
    }

    let msg: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(data);
      if (!isObj(parsed)) return;
      msg = parsed;
    } catch {
      return;
    }

    const boundActorId = auth.actorId ?? auth.grant?.actor;
    const callOpts: SyncServerCallOptions = {
      ...(boundActorId !== undefined && { actorId: boundActorId }),
      ...(auth.grant !== undefined && { grant: auth.grant }),
      ...(isFunction(this.server.connect) && { peerId: auth.peerId }),
      room,
    };
    const getServerRoom = () =>
      isFunction(this.server.getRoom) ? this.server.getRoom(room) : null;

    if (msg.type === 'hello') {
      const snap = isFunction(this.server.getSnapshotAsync)
        ? await this.server.getSnapshotAsync(room, callOpts)
        : isFunction(this.server.getSnapshot)
          ? await this.server.getSnapshot(room, callOpts)
          : null;
      if (this.#closedSockets.has(socket)) return;
      const serverRoom = getServerRoom();
      const currentRev = snap?.revision ?? serverRoom?.getRevision() ?? 0;
      const clientVersion = nonNegSafeInt(msg.version);
      const sinceRev = clientVersion ?? 0;
      const missed =
        serverRoom && currentRev > sinceRev
          ? serverRoom.getEnvelopesSince(sinceRev, callOpts)
          : [];
      const { hasCompleteCatchup, isEncryptedCatchup } = analyzeCatchup(
        currentRev,
        clientVersion,
        missed
      );
      const shouldSendSnapshot =
        snap !== null &&
        !isEncryptedCatchup &&
        (clientVersion === null ||
          (currentRev > sinceRev && !hasCompleteCatchup) ||
          clientVersion > currentRev);
      const hasCatchup = !shouldSendSnapshot && hasCompleteCatchup;
      sendJson(
        socket,
        buildWelcomeFrame({
          actor: auth.actorId,
          grant: auth.grant,
          hasCatchup,
          hasSnapshot: shouldSendSnapshot,
          peer: auth.peerId,
          revision: currentRev,
          room,
        })
      );
      if (shouldSendSnapshot) {
        sendJson(
          socket,
          buildSnapshotFrame({
            document: snap.value,
            revision: currentRev,
            room,
          })
        );
      } else if (hasCatchup) {
        sendJson(
          socket,
          buildBatchFrame({ envelopes: missed, revision: currentRev, room })
        );
      }
      return;
    }

    if (msg.type === 'pull') {
      if (isFunction(this.server.getSnapshotAsync)) {
        await this.server.getSnapshotAsync(room, callOpts);
      }
      if (this.#closedSockets.has(socket)) return;
      const serverRoom = getServerRoom();
      const currentRev = serverRoom?.getRevision() ?? 0;
      sendJson(
        socket,
        buildBatchFrame({
          envelopes: serverRoom
            ? serverRoom.getEnvelopesSince(
                nonNegSafeInt(msg.since) ?? 0,
                callOpts
              )
            : [],
          revision: currentRev,
          room,
        })
      );
      return;
    }

    if (msg.type === 'submit' || (msg.version === 4 && isString(msg.actorId))) {
      if (!isFunction(this.server?.admit)) return;
      const isSubmit = msg.type === 'submit';
      let env: WireEnvelopeV4;
      let seqNum = 1;
      if (isSubmit) {
        const parsedSubmit = parseSubmitFrame(
          msg,
          boundActorId,
          auth.peerId,
          false
        );
        ({ seqNum } = parsedSubmit);
        env = {
          actorId: parsedSubmit.actorId,
          baseRevision: parsedSubmit.baseRev,
          clientSeq: seqNum,
          steps: parsedSubmit.rawSteps,
          timestamp: Date.now(),
          version: 4,
        };
      } else {
        env = msg as unknown as WireEnvelopeV4;
      }

      const currentRev = () => getServerRoom()?.getRevision() ?? 0;
      const delegatedAllowed =
        auth.grant !== undefined &&
        resolveDelegatedActorGrant(auth.grant, env.actorId).allowed;
      let res: SyncAdmitResult;
      if (
        boundActorId !== undefined &&
        env.actorId !== boundActorId &&
        !delegatedAllowed
      ) {
        res = {
          accepted: false,
          reason: 'actor-mismatch',
          revision: currentRev(),
        };
      } else {
        try {
          res = await this.server.admit(room, env, callOpts);
        } catch (error) {
          res = {
            accepted: false,
            reason: error instanceof Error ? error.message : 'admit-failed',
            revision: currentRev(),
          };
        }
      }
      if (!this.#closedSockets.has(socket)) {
        sendJson(
          socket,
          isSubmit
            ? buildReceiptFrame(seqNum, res)
            : { result: res, type: 'ack' }
        );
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
  const enqueue = createSerialQueue();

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
