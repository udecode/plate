import {
  cloneValue,
  type DocumentValue,
  type Editor,
  type EditorLensPort,
} from '../../core';
import type { SyncTransport } from '../compat-contracts';
import { buildDocumentDiffSteps } from '../ot-primitives';
import type { WireEnvelopeV4 } from '../wire';
import {
  isTrustedSyncRoomGrant,
  type SyncAdmitResult,
  SyncServerRoom,
} from './room';
import type {
  SyncAccess,
  SyncAdmitCallOptions,
  SyncGrant,
  SyncLensContext,
  SyncRequest,
  SyncServerRoomOptions,
} from './types';

export type { SyncAdmitResult } from './room';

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
  readonly document?: DocumentValue;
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
  readonly onGrantUpdate?: (grant: SyncGrant) => void;
  readonly receive?: (data: string) => Promise<void>;
  readonly room: string;
  readonly send: (message: string | WireEnvelopeV4) => void;
  readonly token?: string;
}

export interface SyncServerCallOptions extends SyncAdmitCallOptions {
  readonly headers?: Readonly<Record<string, string | undefined>>;
  readonly peerId?: string;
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
  ) => Promise<SyncAdmitResult>;
  readonly authorize?: (
    request: SyncRequest
  ) => Promise<SyncGrant | null> | SyncGrant | null;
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
        ...(found.document !== undefined
          ? { document: cloneValue(found.document) }
          : {}),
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

interface PendingGrantUpdate {
  readonly actor?: string;
  readonly grant: SyncGrant;
}

interface RegisteredPeer {
  actorId?: string;
  authorized: boolean;
  authPromise?: Promise<void>;
  closed: boolean;
  readonly conn: SyncPeerConnection;
  grant: SyncGrant | undefined;
  pendingGrantUpdates?: PendingGrantUpdate[];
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
  scrubMetadata: boolean
): WireEnvelopeV4 {
  return {
    actorId: scrubMetadata ? 'redacted' : committed.actorId,
    baseRevision: committed.baseRevision,
    clientSeq: scrubMetadata ? 0 : committed.clientSeq,
    ...(!scrubMetadata && committed.entryMeta
      ? { entryMeta: cloneValue(committed.entryMeta) }
      : {}),
    ...(committed.revision !== undefined
      ? { revision: committed.revision }
      : {}),
    steps: [],
    timestamp: scrubMetadata ? 0 : committed.timestamp,
    version: 4,
  };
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
    const hash = new Uint8Array(
      await subtle.digest('SHA-256', new TextEncoder().encode(serialized))
    );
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

function unifyLensResolver(
  lens: SyncServerOptions['lens'],
  projectRead: SyncServerOptions['projectRead']
): SyncServerRoomOptions['lens'] {
  if (!lens && !projectRead) return undefined;
  return (grant, ctx) => {
    const baseLens = lens?.(grant, ctx) ?? null;
    if (!projectRead) return baseLens;
    if (!baseLens) {
      return {
        checkWrite: () => ({ allow: true }),
        name: 'project-read',
        projectValue: (val) => projectRead(val, grant),
        readOnly: false,
      };
    }
    return {
      ...baseLens,
      projectValue: (val) => projectRead(baseLens.projectValue(val), grant),
    };
  };
}

export function createSyncServer<TEditor = unknown>(
  options: SyncServerOptions = {}
): SyncServer<TEditor> {
  const defaultRoom = options.documentId ?? options.room ?? 'default';
  const effectiveLensResolver = unifyLensResolver(
    options.lens,
    options.projectRead
  );
  const roomOptions: SyncServerRoomOptions = {
    ...options,
    ...(options.admit
      ? { admit: options.admit }
      : options.onAdmit
        ? { admit: options.onAdmit }
        : {}),
    ...(effectiveLensResolver ? { lens: effectiveLensResolver } : {}),
  };
  const rooms = new Map<string, SyncServerRoom>();
  const roomEpochNums = new Map<string, number>();
  const roomEpochOverrides = new Map<string, string>();
  const loadedRooms = new Set<string>();
  const roomQueues = new Map<string, Promise<unknown>>();
  const connections = new Map<string, Set<RegisteredPeer>>();

  const getRoomEpoch = (roomName: string): string => {
    const override = roomEpochOverrides.get(roomName);
    if (override) return override;
    const num = roomEpochNums.get(roomName) ?? 1;
    if (!roomEpochNums.has(roomName)) roomEpochNums.set(roomName, num);
    return `epoch-${num}`;
  };

  const syncHydratedEpoch = (roomName: string, epoch?: string): string => {
    if (typeof epoch === 'string' && epoch.length > 0) {
      const m = /^epoch-(\d+)$/.exec(epoch);
      if (m) {
        roomEpochNums.set(roomName, Number.parseInt(m[1], 10));
        roomEpochOverrides.delete(roomName);
      } else {
        roomEpochOverrides.set(roomName, epoch);
      }
      return epoch;
    }
    return getRoomEpoch(roomName);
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
    void settled.then(() => {
      if (roomQueues.get(roomName) === settled) {
        roomQueues.delete(roomName);
      }
    });
    return task;
  };

  const createInitialDocument = (): DocumentValue => {
    if (options.initialValue) return cloneValue(options.initialValue);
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
    if (
      stored.document !== undefined &&
      typeof storage.saveCheckpoint === 'function'
    ) {
      await storage.saveCheckpoint(stored.room, {
        at: Date.now(),
        document: stored.document,
        version: stored.revision,
      });
    }
  };

  const hydrateRoomIfPresent = async (
    roomName: string
  ): Promise<SyncServerRoom | null> => {
    if (loadedRooms.has(roomName)) return rooms.get(roomName) ?? null;
    if (options.storage) {
      const stored = await loadStoredRoom(roomName);
      if (stored) {
        const epoch = syncHydratedEpoch(roomName, stored.epoch);
        const hydrated = new SyncServerRoom(
          stored.document ?? createInitialDocument(),
          {
            ...roomOptions,
            epoch,
            initialLog: stored.log,
            initialRevision: stored.revision,
            room: roomName,
          }
        );
        rooms.set(roomName, hydrated);
        loadedRooms.add(roomName);
        return hydrated;
      }
      return null;
    }
    loadedRooms.add(roomName);
    return getRoom(roomName);
  };

  const ensureRoomLoaded = async (
    roomName: string
  ): Promise<SyncServerRoom> => {
    const hydrated = await hydrateRoomIfPresent(roomName);
    if (hydrated) return hydrated;
    return getRoom(roomName);
  };

  const resolvePeerLens = (
    peer: RegisteredPeer,
    roomName: string
  ): { readonly allowed: boolean; readonly lens: EditorLensPort | null } => {
    if (effectiveLensResolver) {
      if (!peer.grant) return { allowed: false, lens: null };
      try {
        return {
          allowed: true,
          lens: effectiveLensResolver(peer.grant, { room: roomName }),
        };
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
    if (!peerLens) return cloneValue(committed);
    if (!beforeDoc || !afterDoc) return redactEnvelope(committed, true);
    try {
      const projBefore = peerLens.projectValue(cloneValue(beforeDoc));
      const projAfter = peerLens.projectValue(cloneValue(afterDoc));
      const projectedSteps = buildDocumentDiffSteps(projBefore, projAfter);
      const isSelf =
        peer.grant !== undefined
          ? peer.grant.actor === committed.actorId
          : peer.actorId === committed.actorId;
      return {
        ...redactEnvelope(committed, projectedSteps.length === 0 && !isSelf),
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
    const { now: _droppedNow, ...withoutNow } = callOpts;
    if (effectiveLensResolver && withoutNow.lens !== undefined) {
      const { lens: _droppedLens, ...rest } = withoutNow;
      return rest;
    }
    return withoutNow;
  };

  const resolveAuthorizedGrant = async (
    roomName: string,
    req: SyncRequest,
    fallbackGrant?: SyncGrant
  ): Promise<SyncGrant | null> => {
    if (isTrustedSyncRoomGrant(fallbackGrant)) {
      return isValidGrant(fallbackGrant) &&
        isGrantScopeActive(fallbackGrant, roomName, Date.now())
        ? fallbackGrant
        : null;
    }
    if (options.authorize) {
      try {
        const resolved = await options.authorize(req);
        return isValidGrant(resolved) &&
          isGrantScopeActive(resolved, roomName, Date.now())
          ? resolved
          : null;
      } catch {
        return null;
      }
    }
    if (fallbackGrant !== undefined) {
      return isValidGrant(fallbackGrant) &&
        isGrantScopeActive(fallbackGrant, roomName, Date.now())
        ? fallbackGrant
        : null;
    }
    return null;
  };

  const getSnapshotAsync = (
    roomName?: string,
    callOpts?: SyncServerCallOptions
  ): Promise<{ readonly revision: number; readonly value: DocumentValue }> => {
    const resolvedRoom = resolveRoomName(roomName);
    const safeOpts = sanitizeCallOpts(callOpts);
    return enqueueRoom(resolvedRoom, async () => {
      const r = await ensureRoomLoaded(resolvedRoom);
      if (options.authorize && !isTrustedSyncRoomGrant(safeOpts?.grant)) {
        const grant = await resolveAuthorizedGrant(
          resolvedRoom,
          {
            room: resolvedRoom,
            ...(safeOpts?.headers ? { headers: safeOpts.headers } : {}),
            ...(safeOpts?.token !== undefined ? { token: safeOpts.token } : {}),
            ...(safeOpts?.grant ? { grant: safeOpts.grant } : {}),
          },
          safeOpts?.grant
        );
        if (!grant) {
          return { revision: r.getRevision(), value: { children: [] } };
        }
        return r.getSnapshot({ ...safeOpts, grant, room: resolvedRoom });
      }
      return r.getSnapshot({ ...safeOpts, room: resolvedRoom });
    });
  };

  const getPeerActor = (peer: RegisteredPeer): string =>
    peer.grant?.actor ?? peer.actorId ?? peer.conn.id;

  const matchesPeerActor = (peer: RegisteredPeer, actor: string): boolean => {
    if (peer.grant) return peer.grant.actor === actor;
    return peer.actorId === actor || peer.conn.id === actor;
  };

  const findRegisteredPeer = (
    roomName: string,
    peerId: string
  ): RegisteredPeer | undefined => {
    const peerSet = connections.get(roomName);
    if (!peerSet) return undefined;
    for (const peer of peerSet) {
      if (peer.conn.id === peerId) return peer;
    }
    return undefined;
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
        const effectiveActor = getPeerActor(peer);
        const grant: SyncGrant = peer.grant
          ? cloneValue(peer.grant)
          : {
              access: 'read',
              actor: effectiveActor,
            };
        out.push({
          actor: effectiveActor,
          grant,
          id: peer.conn.id,
          peerId: peer.conn.id,
          room: rName,
        });
      }
    }
    return out;
  };

  const prunePeerSet = (roomName: string, peerSet: Set<RegisteredPeer>) => {
    if (peerSet.size === 0) {
      connections.delete(roomName);
    }
  };

  const disconnect = (
    roomOrPeerId: string,
    filter?: SyncDisconnectFilter
  ): Promise<number> => {
    let count = 0;
    const closePeer = (
      roomName: string,
      peerSet: Set<RegisteredPeer>,
      peer: RegisteredPeer
    ) => {
      peer.closed = true;
      peer.authorized = false;
      peerSet.delete(peer);
      prunePeerSet(roomName, peerSet);
      safeCloseConn(peer.conn);
      count += 1;
    };

    if (filter) {
      const peerSet = connections.get(roomOrPeerId);
      if (peerSet) {
        for (const peer of [...peerSet]) {
          const actorMatch =
            filter.actor === undefined || matchesPeerActor(peer, filter.actor);
          const idMatch =
            filter.peerId === undefined || peer.conn.id === filter.peerId;
          if (actorMatch && idMatch) closePeer(roomOrPeerId, peerSet, peer);
        }
      }
      return Promise.resolve(count);
    }

    // Prefer exact room match before falling back to peerId lookup.
    const roomPeers = connections.get(roomOrPeerId);
    if ((roomPeers && roomPeers.size > 0) || rooms.has(roomOrPeerId)) {
      if (roomPeers) {
        for (const peer of [...roomPeers]) {
          closePeer(roomOrPeerId, roomPeers, peer);
        }
      }
      return Promise.resolve(count);
    }

    for (const [rName, peerSet] of [...connections.entries()]) {
      for (const peer of [...peerSet]) {
        if (peer.conn.id === roomOrPeerId) closePeer(rName, peerSet, peer);
      }
    }
    return Promise.resolve(count);
  };

  const resetEpoch = (roomName?: string): Promise<void> => {
    const resolvedRoom = resolveRoomName(roomName);
    return enqueueRoom(resolvedRoom, async () => {
      roomEpochOverrides.delete(resolvedRoom);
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
      if (options.authorize || effectiveGrant !== undefined) {
        const resolved = await resolveAuthorizedGrant(
          resolvedRoom,
          {
            room: resolvedRoom,
            ...(docOpts?.headers ? { headers: docOpts.headers } : {}),
            ...(docOpts?.token !== undefined ? { token: docOpts.token } : {}),
            ...(docOpts?.grant ? { grant: docOpts.grant } : {}),
          },
          effectiveGrant
        );
        if (!resolved) return null;
        effectiveGrant = resolved;
      }

      const r = options.storage
        ? await hydrateRoomIfPresent(resolvedRoom)
        : await ensureRoomLoaded(resolvedRoom);
      if (!r) return null;

      const epoch = getRoomEpoch(resolvedRoom);
      let hasProjection = false;
      if (effectiveLensResolver) {
        if (!effectiveGrant) return null;
        try {
          hasProjection = Boolean(
            effectiveLensResolver(effectiveGrant, { room: resolvedRoom })
          );
        } catch {
          return null;
        }
      }
      const snap = r.getSnapshot({
        ...(effectiveGrant ? { grant: effectiveGrant } : {}),
        room: resolvedRoom,
      });
      const digest = await digestDocumentValue(snap.value);
      return {
        digest,
        document: snap.value,
        epoch,
        ...(hasProjection ? { projected: true as const } : {}),
        revision: snap.revision,
        schema: 'vnext',
        version: snap.revision,
      };
    });
  };

  const updateGrant = (
    roomName: string,
    filter: SyncDisconnectFilter,
    grant: SyncGrant
  ): Promise<number> => {
    const hasActor =
      typeof filter?.actor === 'string' && filter.actor.length > 0;
    const hasPeer =
      typeof filter?.peerId === 'string' && filter.peerId.length > 0;
    if (
      (!hasActor && !hasPeer) ||
      !isValidGrant(grant) ||
      !isGrantScopeActive(grant, roomName, Date.now())
    ) {
      return Promise.resolve(0);
    }
    const peerSet = connections.get(roomName);
    if (!peerSet) return Promise.resolve(0);
    let updated = 0;
    for (const peer of peerSet) {
      if (peer.closed) continue;
      if (!peer.authorized) {
        if (hasPeer && peer.conn.id !== filter.peerId) continue;
        peer.pendingGrantUpdates ??= [];
        peer.pendingGrantUpdates.push({
          ...(hasActor ? { actor: filter.actor } : {}),
          grant: cloneValue(grant),
        });
        if (hasPeer && (!hasActor || peer.conn.grant?.actor === filter.actor)) {
          updated += 1;
        }
        continue;
      }
      if (
        (!hasActor || matchesPeerActor(peer, filter.actor)) &&
        (!hasPeer || peer.conn.id === filter.peerId)
      ) {
        peer.grant = cloneValue(grant);
        peer.actorId = grant.actor;
        try {
          peer.conn.onGrantUpdate?.(cloneValue(grant));
        } catch {
          // Ignore grant update callback errors
        }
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

        const emitRefused = (reason: string, actor: string, code?: string) => {
          void options.onRefused?.({
            actor,
            ...(code ? { code } : {}),
            epoch: currentEpoch,
            kind: 'submit',
            principal: actor,
            reason,
            room: resolvedRoom,
            seq: envelope.clientSeq,
            writer: envelope.actorId,
          });
        };

        const { peerId: boundPeerId, ...callOptsWithoutPeerId } =
          safeOpts ?? {};
        let effectiveCallOpts: SyncAdmitCallOptions = {
          ...callOptsWithoutPeerId,
          epoch: currentEpoch,
          room: resolvedRoom,
          source,
        };

        if (boundPeerId !== undefined) {
          const registeredPeer = findRegisteredPeer(resolvedRoom, boundPeerId);
          if (!registeredPeer || registeredPeer.closed) {
            emitRefused('disconnected', safeOpts?.actorId ?? envelope.actorId);
            return {
              accepted: false,
              reason: 'disconnected',
              revision: r.getRevision(),
            };
          }
          if (!registeredPeer.authorized && registeredPeer.authPromise) {
            await registeredPeer.authPromise;
          }
          if (registeredPeer.closed || !registeredPeer.authorized) {
            const reason = registeredPeer.closed
              ? 'disconnected'
              : 'unauthorized';
            emitRefused(reason, safeOpts?.actorId ?? envelope.actorId);
            return {
              accepted: false,
              reason,
              revision: r.getRevision(),
            };
          }
          if (registeredPeer.grant) {
            effectiveCallOpts = {
              ...callOptsWithoutPeerId,
              actorId: registeredPeer.grant.actor,
              epoch: currentEpoch,
              grant: registeredPeer.grant,
              room: resolvedRoom,
              source,
            };
          } else {
            if (options.authorize) {
              emitRefused('unauthorized', envelope.actorId);
              return {
                accepted: false,
                reason: 'unauthorized',
                revision: r.getRevision(),
              };
            }
            registeredPeer.actorId ??= envelope.actorId;
            const { grant: _droppedGrant, ...withoutGrant } =
              callOptsWithoutPeerId;
            effectiveCallOpts = {
              ...withoutGrant,
              epoch: currentEpoch,
              room: resolvedRoom,
              source,
            };
          }
        } else if (
          options.authorize &&
          !isTrustedSyncRoomGrant(safeOpts?.grant)
        ) {
          const resolved = await resolveAuthorizedGrant(
            resolvedRoom,
            {
              actorId: envelope.actorId,
              envelope,
              room: resolvedRoom,
              ...(safeOpts?.headers ? { headers: safeOpts.headers } : {}),
              ...(safeOpts?.token !== undefined
                ? { token: safeOpts.token }
                : {}),
              ...(safeOpts?.grant ? { grant: safeOpts.grant } : {}),
            },
            safeOpts?.grant
          );
          if (!resolved) {
            emitRefused('unauthorized', envelope.actorId);
            return {
              accepted: false,
              reason: 'unauthorized',
              revision: r.getRevision(),
            };
          }
          effectiveCallOpts = {
            ...callOptsWithoutPeerId,
            epoch: currentEpoch,
            grant: resolved,
            room: resolvedRoom,
            source,
          };
        }

        if (
          effectiveCallOpts.actorId !== undefined &&
          effectiveCallOpts.actorId !== envelope.actorId
        ) {
          emitRefused('actor-mismatch', effectiveCallOpts.actorId);
          return {
            accepted: false,
            reason: 'actor-mismatch',
            revision: r.getRevision(),
          };
        }

        const prevState = r.getPersistedState();
        const res = await r.admitAsync(envelope, effectiveCallOpts);
        if (!res.accepted) {
          emitRefused(
            res.reason ?? 'refused',
            effectiveCallOpts.grant?.actor ?? envelope.actorId,
            res.code
          );
          return res;
        }
        if (res.committed) {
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
              loadedRooms.add(resolvedRoom);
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
                  prunePeerSet(resolvedRoom, peers);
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
    ...(options.authorize ? { authorize: options.authorize } : {}),
    broadcast: (match, envelope) => {
      const peers = connections.get(match.room);
      if (!peers) return 0;
      let count = 0;
      for (const peer of [...peers]) {
        if (!peer.authorized || peer.closed) continue;
        if (match.actorId && !matchesPeerActor(peer, match.actorId)) continue;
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
          prunePeerSet(match.room, peers);
        }
      }
      return count;
    },
    connect: (conn) => {
      const getOrCreatePeers = (): Set<RegisteredPeer> => {
        let set = connections.get(conn.room);
        if (!set) {
          set = new Set();
          connections.set(conn.room, set);
        }
        return set;
      };

      const rejectConn = () => {
        safeCloseConn(conn);
        return () => {};
      };

      const entry: RegisteredPeer = {
        authorized: false,
        closed: false,
        conn,
        grant: undefined,
      };
      let peers: Set<RegisteredPeer> | undefined;

      if (isTrustedSyncRoomGrant(conn.grant)) {
        if (
          !isValidGrant(conn.grant) ||
          !isGrantScopeActive(conn.grant, conn.room, Date.now())
        ) {
          return rejectConn();
        }
        entry.grant = conn.grant;
        entry.authorized = true;
        peers = getOrCreatePeers();
        peers.add(entry);
      } else if (options.authorize) {
        const req: SyncRequest = {
          room: conn.room,
          ...(conn.headers ? { headers: conn.headers } : {}),
          ...(conn.token !== undefined ? { token: conn.token } : {}),
          ...(conn.grant ? { actor: conn.grant.actor, grant: conn.grant } : {}),
        };
        try {
          const authResult = options.authorize(req);
          if (isThenable(authResult)) {
            peers = getOrCreatePeers();
            peers.add(entry);
            const boundPeers = peers;
            entry.authPromise = Promise.resolve(authResult).then(
              (resolved) => {
                if (
                  entry.closed ||
                  !isValidGrant(resolved) ||
                  !isGrantScopeActive(resolved, conn.room, Date.now())
                ) {
                  entry.closed = true;
                  entry.authorized = false;
                  entry.pendingGrantUpdates = undefined;
                  boundPeers.delete(entry);
                  prunePeerSet(conn.room, boundPeers);
                  safeCloseConn(conn);
                  return;
                }
                let finalGrant = cloneValue(resolved);
                let grantUpdated = false;
                if (entry.pendingGrantUpdates) {
                  for (const pending of entry.pendingGrantUpdates) {
                    if (
                      (pending.actor === undefined ||
                        finalGrant.actor === pending.actor) &&
                      isGrantScopeActive(pending.grant, conn.room, Date.now())
                    ) {
                      finalGrant = cloneValue(pending.grant);
                      grantUpdated = true;
                    }
                  }
                  entry.pendingGrantUpdates = undefined;
                }
                entry.grant = finalGrant;
                entry.actorId = finalGrant.actor;
                entry.authorized = true;
                if (grantUpdated) {
                  try {
                    conn.onGrantUpdate?.(cloneValue(finalGrant));
                  } catch {
                    // Ignore grant update callback errors
                  }
                }
              },
              () => {
                entry.closed = true;
                entry.authorized = false;
                entry.pendingGrantUpdates = undefined;
                boundPeers.delete(entry);
                prunePeerSet(conn.room, boundPeers);
                safeCloseConn(conn);
              }
            );
          } else if (
            isValidGrant(authResult) &&
            isGrantScopeActive(authResult, conn.room, Date.now())
          ) {
            entry.grant = cloneValue(authResult);
            entry.authorized = true;
            peers = getOrCreatePeers();
            peers.add(entry);
          } else {
            return rejectConn();
          }
        } catch {
          return rejectConn();
        }
      } else {
        if (
          conn.grant !== undefined &&
          (!isValidGrant(conn.grant) ||
            !isGrantScopeActive(conn.grant, conn.room, Date.now()))
        ) {
          return rejectConn();
        }
        entry.grant = conn.grant ? cloneValue(conn.grant) : undefined;
        entry.authorized = true;
        peers = getOrCreatePeers();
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
        if (peers) {
          peers.delete(entry);
          prunePeerSet(conn.room, peers);
        }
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
      if (options.authorize && !isTrustedSyncRoomGrant(safeOpts?.grant)) {
        const req: SyncRequest = {
          room: resolvedRoom,
          ...(safeOpts?.headers ? { headers: safeOpts.headers } : {}),
          ...(safeOpts?.token !== undefined ? { token: safeOpts.token } : {}),
          ...(safeOpts?.grant ? { grant: safeOpts.grant } : {}),
        };
        try {
          const resolved = options.authorize(req);
          if (isThenable(resolved)) {
            return Promise.resolve(resolved).then(
              (grant) =>
                isValidGrant(grant) &&
                isGrantScopeActive(grant, resolvedRoom, Date.now())
                  ? r.getSnapshot({ ...safeOpts, grant, room: resolvedRoom })
                  : { revision: r.getRevision(), value: { children: [] } },
              () => ({ revision: r.getRevision(), value: { children: [] } })
            );
          }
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
  let activePeerId: string | null = null;
  let connectPromise: Promise<void> | null = null;

  const resolveToken = async (): Promise<string | undefined> => {
    if (typeof rawToken === 'function') return unwrapToken(await rawToken());
    return rawToken ?? options?.token;
  };

  return {
    connect: () => {
      disconnected = false;
      const attach = (token?: string) => {
        if (disconnected) return;
        disconnectConn?.();
        const peerId = `loopback-${Math.random().toString(36).slice(2, 8)}`;
        activePeerId = peerId;
        disconnectConn = server.connect({
          close: () => {
            disconnected = true;
            activePeerId = null;
            const prev = disconnectConn;
            disconnectConn = null;
            prev?.();
          },
          grant: options?.grant,
          ...(reqHeaders ? { headers: reqHeaders } : {}),
          id: peerId,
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
          connectPromise = Promise.resolve(res).then(
            (val) => {
              attach(unwrapToken(val));
            },
            () => {}
          );
        } else {
          connectPromise = null;
          attach(unwrapToken(res));
        }
      } else {
        connectPromise = null;
        attach(rawToken ?? options?.token);
      }
    },
    disconnect: () => {
      disconnected = true;
      activePeerId = null;
      connectPromise = null;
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
      if (connectPromise) await connectPromise;
      if (disconnected) {
        return {
          accepted: false,
          reason: 'disconnected',
          retryable: true,
          revision: server.getRoom(room).getRevision(),
        };
      }
      const token = await resolveToken();
      return server.admit(room, env, {
        ...options,
        ...(reqHeaders ? { headers: reqHeaders } : {}),
        ...(activePeerId ? { peerId: activePeerId } : {}),
        ...(token !== undefined ? { token } : {}),
      });
    },
  };
}

function isBearerProtocolPart(part: string): boolean {
  return part.toLowerCase().startsWith('bearer.');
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
  const nonBearerParts = parts.filter((p) => !isBearerProtocolPart(p));
  const protocol =
    nonBearerParts.find((p) => p.toLowerCase().startsWith('editor-sync')) ??
    nonBearerParts[0] ??
    null;
  const tokenPart = parts.find(isBearerProtocolPart);
  const token = tokenPart ? tokenPart.slice('bearer.'.length).trim() : '';
  return {
    protocol,
    token: token.length > 0 ? token : null,
  };
}
