import type { SyncClientMessage, SyncServerMessage } from '../wire/protocol';
import {
  type Clock,
  socketTransport,
  type SyncTokenResult,
  type SyncTransport,
  systemClock,
} from '../wire/transport';
import type { SyncConnect, SyncConnectRequest } from './server';

/**
 * Connects an in-process tab to a room. Each message crosses as JSON text, as
 * it would over a socket, so neither end can share an object with the other.
 *
 * @internal
 */
export const connectLoopback = (
  server: Readonly<{ connect: SyncConnect }>,
  request: SyncConnectRequest,
  receive: (message: SyncServerMessage) => void,
  onClose?: (code?: number, reason?: string) => void
) => {
  const connection = server.connect(
    {
      close: (code, reason) => {
        onClose?.(code, reason);
      },
      send: (data) => {
        if (data.startsWith('p:') || data === 'pong') return;
        const message: SyncServerMessage = JSON.parse(data);

        receive(message);
      },
    },
    request
  );

  return {
    close: connection.close,
    send: (message: SyncClientMessage) =>
      connection.receive(JSON.stringify(message)),
  };
};

/**
 * Connects a sync client directly to an in-process sync server over text
 * frames (including ephemeral presence frames), with no network socket.
 */
export const loopbackTransport = (
  server: Readonly<{ connect: SyncConnect }>,
  request: Readonly<{
    room: string;
    token: string | (() => Promise<SyncTokenResult> | SyncTokenResult);
  }>,
  clock: Clock = systemClock
): SyncTransport =>
  socketTransport(
    (events) => {
      let closed = false;
      const connection = server.connect(
        {
          close: (code) => {
            if (closed) return;
            closed = true;
            events.closed(code);
          },
          send: (data) => {
            if (!closed) events.text(data);
          },
        },
        { room: request.room }
      );

      queueMicrotask(() => {
        if (!closed) events.open();
      });

      return {
        close: () => {
          if (closed) return;
          closed = true;
          connection.close();
        },
        send: (data) => {
          if (!closed) connection.receive(data).catch(() => {});
        },
      };
    },
    clock,
    { token: request.token }
  );
