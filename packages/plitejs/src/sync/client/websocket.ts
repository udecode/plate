import { SYNC_WEBSOCKET_PROTOCOL } from '../wire/protocol';
import {
  type SyncClock,
  socketTransport,
  type SyncTokenResult,
  type SyncTransport,
  systemClock,
} from '../wire/transport';

/** Options for `webSocketTransport`. */
export type WebSocketTransportOptions = Readonly<{
  /** Optional local ceiling on reassembled inbound chunked messages (bytes). */
  maxDocumentBytes?: number;
  /**
   * Static token string or token factory called on connect and proactive reauth.
   * Coalesces concurrent in-flight token fetches, reuses fresh `{ token, expiresAt }`
   * tokens across reconnects, honors `{ retryAfterMs }` / `{ retryAfter }` rate-limit
   * backoff hints, and halts on `{ stop: 'auth' | 'room' }`.
   */
  token: string | (() => Promise<SyncTokenResult> | SyncTokenResult);
  url: string;
}>;

/**
 * Connects a sync client over a browser or standard WebSocket using the
 * `editor-sync.1` subprotocol. Auth tokens are carried inside `hello` and
 * `reauth` frames rather than in the URL or upgrade headers, with in-flight
 * token coalescing and `Retry-After`-aware rate-limit backoff.
 */
export const webSocketTransport = ({
  clock = systemClock,
  maxDocumentBytes,
  token,
  url,
}: WebSocketTransportOptions &
  Readonly<{ clock?: SyncClock }>): SyncTransport =>
  socketTransport(
    (events) => {
      let closed = false;
      const ws = new WebSocket(url, [SYNC_WEBSOCKET_PROTOCOL]);

      ws.addEventListener('open', () => {
        if (!closed) events.open();
      });
      ws.addEventListener('close', (event) => {
        if (!closed) events.closed(event.code);
      });
      ws.addEventListener('message', (event) => {
        if (!closed && typeof event.data === 'string') {
          events.text(event.data);
        }
      });

      return {
        close: () => {
          closed = true;
          ws.close();
        },
        send: (data) => {
          if (!closed && ws.readyState === WebSocket.OPEN) {
            ws.send(data);
          }
        },
      };
    },
    clock,
    { ...(maxDocumentBytes === undefined ? {} : { maxDocumentBytes }), token }
  );
