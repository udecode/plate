import {
  cloneValue,
  type DocumentValue,
  type Editor,
  type EditorLensPort,
  isSafeObjectKey,
  sameValue,
  type Step,
} from '../../core';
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
  readonly change?: WireEnvelopeV4;
  readonly principal?: string;
  readonly revision: number;
  readonly room: string;
}

export interface StoredRoom {
  readonly document: DocumentValue;
  readonly log: readonly WireEnvelopeV4[];
  readonly revision: number;
  readonly room: string;
}

export interface SyncCheckpointRecord {
  readonly at: number;
  readonly document: DocumentValue;
  readonly version: number;
}

export interface SyncStorage {
  readonly appendSteps?: (
    room: string,
    envelopes: readonly WireEnvelopeV4[]
  ) => Promise<void>;
  readonly clearRoom?: (room: string) => Promise<void>;
  readonly deleteRoom?: (room: string) => Promise<void>;
  readonly loadCheckpoint?: (
    room: string
  ) => Promise<SyncCheckpointRecord | null>;
  readonly loadRoom?: (room: string) => Promise<StoredRoom | null>;
  readonly loadStepsSince?: (
    room: string,
    sinceRevision: number
  ) => Promise<readonly WireEnvelopeV4[]>;
  readonly saveCheckpoint?: (
    room: string,
    checkpoint: SyncCheckpointRecord
  ) => Promise<void>;
  readonly saveRoom?: (stored: StoredRoom) => Promise<void>;
}

export interface SyncPeerInfo {
  readonly actor: string;
  readonly grant: SyncGrant;
  readonly id: string;
  readonly peerId: string;
  readonly room: string;
}

export interface SyncDisconnectFilter {
  readonly actor?: string;
  readonly peerId?: string;
}

export interface SyncConnection {
  readonly close: () => void;
  readonly grant?: SyncGrant;
  readonly headers?: Readonly<Record<string, string | undefined>>;
  readonly id: string;
  readonly lens?: EditorLensPort | null;
  readonly room: string;
  readonly send: (message: string | WireEnvelopeV4) => void;
  readonly token?: string;
}

export interface SyncServerCallOptions extends SyncAdmitCallOptions {
  readonly headers?: Readonly<Record<string, string | undefined>>;
  readonly token?: string;
}

export interface SyncServerOptions extends SyncServerRoomOptions {
  readonly authorize?: (
    request: SyncRequest
  ) => Promise<SyncGrant | null> | SyncGrant | null;
  readonly documentId?: string;
  readonly editor?: () => Editor;
  readonly initialValue?: DocumentValue;
  readonly migrate?: (ctx: {
    readonly document: DocumentValue;
    readonly from?: number;
  }) => DocumentValue;
  readonly onAdmit?: SyncServerRoomOptions['admit'];
  readonly onRefused?: (event: Readonly<Record<string, unknown>>) => void;
  readonly onSettled?: (event: SyncSettledEvent) => Promise<void> | void;
  readonly storage?: SyncStorage;
  readonly unload?: 'auto' | 'host' | 'manual';
}

export interface SyncServer<_TEditor = unknown> {
  readonly admit: (
    room: string,
    envelope: WireEnvelopeV4,
    options?: SyncServerCallOptions
  ) => Promise<ServerAdmissionResult>;
  readonly broadcast: (
    match: SyncBroadcastMatch,
    envelope: WireEnvelopeV4
  ) => number;
  readonly connect: (conn: SyncConnection) => () => void;
  readonly disconnect: (
    roomOrPeerId: string,
    filter?: SyncDisconnectFilter
  ) => Promise<number>;
  readonly getRoom: (room?: string) => SyncServerRoom;
  readonly getSnapshot: (
    room?: string,
    options?: SyncServerCallOptions
  ) =>
    | { readonly revision: number; readonly value: DocumentValue }
    | Promise<{ readonly revision: number; readonly value: DocumentValue }>;
  readonly getSnapshotAsync: (
    room?: string,
    options?: SyncServerCallOptions
  ) => Promise<{ readonly revision: number; readonly value: DocumentValue }>;
  readonly listPeers: (room?: string) => readonly SyncPeerInfo[];
  readonly resetEpoch: (room?: string) => Promise<void>;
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

interface RegisteredPeer {
  authorized: boolean;
  closed: boolean;
  readonly conn: SyncConnection;
  grant: SyncGrant | undefined;
}

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return (
    value !== null &&
    (typeof value === 'object' || typeof value === 'function') &&
    typeof (value as { then?: unknown }).then === 'function'
  );
}

function isValidGrant(grant: unknown): grant is SyncGrant {
  if (!grant || typeof grant !== 'object') return false;
  const g = grant as Record<string, unknown>;
  return (
    typeof g.actor === 'string' &&
    g.actor.length > 0 &&
    (g.access === 'edit' || g.access === 'read' || g.access === 'suggest')
  );
}

function isGrantScopeActive(
  grant: SyncGrant | undefined,
  roomName: string,
  now: number
): boolean {
  if (!grant) return true;
  if (
    grant.expiresAt !== undefined &&
    (!Number.isFinite(grant.expiresAt) || now >= grant.expiresAt)
  ) {
    return false;
  }
  if (grant.room !== undefined && grant.room !== roomName) {
    return false;
  }
  return true;
}

function redactEnvelope(committed: WireEnvelopeV4): WireEnvelopeV4 {
  return {
    actorId: committed.actorId,
    baseRevision: committed.baseRevision,
    clientSeq: committed.clientSeq,
    ...(committed.entryMeta
      ? { entryMeta: cloneValue(committed.entryMeta) }
      : {}),
    ...(committed.revision !== undefined
      ? { revision: committed.revision }
      : {}),
    steps: [],
    timestamp: committed.timestamp,
    version: 4,
  };
}

function buildProjectedSteps(
  before: DocumentValue,
  after: DocumentValue
): Step[] {
  if (sameValue(before, after)) return [];
  const steps: Step[] = [];

  if (!sameValue(before.children, after.children)) {
    steps.push({
      index: 0,
      insert: cloneValue(after.children),
      kind: 'spliceChildren',
      path: [],
      removed: cloneValue(before.children),
    });
  }

  const prevRoots = before.roots ?? {};
  const nextRoots = after.roots ?? {};
  const rootKeys = new Set([
    ...Object.keys(prevRoots),
    ...Object.keys(nextRoots),
  ]);
  for (const rKey of rootKeys) {
    if (!isSafeObjectKey(rKey) || rKey === 'main') continue;
    const prevNodes = Object.hasOwn(prevRoots, rKey)
      ? prevRoots[rKey]
      : undefined;
    const nextNodes = Object.hasOwn(nextRoots, rKey)
      ? nextRoots[rKey]
      : undefined;
    if (prevNodes && !nextNodes) {
      steps.push({
        kind: 'rootOp',
        op: 'delete',
        prev: cloneValue(prevNodes),
        root: rKey,
      });
    } else if (!prevNodes && nextNodes) {
      steps.push({
        kind: 'rootOp',
        next: cloneValue(nextNodes),
        op: 'create',
        root: rKey,
      });
    } else if (prevNodes && nextNodes && !sameValue(prevNodes, nextNodes)) {
      steps.push({
        index: 0,
        insert: cloneValue(nextNodes),
        kind: 'spliceChildren',
        path: [],
        removed: cloneValue(prevNodes),
        root: rKey,
      });
    }
  }

  const prevRecords = before.records ?? {};
  const nextRecords = after.records ?? {};
  const collections = new Set([
    ...Object.keys(prevRecords),
    ...Object.keys(nextRecords),
  ]);
  for (const col of collections) {
    if (!isSafeObjectKey(col)) continue;
    const prevCol = Object.hasOwn(prevRecords, col) ? prevRecords[col] : {};
    const nextCol = Object.hasOwn(nextRecords, col) ? nextRecords[col] : {};
    const ids = new Set([
      ...Object.keys(prevCol ?? {}),
      ...Object.keys(nextCol ?? {}),
    ]);
    for (const id of ids) {
      if (!isSafeObjectKey(id)) continue;
      const prevVal =
        prevCol && Object.hasOwn(prevCol, id) ? prevCol[id] : undefined;
      const nextVal =
        nextCol && Object.hasOwn(nextCol, id) ? nextCol[id] : undefined;
      if (!sameValue(prevVal, nextVal)) {
        steps.push({
          collection: col,
          id,
          kind: 'recordOp',
          next: nextVal !== undefined ? cloneValue(nextVal) : undefined,
          prev: prevVal !== undefined ? cloneValue(prevVal) : undefined,
        });
      }
    }
  }

  const prevMeta = before.meta ?? {};
  const nextMeta = after.meta ?? {};
  if (!sameValue(prevMeta, nextMeta)) {
    steps.push({
      kind: 'setMeta',
      next: cloneValue(nextMeta),
      prev: cloneValue(prevMeta),
    });
  }

  return steps;
}

function safeCloseConn(conn: SyncConnection): void {
  try {
    conn.close();
  } catch {
    // Ignore close callback errors
  }
}

export function createSyncServer<TEditor = unknown>(
  options: SyncServerOptions = {}
): SyncServer<TEditor> {
  const defaultRoom = options.documentId ?? options.room ?? 'default';
  const roomOptions: SyncServerRoomOptions = {
    ...options,
    ...(options.admit
      ? { admit: options.admit }
      : options.onAdmit
        ? { admit: options.onAdmit }
        : {}),
  };
  const rooms = new Map<string, SyncServerRoom>();
  const loadedRooms = new Set<string>();
  const roomQueues = new Map<string, Promise<unknown>>();
  const connections = new Map<string, Set<RegisteredPeer>>();

  const resolveRoomName = (roomName?: string): string =>
    typeof roomName === 'string' && roomName.length > 0
      ? roomName
      : defaultRoom;

  const enqueueRoom = <T>(
    roomName: string,
    fn: () => Promise<T>
  ): Promise<T> => {
    const prev = roomQueues.get(roomName) ?? Promise.resolve();
    const task = prev.then(fn);
    const settled = task.then(
      () => undefined,
      () => undefined
    );
    roomQueues.set(roomName, settled);
    return task;
  };

  const createInitialDocument = (): DocumentValue => {
    if (options.initialValue) {
      return cloneValue(options.initialValue);
    }
    if (options.editor) {
      try {
        return cloneValue(options.editor().read.value());
      } catch {
        return { children: [] };
      }
    }
    return { children: [] };
  };

  const getRoom = (roomName?: string): SyncServerRoom => {
    const resolved = resolveRoomName(roomName);
    let r = rooms.get(resolved);
    if (!r) {
      r = new SyncServerRoom(createInitialDocument(), {
        ...roomOptions,
        room: resolved,
      });
      rooms.set(resolved, r);
    }
    return r;
  };

  const loadStoredRoom = async (
    roomName: string
  ): Promise<StoredRoom | null> => {
    const { storage } = options;
    if (!storage) return null;
    if (typeof storage.loadRoom === 'function') {
      return storage.loadRoom(roomName);
    }
    if (typeof storage.loadCheckpoint === 'function') {
      const cp = await storage.loadCheckpoint(roomName);
      const steps =
        typeof storage.loadStepsSince === 'function'
          ? await storage.loadStepsSince(roomName, cp?.version ?? 0)
          : [];
      if (!cp && steps.length === 0) return null;
      const rev = steps.at(-1)?.revision ?? cp?.version ?? 0;
      return {
        document: cp?.document ?? createInitialDocument(),
        log: steps,
        revision: rev,
        room: roomName,
      };
    }
    return null;
  };

  const saveStoredRoom = async (
    stored: StoredRoom,
    committed?: WireEnvelopeV4
  ): Promise<void> => {
    const { storage } = options;
    if (!storage) return;
    if (typeof storage.saveRoom === 'function') {
      await storage.saveRoom(stored);
      return;
    }
    if (committed && typeof storage.appendSteps === 'function') {
      await storage.appendSteps(stored.room, [committed]);
    }
    if (typeof storage.saveCheckpoint === 'function') {
      await storage.saveCheckpoint(stored.room, {
        at: Date.now(),
        document: stored.document,
        version: stored.revision,
      });
    }
  };

  const ensureRoomLoaded = async (
    roomName: string
  ): Promise<SyncServerRoom> => {
    if (loadedRooms.has(roomName)) {
      return getRoom(roomName);
    }
    if (options.storage) {
      const stored = await loadStoredRoom(roomName);
      if (stored) {
        const hydrated = new SyncServerRoom(stored.document, {
          ...roomOptions,
          initialLog: stored.log,
          initialRevision: stored.revision,
          room: roomName,
        });
        rooms.set(roomName, hydrated);
        loadedRooms.add(roomName);
        return hydrated;
      }
    }
    loadedRooms.add(roomName);
    return getRoom(roomName);
  };

  const resolvePeerLens = (
    peer: RegisteredPeer,
    roomName: string
  ): { readonly allowed: boolean; readonly lens: EditorLensPort | null } => {
    if (peer.conn.lens !== undefined) {
      return { allowed: true, lens: peer.conn.lens };
    }
    if (options.lens) {
      if (!peer.grant) {
        return { allowed: false, lens: null };
      }
      try {
        return {
          allowed: true,
          lens: options.lens(peer.grant, { room: roomName }),
        };
      } catch {
        return { allowed: false, lens: null };
      }
    }
    return { allowed: true, lens: null };
  };

  const projectEnvelopeForPeer = (
    peer: RegisteredPeer,
    roomName: string,
    committed: WireEnvelopeV4,
    beforeDoc: DocumentValue | null,
    afterDoc: DocumentValue | null
  ): WireEnvelopeV4 | null => {
    if (!peer.authorized || peer.closed) return null;
    if (!isGrantScopeActive(peer.grant, roomName, Date.now())) return null;

    const resolved = resolvePeerLens(peer, roomName);
    if (!resolved.allowed) return null;
    const peerLens = resolved.lens;

    if (!peerLens) {
      return cloneValue(committed);
    }
    if (!beforeDoc || !afterDoc) {
      return redactEnvelope(committed);
    }
    try {
      const projBefore = peerLens.projectValue(cloneValue(beforeDoc));
      const projAfter = peerLens.projectValue(cloneValue(afterDoc));
      const projectedSteps = buildProjectedSteps(projBefore, projAfter);
      return {
        ...redactEnvelope(committed),
        steps: projectedSteps,
      };
    } catch {
      return null;
    }
  };

  const getSnapshotAsync = (
    roomName?: string,
    callOpts?: SyncServerCallOptions
  ): Promise<{ readonly revision: number; readonly value: DocumentValue }> => {
    const resolvedRoom = resolveRoomName(roomName);
    return enqueueRoom(resolvedRoom, async () => {
      const r = await ensureRoomLoaded(resolvedRoom);
      if (options.authorize) {
        const req: SyncRequest = {
          room: resolvedRoom,
          ...(callOpts?.headers ? { headers: callOpts.headers } : {}),
          ...(callOpts?.token !== undefined ? { token: callOpts.token } : {}),
          ...(callOpts?.grant ? { grant: callOpts.grant } : {}),
        };
        try {
          const resolved = await options.authorize(req);
          if (!isValidGrant(resolved)) {
            return { revision: r.getRevision(), value: { children: [] } };
          }
          return r.getSnapshot({
            ...callOpts,
            grant: resolved,
            room: resolvedRoom,
          });
        } catch {
          return { revision: r.getRevision(), value: { children: [] } };
        }
      }
      return r.getSnapshot({ ...callOpts, room: resolvedRoom });
    });
  };

  const listPeers = (roomName?: string): readonly SyncPeerInfo[] => {
    const out: SyncPeerInfo[] = [];
    const targetRooms =
      roomName !== undefined ? [roomName] : [...connections.keys()];
    for (const rName of targetRooms) {
      const peerSet = connections.get(rName);
      if (!peerSet) continue;
      for (const peer of peerSet) {
        if (peer.closed || !peer.authorized) continue;
        const grant: SyncGrant = peer.grant ?? {
          access: 'read',
          actor: peer.conn.id,
        };
        out.push({
          actor: grant.actor,
          grant,
          id: peer.conn.id,
          peerId: peer.conn.id,
          room: rName,
        });
      }
    }
    return out;
  };

  const disconnect = (
    roomOrPeerId: string,
    filter?: SyncDisconnectFilter
  ): Promise<number> => {
    let count = 0;
    const closePeer = (peerSet: Set<RegisteredPeer>, peer: RegisteredPeer) => {
      peer.closed = true;
      peer.authorized = false;
      peerSet.delete(peer);
      safeCloseConn(peer.conn);
      count += 1;
    };

    if (filter) {
      const peerSet = connections.get(roomOrPeerId);
      if (peerSet) {
        for (const peer of [...peerSet]) {
          const actorMatch =
            filter.actor === undefined || peer.grant?.actor === filter.actor;
          const idMatch =
            filter.peerId === undefined || peer.conn.id === filter.peerId;
          if (actorMatch && idMatch) {
            closePeer(peerSet, peer);
          }
        }
      }
      return Promise.resolve(count);
    }

    // Single-arg: match by peerId across all rooms first, else disconnect entire room.
    for (const peerSet of connections.values()) {
      for (const peer of [...peerSet]) {
        if (peer.conn.id === roomOrPeerId) {
          closePeer(peerSet, peer);
        }
      }
    }
    if (count > 0) return Promise.resolve(count);

    const roomPeers = connections.get(roomOrPeerId);
    if (roomPeers) {
      for (const peer of [...roomPeers]) {
        closePeer(roomPeers, peer);
      }
    }
    return Promise.resolve(count);
  };

  const resetEpoch = (roomName?: string): Promise<void> => {
    const resolvedRoom = resolveRoomName(roomName);
    return enqueueRoom(resolvedRoom, async () => {
      rooms.delete(resolvedRoom);
      loadedRooms.delete(resolvedRoom);
      if (options.storage?.deleteRoom) {
        await options.storage.deleteRoom(resolvedRoom);
      } else if (options.storage?.clearRoom) {
        await options.storage.clearRoom(resolvedRoom);
      }
    });
  };

  return {
    admit: (roomName, envelope, callOpts) =>
      enqueueRoom(roomName, async () => {
        const r = await ensureRoomLoaded(roomName);
        let effectiveCallOpts: SyncAdmitCallOptions = {
          ...callOpts,
          room: roomName,
        };
        if (options.authorize) {
          const req: SyncRequest = {
            actorId: envelope.actorId,
            envelope,
            room: roomName,
            ...(callOpts?.headers ? { headers: callOpts.headers } : {}),
            ...(callOpts?.token !== undefined ? { token: callOpts.token } : {}),
            ...(callOpts?.grant ? { grant: callOpts.grant } : {}),
          };
          let resolved: SyncGrant | null;
          try {
            resolved = await options.authorize(req);
          } catch {
            return {
              accepted: false,
              reason: 'unauthorized',
              revision: r.getRevision(),
            };
          }
          if (!isValidGrant(resolved)) {
            return {
              accepted: false,
              reason: 'unauthorized',
              revision: r.getRevision(),
            };
          }
          effectiveCallOpts = {
            ...callOpts,
            grant: resolved,
            room: roomName,
          };
        }

        const prevState = r.getPersistedState();
        const res = await r.admitAsync(envelope, effectiveCallOpts);
        if (res.accepted && res.committed) {
          const nextState = r.getPersistedState();
          const advanced = nextState.revision !== prevState.revision;
          if (advanced && options.storage) {
            try {
              await saveStoredRoom(
                {
                  document: nextState.value,
                  log: nextState.log,
                  revision: nextState.revision,
                  room: roomName,
                },
                res.committed
              );
            } catch (error) {
              rooms.delete(roomName);
              loadedRooms.delete(roomName);
              throw error;
            }
          }
          if (advanced) {
            const peers = connections.get(roomName);
            if (peers) {
              for (const peer of [...peers]) {
                const payload = projectEnvelopeForPeer(
                  peer,
                  roomName,
                  res.committed,
                  prevState.value,
                  nextState.value
                );
                if (!payload) continue;
                try {
                  peer.conn.send(payload);
                } catch {
                  peer.closed = true;
                  peers.delete(peer);
                }
              }
            }
            void options.onSettled?.({
              change: res.committed,
              principal: effectiveCallOpts.grant?.actor ?? envelope.actorId,
              revision: nextState.revision,
              room: roomName,
            });
          }
        }
        return res;
      }),
    broadcast: (match, envelope) => {
      const peers = connections.get(match.room);
      if (!peers) return 0;
      let count = 0;
      for (const peer of [...peers]) {
        if (!peer.authorized || peer.closed) continue;
        if (match.actorId && peer.grant?.actor !== match.actorId) continue;
        const payload = projectEnvelopeForPeer(
          peer,
          match.room,
          envelope,
          null,
          null
        );
        if (!payload) continue;
        try {
          peer.conn.send(payload);
          count += 1;
        } catch {
          peer.closed = true;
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

      const entry: RegisteredPeer = {
        authorized: !options.authorize,
        closed: false,
        conn,
        grant: options.authorize ? undefined : conn.grant,
      };

      if (options.authorize) {
        const req: SyncRequest = {
          room: conn.room,
          ...(conn.headers ? { headers: conn.headers } : {}),
          ...(conn.token !== undefined ? { token: conn.token } : {}),
          ...(conn.grant ? { actor: conn.grant.actor, grant: conn.grant } : {}),
        };
        try {
          const authResult = options.authorize(req);
          if (isThenable(authResult)) {
            peers.add(entry);
            void Promise.resolve(authResult).then(
              (resolved) => {
                if (entry.closed || !isValidGrant(resolved)) {
                  entry.closed = true;
                  entry.authorized = false;
                  peers?.delete(entry);
                  safeCloseConn(conn);
                  return;
                }
                entry.grant = resolved;
                entry.authorized = true;
              },
              () => {
                entry.closed = true;
                entry.authorized = false;
                peers?.delete(entry);
                safeCloseConn(conn);
              }
            );
          } else if (isValidGrant(authResult)) {
            entry.grant = authResult;
            entry.authorized = true;
            peers.add(entry);
          } else {
            entry.closed = true;
            safeCloseConn(conn);
            return () => {};
          }
        } catch {
          entry.closed = true;
          safeCloseConn(conn);
          return () => {};
        }
      } else {
        peers.add(entry);
      }

      if (options.storage && !loadedRooms.has(conn.room)) {
        void enqueueRoom(conn.room, () => ensureRoomLoaded(conn.room)).catch(
          () => {}
        );
      }

      return () => {
        entry.closed = true;
        entry.authorized = false;
        peers?.delete(entry);
      };
    },
    disconnect,
    getRoom,
    getSnapshot: (roomName, callOpts) => {
      const resolvedRoom = resolveRoomName(roomName);
      if (options.storage && !loadedRooms.has(resolvedRoom)) {
        return getSnapshotAsync(resolvedRoom, callOpts);
      }
      const r = getRoom(resolvedRoom);
      if (options.authorize) {
        const req: SyncRequest = {
          room: resolvedRoom,
          ...(callOpts?.headers ? { headers: callOpts.headers } : {}),
          ...(callOpts?.token !== undefined ? { token: callOpts.token } : {}),
          ...(callOpts?.grant ? { grant: callOpts.grant } : {}),
        };
        try {
          const resolved = options.authorize(req);
          if (isThenable(resolved) || !isValidGrant(resolved)) {
            return { revision: r.getRevision(), value: { children: [] } };
          }
          return r.getSnapshot({
            ...callOpts,
            grant: resolved,
            room: resolvedRoom,
          });
        } catch {
          return { revision: r.getRevision(), value: { children: [] } };
        }
      }
      return r.getSnapshot({ ...callOpts, room: resolvedRoom });
    },
    getSnapshotAsync,
    listPeers,
    resetEpoch,
  };
}

export interface LoopbackTransportRequest {
  readonly headers?: Readonly<Record<string, string | undefined>>;
  readonly room: string;
  readonly token?:
    | string
    | (() =>
        | Promise<string | Readonly<{ token: string }>>
        | string
        | Readonly<{ token: string }>);
}

function unwrapToken(
  raw: string | Readonly<{ token: string }> | undefined
): string | undefined {
  if (typeof raw === 'string') return raw;
  if (raw && typeof raw === 'object' && typeof raw.token === 'string') {
    return raw.token;
  }
  return undefined;
}

export function loopbackTransport(
  server: SyncServer,
  roomOrRequest: string | LoopbackTransportRequest,
  options?: SyncServerCallOptions
): SyncTransport {
  const room =
    typeof roomOrRequest === 'string' ? roomOrRequest : roomOrRequest.room;
  const reqHeaders =
    typeof roomOrRequest === 'string'
      ? options?.headers
      : (roomOrRequest.headers ?? options?.headers);
  const rawToken =
    typeof roomOrRequest === 'string' ? options?.token : roomOrRequest.token;
  const listeners = new Set<(env: WireEnvelopeV4) => void>();
  let disconnectConn: (() => void) | null = null;
  let disconnected = false;

  const resolveToken = async (): Promise<string | undefined> => {
    if (typeof rawToken === 'function') {
      return unwrapToken(await rawToken());
    }
    return rawToken ?? options?.token;
  };

  return {
    connect: () => {
      disconnected = false;
      const attach = (token?: string) => {
        if (disconnected) return;
        disconnectConn = server.connect({
          close: () => {
            disconnectConn?.();
          },
          grant: options?.grant,
          ...(reqHeaders ? { headers: reqHeaders } : {}),
          id: `loopback-${Math.random().toString(36).slice(2, 8)}`,
          ...(options?.lens !== undefined ? { lens: options.lens } : {}),
          room,
          send: (msg) => {
            if (typeof msg !== 'string') {
              for (const l of listeners) l(msg);
            }
          },
          ...(token !== undefined ? { token } : {}),
        });
      };

      if (typeof rawToken === 'function') {
        const res = rawToken();
        if (isThenable(res)) {
          void Promise.resolve(res).then(
            (val) => attach(unwrapToken(val)),
            () => {}
          );
        } else {
          attach(unwrapToken(res));
        }
      } else {
        attach(rawToken ?? options?.token);
      }
    },
    disconnect: () => {
      disconnected = true;
      disconnectConn?.();
      disconnectConn = null;
    },
    onEnvelope: (listener: (env: WireEnvelopeV4) => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    send: async (env: WireEnvelopeV4) => {
      const token = await resolveToken();
      return server.admit(room, env, {
        ...options,
        ...(reqHeaders ? { headers: reqHeaders } : {}),
        ...(token !== undefined ? { token } : {}),
      });
    },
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
