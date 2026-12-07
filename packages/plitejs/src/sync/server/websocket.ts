import { createWireCreditPool } from '../wire/chunking';
import { SYNC_PRESENCE_PREFIX } from '../wire/presence';
import { SYNC_CLOSE, SYNC_WEBSOCKET_PROTOCOL } from '../wire/protocol';
import type { SyncConnect, SyncConnection, SyncConnectRequest } from './server';

export { SYNC_WEBSOCKET_PROTOCOL };

const MAX_PRESENCE_BUFFERED_BYTES = 64 * 1024;
const MAX_DOCUMENT_BUFFERED_BYTES = 8 * 1024 * 1024;

/** Validated protocol negotiated from `Sec-WebSocket-Protocol: editor-sync.1`. */
export type SyncUpgradeProtocol = Readonly<{
  protocol: typeof SYNC_WEBSOCKET_PROTOCOL;
}>;

type HeaderSource =
  | Readonly<{ get: (name: string) => string | null }>
  | Readonly<Record<string, string | readonly string[] | undefined>>;

const readProtocolHeader = (
  source: string | HeaderSource | Readonly<{ headers: HeaderSource }>
): string | null => {
  if (typeof source === 'string') return source;

  const headers =
    'headers' in source && source.headers && typeof source.headers === 'object'
      ? source.headers
      : source;

  if ('get' in headers && typeof headers.get === 'function') {
    return headers.get('sec-websocket-protocol');
  }

  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() !== 'sec-websocket-protocol') continue;
    if (typeof value === 'string') return value;
    if (Array.isArray(value)) return value.join(', ');
  }

  return null;
};

/**
 * Validates the `Sec-WebSocket-Protocol` header from an HTTP Upgrade request
 * (Fetch `Request`, Node `IncomingMessage`, or raw header string) and selects
 * `editor-sync.1` when offered. Any legacy second subprotocol token is ignored
 * so v1 clients upgrade and receive a `refused: protocol` frame.
 */
export const parseSyncUpgradeProtocol = (
  source: string | HeaderSource | Readonly<{ headers: HeaderSource }>
): SyncUpgradeProtocol | null => {
  const header = readProtocolHeader(source);

  if (!header) return null;

  const parts = header
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part.length > 0);

  if (!parts.includes(SYNC_WEBSOCKET_PROTOCOL)) return null;

  return { protocol: SYNC_WEBSOCKET_PROTOCOL };
};

/** Minimal WebSocket interface accepted by `webSocketHandler` across Node, Bun, and standard sockets. */
export type SyncWebSocketLike = Readonly<{
  addEventListener?: (
    type: 'close' | 'error' | 'message',
    listener: (event: unknown) => void
  ) => void;
  /** Bytes queued and not yet flushed by Node `ws` or standard WebSocket implementations. */
  bufferedAmount?: number;
  close?: (code?: number, reason?: string) => void;
  /** Bytes queued and not yet flushed by Bun `ServerWebSocket`. */
  getBufferedAmount?: () => number;
  on?: (
    type: 'close' | 'error' | 'message',
    listener: (...args: readonly unknown[]) => void
  ) => void;
  send: (data: string) => void;
}>;

const textFromMessage = (payload: unknown): string | null => {
  if (typeof payload === 'string') return payload;
  if (payload instanceof Uint8Array) {
    return new TextDecoder().decode(payload);
  }
  if (payload instanceof ArrayBuffer) {
    return new TextDecoder().decode(new Uint8Array(payload));
  }
  if (
    typeof payload === 'object' &&
    payload !== null &&
    'data' in payload &&
    payload.data !== undefined
  ) {
    return textFromMessage(payload.data);
  }

  return null;
};

/**
 * Bridges an upgraded Node `ws`, Bun, or standard WebSocket directly to a
 * `createSyncServer` instance. Call the returned handler with `(socket, { room,
 * token })` (or drive `open`/`message`/`close` manually in Bun `Bun.serve`).
 */
export const webSocketHandler = (
  server: Readonly<{ connect: SyncConnect }>
) => {
  const attach = (
    socket: SyncWebSocketLike,
    request: SyncConnectRequest
  ): SyncConnection => {
    const queuedBytes = () =>
      typeof socket.getBufferedAmount === 'function'
        ? socket.getBufferedAmount()
        : (socket.bufferedAmount ?? 0);
    const closeSocket = (code?: number, reason?: string) => {
      try {
        socket.close?.(code, reason);
      } catch {
        // Ignore teardown throws from already-closed sockets.
      }
    };
    let closed = false;
    const creditPool = createWireCreditPool();
    const connection = server.connect(
      {
        close: (code, reason) => {
          closed = true;
          closeSocket(code, reason);
        },
        creditPool,
        send: (data) => {
          if (closed) return;

          const queued = queuedBytes();

          if (data.startsWith(SYNC_PRESENCE_PREFIX)) {
            if (queued > MAX_PRESENCE_BUFFERED_BYTES) return;
          } else if (queued > MAX_DOCUMENT_BUFFERED_BYTES) {
            closed = true;
            closeSocket(SYNC_CLOSE.slow, 'The socket buffered too much data.');
            connection.close();

            return;
          }
          socket.send(data);
        },
      },
      request
    );

    const onMessage = (raw: unknown) => {
      const text = textFromMessage(raw);

      if (text !== null) {
        connection.receive(text).catch(() => {});
      }
    };
    const onClose = () => {
      closed = true;
      connection.close();
    };

    if (typeof socket.on === 'function') {
      socket.on('message', onMessage);
      socket.on('close', onClose);
      socket.on('error', onClose);
    } else if (typeof socket.addEventListener === 'function') {
      socket.addEventListener('message', onMessage);
      socket.addEventListener('close', onClose);
      socket.addEventListener('error', onClose);
    }

    return connection;
  };

  return Object.assign(attach, {
    protocol: SYNC_WEBSOCKET_PROTOCOL,
  });
};
