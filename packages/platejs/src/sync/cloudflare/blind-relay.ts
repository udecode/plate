import { isExpired, type SyncGrant } from '../access';
import {
  answerCall,
  type BlindRelayOptions,
  RelayDocument,
} from '../e2ee/blind-relay-core';
import type { BlindRelayScope, RelayCall } from '../e2ee/types';
import { BLIND_RELAY_PROTOCOL, type RelayMessage } from '../e2ee/websocket';
import { CLOSE, tokenOf } from '../transport';
import { sqliteRelayStore } from './blind-relay-storage';
import {
  acceptSocket,
  type AllowedOrigins,
  answerPings,
  channelOf,
  isAllowedOrigin,
  type RoomSocket,
  type RoomState,
} from './durable-object';

/** Authenticated WebSocket upgrade context passed to BlindRelayRoomHost authorization. */
export interface BlindRelayRequest extends BlindRelayScope {
  readonly token: string | undefined;
  readonly headers: Headers;
}
/** Configuration options for hosting an encrypted blind relay inside a Durable Object. */
export interface BlindRelayRoomHostOptions<
  G extends SyncGrant = SyncGrant,
> extends BlindRelayOptions {
  /** The space that the document belongs to. Devices and relay have to agree on it. */
  readonly spaceId: string;
  /**
   * Says who may connect, and `access: 'read'` who may not write. Null, or an error, keeps them out. This is about the
   * connection only: who can read or change the document is up to its key.
   */
  readonly authorize: (
    request: BlindRelayRequest
  ) => G | null | Promise<G | null>;
  /** The pages that may connect. All of them without it. */
  readonly allowedOrigins?: AllowedOrigins;
}

/**
 * The sealed log of one document in a Durable Object with a database. Name the object by its document, and extend this
 * class as `SyncRoomHost`.
 */
export class BlindRelayRoomHost<G extends SyncGrant = SyncGrant> {
  readonly #state: RoomState;
  readonly #options: BlindRelayRoomHostOptions<G>;
  #log: RelayDocument | null = null;

  constructor(state: RoomState, options: BlindRelayRoomHostOptions<G>) {
    [this.#state, this.#options] = [state, options];
    answerPings(state);
  }
  get #scope(): BlindRelayScope {
    const { name } = this.#state.id;
    if (!name) {
      throw new Error(
        'Name the Durable Object by its document, with idFromName'
      );
    }
    return { docId: name, spaceId: this.#options.spaceId };
  }
  /** The log itself, for a backup or for a first epoch that a server gives out. */
  get log(): RelayDocument {
    this.#log ??= new RelayDocument(
      this.#scope,
      sqliteRelayStore(this.#state.storage),
      (event) => this.#tell({ event }),
      this.#options
    );
    return this.#log;
  }
  #tell(message: RelayMessage): void {
    const text = JSON.stringify(message);
    for (const socket of this.#state.getWebSockets()) {
      if (this.#grantOf(socket)) channelOf(socket).tell(text);
    }
  }
  /** What a socket may do. It is closed when its time is over, and can come back with a new token. */
  #grantOf(socket: RoomSocket): G | null {
    const grant = socket.deserializeAttachment() as G | null;
    if (grant && !isExpired(grant, Date.now())) return grant;
    channelOf(socket).close(CLOSE.expired, 'expired');
    return null;
  }
  /** Ends the connections that match, as when somebody loses access. */
  disconnect(
    match: (grant: G) => boolean,
    code: number = CLOSE.forbidden,
    reason = 'access'
  ): void {
    for (const socket of this.#state.getWebSockets()) {
      const grant = this.#grantOf(socket);
      if (grant && match(grant)) channelOf(socket).close(code, reason);
    }
  }
  async fetch(request: Request): Promise<Response> {
    const { headers } = request;
    if (headers.get('upgrade')?.toLowerCase() !== 'websocket') {
      return new Response('Expected a WebSocket', { status: 426 });
    }
    const { allowedOrigins, authorize } = this.#options;
    if (!isAllowedOrigin(request, allowedOrigins)) {
      return new Response('This page may not connect', { status: 403 });
    }
    const asked = { ...this.#scope, token: tokenOf(headers), headers };
    let grant: G | null = null;
    try {
      grant = await authorize(asked);
    } catch {
      // An error in the check is no way in, and neither is a missing one.
    }
    const { socket, response } = acceptSocket(
      this.#state,
      BLIND_RELAY_PROTOCOL
    );
    if (grant && !isExpired(grant, Date.now())) {
      socket.serializeAttachment(grant);
    } else channelOf(socket).close(CLOSE.unauthorized, 'unauthorized');
    return response;
  }
  async webSocketMessage(
    socket: RoomSocket,
    message: ArrayBuffer | string
  ): Promise<void> {
    const channel = channelOf(socket);
    if (message === 'ping') {
      channel.tell('pong');
      return;
    }
    const grant = this.#grantOf(socket);
    if (!grant) return;
    const reply = (answer: RelayMessage) =>
      channel.tell(JSON.stringify(answer));
    let asked: Readonly<{ id: number; call: RelayCall }>;
    try {
      asked = JSON.parse(message as string) as typeof asked;
      if (!Array.isArray(asked.call)) throw new TypeError('Not a call');
    } catch {
      channel.close(CLOSE.restart, 'malformed');
      return;
    }
    const { id, call } = asked;
    try {
      const result = await answerCall(this.log, call, grant.access !== 'read');
      reply({ id, result });
    } catch (error) {
      reply({ id, error: (error as Error).message });
    }
  }
  webSocketClose(socket: RoomSocket): void {
    channelOf(socket).close();
  }
  webSocketError(socket: RoomSocket): void {
    this.webSocketClose(socket);
  }
}
