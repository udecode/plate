import type { SyncGrant } from './access';

/** Sends whole messages in order. A room says goodbye with a code: the client does not come back after 4000 to 4099. */
export interface Channel {
  send(message: Uint8Array): void;
  /**
   * A text next to the document: the grant, or what `Room.broadcast` sends. The room has marked which one it is, so a
   * host passes it on as it is.
   */
  tell(text: string): void;
  close(code?: number, reason?: string): void;
}
/** Event callbacks delivered by a sync transport to the local replica client. */
export interface Handlers {
  open(): void;
  message(bytes: Uint8Array): void;
  tell(text: string): void;
  close(code?: number, reason?: string): void;
}
/** Room and writer identity for an outbound sync transport connection. */
export interface Connection {
  readonly room: string;
  /** Names one open copy of the document. It starts with the user. */
  readonly writer: string;
}
/** Opens one connection. The client calls it again after a loss. */
export type Transport = (
  connection: Connection,
  handlers: Handlers
) => Pick<Channel, 'send' | 'close'>;

/** Who connects, as a host sees it before it has checked anything. */
export interface SyncRequest extends Connection {
  readonly token?: string | undefined;
  readonly headers?: Headers | undefined;
}
/** One connection as a room sees it. */
export interface Peer {
  receive(message: Uint8Array): void | Promise<void>;
  close(): void;
}

export const CLOSE = {
  unauthorized: 4001,
  forbidden: 4003,
  /** The same writer has connected again. */
  replaced: 4009,
  /** The grant has run out. The client asks for a new token and comes back. */
  expired: 4101,
  /** The message was too large to take. */
  tooLarge: 1009,
  /** The room has lost its place and starts over. */
  restart: 1012,
} as const;
/** Whether trying again would end the same way. */
export const isFinal = (code = 0): boolean =>
  code === CLOSE.tooLarge || (code >= 4000 && code < 4100);

export const PROTOCOL = 'doc-sync';
const BEARER = 'bearer.';
/** The token of a WebSocket request. Browsers can only send one in the list of protocols. */
export function tokenOf(headers: Headers): string | undefined {
  const named = headers
    .get('sec-websocket-protocol')
    ?.split(',')
    .map((each) => each.trim())
    .find((each) => each.startsWith(BEARER));
  const [, bearer] =
    /^bearer\s+(\S+)$/i.exec(headers.get('authorization') ?? '') ?? [];
  return named?.slice(BEARER.length) || bearer;
}

/** Options configuring authentication tokens and keepalive heartbeats for WebSocket sync. */
export interface WebSocketOptions {
  /** Asked for again with each connection. */
  readonly token?: string | (() => string | Promise<string>);
  /** Milliseconds between two signs of life. A connection that stays silent for two of them is dropped. */
  readonly heartbeat?: number;
}
/** Connects to a `SyncRoomHost`, or to any server that takes the same messages. */
export const webSocketTransport =
  (
    url: string | URL | ((connection: Connection) => string | URL),
    { token, heartbeat = 25_000 }: WebSocketOptions = {}
  ): Transport =>
  (connection, handlers) => {
    let socket: WebSocket | null = null;
    let isOver = false;
    let beat: ReturnType<typeof setInterval> | undefined;
    let isSilent = false;
    const over = (code?: number, reason?: string) => {
      clearInterval(beat);
      if (isOver) return;
      isOver = true;
      handlers.close(code, reason);
    };
    const open = (key: string | undefined) => {
      if (isOver) return;
      const target = new URL(typeof url === 'function' ? url(connection) : url);
      target.searchParams.set('writer', connection.writer);
      const protocols = [PROTOCOL, ...(key ? [`${BEARER}${key}`] : [])];
      const own = new WebSocket(target, protocols);
      socket = own;
      own.binaryType = 'arraybuffer';
      own.addEventListener('open', () => {
        beat = setInterval(() => {
          if (isSilent) {
            own.close();
            over();
            return;
          }
          isSilent = true;
          own.send('ping');
        }, heartbeat);
        handlers.open();
      });
      own.addEventListener('message', ({ data }: MessageEvent<unknown>) => {
        isSilent = false;
        if (isOver) return;
        if (data instanceof ArrayBuffer) handlers.message(new Uint8Array(data));
        else if (typeof data === 'string' && data !== 'pong') {
          handlers.tell(data);
        }
      });
      own.addEventListener('close', ({ code, reason }) => over(code, reason));
    };
    if (typeof token === 'function') {
      Promise.resolve()
        .then(token)
        .then(open, () => over());
    } else open(token);
    return {
      send: (message) => socket?.send(message as Uint8Array<ArrayBuffer>),
      close: () => {
        socket?.close();
        // The browser can take a minute to say that a dead connection is closed.
        queueMicrotask(over);
      },
    };
  };

// One of these starts every text of a room, so that no text of an app is taken for a grant.
const GRANT = 'grant ';
const WORDS = 'text ';
/** The first message of a room to a client: what it may do. */
export const grantText = ({ access, decide }: SyncGrant): string =>
  GRANT + JSON.stringify({ access, decide });
/** What `Room.broadcast` sends. */
export const wordsText = (words: string): string => WORDS + words;
/** Reads a text of a room. Anything else that came over the line has neither. */
export function readText(text: string): Readonly<{
  grant?: Pick<SyncGrant, 'access' | 'decide'>;
  words?: string;
}> {
  if (text.startsWith(GRANT)) {
    return { grant: JSON.parse(text.slice(GRANT.length)) as SyncGrant };
  }
  return text.startsWith(WORDS) ? { words: text.slice(WORDS.length) } : {};
}

/** A room, or a server with many of them, in the same process. */
export interface Joinable<G extends SyncGrant = SyncGrant> {
  connect(
    request: SyncRequest & Readonly<{ grant?: G | undefined }>,
    channel: Channel
  ): Peer | Promise<Peer>;
}
/** Connects without a network. Messages still arrive later, as they would over one. A `grant` skips the check of the host. */
export const loopbackTransport =
  <G extends SyncGrant>(
    host: Joinable<G>,
    {
      token,
      grant,
      defer = queueMicrotask,
    }: Readonly<{
      token?: string;
      grant?: G;
      defer?: (run: () => void) => void;
    }> = {}
  ): Transport =>
  (connection, handlers) => {
    let peer: Peer | null = null;
    let isOver = false;
    const later = (run: () => void) => defer(() => isOver || run());
    const close = (code?: number, reason?: string) => {
      if (isOver) return;
      isOver = true;
      peer?.close();
      defer(() => handlers.close(code, reason));
    };
    const channel: Channel = {
      send: (message) => later(() => handlers.message(message)),
      tell: (text) => later(() => handlers.tell(text)),
      close: (code, reason) => later(() => close(code, reason)),
    };
    const join = async () => {
      const joined = await host.connect(
        { ...connection, token, grant },
        channel
      );
      peer = joined;
      if (isOver) joined.close();
      else handlers.open();
    };
    later(() => {
      join().catch((error: unknown) => {
        const { code, message } = error as Error & { code?: number };
        close(code, message);
      });
    });
    return {
      send: (message) => later(() => void peer?.receive(message)),
      close: () => close(),
    };
  };
