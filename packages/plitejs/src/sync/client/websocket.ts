import {
  type Clock,
  socketTransport,
  type SyncTransport,
  systemClock,
} from '../wire/transport';

const PROTOCOL = 'editor-sync.1';

/** Options for `webSocketTransport`. */
export type WebSocketTransportOptions = Readonly<{
  token: string | (() => Promise<string> | string);
  url: string;
}>;

/**
 * Connects a sync client over a browser or standard WebSocket. Browser
 * WebSockets cannot set headers, so the auth token rides as the second
 * `Sec-WebSocket-Protocol` subprotocol to stay out of the URL.
 */
export const webSocketTransport = ({
  clock = systemClock,
  token,
  url,
}: WebSocketTransportOptions & Readonly<{ clock?: Clock }>): SyncTransport =>
  socketTransport((events) => {
    let socket: WebSocket | null = null;
    let closed = false;

    const openWith = (resolvedToken: string) => {
      if (closed) return;
      try {
        const ws = new WebSocket(url, [PROTOCOL, resolvedToken]);

        socket = ws;
        ws.addEventListener('open', () => {
          if (!closed) events.open();
        });
        ws.addEventListener('close', () => {
          if (!closed) events.closed();
        });
        ws.addEventListener('message', (event) => {
          if (!closed && typeof event.data === 'string') {
            events.text(event.data);
          }
        });
      } catch {
        if (!closed) events.closed();
      }
    };

    const next = typeof token === 'function' ? token() : token;

    if (typeof next === 'string') {
      openWith(next);
    } else {
      void next.then(openWith, () => {
        if (!closed) events.closed();
      });
    }

    return {
      close: () => {
        closed = true;
        socket?.close();
        socket = null;
      },
      send: (data) => {
        if (!closed && socket?.readyState === WebSocket.OPEN) {
          socket.send(data);
        }
      },
    };
  }, clock);
