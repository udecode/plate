import type {
  SyncApi,
  SyncKeptItem,
  SyncPresenceMeta,
  SyncPresencePointer,
  SyncPresenceViewport,
  SyncRemoteCursor,
  SyncRemotePointer,
  SyncRemoteRecordSelection,
  SyncRemoteReservation,
  SyncRemoteViewport,
  SyncRoomEvent,
  SyncStatus,
  SyncTransport,
  WireEnvelopeV4,
} from '.';
import type { Step } from '../core';

export const EMPTY_SYNC_KEPT: readonly SyncKeptItem[] = Object.freeze([]);
export const EMPTY_STRING_IDS: readonly string[] = Object.freeze([]);
const EMPTY_REMOTE_CURSORS: readonly SyncRemoteCursor[] = Object.freeze([]);
const EMPTY_REMOTE_POINTERS: readonly SyncRemotePointer[] = Object.freeze([]);
const EMPTY_REMOTE_RECORD_SELECTIONS: readonly SyncRemoteRecordSelection[] =
  Object.freeze([]);
const EMPTY_REMOTE_RESERVATIONS: readonly SyncRemoteReservation[] =
  Object.freeze([]);
const EMPTY_REMOTE_VIEWPORTS: readonly SyncRemoteViewport[] = Object.freeze([]);

export const DEFAULT_SYNC_STATUS: SyncStatus = Object.freeze({
  access: 'edit',
  connection: 'offline',
  decide: true,
  stalled: false,
  unsent: 0,
  version: null,
});

const CONFINED_SYNC_STATUS: SyncStatus = Object.freeze({
  access: 'read',
  connection: 'offline',
  decide: false,
  stalled: false,
  unsent: 0,
  version: null,
});

const noop = () => {};
const noopUnsub = () => noop;

export const CONFINED_SYNC_API: SyncApi = Object.freeze({
  connect: noop,
  decide: () =>
    Promise.resolve({ reason: 'blocked', status: 'refused' } as const),
  disconnect: noop,
  getKeptItems: () => EMPTY_SYNC_KEPT,
  getRevision: () => 0,
  getStatus: () => CONFINED_SYNC_STATUS,
  kept: () => EMPTY_SYNC_KEPT,
  recover: () => Promise.resolve(),
  remoteCursor: () => null,
  remoteCursors: () => EMPTY_REMOTE_CURSORS,
  remoteFollowerIds: () => EMPTY_STRING_IDS,
  remotePointer: () => null,
  remotePointers: () => EMPTY_REMOTE_POINTERS,
  remoteRecordSelection: () => null,
  remoteRecordSelections: () => EMPTY_REMOTE_RECORD_SELECTIONS,
  remoteReservation: () => null,
  remoteReservations: () => EMPTY_REMOTE_RESERVATIONS,
  remoteSpotlightIds: () => EMPTY_STRING_IDS,
  remoteViewport: () => null,
  remoteViewports: () => EMPTY_REMOTE_VIEWPORTS,
  resolveKept: () => false,
  restart: noop,
  setOnline: noop,
  setPresenceFollow: noop,
  setPresenceMeta: noop,
  setPresencePointer: noop,
  setPresenceViewport: noop,
  status: () => CONFINED_SYNC_STATUS,
  subscribeEvent: noopUnsub,
  subscribeKept: noopUnsub,
  subscribeRemoteCursors: noopUnsub,
  subscribeRemotePointers: noopUnsub,
  subscribeRemoteViewports: noopUnsub,
  subscribeStatus: noopUnsub,
  updatePresence: noop,
  whenSynced: () => Promise.resolve(),
});

const TRANSIENT_REJECTION_REASONS = new Set([
  'admit-contention-retry-exhausted',
  'disconnected',
  'e2ee-cas-conflict',
  'offline',
  'rate-limited',
  'temporarily-unavailable',
  'timeout',
]);

export function isTransientRejection(rec: Record<string, unknown>): boolean {
  if (rec.retryable === true) return true;
  if (
    typeof rec.retryAfterMs === 'number' &&
    Number.isFinite(rec.retryAfterMs)
  ) {
    return true;
  }
  return (
    typeof rec.reason === 'string' &&
    TRANSIENT_REJECTION_REASONS.has(rec.reason)
  );
}

export type ExtendedSyncTransport = SyncTransport & {
  readonly onEvent?: (listener: (event: SyncRoomEvent) => void) => () => void;
  readonly onPresence?: (listener: (frame: unknown) => void) => () => void;
  readonly sendPresence?: (frame: Readonly<Record<string, unknown>>) => void;
  readonly subscribeStatus?: (listener: () => void) => () => void;
};

export interface InternalKeptEntry {
  readonly item: SyncKeptItem;
  readonly steps?: readonly Step[];
}

export function isWireEnvelopeV4(value: unknown): value is WireEnvelopeV4 {
  if (typeof value !== 'object' || value === null) return false;
  const rec = value as Record<string, unknown>;
  return (
    rec.version === 4 &&
    typeof rec.actorId === 'string' &&
    typeof rec.clientSeq === 'number'
  );
}

export function notifyAll(set: Set<() => void>): void {
  for (const listener of [...set]) {
    listener();
  }
}

function notifySurfaceMap(
  map: Map<string, Set<() => void>>,
  surface?: string
): void {
  const all = map.get('*');
  if (all) notifyAll(all);
  if (surface) {
    const specific = map.get(surface);
    if (specific) notifyAll(specific);
  }
}

const surfaceKey = (peer: string, surface?: string) =>
  `${peer}::${surface ?? 'default'}`;

const extractMeta = (
  frame: Record<string, unknown>
): SyncPresenceMeta | undefined =>
  typeof frame.meta === 'object' && frame.meta !== null
    ? (frame.meta as SyncPresenceMeta)
    : undefined;

export function createSyncPresenceStore(deps: {
  readonly controllerOwnsTransport: () => boolean;
  readonly cursorListeners: Set<() => void>;
  readonly emitEvent: (event: SyncRoomEvent) => void;
  readonly getSelfPeer: () => string;
  readonly getTargetActorId: () => string | null;
  readonly pointerListeners: Map<string, Set<() => void>>;
  readonly pushKeptItem: (item: SyncKeptItem, steps?: readonly Step[]) => void;
  readonly sendPresenceFrame: (
    frame: Readonly<Record<string, unknown>>
  ) => void;
  readonly setControllerPresenceMeta: (
    meta: SyncPresenceMeta | null
  ) => boolean;
  readonly viewportListeners: Map<string, Set<() => void>>;
}) {
  const {
    controllerOwnsTransport,
    cursorListeners,
    emitEvent,
    getSelfPeer,
    getTargetActorId,
    pointerListeners,
    pushKeptItem,
    sendPresenceFrame,
    setControllerPresenceMeta,
    viewportListeners,
  } = deps;

  const cursors = new Map<string, SyncRemoteCursor>();
  const pointers = new Map<string, SyncRemotePointer>();
  const viewports = new Map<string, SyncRemoteViewport>();
  const reservations = new Map<string, SyncRemoteReservation>();
  const recordSelections = new Map<string, SyncRemoteRecordSelection>();
  const followers = new Map<string, string>();
  const knownRemotePeers = new Set<string>();

  let localPresenceMeta: SyncPresenceMeta | null = null;
  let localPresenceFollow: string | null = null;
  const localPresencePointers = new Map<string, SyncPresencePointer>();
  const localPresenceViewports = new Map<string, SyncPresenceViewport>();

  const emitPresence = (
    kind: string,
    payload: Readonly<Record<string, unknown>>,
    eventData?: Readonly<Record<string, unknown>>
  ) => {
    const selfPeer = getSelfPeer();
    sendPresenceFrame({ actor: selfPeer, kind, peer: selfPeer, ...payload });
    if (eventData) {
      emitEvent({
        data: eventData,
        name: `presence:${kind}`,
        type: 'presence',
      });
    }
  };

  const republishLocalPresence = () => {
    for (const pointer of localPresencePointers.values()) {
      emitPresence('pointer', { pointer, surface: pointer.surface });
    }
    for (const viewport of localPresenceViewports.values()) {
      emitPresence('viewport', { surface: viewport.surface, viewport });
    }
    if (localPresenceFollow !== null) {
      emitPresence('follow', { follow: localPresenceFollow });
    }
  };

  const clearRemotePresence = () => {
    const hadCursors =
      cursors.size > 0 ||
      reservations.size > 0 ||
      recordSelections.size > 0 ||
      followers.size > 0;
    const hadPointers = pointers.size > 0;
    const hadViewports = viewports.size > 0;
    cursors.clear();
    reservations.clear();
    recordSelections.clear();
    followers.clear();
    pointers.clear();
    viewports.clear();
    knownRemotePeers.clear();
    if (hadCursors) notifyAll(cursorListeners);
    if (hadPointers) {
      for (const set of pointerListeners.values()) notifyAll(set);
    }
    if (hadViewports || hadCursors) {
      for (const set of viewportListeners.values()) notifyAll(set);
    }
  };

  const removePeerSurfaceEntries = <T>(
    map: Map<string, T>,
    listenerMap: Map<string, Set<() => void>>,
    peer: string
  ) => {
    const prefix = `${peer}::`;
    const surfaces = new Set<string>();
    for (const key of [...map.keys()]) {
      if (!key.startsWith(prefix)) continue;
      const surface = key.slice(prefix.length);
      if (surface && surface !== 'default') surfaces.add(surface);
      map.delete(key);
    }
    notifySurfaceMap(listenerMap);
    for (const surface of surfaces) {
      const specific = listenerMap.get(surface);
      if (specific) notifyAll(specific);
    }
  };

  const handlePresenceFrame = (raw: unknown): boolean => {
    if (typeof raw !== 'object' || raw === null) return false;
    const rec = raw as Record<string, unknown>;
    const frame =
      typeof rec.presence === 'object' && rec.presence !== null
        ? (rec.presence as Record<string, unknown>)
        : rec;
    const peer = typeof frame.peer === 'string' ? frame.peer : null;
    const actor =
      typeof frame.actor === 'string' ? frame.actor : (peer ?? 'remote');
    const kind =
      typeof frame.kind === 'string'
        ? frame.kind
        : typeof frame.type === 'string'
          ? frame.type
          : null;

    if (kind === 'peer:leave' && peer) {
      knownRemotePeers.delete(peer);
      cursors.delete(peer);
      reservations.delete(peer);
      recordSelections.delete(peer);
      followers.delete(peer);
      notifyAll(cursorListeners);
      removePeerSurfaceEntries(pointers, pointerListeners, peer);
      removePeerSurfaceEntries(viewports, viewportListeners, peer);
      return true;
    }

    if (peer && !knownRemotePeers.has(peer)) {
      knownRemotePeers.add(peer);
      if (
        localPresencePointers.size > 0 ||
        localPresenceViewports.size > 0 ||
        localPresenceFollow !== null
      ) {
        republishLocalPresence();
      }
    }

    if (kind === 'cursor' || (peer && 'selection' in frame)) {
      if (!peer) return false;
      if (frame.selection === null && frame.removed === true) {
        cursors.delete(peer);
      } else {
        cursors.set(peer, {
          actor,
          meta: extractMeta(frame),
          peer,
          selection: (frame.selection as SyncRemoteCursor['selection']) ?? null,
        });
      }
      notifyAll(cursorListeners);
      return true;
    }

    const upsertSurface = <TVal extends { readonly surface?: string }, TEntry>(
      map: Map<string, TEntry>,
      listeners: Map<string, Set<() => void>>,
      val: TVal | null | undefined,
      wrap: (v: TVal, peerId: string) => TEntry
    ) => {
      if (!peer) return false;
      const surface =
        typeof frame.surface === 'string' ? frame.surface : val?.surface;
      const key = surfaceKey(peer, surface);
      if (!val) {
        if (!surface) {
          removePeerSurfaceEntries(map, listeners, peer);
          return true;
        }
        map.delete(key);
      } else {
        map.set(
          key,
          wrap(
            surface !== undefined && val.surface === undefined
              ? { ...val, surface }
              : val,
            peer
          )
        );
      }
      notifySurfaceMap(listeners, surface);
      return true;
    };

    if (kind === 'pointer' || (peer && 'pointer' in frame)) {
      return upsertSurface(
        pointers,
        pointerListeners,
        frame.pointer as SyncPresencePointer | null | undefined,
        (pointer, peerId) => ({
          actor,
          meta: extractMeta(frame),
          peer: peerId,
          pointer,
        })
      );
    }

    if (kind === 'viewport' || (peer && 'viewport' in frame)) {
      return upsertSurface(
        viewports,
        viewportListeners,
        frame.viewport as SyncPresenceViewport | null | undefined,
        (viewport, peerId) => ({
          actor,
          meta: extractMeta(frame),
          peer: peerId,
          viewport,
        })
      );
    }

    const upsertSimple = <TVal, TEntry>(
      map: Map<string, TEntry>,
      val: TVal | null | undefined,
      wrap: (v: TVal, peerId: string) => TEntry
    ) => {
      if (!peer) return false;
      if (!val) map.delete(peer);
      else map.set(peer, wrap(val, peer));
      notifyAll(cursorListeners);
      return true;
    };

    if (kind === 'reservation' || (peer && 'reservation' in frame)) {
      return upsertSimple(
        reservations,
        frame.reservation as
          | SyncRemoteReservation['reservation']
          | null
          | undefined,
        (reservation, peerId) => ({
          actor,
          meta: extractMeta(frame),
          peer: peerId,
          reservation,
        })
      );
    }

    if (kind === 'recordSelection' || (peer && 'recordSelection' in frame)) {
      return upsertSimple(
        recordSelections,
        frame.recordSelection as
          | SyncRemoteRecordSelection['recordSelection']
          | null
          | undefined,
        (recordSelection, peerId) => ({
          actor,
          meta: extractMeta(frame),
          peer: peerId,
          recordSelection,
        })
      );
    }

    if (kind === 'follow' || (peer && 'follow' in frame)) {
      if (!peer) return false;
      if (typeof frame.follow === 'string' && frame.follow.length > 0) {
        followers.set(peer, frame.follow);
      } else {
        followers.delete(peer);
      }
      notifyAll(cursorListeners);
      notifySurfaceMap(viewportListeners);
      return true;
    }

    if (kind === 'kept' && typeof frame.item === 'object' && frame.item) {
      pushKeptItem(
        frame.item as SyncKeptItem,
        Array.isArray(frame.steps) ? (frame.steps as Step[]) : undefined
      );
      return true;
    }

    if (kind === 'event' && typeof frame.name === 'string') {
      emitEvent(frame as unknown as SyncRoomEvent);
      return true;
    }

    return false;
  };

  const setLocalSurface = <T extends { readonly surface?: string }>(
    kind: 'pointer' | 'viewport',
    map: Map<string, T>,
    listeners: Map<string, Set<() => void>>,
    value: T | null
  ) => {
    if (value === null) map.clear();
    else map.set(value.surface ?? '*', value);
    emitPresence(
      kind,
      { [kind]: value, surface: value?.surface },
      { [kind]: value }
    );
    notifySurfaceMap(listeners, value?.surface);
  };

  return {
    clearRemotePresence,
    cursors,
    handlePresenceFrame,
    remoteCursor: (peer: string) => cursors.get(peer) ?? null,
    remoteCursors: () => [...cursors.values()],
    remoteFollowerIds: (targetPeer?: string) => {
      const resolvedTarget = targetPeer ?? getTargetActorId();
      return [...followers.entries()]
        .filter(
          ([, target]) => resolvedTarget === null || target === resolvedTarget
        )
        .map(([followerPeer]) => followerPeer);
    },
    remotePointer: (peer: string, surface?: string) =>
      pointers.get(surfaceKey(peer, surface)) ?? null,
    remotePointers: (surface?: string) =>
      [...pointers.values()].filter(
        (item) => surface === undefined || item.pointer.surface === surface
      ),
    remoteRecordSelection: (peer: string) => recordSelections.get(peer) ?? null,
    remoteRecordSelections: () => [...recordSelections.values()],
    remoteReservation: (peer: string) => reservations.get(peer) ?? null,
    remoteReservations: () => [...reservations.values()],
    remoteSpotlightIds: (surface?: string) =>
      [...viewports.values()]
        .filter(
          (item) =>
            item.viewport.spotlight &&
            (surface === undefined || item.viewport.surface === surface)
        )
        .map((item) => item.peer),
    remoteViewport: (peer: string, surface?: string) =>
      viewports.get(surfaceKey(peer, surface)) ?? null,
    remoteViewports: (surface?: string) =>
      [...viewports.values()].filter(
        (item) => surface === undefined || item.viewport.surface === surface
      ),
    republishLocalPresence,
    setPresenceFollow: (peer: string | null) => {
      localPresenceFollow = peer;
      const selfPeer = getSelfPeer();
      if (peer === null) followers.delete(selfPeer);
      else followers.set(selfPeer, peer);
      emitPresence('follow', { follow: peer }, { follow: peer });
      notifyAll(cursorListeners);
      notifySurfaceMap(viewportListeners);
    },
    setPresenceMeta: (meta: SyncPresenceMeta | null) => {
      localPresenceMeta = meta;
      if (controllerOwnsTransport() && setControllerPresenceMeta(meta)) {
        emitEvent({ data: { meta }, name: 'presence:meta', type: 'presence' });
      } else {
        emitPresence('meta', { meta }, { meta });
      }
      notifyAll(cursorListeners);
    },
    setPresencePointer: (pointer: SyncPresencePointer | null) =>
      setLocalSurface(
        'pointer',
        localPresencePointers,
        pointerListeners,
        pointer
      ),
    setPresenceViewport: (viewport: SyncPresenceViewport | null) =>
      setLocalSurface(
        'viewport',
        localPresenceViewports,
        viewportListeners,
        viewport
      ),
    updatePresence: (meta: SyncPresenceMeta) => {
      localPresenceMeta = { ...localPresenceMeta, ...meta };
      if (
        !(
          controllerOwnsTransport() &&
          setControllerPresenceMeta(localPresenceMeta)
        )
      ) {
        emitPresence('meta', { meta: localPresenceMeta });
      }
      notifyAll(cursorListeners);
    },
  };
}
