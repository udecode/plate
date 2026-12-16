import { cloneValue, type DocumentValue, type Editor } from '../../core';
import type { SyncTransport } from '../compat-contracts';
import type { WireEnvelopeV4 } from '../wire';
import { SyncServerRoom } from './index';
import type {
  ServerAdmissionResult,
  SyncAccess,
  SyncAdmitCallOptions,
  SyncGrant,
  SyncRequest,
  SyncServerRoomOptions,
} from './types';

export const SYNC_MAX_DELEGATED_ACTORS = 32;
export const SYNC_MAX_GRANT_BYTES = 16_384;
export const SYNC_MAX_GRANT_META_BYTES = 4096;

export interface SyncDelegatedActor {
  readonly access: SyncAccess;
  readonly actorId: string;
}

export interface SyncBroadcastMatch {
  readonly actorId?: string;
  readonly room: string;
}

export interface SyncRoomUpdateResult {
  readonly accepted: boolean;
  readonly committed?: WireEnvelopeV4;
  readonly revision: number;
}

export interface SyncSettledEvent {
  readonly revision: number;
  readonly room: string;
}

export interface StoredRoom {
  readonly document: DocumentValue;
  readonly log: readonly WireEnvelopeV4[];
  readonly revision: number;
  readonly room: string;
}

export interface SyncStorage {
  readonly deleteRoom?: (room: string) => Promise<void>;
  readonly loadRoom: (room: string) => Promise<StoredRoom | null>;
  readonly saveRoom: (stored: StoredRoom) => Promise<void>;
}

export interface SyncConnection {
  readonly close: () => void;
  readonly grant?: SyncGrant;
  readonly id: string;
  readonly room: string;
  readonly send: (message: string | WireEnvelopeV4) => void;
}

export interface SyncServerOptions extends SyncServerRoomOptions {
  readonly authorize?: (
    request: SyncRequest
  ) => Promise<SyncGrant | null> | SyncGrant | null;
  readonly editor?: () => Editor;
  readonly onSettled?: (event: SyncSettledEvent) => void;
  readonly storage?: SyncStorage;
}

export interface SyncServer {
  readonly admit: (
    room: string,
    envelope: WireEnvelopeV4,
    options?: SyncAdmitCallOptions
  ) => Promise<ServerAdmissionResult>;
  readonly broadcast: (
    match: SyncBroadcastMatch,
    envelope: WireEnvelopeV4
  ) => number;
  readonly connect: (conn: SyncConnection) => () => void;
  readonly getRoom: (room: string) => SyncServerRoom;
  readonly getSnapshot: (
    room: string,
    options?: SyncAdmitCallOptions
  ) => { readonly revision: number; readonly value: DocumentValue };
}

export function memoryStorage(): SyncStorage {
  const rooms = new Map<string, StoredRoom>();
  return {
    deleteRoom: (room) => {
      rooms.delete(room);
      return Promise.resolve();
    },
    loadRoom: (room) => {
      const found = rooms.get(room);
      return Promise.resolve(found ? cloneValue(found) : null);
    },
    saveRoom: (stored) => {
      rooms.set(stored.room, cloneValue(stored));
      return Promise.resolve();
    },
  };
}

export function createSyncServer(options: SyncServerOptions = {}): SyncServer {
  const rooms = new Map<string, SyncServerRoom>();
  const connections = new Map<string, Set<SyncConnection>>();
  const getRoom = (roomName: string): SyncServerRoom => {
    let r = rooms.get(roomName);
    if (!r) {
      r = new SyncServerRoom({ children: [] }, { ...options, room: roomName });
      rooms.set(roomName, r);
    }
    return r;
  };
  return {
    admit: async (roomName, envelope, callOpts) => {
      const r = getRoom(roomName);
      const res = await r.admitAsync(envelope, callOpts);
      if (res.accepted && res.committed) {
        const peers = connections.get(roomName);
        if (peers) {
          for (const peer of peers) {
            try {
              peer.send(res.committed);
            } catch {
              peers.delete(peer);
            }
          }
        }
        options.onSettled?.({ revision: r.getRevision(), room: roomName });
      }
      return res;
    },
    broadcast: (match, envelope) => {
      const peers = connections.get(match.room);
      if (!peers) return 0;
      let count = 0;
      for (const peer of peers) {
        if (match.actorId && peer.grant?.actor !== match.actorId) continue;
        try {
          peer.send(envelope);
          count += 1;
        } catch {
          peers.delete(peer);
        }
      }
      return count;
    },
    connect: (conn) => {
      let peers = connections.get(conn.room);
      if (!peers) {
        peers = new Set();
        connections.set(conn.room, peers);
      }
      peers.add(conn);
      return () => {
        peers?.delete(conn);
      };
    },
    getRoom,
    getSnapshot: (roomName, callOpts) =>
      getRoom(roomName).getSnapshot(callOpts),
  };
}

export interface LoopbackTransportRequest {
  readonly room: string;
  readonly token?:
    | string
    | (() =>
        | Promise<string | Readonly<{ token: string }>>
        | string
        | Readonly<{ token: string }>);
}

export function loopbackTransport(
  server: SyncServer,
  roomOrRequest: string | LoopbackTransportRequest,
  options?: SyncAdmitCallOptions
): SyncTransport {
  const room =
    typeof roomOrRequest === 'string' ? roomOrRequest : roomOrRequest.room;
  const listeners = new Set<(env: WireEnvelopeV4) => void>();
  let disconnectConn: (() => void) | null = null;
  return {
    connect: () => {
      disconnectConn = server.connect({
        close: () => {
          disconnectConn?.();
        },
        grant: options?.grant,
        id: `loopback-${Math.random().toString(36).slice(2, 8)}`,
        room,
        send: (msg) => {
          if (typeof msg !== 'string') {
            for (const l of listeners) l(msg);
          }
        },
      });
    },
    disconnect: () => {
      disconnectConn?.();
      disconnectConn = null;
    },
    onEnvelope: (listener: (env: WireEnvelopeV4) => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    send: (env: WireEnvelopeV4) => server.admit(room, env, options),
  };
}

export function parseSyncUpgradeProtocol(header: string | null | undefined): {
  readonly protocol: string | null;
  readonly token: string | null;
} {
  if (!header) return { protocol: null, token: null };
  const parts = header
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean);
  const protocol =
    parts.find((p) => p.startsWith('editor-sync')) ?? parts[0] ?? null;
  const tokenPart = parts.find((p) => p.startsWith('bearer.'));
  return {
    protocol,
    token: tokenPart ? tokenPart.slice('bearer.'.length) : null,
  };
}
