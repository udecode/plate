import {
  isFunction,
  isObj,
  isString,
  nonEmptyString,
} from '../../core/plugin-utils';
import { utf8ByteLength } from '../e2ee/utf8';
import { trustSyncRoomGrant } from '../server/room-guards';
import {
  parseSyncUpgradeProtocol,
  resolveDelegatedActorGrant,
  type SyncAdmitResult,
  type SyncGrant,
  type SyncPeerConnection,
  type SyncServer,
  type SyncServerCallOptions,
  type SyncServerConnection,
  type SyncStorage,
} from '../server/runtime';
import {
  analyzeCatchup,
  buildBatchFrame,
  buildReceiptFrame,
  buildSnapshotFrame,
  buildWelcomeFrame,
  formatLeavePresenceFrame,
  isExpiredTimestamp,
  isValidGrant,
  nonNegSafeInt,
  parseSubmitFrame,
  sendJson,
  tryIgnore,
} from '../server/server-types';
import type { WireEnvelopeV4 } from '../wire';
import {
  createPeerGrantStore,
  createUniquePeerId,
  extractUpgradeToken,
  isOriginAllowed,
  type SocketAuthState,
} from './host-auth';
import type { RoomSocket, RoomState } from './sqlite-schema';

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
  readonly #grants: ReturnType<typeof createPeerGrantStore>;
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
    this.#grants = createPeerGrantStore(state);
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
    if (room) this.#grants.pruneOrphanedPeerGrants(room, activePeerIds);
  }

  #clearLocalState(
    socket: RoomSocket,
    room: string | undefined,
    peerId: string | undefined
  ): void {
    this.#closedSockets.add(socket);
    this.#grants.deletePeerGrant(room, peerId);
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
    const restored = this.#grants.readAttachmentAuth(socket, expectedRoom);
    if (restored) this.#authBySocket.set(socket, restored);
    return restored;
  }

  #attachSocket(socket: RoomSocket, auth: SocketAuthState): void {
    this.#peerIdBySocket.set(socket, auth.peerId);
    this.#authBySocket.set(socket, auth);
    if (!isFunction(this.server?.connect)) return;
    const peer: SyncPeerConnection = {
      close: (code?: number, reason?: string) => {
        this.#clearLocalState(socket, auth.room, auth.peerId);
        tryIgnore(() => socket.serializeAttachment(null));
        tryIgnore(() => socket.close(code, reason));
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
          this.#grants.persistAttachment(socket, nextAuth);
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
      this.#grants.persistAttachment(socket, auth);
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
