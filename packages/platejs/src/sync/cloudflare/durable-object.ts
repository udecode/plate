import type { Channel } from '../transport';

/** What this module needs of the platform, so that an app can use any version of the types of Cloudflare. */
export type SqlValue = ArrayBuffer | Uint8Array | number | string | null;
/** Minimal SQLite storage interface required from a Cloudflare Durable Object host. */
export interface RoomStorage {
  readonly sql: {
    exec(
      query: string,
      ...bindings: SqlValue[]
    ): {
      [Symbol.iterator](): Iterator<Record<string, SqlValue>>;
      toArray(): Array<Record<string, SqlValue>>;
    };
  };
  readonly transactionSync: <T>(write: () => T) => T;
}
/** Minimal hibernatable WebSocket interface accepted by a Cloudflare Durable Object host. */
export interface RoomSocket {
  close(code?: number, reason?: string): void;
  deserializeAttachment(): unknown;
  send(message: string | Uint8Array): void;
  serializeAttachment(value: unknown): void;
}
/** Minimal Durable Object state interface required by SyncRoomHost and BlindRelayRoomHost. */
export interface RoomState {
  acceptWebSocket(socket: RoomSocket): void;
  getWebSockets(): RoomSocket[];
  readonly id: Readonly<{ name?: string }>;
  setWebSocketAutoResponse?(
    pair?: Readonly<{ request: string; response: string }>
  ): void;
  readonly storage: RoomStorage;
}

declare const WebSocketPair:
  | (new () => { 0: unknown; 1: RoomSocket })
  | undefined;
declare const WebSocketRequestResponsePair:
  | (new (
      request: string,
      response: string
    ) => Readonly<{ request: string; response: string }>)
  | undefined;

/** Answers signs of life without waking the object up. */
export function answerPings(state: RoomState): void {
  if (typeof WebSocketRequestResponsePair === 'function') {
    state.setWebSocketAutoResponse?.(
      new WebSocketRequestResponsePair('ping', 'pong')
    );
  }
}
/** Takes a WebSocket that stays open while the object sleeps. */
export function acceptSocket(
  state: RoomState,
  protocol: string
): Readonly<{ socket: RoomSocket; response: Response }> {
  if (typeof WebSocketPair !== 'function') {
    throw new TypeError('This runtime has no WebSocketPair');
  }
  const { 0: client, 1: socket } = new WebSocketPair();
  state.acceptWebSocket(socket);
  const init = {
    status: 101,
    headers: { 'Sec-WebSocket-Protocol': protocol },
    webSocket: client,
  };
  return { socket, response: new Response(null, init) };
}
const quietly = (run: () => void) => {
  try {
    run();
  } catch {
    // The socket was closed already.
  }
};
export const channelOf = (socket: RoomSocket): Channel => ({
  send: (message) => quietly(() => socket.send(message)),
  tell: (text) => quietly(() => socket.send(text)),
  close: (code, reason) => quietly(() => socket.close(code, reason)),
});

/** Static origin allowlist or predicate authorizing browser WebSocket upgrade origins. */
export type AllowedOrigins = readonly string[] | ((origin: string) => boolean);
/** Browsers name the page that connects. Other clients name none, and they need a token of their own anyway. */
export function isAllowedOrigin(
  request: Request,
  allowed: AllowedOrigins | undefined
): boolean {
  const origin = request.headers.get('origin');
  if (!allowed || origin === null) return true;
  return typeof allowed === 'function'
    ? allowed(origin)
    : allowed.includes(origin);
}
