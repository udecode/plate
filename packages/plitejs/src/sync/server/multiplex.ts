import { SYNC_MAX_MUX_CHANNELS, SYNC_MUX_PREFIX } from '../wire/multi-tab-mux';
import type { MultiTabMuxDial } from '../wire/multi-tab-types';
import { SYNC_PRESENCE_PREFIX } from '../wire/presence';
import { SYNC_WEBSOCKET_PROTOCOL } from '../wire/protocol';
import {
  createLoopbackMuxDial,
  createServerMuxSocket,
  MAX_PRESENCE_BUFFERED_BYTES,
} from '../wire/server-multiplex';
import type { SyncConnect } from './server';
import type { SyncWebSocketLike } from './websocket';

export { SYNC_MAX_MUX_CHANNELS, SYNC_MUX_PREFIX };

const parseOpenRoom = (meta: string): string | null => {
  try {
    const parsed = JSON.parse(meta) as unknown;

    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      typeof (parsed as { room?: unknown }).room === 'string' &&
      (parsed as { room: string }).room.length > 0
    ) {
      return (parsed as { room: string }).room;
    }
  } catch {
    // Reject malformed open metadata.
  }

  return null;
};

/** Handle returned by `multiplexWebSocketHandler(server)(socket)`. */
export type MultiplexedSyncSocketConnection = Readonly<{
  close: () => void;
  receive: (text: string) => void;
}>;

/**
 * Bridges ONE physical WebSocket carrying `m:` virtual-channel frames to a
 * `createSyncServer` instance, creating an isolated `server.connect()` peer
 * per virtual channel so per-tab grants, `#13` lenses, `#18` schemas, presence,
 * receipts, and entries stay completely independent over one physical socket.
 */
export const multiplexWebSocketHandler = (
  server: Readonly<{ connect: SyncConnect }>
) => {
  const attach = (socket: SyncWebSocketLike): MultiplexedSyncSocketConnection =>
    createServerMuxSocket(socket, (_ch, meta, callbacks) => {
      const room = parseOpenRoom(meta);

      if (!room) return null;

      const conn = server.connect(
        {
          close: (code) => {
            callbacks.closeChannel(code);
          },
          creditPool: callbacks.creditPool,
          send: (data) => {
            if (callbacks.isChannelClosed()) return;
            if (
              data.startsWith(SYNC_PRESENCE_PREFIX) &&
              callbacks.queuedBytes() > MAX_PRESENCE_BUFFERED_BYTES
            ) {
              return;
            }
            callbacks.sendData(data);
          },
        },
        { room }
      );

      return {
        close: () => {
          conn.close();
        },
        receive: (data) => {
          conn.receive(data).catch(() => {});
        },
      };
    });

  return Object.assign(attach, {
    protocol: SYNC_WEBSOCKET_PROTOCOL,
  });
};

/**
 * Creates an in-process loopback `MultiTabMuxDial` backed by a `createSyncServer`
 * instance so multi-tab single-socket tests run deterministically with zero network I/O.
 */
export const loopbackMuxDial = (
  server: Readonly<{ connect: SyncConnect }>
): MultiTabMuxDial => createLoopbackMuxDial(multiplexWebSocketHandler(server));
