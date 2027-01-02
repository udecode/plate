import type { DocumentJSON } from '../../core/types';
import type { SyncGrant } from '../access';
import { labelOf } from '../log';
import {
  createRoom,
  type Member,
  type Room,
  type RoomOptions,
  type RoomPeer,
  SyncRefusalError,
} from '../server/room';
import { grantFor, type SyncServerOptions } from '../server/server';
import { CLOSE, PROTOCOL, tokenOf } from '../transport';
import {
  acceptSocket,
  type AllowedOrigins,
  answerPings,
  channelOf,
  isAllowedOrigin,
  type RoomSocket,
  type RoomState,
} from './durable-object';
import { sqliteStore } from './sqlite';

declare const WebSocketPair: unknown;

/** Configuration options for hosting an authoritative sync room inside a Durable Object. */
export interface SyncRoomHostOptions<
  G extends SyncGrant = SyncGrant,
> extends Omit<RoomOptions<G>, 'room' | 'value' | 'store' | 'saved' | 'epoch'> {
  /** The document of a room that is new. */
  readonly value?:
    | DocumentJSON
    | ((room: string) => DocumentJSON | Promise<DocumentJSON>);
  /** Says what somebody may do. Null, or an error, keeps them out. Without it everybody can edit. */
  readonly authorize?: SyncServerOptions<G>['authorize'];
  /** The pages that may connect. All of them without it. */
  readonly allowedOrigins?: AllowedOrigins;
}
type Who<G extends SyncGrant> = Pick<Member<G>, 'writer' | 'grant'>;
interface Seat<G extends SyncGrant> {
  readonly who: Who<G>;
  readonly peer: RoomPeer;
}
/** What the platform keeps with a socket while the object sleeps, in bytes. */
const ATTACHMENT = 2000;

/**
 * One shared document in a Durable Object with a database. Name the object by its room, and extend this class:
 *
 * ```ts
 * export class DocumentRoom extends SyncRoomHost {
 *   constructor(state: DurableObjectState, env: Env) {
 *     super(state, { plugins, authorize: ({ token }) => verify(token, env.SECRET) });
 *   }
 * }
 * ```
 */
export class SyncRoomHost<G extends SyncGrant = SyncGrant> {
  readonly #state: RoomState;
  readonly #options: SyncRoomHostOptions<G>;
  readonly #seats = new Map<RoomSocket, Seat<G>>();
  #opened: Promise<Room<G>> | null = null;

  constructor(state: RoomState, options: SyncRoomHostOptions<G> = {}) {
    [this.#state, this.#options] = [state, options];
    answerPings(state);
  }
  /** The room, to read the document, to see who is here, or to connect an editor to it with `loopbackTransport`. */
  get room(): Promise<Room<G>> {
    if (!this.#opened) {
      this.#opened = this.#open();
      // The next one who comes tries again.
      this.#opened.catch(() => {
        this.#opened = null;
      });
    }
    return this.#opened;
  }
  async #open(): Promise<Room<G>> {
    const { authorize: _, allowedOrigins, value, ...options } = this.#options;
    const { id, storage } = this.#state;
    const store = sqliteStore(storage);
    const saved = store.read();
    const name = id.name ?? (saved && labelOf(saved).room);
    if (!name) {
      throw new Error('Name the Durable Object by its room, with idFromName');
    }
    const first = saved ? undefined : value;
    const room = createRoom<G>({
      ...options,
      room: name,
      store,
      saved,
      value: typeof first === 'function' ? await first(name) : first,
      onLost: (error) => {
        this.#opened = null;
        this.#seats.clear();
        options.onLost?.(error);
      },
    });
    // The sockets that stayed open while the object slept.
    const gone: string[] = [];
    for (const socket of this.#state.getWebSockets()) {
      const known = this.#memberOf(socket);
      if (known) this.#join(room, socket, known, known);
      else channelOf(socket).close(CLOSE.restart, 'restart');
      if (known && !this.#seats.has(socket)) gone.push(known.writer);
    }
    for (const writer of gone) room.hear(writer, null);
    return room;
  }
  /** Who a socket belongs to, also when the object has slept since. */
  #memberOf(socket: RoomSocket): Member<G> | null {
    return socket.deserializeAttachment() as Member<G> | null;
  }
  #join(
    room: Room<G>,
    socket: RoomSocket,
    who: Who<G>,
    known?: Member<G>
  ): void {
    const { writer, grant } = who;
    const channel = channelOf(socket);
    try {
      const request = { room: room.name, writer, grant: grant ?? undefined };
      const peer = room.connect(request, channel, known);
      this.#seats.set(socket, { who: { writer, grant }, peer });
      if (!known) this.#remember(socket);
    } catch (error) {
      const { code = CLOSE.restart } = error as Partial<SyncRefusalError>;
      channel.close(code, (error as Error).message);
      if (!(error instanceof SyncRefusalError)) throw error;
    }
  }
  #remember(socket: RoomSocket): void {
    const { who, peer } = this.#seats.get(socket) ?? {};
    if (!who || !peer) return;
    const all: Member<G> = { ...who, presence: peer.presence };
    const size = new TextEncoder().encode(JSON.stringify(all)).length;
    // Without it, those who come after the object slept see this one with its next move.
    socket.serializeAttachment(
      size > ATTACHMENT ? { ...all, presence: '' } : all
    );
  }
  async fetch(request: Request): Promise<Response> {
    if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket') {
      return new Response('Expected a WebSocket', { status: 426 });
    }
    if (!isAllowedOrigin(request, this.#options.allowedOrigins)) {
      return new Response('This page may not connect', { status: 403 });
    }
    const { headers, url } = request;
    const writer = new URL(url).searchParams.get('writer') ?? '';
    const named = this.#state.id.name;
    const { name } = named === undefined ? await this.room : { name: named };
    let refusal: SyncRefusalError | null = null;
    let grant: G | null = null;
    try {
      const token = tokenOf(headers);
      const asked = { room: name, writer, token, headers };
      grant =
        (await grantFor(
          asked,
          this.#options.authorize,
          this.#options.onError
        )) ?? null;
    } catch (error) {
      if (!(error instanceof SyncRefusalError)) throw error;
      refusal = error;
    }
    const room = refusal ? null : await this.room;
    if (typeof WebSocketPair !== 'function') {
      if (refusal) {
        return new Response(refusal.message || 'Unauthorized', { status: 401 });
      }
      return new Response('WebSocketPair not available', { status: 501 });
    }
    // A page cannot read why a request was refused, but it can read why a socket was closed.
    const { socket, response } = acceptSocket(this.#state, PROTOCOL);
    if (room) this.#join(room, socket, { writer, grant });
    else channelOf(socket).close(refusal?.code, refusal?.message);
    return response;
  }
  async webSocketMessage(
    socket: RoomSocket,
    message: ArrayBuffer | string
  ): Promise<void> {
    if (typeof message === 'string') {
      if (message === 'ping') channelOf(socket).tell('pong');
      return;
    }
    await this.room;
    const { peer } = this.#seats.get(socket) ?? {};
    if (!peer) {
      channelOf(socket).close(CLOSE.restart, 'restart');
      return;
    }
    const { presence } = peer;
    await peer.receive(new Uint8Array(message));
    if (peer.presence !== presence) this.#remember(socket);
  }
  async webSocketClose(socket: RoomSocket): Promise<void> {
    channelOf(socket).close();
    const room = await this.room;
    const seat = this.#seats.get(socket);
    if (seat) seat.peer.close();
    else {
      // It closed while the object slept, and the others still show its caret.
      const known = this.#memberOf(socket);
      if (known) room.hear(known.writer, null);
    }
    this.#seats.delete(socket);
    if (this.#seats.size) return;
    // Nobody waits now, so the last checkpoint can go into the database as a whole.
    while (room.rest());
  }
  webSocketError(socket: RoomSocket): Promise<void> {
    return this.webSocketClose(socket);
  }
}
