import type { SyncConnect, SyncConnection, SyncRequest } from './server';

/** WebSocket subprotocol identifier negotiated on sync room upgrades. */
export const SYNC_WEBSOCKET_PROTOCOL = 'editor-sync.1';

const MAX_TOKEN_LENGTH = 4096;

/** Validated protocol and auth token parsed from a sync WebSocket Upgrade request. */
export type SyncUpgradeProtocol = Readonly<{
  protocol: typeof SYNC_WEBSOCKET_PROTOCOL;
  token: string;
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
 * Validates the `Sec-WebSocket-Protocol: editor-sync.1, <token>` header from an
 * HTTP Upgrade request (Fetch `Request`, Node `IncomingMessage`, or raw header
 * string) and extracts the auth token.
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

  if (parts.length !== 2) return null;

  const [protocol, token] = parts;

  if (
    protocol !== SYNC_WEBSOCKET_PROTOCOL ||
    !token ||
    token.length > MAX_TOKEN_LENGTH
  ) {
    return null;
  }

  return { protocol, token };
};

/** Minimal WebSocket interface accepted by `webSocketHandler` across Node, Bun, and standard sockets. */
export type SyncWebSocketLike = Readonly<{
  addEventListener?: (
    type: 'close' | 'error' | 'message',
    listener: (event: unknown) => void
  ) => void;
  close?: (code?: number, reason?: string) => void;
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
    request: SyncRequest
  ): SyncConnection => {
    const connection = server.connect((data) => {
      socket.send(data);
    }, request);

    const onMessage = (raw: unknown) => {
      const text = textFromMessage(raw);

      if (text !== null) {
        void connection.receive(text);
      }
    };
    const onClose = () => {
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
