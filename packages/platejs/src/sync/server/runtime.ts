import type {
  PersistedSyncRoomState,
  ServerAdmissionResult,
  SyncAccess,
  SyncAdmitCallOptions,
  SyncAdmitContext,
  SyncAdmitDecision,
  SyncAdmitHook,
  SyncGrant,
  SyncLensContext,
  SyncRequest,
  SyncServerRoomOptions,
} from './types';

export { canonicalAuditChange, resolveDelegatedActorGrant } from './audit';
export {
  type RebasePipelinedResult,
  type ServerCommittedUpdate,
  type SymmetricCorrectionFn,
  transformServerUpdate,
} from './rebase';
export { SyncServerRoom } from './room';
export * from './server-api';
export type {
  PersistedSyncRoomState,
  ServerAdmissionResult,
  SyncAccess,
  SyncAdmitCallOptions,
  SyncAdmitContext,
  SyncAdmitDecision,
  SyncAdmitHook,
  SyncGrant,
  SyncLensContext,
  SyncRequest,
  SyncServerRoomOptions,
};

/** WebSocket subprotocol identifier negotiated by the Plate sync server. */
export const SYNC_WEBSOCKET_PROTOCOL = 'editor-sync.v4' as const;

const MAX_PRESENCE_BUFFERED_BYTES = 64 * 1024;
const MAX_DOCUMENT_BUFFERED_BYTES = 8 * 1024 * 1024;
const SLOW_CONSUMER_CLOSE_CODE = 4429;

/** Minimal WebSocket interface accepted by the server `webSocketHandler`. */
export interface SyncWebSocketLike {
  readonly addEventListener?: (
    type: 'close' | 'error' | 'message',
    listener: (event: unknown) => void
  ) => void;
  readonly bufferedAmount?: number;
  readonly close: (code?: number, reason?: string) => void;
  readonly getBufferedAmount?: () => number;
  readonly off?: (
    type: 'close' | 'error' | 'message',
    listener: (...args: readonly unknown[]) => void
  ) => void;
  readonly on?: (
    type: 'close' | 'error' | 'message',
    listener: (...args: readonly unknown[]) => void
  ) => void;
  readonly removeEventListener?: (
    type: 'close' | 'error' | 'message',
    listener: (event: unknown) => void
  ) => void;
  readonly removeListener?: (
    type: 'close' | 'error' | 'message',
    listener: (...args: readonly unknown[]) => void
  ) => void;
  readonly send: (frame: string) => void;
}

function textFromWebSocketMessage(payload: unknown): string | null {
  if (typeof payload === 'string') return payload;
  if (payload instanceof Uint8Array) {
    return new TextDecoder().decode(payload);
  }
  if (payload instanceof ArrayBuffer) {
    return new TextDecoder().decode(new Uint8Array(payload));
  }
  if (Array.isArray(payload)) {
    const chunks = payload.filter(
      (part): part is Uint8Array => part instanceof Uint8Array
    );
    if (chunks.length !== payload.length) return null;
    const total = chunks.reduce((sum, part) => sum + part.byteLength, 0);
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const part of chunks) {
      merged.set(part, offset);
      offset += part.byteLength;
    }
    return new TextDecoder().decode(merged);
  }
  if (
    typeof payload === 'object' &&
    payload !== null &&
    'data' in payload &&
    (payload as { readonly data?: unknown }).data !== undefined
  ) {
    return textFromWebSocketMessage(
      (payload as { readonly data: unknown }).data
    );
  }
  return null;
}

/** Creates a WebSocket connection handler enforcing backpressure for a sync server. */
export function webSocketHandler(server: import('./server-api').SyncServer) {
  const attach = (
    socket: SyncWebSocketLike,
    request: SyncRequest
  ): import('./server-api').SyncServerConnection => {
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
    let detached = false;
    let detachListeners = () => {};
    const detach = () => {
      if (detached) return;
      detached = true;
      detachListeners();
    };
    const connection = server.connect(
      {
        close: (code, reason) => {
          closed = true;
          detach();
          closeSocket(code, reason);
        },
        send: (data) => {
          if (closed) return;
          const queued = queuedBytes();
          if (data.startsWith('p:')) {
            if (queued > MAX_PRESENCE_BUFFERED_BYTES) return;
          } else if (queued > MAX_DOCUMENT_BUFFERED_BYTES) {
            closed = true;
            detach();
            closeSocket(
              SLOW_CONSUMER_CLOSE_CODE,
              'The socket buffered too much data.'
            );
            connection.close();
            return;
          }
          try {
            socket.send(data);
          } catch {
            closed = true;
            detach();
            connection.close();
          }
        },
      },
      request
    );

    const onMessage = (raw: unknown, isBinary?: unknown) => {
      if (closed || isBinary === true) return;
      const text = textFromWebSocketMessage(raw);
      if (text !== null) {
        connection.receive(text).catch(() => {});
      }
    };
    const onClose = () => {
      detach();
      if (closed) return;
      closed = true;
      connection.close();
    };

    if (!closed) {
      if (typeof socket.on === 'function') {
        socket.on('message', onMessage);
        socket.on('close', onClose);
        socket.on('error', onClose);
        detachListeners = () => {
          const remove = socket.off ?? socket.removeListener;
          if (typeof remove === 'function') {
            remove.call(socket, 'message', onMessage);
            remove.call(socket, 'close', onClose);
            remove.call(socket, 'error', onClose);
          }
        };
      } else if (typeof socket.addEventListener === 'function') {
        socket.addEventListener('message', onMessage);
        socket.addEventListener('close', onClose);
        socket.addEventListener('error', onClose);
        detachListeners = () => {
          if (typeof socket.removeEventListener === 'function') {
            socket.removeEventListener('message', onMessage);
            socket.removeEventListener('close', onClose);
            socket.removeEventListener('error', onClose);
          }
        };
      }
    }

    return {
      ...connection,
      close: () => {
        closed = true;
        detach();
        connection.close();
      },
    };
  };

  return Object.assign(attach, {
    protocol: SYNC_WEBSOCKET_PROTOCOL,
  });
}

/** Adapter contract bridging a sync room with an external data source. */
export interface ExternalMountAdapter {
  readonly id: string;
  readonly pull?: (cursor?: string | null) => Promise<readonly unknown[]>;
  readonly push?: (entries: readonly unknown[]) => Promise<void>;
}

/** Freezes a field ownership mapping between local and external sync writers. */
export function defineFieldOwnershipLedger<
  TFields extends Readonly<
    Record<string, 'bidirectional' | 'external' | 'local'>
  >,
>(fields: TFields): Readonly<TFields> {
  return Object.freeze({ ...fields });
}

/** Creates a frozen trigger pairing a sync room with an external mount adapter. */
export function createExternalMountTrigger(
  spec: Readonly<{ adapter: ExternalMountAdapter; room: string }>
) {
  return Object.freeze({ ...spec });
}

/** Pulls inbound updates from an external mount adapter since an optional cursor. */
export async function applyExternalMountInbound(
  adapter: ExternalMountAdapter,
  cursor?: string | null
): Promise<readonly unknown[]> {
  return (await adapter.pull?.(cursor)) ?? [];
}

/** Pushes queued outbox entries to an external mount adapter and returns count. */
export async function deliverExternalMountOutbox(
  adapter: ExternalMountAdapter,
  entries: readonly unknown[]
): Promise<number> {
  if (entries.length === 0) return 0;
  await adapter.push?.(entries);
  return entries.length;
}
