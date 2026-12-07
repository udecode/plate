import type { EditorRuntimeCarrier } from '../../core/editor-runtime';
import type { Editor } from '../../interfaces/editor';
import {
  createWireChunkBudget,
  createWireCreditPool,
} from '../../sync/wire/chunking';
import {
  encodeMuxClose,
  encodeMuxData,
  parseMuxFrame,
  SYNC_MAX_MUX_CHANNELS,
  SYNC_MUX_PREFIX,
} from '../../sync/wire/multi-tab-mux';
import type { MultiTabMuxDial } from '../../sync/wire/multi-tab-types';
import { SYNC_CLOSE } from '../../sync/wire/protocol';
import {
  createWorkspaceSocketCodec,
  type WorkspaceSocketCodec,
} from '../socket-codec';
import type {
  WorkspaceWireClientMessage,
  WorkspaceWireServerMessage,
} from '../types';
import type { WorkspaceAuthRequest, WorkspaceSyncServer } from './index';

export { SYNC_MAX_MUX_CHANNELS, SYNC_MUX_PREFIX };

/** Minimal physical socket interface accepted by `multiplexWorkspaceSocket`. */
export type WorkspaceMuxWebSocketLike = Readonly<{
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

/** Handle returned by `multiplexWorkspaceSocket`. */
export type MultiplexedWorkspaceSocketConnection = Readonly<{
  close: () => void;
  receive: (text: string) => void;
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

const parseAuthMeta = (meta: string): WorkspaceAuthRequest | null => {
  try {
    const parsed = JSON.parse(meta) as unknown;

    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      typeof (parsed as { actor?: unknown }).actor === 'string' &&
      (parsed as { actor: string }).actor.length > 0
    ) {
      return parsed as WorkspaceAuthRequest;
    }
  } catch {
    // Reject malformed auth metadata.
  }

  return null;
};

/**
 * Bridges ONE physical socket carrying `m:` virtual-channel frames to a
 * `WorkspaceSyncServer`, creating an isolated `server.connect()` peer per
 * virtual channel so per-tab grants, Shape cursors, `txid`s, `doc-open`
 * baselines, and `doc-cohort` broadcasts stay completely isolated over one socket.
 */
export const multiplexWorkspaceSocket = <
  TEditor extends EditorRuntimeCarrier = Editor,
>(
  server: WorkspaceSyncServer<TEditor>,
  socket: WorkspaceMuxWebSocketLike
): MultiplexedWorkspaceSocketConnection => {
  type ChannelEntry = {
    codec: WorkspaceSocketCodec;
    conn: Readonly<{
      close: () => void;
      send: (message: WorkspaceWireClientMessage) => void;
    }>;
    suppressClose: boolean;
  };
  const channels = new Map<string, ChannelEntry>();
  const sharedBudget = createWireChunkBudget();
  const sharedCreditPool = createWireCreditPool();
  let channelSeq = 0;
  let closed = false;

  const closeAll = () => {
    if (closed) return;
    closed = true;
    const active = [...channels.values()];

    channels.clear();
    for (const entry of active) {
      entry.suppressClose = true;
      entry.codec.close('closed');
      try {
        entry.conn.close();
      } catch {
        // Ignore individual peer teardown errors.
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
      const auth = parseAuthMeta(parsed.meta);

      if (!auth) {
        safeSend(encodeMuxClose(parsed.ch, SYNC_CLOSE.unauthorized));

        return;
      }
      const prev = channels.get(parsed.ch);

      if (prev) {
        prev.suppressClose = true;
        prev.codec.close('reopened');
        channels.delete(parsed.ch);
        prev.conn.close();
      }
      if (channels.size >= SYNC_MAX_MUX_CHANNELS) {
        safeSend(encodeMuxClose(parsed.ch, SYNC_CLOSE.refused));

        return;
      }
      let channelClosed = false;
      let entry: ChannelEntry | null = null;
      let conn: ReturnType<WorkspaceSyncServer['connect']> | null = null;
      const closeChannelProtocolError = () => {
        if (closed || channelClosed) return;
        channelClosed = true;
        codec.close('protocol');
        if (entry && channels.get(parsed.ch) === entry) {
          channels.delete(parsed.ch);
        }
        conn?.close();
        safeSend(encodeMuxClose(parsed.ch, 1002));
      };

      channelSeq += 1;
      const codec = createWorkspaceSocketCodec({
        budget: sharedBudget,
        creditPool: sharedCreditPool,
        idPrefix: `w${channelSeq.toString(36)}`,
        onMessage: (message) => {
          if (closed || channelClosed || !conn) return;
          if (
            typeof message !== 'object' ||
            message === null ||
            Array.isArray(message) ||
            typeof (message as { type?: unknown }).type !== 'string'
          ) {
            closeChannelProtocolError();

            return;
          }
          try {
            conn.send(message as WorkspaceWireClientMessage);
          } catch {
            closeChannelProtocolError();
          }
        },
        onProtocolError: closeChannelProtocolError,
        sendFrame: (frame) => {
          if (closed || channelClosed) return;
          safeSend(encodeMuxData(parsed.ch, frame));
        },
      });

      try {
        conn = server.connect(auth, {
          onClose: (reason) => {
            if (channelClosed) return;
            channelClosed = true;
            codec.close('closed');
            if (entry && channels.get(parsed.ch) === entry) {
              channels.delete(parsed.ch);
            }
            if (!closed && !entry?.suppressClose) {
              const code =
                reason === 'grant-revoked' || reason === 'unauthorized'
                  ? SYNC_CLOSE.unauthorized
                  : 1000;

              safeSend(encodeMuxClose(parsed.ch, code));
            }
          },
          onMessage: (message: WorkspaceWireServerMessage) => {
            if (closed || channelClosed) return;
            codec.sendMessage(message);
          },
        });
      } catch {
        codec.close('unauthorized');
        safeSend(encodeMuxClose(parsed.ch, SYNC_CLOSE.unauthorized));

        return;
      }

      entry = { codec, conn, suppressClose: false };
      if (!channelClosed) {
        channels.set(parsed.ch, entry);
      }

      return;
    }

    if (parsed.kind === 'data') {
      const entry = channels.get(parsed.ch);

      if (!entry) return;
      entry.codec.receiveFrame(parsed.data);

      return;
    }

    if (parsed.kind === 'close') {
      const entry = channels.get(parsed.ch);

      if (!entry) return;
      entry.suppressClose = true;
      entry.codec.close('closed');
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
      try {
        socket.close?.();
      } catch {
        // Ignore already-closed sockets.
      }
    },
    receive,
  });
};

/**
 * In-process loopback `MultiTabMuxDial` connecting directly to a
 * `WorkspaceSyncServer` over `m:` virtual channels with zero network I/O.
 */
export const loopbackWorkspaceMuxDial =
  <TEditor extends EditorRuntimeCarrier = Editor>(
    server: WorkspaceSyncServer<TEditor>
  ): MultiTabMuxDial =>
  (events) => {
    let closed = false;
    const mux = multiplexWorkspaceSocket(server, {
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
