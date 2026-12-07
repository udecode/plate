import { createWireCreditPool } from '../wire/chunking';
import {
  encodeMuxClose,
  encodeMuxData,
  parseMuxFrame,
  SYNC_MAX_MUX_CHANNELS,
  SYNC_MUX_PREFIX,
} from '../wire/multi-tab-mux';
import type { MultiTabMuxDial } from '../wire/multi-tab-types';
import { SYNC_PRESENCE_PREFIX } from '../wire/presence';
import { SYNC_CLOSE, SYNC_WEBSOCKET_PROTOCOL } from '../wire/protocol';
import type { SyncConnect, SyncConnection } from './server';
import type { SyncWebSocketLike } from './websocket';

export { SYNC_MAX_MUX_CHANNELS, SYNC_MUX_PREFIX };

const MAX_PRESENCE_BUFFERED_BYTES = 64 * 1024;
const MAX_DOCUMENT_BUFFERED_BYTES = 8 * 1024 * 1024;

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
  const attach = (
    socket: SyncWebSocketLike
  ): MultiplexedSyncSocketConnection => {
    type ChannelEntry = {
      conn: SyncConnection;
      suppressClose: boolean;
    };
    const channels = new Map<string, ChannelEntry>();
    // Account chunk credit across all virtual channels on this physical socket
    // so concurrent transfers never exceed MAX_DOCUMENT_BUFFERED_BYTES (8 MiB).
    const creditPool = createWireCreditPool();
    let closed = false;

    const queuedBytes = () =>
      typeof socket.getBufferedAmount === 'function'
        ? socket.getBufferedAmount()
        : (socket.bufferedAmount ?? 0);

    const closeSocket = (code?: number, reason?: string) => {
      try {
        socket.close?.(code, reason);
      } catch {
        // Ignore teardown throws on already-closed sockets.
      }
    };

    const closeAll = () => {
      if (closed) return;
      closed = true;
      const active = [...channels.values()];

      channels.clear();
      for (const entry of active) {
        entry.suppressClose = true;
        try {
          entry.conn.close();
        } catch {
          // Ignore individual peer close errors.
        }
      }
    };

    const safeSend = (data: string): void => {
      if (closed) return;
      try {
        socket.send(data);
      } catch {
        closeAll();
      }
    };

    const receive = (text: string) => {
      if (closed) return;
      const parsed = parseMuxFrame(text);

      if (!parsed) return;

      if (parsed.kind === 'open') {
        const room = parseOpenRoom(parsed.meta);

        if (!room) {
          safeSend(encodeMuxClose(parsed.ch, SYNC_CLOSE.unauthorized));

          return;
        }
        const prev = channels.get(parsed.ch);

        if (prev) {
          prev.suppressClose = true;
          channels.delete(parsed.ch);
          prev.conn.close();
        }
        if (channels.size >= SYNC_MAX_MUX_CHANNELS) {
          safeSend(encodeMuxClose(parsed.ch, SYNC_CLOSE.refused));

          return;
        }
        let channelClosed = false;
        let entry: ChannelEntry | null = null;
        let conn: ReturnType<typeof server.connect>;

        try {
          conn = server.connect(
            {
              close: (code) => {
                if (channelClosed) return;
                channelClosed = true;
                if (entry && channels.get(parsed.ch) === entry) {
                  channels.delete(parsed.ch);
                }
                if (!closed && !entry?.suppressClose) {
                  safeSend(encodeMuxClose(parsed.ch, code));
                }
              },
              creditPool,
              send: (data) => {
                if (closed || channelClosed) return;
                const queued = queuedBytes();

                if (data.startsWith(SYNC_PRESENCE_PREFIX)) {
                  if (queued > MAX_PRESENCE_BUFFERED_BYTES) return;
                } else if (queued > MAX_DOCUMENT_BUFFERED_BYTES) {
                  channelClosed = true;
                  if (entry && channels.get(parsed.ch) === entry) {
                    channels.delete(parsed.ch);
                  }
                  entry?.conn.close();
                  safeSend(encodeMuxClose(parsed.ch, SYNC_CLOSE.slow));

                  return;
                }
                safeSend(encodeMuxData(parsed.ch, data));
              },
            },
            { room }
          );
        } catch {
          safeSend(encodeMuxClose(parsed.ch, SYNC_CLOSE.unauthorized));

          return;
        }

        entry = { conn, suppressClose: false };
        if (!channelClosed) {
          channels.set(parsed.ch, entry);
        } else {
          conn.close();
        }

        return;
      }

      if (parsed.kind === 'data') {
        const entry = channels.get(parsed.ch);

        if (!entry) return;
        entry.conn.receive(parsed.data).catch(() => {});

        return;
      }

      if (parsed.kind === 'close') {
        const entry = channels.get(parsed.ch);

        if (!entry) return;
        entry.suppressClose = true;
        channels.delete(parsed.ch);
        entry.conn.close();
      }
    };

    const onMessage = (raw: unknown) => {
      const text = textFromMessage(raw);

      if (text !== null) {
        receive(text);
      }
    };

    const onClose = () => {
      closeAll();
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

    return Object.freeze({
      close: () => {
        closeAll();
        closeSocket();
      },
      receive,
    });
  };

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
): MultiTabMuxDial => {
  const handle = multiplexWebSocketHandler(server);

  return (events) => {
    let closed = false;
    const mux = handle({
      close: (code) => {
        if (closed) return;
        closed = true;
        events.closed(code);
      },
      send: (data) => {
        if (!closed) {
          queueMicrotask(() => {
            if (!closed) events.text(data);
          });
        }
      },
    });

    queueMicrotask(() => {
      if (!closed) events.open();
    });

    return {
      close: () => {
        if (closed) return;
        closed = true;
        mux.close();
      },
      send: (data) => {
        if (!closed) {
          mux.receive(data);
        }
      },
    };
  };
};
