import type { EditorRuntimeCarrier } from '../../core/editor-runtime';
import type { Editor } from '../../interfaces/editor';
import { createWireChunkBudget } from '../../sync/wire/chunking';
import type { MultiTabMuxDial } from '../../sync/wire/multi-tab-types';
import { SYNC_CLOSE } from '../../sync/wire/protocol';
import {
  createLoopbackMuxDial,
  createServerMuxSocket,
} from '../../sync/wire/server-multiplex';
import { createWorkspaceSocketCodec } from '../socket-codec';
import type {
  WorkspaceWireClientMessage,
  WorkspaceWireServerMessage,
} from '../types';
import type { WorkspaceAuthRequest, WorkspaceSyncServer } from './index';

/** Minimal physical socket interface accepted by `multiplexWorkspaceSocket`. */
export type WorkspaceMuxWebSocketLike = Readonly<{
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

/** Handle returned by `multiplexWorkspaceSocket`. */
export type MultiplexedWorkspaceSocketConnection = Readonly<{
  close: () => void;
  receive: (text: string) => void;
}>;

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
  const sharedBudget = createWireChunkBudget();
  let channelSeq = 0;

  return createServerMuxSocket(socket, (_ch, meta, callbacks) => {
    const auth = parseAuthMeta(meta);

    if (!auth) return null;

    let conn: ReturnType<WorkspaceSyncServer<TEditor>['connect']> | null = null;
    let codecClosed = false;

    const closeCodec = (
      reason: 'closed' | 'protocol' | 'reopened' | 'unauthorized'
    ) => {
      if (codecClosed) return;
      codecClosed = true;
      codec.close(reason);
    };

    const closeChannelProtocolError = () => {
      if (callbacks.isChannelClosed()) return;
      closeCodec('protocol');
      callbacks.closeChannel(1002);
    };

    channelSeq += 1;
    const codec = createWorkspaceSocketCodec({
      budget: sharedBudget,
      creditPool: callbacks.creditPool,
      idPrefix: `w${channelSeq.toString(36)}`,
      onMessage: (message) => {
        if (callbacks.isChannelClosed() || !conn) return;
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
        callbacks.sendData(frame);
      },
    });

    try {
      conn = server.connect(auth, {
        onClose: (reason) => {
          closeCodec('closed');
          const code =
            reason === 'grant-revoked' || reason === 'unauthorized'
              ? SYNC_CLOSE.unauthorized
              : 1000;

          callbacks.closeChannel(code);
        },
        onMessage: (message: WorkspaceWireServerMessage) => {
          if (callbacks.isChannelClosed()) return;
          codec.sendMessage(message);
        },
      });
    } catch {
      closeCodec('unauthorized');

      return null;
    }

    return {
      close: () => {
        closeCodec('closed');
        conn?.close();
      },
      receive: (data) => {
        codec.receiveFrame(data);
      },
    };
  });
};

/**
 * In-process loopback `MultiTabMuxDial` connecting directly to a
 * `WorkspaceSyncServer` over `m:` virtual channels with zero network I/O.
 */
export const loopbackWorkspaceMuxDial = <
  TEditor extends EditorRuntimeCarrier = Editor,
>(
  server: WorkspaceSyncServer<TEditor>
): MultiTabMuxDial =>
  createLoopbackMuxDial((socket) => multiplexWorkspaceSocket(server, socket));
