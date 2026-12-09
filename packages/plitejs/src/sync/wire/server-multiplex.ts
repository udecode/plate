import { createWireCreditPool, type WireCreditPool } from './chunking';
import {
  encodeMuxClose,
  encodeMuxData,
  parseMuxFrame,
  SYNC_MAX_MUX_CHANNELS,
} from './multi-tab-mux';
import type { MultiTabMuxDial } from './multi-tab-types';
import { SYNC_CLOSE } from './protocol';

export const MAX_PRESENCE_BUFFERED_BYTES = 64 * 1024;
const MAX_DOCUMENT_BUFFERED_BYTES = 8 * 1024 * 1024;

export type ServerMuxSocketLike = Readonly<{
  addEventListener?: (
    type: 'close' | 'error' | 'message',
    listener: (event: unknown) => void
  ) => void;
  bufferedAmount?: number;
  close?: (code?: number, reason?: string) => void;
  getBufferedAmount?: () => number;
  on?: (
    type: 'close' | 'error' | 'message',
    listener: (...args: readonly unknown[]) => void
  ) => void;
  send: (data: string) => void;
}>;

export type MultiplexedServerSocketConnection = Readonly<{
  close: () => void;
  receive: (text: string) => void;
}>;

export type ServerMuxChannelCallbacks = Readonly<{
  closeChannel: (code?: number) => void;
  creditPool: WireCreditPool;
  isChannelClosed: () => boolean;
  queuedBytes: () => number;
  sendData: (data: string) => void;
}>;

export type ServerMuxChannelHandle = Readonly<{
  close: () => void;
  receive: (data: string) => void;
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

export const createServerMuxSocket = (
  socket: ServerMuxSocketLike,
  openChannel: (
    ch: string,
    meta: string,
    callbacks: ServerMuxChannelCallbacks
  ) => ServerMuxChannelHandle | null
): MultiplexedServerSocketConnection => {
  type ChannelEntry = {
    handle: ServerMuxChannelHandle;
    suppressClose: boolean;
  };
  const channels = new Map<string, ChannelEntry>();
  const creditPool = createWireCreditPool();
  let closed = false;

  const queuedBytes = () =>
    typeof socket.getBufferedAmount === 'function'
      ? socket.getBufferedAmount()
      : (socket.bufferedAmount ?? 0);

  const closeAll = () => {
    if (closed) return;
    closed = true;
    const active = [...channels.values()];

    channels.clear();
    for (const entry of active) {
      entry.suppressClose = true;
      try {
        entry.handle.close();
      } catch {
        // Ignore individual channel teardown errors.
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
      const prev = channels.get(parsed.ch);

      if (prev) {
        prev.suppressClose = true;
        channels.delete(parsed.ch);
        prev.handle.close();
      }
      if (channels.size >= SYNC_MAX_MUX_CHANNELS) {
        safeSend(encodeMuxClose(parsed.ch, SYNC_CLOSE.refused));

        return;
      }

      let channelClosed = false;
      let entry: ChannelEntry | null = null;
      let handle: ServerMuxChannelHandle | null = null;

      const closeChannel = (code?: number) => {
        if (channelClosed) return;
        channelClosed = true;
        if (entry && channels.get(parsed.ch) === entry) {
          channels.delete(parsed.ch);
        }
        try {
          handle?.close();
        } catch {
          // Ignore reentrant teardown errors.
        }
        if (!closed && !entry?.suppressClose) {
          safeSend(encodeMuxClose(parsed.ch, code));
        }
      };

      const sendData = (data: string) => {
        if (closed || channelClosed) return;
        if (queuedBytes() > MAX_DOCUMENT_BUFFERED_BYTES) {
          closeChannel(SYNC_CLOSE.slow);

          return;
        }
        safeSend(encodeMuxData(parsed.ch, data));
      };

      try {
        handle = openChannel(parsed.ch, parsed.meta, {
          closeChannel,
          creditPool,
          isChannelClosed: () => closed || channelClosed,
          queuedBytes,
          sendData,
        });
      } catch {
        handle = null;
      }

      if (!handle) {
        if (!channelClosed) {
          channelClosed = true;
          safeSend(encodeMuxClose(parsed.ch, SYNC_CLOSE.unauthorized));
        }

        return;
      }

      entry = { handle, suppressClose: false };
      if (!channelClosed) {
        channels.set(parsed.ch, entry);
      } else {
        handle.close();
      }

      return;
    }

    if (parsed.kind === 'data') {
      const entry = channels.get(parsed.ch);

      if (!entry) return;
      entry.handle.receive(parsed.data);

      return;
    }

    if (parsed.kind === 'close') {
      const entry = channels.get(parsed.ch);

      if (!entry) return;
      entry.suppressClose = true;
      channels.delete(parsed.ch);
      entry.handle.close();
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
      try {
        socket.close?.();
      } catch {
        // Ignore already-closed sockets.
      }
    },
    receive,
  });
};

export const createLoopbackMuxDial =
  (
    attach: (socket: ServerMuxSocketLike) => MultiplexedServerSocketConnection
  ): MultiTabMuxDial =>
  (events) => {
    let closed = false;
    const mux = attach({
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
