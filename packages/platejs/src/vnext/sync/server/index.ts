import { cloneValue } from '../../core';
import type { WireEnvelopeV4 } from '../wire';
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

function isValidDelimiterPrefix(prefix: string): boolean {
  if (prefix.length < 2 || prefix.length > 128) return false;
  if (prefix.includes('\0')) return false;
  const last = prefix.at(-1);
  if (last !== ':' && last !== '/' && last !== '-' && last !== '.') {
    return false;
  }
  return prefix.slice(0, -1).trim().length > 0;
}

export function resolveDelegatedActorGrant(
  grant: SyncGrant,
  actorId: string
): {
  readonly access: SyncAccess;
  readonly allowed: boolean;
  readonly delegated: boolean;
} {
  if (grant.actor === actorId) {
    return { access: grant.access, allowed: true, delegated: false };
  }
  if (
    grant.access === 'read' ||
    !Array.isArray(grant.delegatedActors) ||
    actorId.length === 0
  ) {
    return { access: grant.access, allowed: false, delegated: false };
  }
  const resolveAccess = (requested?: SyncAccess): SyncAccess =>
    requested === 'edit' && grant.access === 'edit' ? 'edit' : 'suggest';

  let matchedPrefixLen = -1;
  let matchedPrefixAccess: SyncAccess | null = null;

  for (const entry of grant.delegatedActors) {
    if (typeof entry === 'string') {
      if (entry === actorId) {
        return { access: 'suggest', allowed: true, delegated: true };
      }
      continue;
    }
    if (!entry || typeof entry !== 'object') continue;
    const exact =
      typeof entry.actor === 'string'
        ? entry.actor
        : typeof entry.actorId === 'string'
          ? entry.actorId
          : null;
    if (exact !== null) {
      if (exact === actorId) {
        return {
          access: resolveAccess(entry.access),
          allowed: true,
          delegated: true,
        };
      }
      continue;
    }
    if (
      typeof entry.prefix === 'string' &&
      isValidDelimiterPrefix(entry.prefix) &&
      actorId.startsWith(entry.prefix) &&
      actorId.length > entry.prefix.length &&
      entry.prefix.length > matchedPrefixLen
    ) {
      matchedPrefixLen = entry.prefix.length;
      matchedPrefixAccess = resolveAccess(entry.access);
    }
  }
  if (matchedPrefixAccess !== null) {
    return { access: matchedPrefixAccess, allowed: true, delegated: true };
  }
  return { access: grant.access, allowed: false, delegated: false };
}

export function canonicalAuditChange(env: WireEnvelopeV4): WireEnvelopeV4 {
  return {
    actorId: env.actorId,
    baseRevision: env.baseRevision,
    clientSeq: env.clientSeq,
    ...(env.encryptedPayload !== undefined
      ? { encryptedPayload: env.encryptedPayload }
      : {}),
    steps: cloneValue(env.steps),
    timestamp: env.timestamp,
    version: 4,
  };
}

export const SYNC_WEBSOCKET_PROTOCOL = 'editor-sync.v4' as const;

const MAX_PRESENCE_BUFFERED_BYTES = 64 * 1024;
const MAX_DOCUMENT_BUFFERED_BYTES = 8 * 1024 * 1024;
const SLOW_CONSUMER_CLOSE_CODE = 4429;

export interface SyncWebSocketLike {
  readonly addEventListener?: (
    type: 'close' | 'error' | 'message',
    listener: (event: unknown) => void
  ) => void;
  readonly bufferedAmount?: number;
  readonly close: (code?: number, reason?: string) => void;
  readonly getBufferedAmount?: () => number;
  readonly on?: (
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
    const connection = server.connect(
      {
        close: (code, reason) => {
          closed = true;
          closeSocket(code, reason);
        },
        send: (data) => {
          if (closed) return;
          const queued = queuedBytes();
          if (data.startsWith('p:')) {
            if (queued > MAX_PRESENCE_BUFFERED_BYTES) return;
          } else if (queued > MAX_DOCUMENT_BUFFERED_BYTES) {
            closed = true;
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
      if (closed) return;
      closed = true;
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
}

export interface ExternalMountAdapter {
  readonly id: string;
  readonly pull?: (cursor?: string | null) => Promise<readonly unknown[]>;
  readonly push?: (entries: readonly unknown[]) => Promise<void>;
}

export function defineFieldOwnershipLedger<
  TFields extends Readonly<
    Record<string, 'bidirectional' | 'external' | 'local'>
  >,
>(fields: TFields): Readonly<TFields> {
  return Object.freeze({ ...fields });
}

export function createExternalMountTrigger(
  spec: Readonly<{ adapter: ExternalMountAdapter; room: string }>
) {
  return Object.freeze({ ...spec });
}

export async function applyExternalMountInbound(
  adapter: ExternalMountAdapter,
  cursor?: string | null
): Promise<readonly unknown[]> {
  return (await adapter.pull?.(cursor)) ?? [];
}

export async function deliverExternalMountOutbox(
  adapter: ExternalMountAdapter,
  entries: readonly unknown[]
): Promise<number> {
  if (entries.length === 0) return 0;
  await adapter.push?.(entries);
  return entries.length;
}
