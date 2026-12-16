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
  SyncLensContext,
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
  readonly actor: string;
  readonly at: number;
  readonly change?: WireEnvelopeV4;
  readonly entryMeta?: Readonly<Record<string, unknown>>;
  readonly epoch: string;
  readonly hopDepth?: number;
  readonly origin?: string;
  readonly principal: string;
  readonly revision: number;
  readonly room: string;
  readonly seq: number;
  readonly source: 'peer' | 'server';
  readonly status: 'accepted' | 'satisfied';
  readonly version: number;
  readonly writer: string;
}

export interface SyncRefusedEvent {
  readonly actor?: string;
  readonly code?: string;
  readonly epoch?: string;
  readonly kind: 'join' | 'run' | 'submit';
  readonly peer?: string;
  readonly principal?: string;
  readonly reason: string;
  readonly room: string;
  readonly seq?: number;
  readonly writer?: string;
}

export interface SyncBeforeCompactContext {
  readonly epoch: string;
  readonly floor: number;
  readonly room: string;
  readonly throughVersion: number;
}

export interface SyncGetDocumentOptions {
  readonly grant?: SyncGrant;
  readonly headers?: Readonly<Record<string, string | undefined>>;
  readonly raw?: boolean;
  readonly token?: string;
  readonly version?: number;
}

export interface SyncDocumentSnapshot {
  readonly digest: string;
  readonly document: DocumentValue;
  readonly epoch: string;
  readonly projected?: true;
  readonly revision: number;
  readonly schema: string;
  readonly version: number;
}

export interface StoredEntry {
  readonly at?: number;
  readonly change: WireEnvelopeV4;
  readonly entryMeta?: Readonly<Record<string, unknown>>;
  readonly hopDepth?: number;
  readonly origin?: string;
  readonly principal?: string;
  readonly version: number;
  readonly writer: string;
}

export interface StoredRoom {
  readonly at?: number;
  readonly document: DocumentValue;
  readonly epoch?: string;
  readonly log: readonly WireEnvelopeV4[];
  readonly revision: number;
  readonly room: string;
  readonly schemaIdentity?: string;
  readonly version?: number;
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
  readonly entries: (
    room: string,
    sinceVersion?: number,
    throughVersion?: number
  ) => Promise<readonly StoredEntry[]>;
  readonly loadCheckpoint?: (
    room: string
  ) => Promise<SyncCheckpointRecord | null>;
  readonly loadRoom?: (room: string) => Promise<StoredRoom | null>;
  readonly loadStepsSince?: (
    room: string,
    sinceRevision: number
  ) => Promise<readonly WireEnvelopeV4[]>;
  readonly peek: (
    room: string
  ) => Promise<StoredRoom | SyncCheckpointRecord | null>;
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
  readonly id?: string;
  readonly lens?: EditorLensPort | null;
  readonly receive: (data: string) => Promise<void>;
  readonly room?: string;
  readonly send?: (message: string | WireEnvelopeV4) => void;
  readonly token?: string;
}

export interface SyncPeerConnection {
  readonly close: () => void;
  readonly grant?: SyncGrant;
  readonly headers?: Readonly<Record<string, string | undefined>>;
  readonly id: string;
  readonly lens?: EditorLensPort | null;
  readonly receive?: (data: string) => Promise<void>;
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
  readonly onBeforeCompact?: (
    context: SyncBeforeCompactContext
  ) => Promise<boolean | void> | boolean | void;
  readonly onRefused?: (event: SyncRefusedEvent) => Promise<void> | void;
  readonly onSettled?: (event: SyncSettledEvent) => Promise<void> | void;
  readonly projectRead?: (
    document: DocumentValue,
    grant: SyncGrant
  ) => DocumentValue;
  readonly projectionKey?: (
    grant: SyncGrant,
    context?: SyncLensContext
  ) => string;
  readonly retentionMs?: number | null;
  readonly storage?: SyncStorage;
  readonly unload?: 'auto' | 'host' | 'idle' | 'manual';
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
  readonly connect: (conn: SyncPeerConnection) => () => void;
  readonly disconnect: (
    roomOrPeerId: string,
    filter?: SyncDisconnectFilter
  ) => Promise<number>;
  readonly getDocument: (
    room?: string,
    options?: SyncGetDocumentOptions
  ) => Promise<SyncDocumentSnapshot | null>;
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
  readonly updateGrant: (
    room: string,
    match: SyncDisconnectFilter,
    grant: SyncGrant
  ) => Promise<number>;
}

export function memoryStorage(): SyncStorage {
  const rooms = new Map<string, StoredRoom>();
  return {
    deleteRoom: (room) => {
      rooms.delete(room);
      return Promise.resolve();
    },
    entries: (room, sinceVersion, throughVersion) => {
      const found = rooms.get(room);
      if (!found) return Promise.resolve([]);
      const floor =
        typeof sinceVersion === 'number' && Number.isFinite(sinceVersion)
          ? Math.max(0, Math.floor(sinceVersion))
          : 0;
      const ceiling =
        throughVersion !== undefined && Number.isFinite(throughVersion)
          ? Math.floor(throughVersion)
          : undefined;
      const out: StoredEntry[] = [];
      for (const env of found.log) {
        const ver = env.revision ?? 0;
        if (ver <= floor) continue;
        if (ceiling !== undefined && ver > ceiling) continue;
        out.push({
          at: env.timestamp,
          change: cloneValue(env),
          ...(env.entryMeta ? { entryMeta: cloneValue(env.entryMeta) } : {}),
          version: ver,
          writer: env.actorId,
        });
      }
      return Promise.resolve(out);
    },
    loadRoom: (room) => {
      const found = rooms.get(room);
      return Promise.resolve(found ? cloneValue(found) : null);
    },
    peek: (room) => {
      const found = rooms.get(room);
      if (!found) return Promise.resolve(null);
      return Promise.resolve({
        at: found.at ?? found.log.at(-1)?.timestamp ?? 0,
        document: cloneValue(found.document),
        epoch: found.epoch ?? 'epoch-1',
        log: cloneValue(found.log),
        revision: found.revision,
        room: found.room,
        ...(found.schemaIdentity !== undefined
          ? { schemaIdentity: found.schemaIdentity }
          : {}),
        version: found.version ?? found.revision,
      });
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
  readonly conn: SyncPeerConnection;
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

function redactEnvelope(
  committed: WireEnvelopeV4,
  includeEntryMeta = true
): WireEnvelopeV4 {
  return {
    actorId: committed.actorId,
    baseRevision: committed.baseRevision,
    clientSeq: committed.clientSeq,
    ...(includeEntryMeta && committed.entryMeta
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

function safeCloseConn(conn: { readonly close: () => void }): void {
  try {
    conn.close();
  } catch {
    // Ignore close callback errors
  }
}

async function digestDocumentValue(doc: DocumentValue): Promise<string> {
  const serialized = JSON.stringify(doc);
  const subtle = globalThis.crypto?.subtle;
  if (subtle && typeof TextEncoder === 'function') {
    const bytes = new TextEncoder().encode(serialized);
    const hash = new Uint8Array(await subtle.digest('SHA-256', bytes));
    let hex = '';
    for (let i = 0; i < hash.byteLength; i += 1) {
      hex += hash[i].toString(16).padStart(2, '0');
    }
    return hex;
  }
  let h = 2_166_136_261;
  for (let i = 0; i < serialized.length; i += 1) {
    h ^= serialized.charCodeAt(i);
    h = Math.imul(h, 16_777_619);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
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
  const roomEpochNums = new Map<string, number>();
  const loadedRooms = new Set<string>();
  const roomQueues = new Map<string, Promise<unknown>>();
  const connections = new Map<string, Set<RegisteredPeer>>();

  const getRoomEpoch = (roomName: string): string => {
    const num = roomEpochNums.get(roomName) ?? 1;
    if (!roomEpochNums.has(roomName)) roomEpochNums.set(roomName, num);
    return `epoch-${num}`;
  };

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
        epoch: getRoomEpoch(resolved),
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
      return {
        document: cp?.document ?? createInitialDocument(),
        log: steps,
        revision: cp?.version ?? 0,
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
          epoch: stored.epoch ?? getRoomEpoch(roomName),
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
    if (options.lens) {
      if (!peer.grant) {
        return { allowed: false, lens: null };
      }
      try {
        const serverLens = options.lens(peer.grant, { room: roomName });
        if (serverLens) {
          return { allowed: true, lens: serverLens };
        }
      } catch {
        return { allowed: false, lens: null };
      }
    }
    return { allowed: true, lens: peer.conn.lens ?? null };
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
      return redactEnvelope(committed, false);
    }
    try {
      const projBefore = peerLens.projectValue(cloneValue(beforeDoc));
      const projAfter = peerLens.projectValue(cloneValue(afterDoc));
      const projectedSteps = buildProjectedSteps(projBefore, projAfter);
      return {
        ...redactEnvelope(committed, projectedSteps.length > 0),
        steps: projectedSteps,
      };
    } catch {
      return null;
    }
  };

  const sanitizeCallOpts = (
    callOpts: SyncServerCallOptions | undefined
  ): SyncServerCallOptions | undefined => {
    if (!callOpts) return undefined;
    if (options.lens && callOpts.lens === null) {
      const { lens: _dropped, ...rest } = callOpts;
      return rest;
    }
    return callOpts;
  };

  const getSnapshotAsync = (
    roomName?: string,
    callOpts?: SyncServerCallOptions
  ): Promise<{ readonly revision: number; readonly value: DocumentValue }> => {
    const resolvedRoom = resolveRoomName(roomName);
    const safeOpts = sanitizeCallOpts(callOpts);
    return enqueueRoom(resolvedRoom, async () => {
      const r = await ensureRoomLoaded(resolvedRoom);
      if (options.authorize) {
        const req: SyncRequest = {
          room: resolvedRoom,
          ...(safeOpts?.headers ? { headers: safeOpts.headers } : {}),
          ...(safeOpts?.token !== undefined ? { token: safeOpts.token } : {}),
          ...(safeOpts?.grant ? { grant: safeOpts.grant } : {}),
        };
        try {
          const resolved = await options.authorize(req);
          if (
            !isValidGrant(resolved) ||
            !isGrantScopeActive(resolved, resolvedRoom, Date.now())
          ) {
            return { revision: r.getRevision(), value: { children: [] } };
          }
          return r.getSnapshot({
            ...safeOpts,
            grant: resolved,
            room: resolvedRoom,
          });
        } catch {
          return { revision: r.getRevision(), value: { children: [] } };
        }
      }
      return r.getSnapshot({ ...safeOpts, room: resolvedRoom });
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
      roomEpochNums.set(
        resolvedRoom,
        (roomEpochNums.get(resolvedRoom) ?? 1) + 1
      );
      rooms.delete(resolvedRoom);
      loadedRooms.delete(resolvedRoom);
      if (options.storage?.deleteRoom) {
        await options.storage.deleteRoom(resolvedRoom);
      } else if (options.storage?.clearRoom) {
        await options.storage.clearRoom(resolvedRoom);
      }
    });
  };

  const getDocument = (
    roomName?: string,
    docOpts?: SyncGetDocumentOptions
  ): Promise<SyncDocumentSnapshot | null> => {
    const resolvedRoom = resolveRoomName(roomName);
    return enqueueRoom(resolvedRoom, async () => {
      let effectiveGrant = docOpts?.grant;
      if (options.authorize) {
        const req: SyncRequest = {
          room: resolvedRoom,
          ...(docOpts?.headers ? { headers: docOpts.headers } : {}),
          ...(docOpts?.token !== undefined ? { token: docOpts.token } : {}),
          ...(docOpts?.grant ? { grant: docOpts.grant } : {}),
        };
        try {
          const resolved = await options.authorize(req);
          if (
            !isValidGrant(resolved) ||
            !isGrantScopeActive(resolved, resolvedRoom, Date.now())
          ) {
            return null;
          }
          effectiveGrant = resolved;
        } catch {
          return null;
        }
      } else if (
        effectiveGrant &&
        !isGrantScopeActive(effectiveGrant, resolvedRoom, Date.now())
      ) {
        return null;
      }

      if (!rooms.has(resolvedRoom) && options.storage) {
        const stored = await loadStoredRoom(resolvedRoom);
        if (!stored) return null;
        const hydrated = new SyncServerRoom(stored.document, {
          ...roomOptions,
          epoch: stored.epoch ?? getRoomEpoch(resolvedRoom),
          initialLog: stored.log,
          initialRevision: stored.revision,
          room: resolvedRoom,
        });
        rooms.set(resolvedRoom, hydrated);
        loadedRooms.add(resolvedRoom);
      }
      const r = await ensureRoomLoaded(resolvedRoom);
      const epoch = getRoomEpoch(resolvedRoom);
      if (docOpts?.raw === true) {
        const persisted = r.getPersistedState();
        const digest = await digestDocumentValue(persisted.value);
        return {
          digest,
          document: persisted.value,
          epoch,
          revision: persisted.revision,
          schema: 'vnext',
          version: persisted.revision,
        };
      }

      let projected = false;
      let docValue: DocumentValue;
      let revision: number;
      if (effectiveGrant) {
        const hasLens = Boolean(
          options.lens?.(effectiveGrant, { room: resolvedRoom })
        );
        const snap = r.getSnapshot({
          grant: effectiveGrant,
          room: resolvedRoom,
        });
        ({ revision, value: docValue } = snap);
        if (hasLens) {
          projected = true;
        } else if (options.projectRead) {
          docValue = options.projectRead(cloneValue(docValue), effectiveGrant);
          projected = true;
        }
      } else {
        const snap = r.getSnapshot({ room: resolvedRoom });
        ({ revision, value: docValue } = snap);
      }

      const digest = await digestDocumentValue(docValue);
      return {
        digest,
        document: docValue,
        epoch,
        ...(projected ? { projected: true as const } : {}),
        revision,
        schema: 'vnext',
        version: revision,
      };
    });
  };

  const updateGrant = (
    roomName: string,
    filter: SyncDisconnectFilter,
    grant: SyncGrant
  ): Promise<number> => {
    if (
      !isValidGrant(grant) ||
      !isGrantScopeActive(grant, roomName, Date.now())
    ) {
      return Promise.resolve(0);
    }
    const peerSet = connections.get(roomName);
    if (!peerSet) return Promise.resolve(0);
    let updated = 0;
    for (const peer of peerSet) {
      if (peer.closed || !peer.authorized) continue;
      const actorMatch =
        filter.actor === undefined || peer.grant?.actor === filter.actor;
      const idMatch =
        filter.peerId === undefined || peer.conn.id === filter.peerId;
      if (actorMatch && idMatch) {
        peer.grant = grant;
        updated += 1;
      }
    }
    return Promise.resolve(updated);
  };

  return {
    admit: (roomName, envelope, callOpts) => {
      const resolvedRoom = resolveRoomName(roomName);
      const safeOpts = sanitizeCallOpts(callOpts);
      return enqueueRoom(resolvedRoom, async () => {
        const r = await ensureRoomLoaded(resolvedRoom);
        const currentEpoch = safeOpts?.epoch ?? getRoomEpoch(resolvedRoom);
        const source = safeOpts?.source ?? 'peer';

        if (
          safeOpts?.actorId !== undefined &&
          safeOpts.actorId !== envelope.actorId
        ) {
          void options.onRefused?.({
            actor: safeOpts.actorId,
            epoch: currentEpoch,
            kind: 'submit',
            principal: safeOpts.actorId,
            reason: 'actor-mismatch',
            room: resolvedRoom,
            seq: envelope.clientSeq,
            writer: envelope.actorId,
          });
          return {
            accepted: false,
            reason: 'actor-mismatch',
            revision: r.getRevision(),
          };
        }

        let effectiveCallOpts: SyncAdmitCallOptions = {
          ...safeOpts,
          epoch: currentEpoch,
          room: resolvedRoom,
          source,
        };
        if (options.authorize) {
          const req: SyncRequest = {
            actorId: envelope.actorId,
            envelope,
            room: resolvedRoom,
            ...(safeOpts?.headers ? { headers: safeOpts.headers } : {}),
            ...(safeOpts?.token !== undefined ? { token: safeOpts.token } : {}),
            ...(safeOpts?.grant ? { grant: safeOpts.grant } : {}),
          };
          let resolved: SyncGrant | null;
          try {
            resolved = await options.authorize(req);
          } catch {
            void options.onRefused?.({
              actor: envelope.actorId,
              epoch: currentEpoch,
              kind: 'submit',
              principal: envelope.actorId,
              reason: 'unauthorized',
              room: resolvedRoom,
              seq: envelope.clientSeq,
              writer: envelope.actorId,
            });
            return {
              accepted: false,
              reason: 'unauthorized',
              revision: r.getRevision(),
            };
          }
          if (
            !isValidGrant(resolved) ||
            !isGrantScopeActive(resolved, resolvedRoom, Date.now())
          ) {
            void options.onRefused?.({
              actor: envelope.actorId,
              epoch: currentEpoch,
              kind: 'submit',
              principal: envelope.actorId,
              reason: 'unauthorized',
              room: resolvedRoom,
              seq: envelope.clientSeq,
              writer: envelope.actorId,
            });
            return {
              accepted: false,
              reason: 'unauthorized',
              revision: r.getRevision(),
            };
          }
          effectiveCallOpts = {
            ...safeOpts,
            epoch: currentEpoch,
            grant: resolved,
            room: resolvedRoom,
            source,
          };
        }

        const prevState = r.getPersistedState();
        const res = await r.admitAsync(envelope, effectiveCallOpts);
        if (!res.accepted) {
          const actor = effectiveCallOpts.grant?.actor ?? envelope.actorId;
          void options.onRefused?.({
            actor,
            ...(res.code ? { code: res.code } : {}),
            epoch: currentEpoch,
            kind: 'submit',
            principal: actor,
            reason: res.reason ?? 'refused',
            room: resolvedRoom,
            seq: envelope.clientSeq,
            writer: envelope.actorId,
          });
        }
        if (res.accepted && res.committed) {
          const nextState = r.getPersistedState();
          const advanced = nextState.revision !== prevState.revision;
          if (advanced && options.storage) {
            try {
              await saveStoredRoom(
                {
                  at: Date.now(),
                  document: nextState.value,
                  epoch: currentEpoch,
                  log: nextState.log,
                  revision: nextState.revision,
                  room: resolvedRoom,
                  version: nextState.revision,
                },
                res.committed
              );
            } catch (error) {
              rooms.delete(resolvedRoom);
              loadedRooms.delete(resolvedRoom);
              throw error;
            }
          }
          if (advanced) {
            const peers = connections.get(resolvedRoom);
            if (peers) {
              for (const peer of [...peers]) {
                const payload = projectEnvelopeForPeer(
                  peer,
                  resolvedRoom,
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
            const actor = effectiveCallOpts.grant?.actor ?? envelope.actorId;
            void options.onSettled?.({
              actor,
              at: Date.now(),
              change: res.committed,
              ...(res.committed.entryMeta
                ? { entryMeta: cloneValue(res.committed.entryMeta) }
                : {}),
              epoch: currentEpoch,
              principal: actor,
              revision: nextState.revision,
              room: resolvedRoom,
              seq: res.committed.clientSeq,
              source,
              status: 'accepted',
              version: nextState.revision,
              writer: res.committed.actorId,
            });
          }
        }
        return res;
      });
    },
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
                if (
                  entry.closed ||
                  !isValidGrant(resolved) ||
                  !isGrantScopeActive(resolved, conn.room, Date.now())
                ) {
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
          } else if (
            isValidGrant(authResult) &&
            isGrantScopeActive(authResult, conn.room, Date.now())
          ) {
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
    getDocument,
    getRoom,
    getSnapshot: (roomName, callOpts) => {
      const resolvedRoom = resolveRoomName(roomName);
      const safeOpts = sanitizeCallOpts(callOpts);
      if (options.storage && !loadedRooms.has(resolvedRoom)) {
        return getSnapshotAsync(resolvedRoom, safeOpts);
      }
      const r = getRoom(resolvedRoom);
      if (options.authorize) {
        const req: SyncRequest = {
          room: resolvedRoom,
          ...(safeOpts?.headers ? { headers: safeOpts.headers } : {}),
          ...(safeOpts?.token !== undefined ? { token: safeOpts.token } : {}),
          ...(safeOpts?.grant ? { grant: safeOpts.grant } : {}),
        };
        try {
          const resolved = options.authorize(req);
          if (
            isThenable(resolved) ||
            !isValidGrant(resolved) ||
            !isGrantScopeActive(resolved, resolvedRoom, Date.now())
          ) {
            return { revision: r.getRevision(), value: { children: [] } };
          }
          return r.getSnapshot({
            ...safeOpts,
            grant: resolved,
            room: resolvedRoom,
          });
        } catch {
          return { revision: r.getRevision(), value: { children: [] } };
        }
      }
      return r.getSnapshot({ ...safeOpts, room: resolvedRoom });
    },
    getSnapshotAsync,
    listPeers,
    resetEpoch,
    updateGrant,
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
        disconnectConn?.();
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
      if (disconnected) {
        return {
          accepted: false,
          reason: 'disconnected',
          revision: server.getRoom(room).getRevision(),
        };
      }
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
