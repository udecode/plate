import type { DocumentValue, Range, SchemaIdentity } from '../core';
import {
  getOrInit,
  isFunction,
  isNumber,
  isObj,
  isPlainObj,
  isString,
  makeSub,
  nonEmptyString,
} from '../core/plugin-utils';
import { UTF8_DECODER } from './local/crypto';
import type { WireEnvelopeV4 } from './wire';

/** Persisted local-to-wire sequence binding for an unsent envelope across reload/tabs. */
export interface SyncPendingWireBinding {
  readonly actorId: string;
  readonly clientSeq: number;
  readonly wireClientSeq: number;
}

/** Options passed when connecting a sync transport to a document room. */
export interface SyncTransportConnectOptions {
  readonly pendingWireBindings?: readonly SyncPendingWireBinding[];
  readonly schemaIdentity?: SchemaIdentity;
  readonly seqOffset?: number;
  readonly version?: number | null;
}

/** Client-side transport interface for sending and receiving sync envelopes and presence. */
export interface SyncTransport {
  readonly connect?: (options?: SyncTransportConnectOptions) => void;
  readonly disconnect?: () => void;
  readonly getInitialSnapshot?: () => Promise<{
    readonly revision: number;
    readonly value: DocumentValue;
  } | null>;
  readonly getStatus?: () => SyncStatus;
  readonly onEnvelope?: (listener: (env: WireEnvelopeV4) => void) => () => void;
  readonly onEvent?: (listener: (event: SyncRoomEvent) => void) => () => void;
  readonly onPresence?: (listener: (frame: unknown) => void) => () => void;
  readonly onSnapshot?: (
    listener: (snap: {
      readonly revision: number;
      readonly value: DocumentValue;
    }) => void
  ) => () => void;
  readonly send?: (env: WireEnvelopeV4) => Promise<unknown>;
  readonly sendPresence?: (frame: Readonly<Record<string, unknown>>) => void;
  readonly subscribeStatus?: (listener: () => void) => () => void;
}

/** Maximum allowed UTF-8 byte length for a client's presence metadata object. */
export const SYNC_MAX_PRESENCE_META_BYTES = 4096;

/** Lifecycle connection state reported by a sync transport or plugin. */
export type SyncConnectionState =
  | 'connected'
  | 'connecting'
  | 'offline'
  | 'opening'
  | 'stopped';

/** Permission level granted to a peer in a synced document room. */
export type SyncAccess = 'edit' | 'none' | 'read' | 'suggest' | 'write';

/** Terminal reason explaining why a sync session stopped running. */
export type SyncStoppedReason =
  | 'access-revoked'
  | 'ahead'
  | 'auth'
  | 'closed'
  | 'epoch'
  | 'error'
  | 'invalid'
  | 'manual'
  | 'open-failed'
  | 'protocol'
  | 'protocol-mismatch'
  | 'room'
  | 'room-deleted'
  | 'size'
  | 'unservable';

/** Immutable snapshot of connection, access, version, and queue sync status. */
export type SyncStatus = Readonly<{
  access?: SyncAccess;
  actor?: string;
  connection: SyncConnectionState;
  decide?: boolean;
  delegatedActors?: readonly unknown[];
  peer?: string;
  stalled: boolean;
  stoppedReason?: SyncStoppedReason;
  unsent: number;
  version: number | null;
}>;

/** Structured reason explaining why a local change was kept for resolution. */
export type KeptReason =
  | Readonly<{
      check: 'judge' | 'moved' | 'stale' | 'structure' | 'threw';
      kind: 'decision';
    }>
  | Readonly<{
      kind: 'conflict';
      records?: Readonly<Record<string, readonly string[]>>;
    }>
  | Readonly<{ kind: 'expired' }>
  | Readonly<{ kind: 'invalid' }>
  | Readonly<{ kind: 'judged'; verdict: 'contested' | 'lost' | 'unjudged' }>
  | Readonly<{ code?: string; kind: 'refused'; reason: string }>
  | Readonly<{ kind: 'size' }>;

/** Held local change that failed admission and awaits user resolution. */
export interface SyncKeptItem {
  readonly createdAt?: number;
  readonly exportChange: () => Readonly<Record<string, unknown>>;
  readonly id: string;
  readonly preview: string;
  readonly previewDocuments?: () => Readonly<{
    after: DocumentValue;
    before: DocumentValue;
  }> | null;
  readonly reason: KeptReason;
  readonly summary?: string;
  readonly text: string;
}

/** Resolution action a user can take on a kept local change. */
export type SyncKeptAction = 'apply' | 'discard' | 'suggest';

/** Refusal code returned when a kept item cannot be resolved. */
export type SyncKeptRefusal =
  | 'blocked'
  | 'conflict'
  | 'decision'
  | 'failed'
  | 'gap'
  | 'missing'
  | 'rewritten'
  | 'stale'
  | 'stopped'
  | 'suggesting'
  | 'unchanged'
  | 'view';

/** Outcome returned after applying, suggesting, discarding, or refusing a kept item. */
export type SyncKeptResult =
  | Readonly<{ seq: number; status: 'applied'; threw?: true }>
  | Readonly<{ status: 'discarded' }>
  | Readonly<{ seq: number; status: 'suggested'; threw?: true }>
  | Readonly<{ reason: SyncKeptRefusal; status: 'refused'; threw?: true }>;

/** Refusal reason returned when a sync session blocks a local edit. */
export type SyncRefusal =
  | Readonly<{ reason: 'sync-decide-denied' }>
  | Readonly<{ reason: 'sync-opening' }>
  | Readonly<{ reason: 'sync-read-only' }>
  | Readonly<{ reason: 'sync-stopped'; stoppedReason: SyncStoppedReason }>;

/** Arbitrary JSON metadata published alongside a peer's presence state. */
export type SyncPresenceMeta = Readonly<Record<string, unknown>>;

/** Pointer coordinates published by a peer for a given editor surface. */
export interface SyncPresencePointer {
  readonly surface?: string;
  readonly x: number;
  readonly y: number;
}

/** Viewport geometry and spotlight state broadcast by a connected peer. */
export interface SyncPresenceViewport {
  readonly anchorBlockId?: string;
  readonly height?: number;
  readonly root?: string;
  readonly spotlight?: boolean;
  readonly surface?: string;
  readonly width?: number;
  readonly x?: number;
  readonly y?: number;
  readonly zoom?: number;
}

/** Block or range lease reservation published by a peer in presence. */
export interface SyncLeaseReservation {
  readonly blockIds?: readonly string[];
  readonly expiresAt?: number;
  readonly mode?: 'exclusive' | 'shared';
  readonly ranges?: readonly Range[];
}

/** Selected record IDs within a record set published over presence. */
export interface SyncWireRecordSelection {
  readonly recordIds: readonly string[];
  readonly recordSet: string;
  readonly surface?: string;
}

/** Remote peer cursor selection and metadata observed in a room. */
export interface SyncRemoteCursor {
  readonly actor: string;
  readonly meta?: SyncPresenceMeta;
  readonly peer: string;
  readonly selection: Range | null;
}

/** Remote peer pointer coordinates and metadata observed in a room. */
export interface SyncRemotePointer {
  readonly actor: string;
  readonly meta?: SyncPresenceMeta;
  readonly peer: string;
  readonly pointer: SyncPresencePointer;
}

/** Remote peer viewport state and metadata observed in a room. */
export interface SyncRemoteViewport {
  readonly actor: string;
  readonly meta?: SyncPresenceMeta;
  readonly peer: string;
  readonly viewport: SyncPresenceViewport;
}

/** Remote peer lease reservation and metadata observed in a room. */
export interface SyncRemoteReservation {
  readonly actor: string;
  readonly meta?: SyncPresenceMeta;
  readonly peer: string;
  readonly reservation: SyncLeaseReservation;
}

/** Remote peer record selection and metadata observed in a room. */
export interface SyncRemoteRecordSelection {
  readonly actor: string;
  readonly meta?: SyncPresenceMeta;
  readonly peer: string;
  readonly recordSelection: SyncWireRecordSelection;
}

/** Custom room-scoped event emitted by a sync server or transport. */
export interface SyncRoomEvent {
  readonly data?: unknown;
  readonly name: string;
  readonly payload?: unknown;
  readonly seq?: number;
  readonly type?: string;
}

/** Return value from a sync token provider supporting refresh, retry, or stop. */
export type SyncTokenResult =
  | string
  | Readonly<{ expiresAt?: number; token: string }>
  | Readonly<{ stop: 'auth' | 'room' }>
  | Readonly<{ retryAfter?: string | null; retryAfterMs: number }>;

/** Public editor API exposed by `SyncPlugin` for status, presence, and kept items. */
export interface SyncApi {
  readonly connect?: () => void;
  readonly decide: (
    id: string,
    action: SyncKeptAction
  ) => Promise<SyncKeptResult>;
  readonly disconnect?: () => void;
  readonly getKeptItems?: () => readonly SyncKeptItem[];
  readonly getRevision?: () => number;
  readonly getStatus?: () => SyncStatus;
  readonly kept: () => readonly SyncKeptItem[];
  readonly recover: () => Promise<void>;
  readonly remoteCursor: (peer: string) => SyncRemoteCursor | null;
  readonly remoteCursors: () => readonly SyncRemoteCursor[];
  readonly remoteFollowerIds: (targetPeer?: string) => readonly string[];
  readonly remotePointer: (
    peer: string,
    surface?: string
  ) => SyncRemotePointer | null;
  readonly remotePointers: (surface?: string) => readonly SyncRemotePointer[];
  readonly remoteRecordSelection: (
    peer: string
  ) => SyncRemoteRecordSelection | null;
  readonly remoteRecordSelections: () => readonly SyncRemoteRecordSelection[];
  readonly remoteReservation: (peer: string) => SyncRemoteReservation | null;
  readonly remoteReservations: () => readonly SyncRemoteReservation[];
  readonly remoteSpotlightIds: (surface?: string) => readonly string[];
  readonly remoteViewport: (
    peer: string,
    surface?: string
  ) => SyncRemoteViewport | null;
  readonly remoteViewports: (surface?: string) => readonly SyncRemoteViewport[];
  readonly resolveKept?: (id: string, action: SyncKeptAction) => boolean;
  readonly restart: () => void;
  readonly setOnline: (online: boolean) => void;
  readonly setPresenceFollow: (peer: string | null) => void;
  readonly setPresenceMeta: (meta: SyncPresenceMeta | null) => void;
  readonly setPresencePointer: (pointer: SyncPresencePointer | null) => void;
  readonly setPresenceViewport: (viewport: SyncPresenceViewport | null) => void;
  readonly status: () => SyncStatus;
  readonly subscribeEvent: (
    listener: (event: SyncRoomEvent) => void
  ) => () => void;
  readonly subscribeKept: (listener: () => void) => () => void;
  readonly subscribeRemoteCursors: (listener: () => void) => () => void;
  readonly subscribeRemotePointers: (
    listener: () => void,
    surface?: string
  ) => () => void;
  readonly subscribeRemoteViewports: (
    listener: () => void,
    surface?: string
  ) => () => void;
  readonly subscribeStatus: (listener: () => void) => () => void;
  readonly updatePresence?: (meta: SyncPresenceMeta) => void;
  readonly whenSynced: () => Promise<void>;
}

const SYNC_STOPPED_REASONS = new Set(
  'access-revoked ahead auth closed epoch error invalid manual open-failed protocol protocol-mismatch room room-deleted size unservable'.split(
    ' '
  )
);
const VALID_ACCESS = new Set('edit none read suggest write'.split(' '));
const AUTH_STOP_CLOSE_CODES = new Set([4001, 4003, 4401, 4403]);
const PROACTIVE_REFRESH_LEAD_MS = 15_000;
const MAX_TIMEOUT_MS = 0x7f_ff_ff_ff;
const VALID_WS_PROTOCOL_TOKEN_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const ENVELOPE_CH = Symbol('env');
const PEER_CH = Symbol('peer');
const PHASE_INIT = 0;
const PHASE_CATCHUP = 1;
const PHASE_SNAPSHOT = 2;
const PHASE_READY = 3;
const TIMER_RECONNECT = 0;
const TIMER_REFRESH = 1;

const posSafeInt = (v: unknown): v is number =>
  Number.isSafeInteger(v) && (v as number) > 0;
const tryOr = <T>(fn: () => T): T | undefined => {
  try {
    return fn();
  } catch {
    return undefined;
  }
};
const parseJson = (text: string) => tryOr(() => JSON.parse(text) as unknown);
const emitSet = <T>(set: Set<(value: T) => void>, value?: T): void => {
  for (const listener of [...set]) listener(value as T);
};
const sendJson = (ws: WebSocketLike, body: unknown, prefix = '') =>
  ws.send(prefix + JSON.stringify(body));
const parseRev = (msg: Record<string, unknown>) =>
  isNumber(msg.revision)
    ? msg.revision
    : isNumber(msg.version)
      ? msg.version
      : null;
const errMsg = (error: unknown, fallback?: string) =>
  error instanceof Error ? error.message : (fallback ?? String(error));
const resolveValidExpiresAt = (v: unknown): number | undefined =>
  isNumber(v) && Number.isFinite(v) && v > 0 ? v : undefined;
const isWireEnvelopeCandidate = (v: unknown): v is WireEnvelopeV4 =>
  isObj(v) && v.version === 4 && isString(v.actorId) && isNumber(v.clientSeq);
const wireKey = (actor: string, seq: number) => `${actor}:${seq}`;

/** Type guard checking whether a value is a structured `SyncRefusal`. */
export function isSyncRefusal(value: unknown): value is SyncRefusal {
  if (!isObj(value)) return false;
  const { reason, stoppedReason } = value;
  return (
    reason === 'sync-opening' ||
    reason === 'sync-read-only' ||
    reason === 'sync-decide-denied' ||
    (reason === 'sync-stopped' &&
      isString(stoppedReason) &&
      SYNC_STOPPED_REASONS.has(stoppedReason))
  );
}

/** Peer tab identifier and published state tracked by a multi-tab coordinator. */
export interface MultiTabPeerEntry {
  readonly state: unknown;
  readonly tabId: string;
}

/** Cross-tab messaging and peer-state coordinator for shared sync channels. */
export interface MultiTabCoordinator {
  readonly broadcast: (envelope: WireEnvelopeV4) => void;
  readonly close: () => void;
  readonly peers: () => ReadonlyArray<{ state: unknown; tabId: string }>;
  readonly publish: (topic: string, payload: unknown) => void;
  readonly setPeerState: (state: unknown) => void;
  readonly subscribe: {
    (
      topic: string,
      listener: (message: { readonly payload: unknown }) => void
    ): () => void;
    (listener: (envelope: WireEnvelopeV4) => void): () => void;
  };
  readonly subscribePeers: (
    listener: (peers: ReadonlyArray<{ state: unknown; tabId: string }>) => void
  ) => () => void;
  readonly tabId: string;
}

interface MultiTabHub {
  readonly peerStates: Map<string, unknown>;
  readonly subs: Map<
    string | symbol,
    Set<readonly [string, (value: unknown) => void]>
  >;
}

const MULTI_TAB_HUBS = new Map<string, MultiTabHub>();
let nextMultiTabId = 0;

/** Creates an in-process multi-tab coordinator bound to a named channel scope. */
export function createMultiTabCoordinator(
  channelOrOptions: string | Readonly<{ scope: string; [key: string]: unknown }>
): MultiTabCoordinator {
  const channelName = isString(channelOrOptions)
    ? channelOrOptions
    : channelOrOptions.scope;
  const tabId = `tab-${(nextMultiTabId += 1)}`;
  const unsubs = new Set<() => void>();

  const getHub = () =>
    getOrInit(MULTI_TAB_HUBS, channelName, () => ({
      peerStates: new Map(),
      subs: new Map(),
    }));
  const cleanup = (hub: MultiTabHub) => {
    if (!hub.subs.size && !hub.peerStates.size) {
      MULTI_TAB_HUBS.delete(channelName);
    }
  };
  const snapshotPeers = (hub = MULTI_TAB_HUBS.get(channelName)) =>
    hub
      ? [...hub.peerStates]
          .filter(([id]) => id !== tabId)
          .map(([id, state]) => ({ state, tabId: id }))
      : [];
  const emitOther = (
    key: string | symbol,
    value: unknown,
    hub = MULTI_TAB_HUBS.get(channelName),
    prune = false
  ) => {
    const set = hub?.subs.get(key);
    if (!set) return;
    for (const entry of [...set]) {
      if (entry[0] === tabId) continue;
      try {
        entry[1](value);
      } catch (error) {
        if (prune) set.delete(entry);
        else throw error;
      }
    }
    if (!set.size) hub?.subs.delete(key);
  };
  const emitPeers = (hub: MultiTabHub) =>
    emitOther(PEER_CH, snapshotPeers(hub), hub, true);
  const addSub = (key: string | symbol, fn?: (value: unknown) => void) => {
    if (!fn) return () => undefined;
    const hub = getHub();
    const set = getOrInit(hub.subs, key, () => new Set());
    const entry = [tabId, fn] as const;
    set.add(entry);
    const unsub = () => {
      unsubs.delete(unsub);
      set.delete(entry);
      if (!set.size) hub.subs.delete(key);
      cleanup(hub);
    };
    unsubs.add(unsub);
    return unsub;
  };

  return {
    broadcast: (envelope) => emitOther(ENVELOPE_CH, envelope),
    close: () => {
      for (const unsub of [...unsubs]) unsub();
      const hub = MULTI_TAB_HUBS.get(channelName);
      if (!hub) return;
      if (hub.peerStates.delete(tabId)) emitPeers(hub);
      cleanup(hub);
    },
    peers: () => snapshotPeers(),
    publish: (topic, payload) => emitOther(topic, { payload }),
    setPeerState: (state) => {
      const hub = getHub();
      if (state == null) hub.peerStates.delete(tabId);
      else hub.peerStates.set(tabId, state);
      emitPeers(hub);
      cleanup(hub);
    },
    subscribe: (
      a: string | ((envelope: WireEnvelopeV4) => void),
      b?: (message: { readonly payload: unknown }) => void
    ) =>
      addSub(
        isFunction(a) ? ENVELOPE_CH : a,
        (isFunction(a) ? a : b) as ((v: unknown) => void) | undefined
      ),
    subscribePeers: (listener) =>
      addSub(PEER_CH, listener as (v: unknown) => void),
    tabId,
  };
}

/** Minimal WebSocket client interface accepted by `webSocketTransport`. */
export interface WebSocketLike {
  addEventListener: (
    type: 'close' | 'error' | 'message' | 'open',
    listener: (event: unknown) => void
  ) => void;
  close: (code?: number, reason?: string) => void;
  readonly readyState: number;
  removeEventListener?: (
    type: 'close' | 'error' | 'message' | 'open',
    listener: (event: unknown) => void
  ) => void;
  send: (data: string) => void;
}

/** Constructor signature for creating `WebSocketLike` client connections. */
export type WebSocketConstructorLike = new (
  url: string,
  protocols?: string | string[]
) => WebSocketLike;

/** Configuration options for creating a reconnecting WebSocket sync transport. */
export interface WebSocketTransportOptions {
  readonly getToken?: () => Promise<SyncTokenResult | string> | string;
  readonly maxReconnectDelayMs?: number;
  readonly protocols?: string | readonly string[];
  readonly reconnectDelayMs?: number;
  readonly token?:
    | string
    | (() => Promise<SyncTokenResult | string> | SyncTokenResult | string);
  readonly url: string;
  readonly WebSocket?: WebSocketConstructorLike;
}

/** Checks whether an actor ID matches any entry or prefix in a delegated-actor list. */
export function matchesDelegatedActorList(
  list: readonly unknown[] | undefined,
  actorId: string,
  minPrefixLen = 1
): boolean {
  if (!Array.isArray(list) || !actorId) return false;
  return list.some((entry) => {
    if (isString(entry)) return entry === actorId;
    if (!isObj(entry)) return false;
    if (entry.actor === actorId || entry.actorId === actorId) return true;
    const { prefix } = entry;
    return (
      isString(prefix) &&
      prefix.length >= minPrefixLen &&
      actorId.length > prefix.length &&
      actorId.startsWith(prefix)
    );
  });
}

interface QueuedFrame {
  readonly env: WireEnvelopeV4;
  readonly reject: (error: Error) => void;
  readonly resolve: (value: unknown) => void;
}

/** Creates a reconnecting WebSocket sync transport with presence and token support. */
export function webSocketTransport(
  options: WebSocketTransportOptions
): SyncTransport & {
  readonly close: () => void;
  readonly onEvent: (listener: (event: SyncRoomEvent) => void) => () => void;
  readonly onPresence: (listener: (frame: unknown) => void) => () => void;
  readonly sendPresence: (frame: Readonly<Record<string, unknown>>) => void;
  readonly subscribeStatus: (listener: () => void) => () => void;
  readonly url: string;
} {
  let status: SyncStatus = Object.freeze({
    connection: 'offline',
    stalled: false,
    unsent: 0,
    version: null,
  });
  const listeners = new Set<(env: WireEnvelopeV4) => void>();
  const eventListeners = new Set<(event: SyncRoomEvent) => void>();
  const presenceListeners = new Set<(frame: unknown) => void>();
  const snapshotListeners = new Set<
    (snap: { readonly revision: number; readonly value: DocumentValue }) => void
  >();
  const statusListeners = new Set<() => void>();
  const queue: QueuedFrame[] = [];
  const pendingReceipts = new Map<number, QueuedFrame>();
  const pendingAckQueue: QueuedFrame[] = [];
  const cryptoObj = globalThis.crypto;
  let seqOffset =
    (((cryptoObj?.getRandomValues
      ? cryptoObj.getRandomValues(new Uint32Array(1))[0]
      : Math.floor(Math.random() * 8_000_000)) %
      8_000_000) +
      1) *
    1_000_000;
  const pendingWireBindingsByKey = new Map<string, SyncPendingWireBinding>();
  const wireSeqByLocalKey = new Map<string, number>();
  const localEnvByWireKey = new Map<string, readonly [string, number]>();
  const timers: Array<ReturnType<typeof setTimeout> | undefined> = [];
  let socket: WebSocketLike | null = null;
  let detachSocketListeners: (() => void) | null = null;
  let manualClose = false;
  let reconnectAttempt = 0;
  let connectGeneration = 0;
  let tokenInFlight = false;
  let lastProactiveRefreshAt = 0;
  let authRetryPending = false;
  let rejectedAuthToken: string | undefined;
  let phase = PHASE_INIT;
  let lastKnownRevision: number | null = null;
  let activeToken: string | undefined;
  let activeExpiresAt: number | undefined;
  let welcomeActor: string | undefined;
  let welcomeDelegatedActors: readonly unknown[] | undefined;
  let welcomeProjectionToken: string | undefined;
  let pendingPresence: Readonly<Record<string, unknown>> | null = null;

  const tokenGetter =
    options.getToken ?? (isFunction(options.token) ? options.token : undefined);
  const baseDelay = Math.max(50, options.reconnectDelayMs ?? 500);
  const maxDelay = Math.max(baseDelay, options.maxReconnectDelayMs ?? 15_000);

  const setStatus = (next?: Partial<SyncStatus>) => {
    status = Object.freeze({ ...status, ...next, unsent: queue.length });
    emitSet(statusListeners);
  };
  const setConn = (
    connection: SyncConnectionState,
    stalled = false,
    stoppedReason?: SyncStoppedReason
  ) => setStatus({ connection, stalled, stoppedReason });
  const clearTimer = (slot?: 0 | 1) => {
    for (const idx of slot === undefined ? ([0, 1] as const) : [slot]) {
      clearTimeout(timers[idx]);
      timers[idx] = undefined;
    }
  };
  const setTimer = (slot: 0 | 1, ms: number, fn: () => void) => {
    clearTimer(slot);
    timers[slot] = setTimeout(() => {
      timers[slot] = undefined;
      fn();
    }, ms);
  };
  const failConn = (
    connection: SyncConnectionState,
    reason: SyncStoppedReason,
    message: string,
    stalled = false
  ) => {
    for (const item of queue.splice(0)) item.reject(new Error(message));
    setConn(connection, stalled, reason);
  };
  const setManualOffline = () =>
    failConn('offline', 'manual', 'WebSocket transport disconnected');
  const resetAuth = () => {
    authRetryPending = false;
    rejectedAuthToken = undefined;
  };
  const closeSocket = (
    target: WebSocketLike | null,
    reason?: string,
    settle = true
  ) => {
    if (socket === target) {
      socket = null;
      phase = PHASE_INIT;
      detachSocketListeners?.();
      detachSocketListeners = null;
    }
    if (reason) tryOr(() => target?.close(1000, reason));
    if (!settle) return;
    for (const entry of [
      ...pendingReceipts.values(),
      ...pendingAckQueue.splice(0),
    ]) {
      entry.resolve({
        accepted: false,
        reason: 'disconnected',
        retryable: true,
        revision: lastKnownRevision ?? 0,
        status: 'refused',
      });
    }
    pendingReceipts.clear();
  };
  const resetRun = (clearAll = true) => {
    connectGeneration += 1;
    tokenInFlight = false;
    clearTimer(clearAll ? undefined : TIMER_REFRESH);
  };
  const stopTransport = (
    reason: SyncStoppedReason,
    message: string,
    stalled = false
  ) => {
    resetRun();
    resetAuth();
    failConn('stopped', reason, message, stalled);
  };

  const activeWs = () =>
    socket && socket.readyState === 1 && phase === PHASE_READY ? socket : null;
  const advanceRev = (rev: number | null, force = false): boolean => {
    if (
      rev === null ||
      (!force && lastKnownRevision !== null && rev <= lastKnownRevision)
    ) {
      return false;
    }
    lastKnownRevision = rev;
    return true;
  };
  const syncRev = (rev: number | null, allowPull = true) => {
    if (
      allowPull &&
      rev !== null &&
      lastKnownRevision !== null &&
      rev > lastKnownRevision + 1
    ) {
      const ws = activeWs();
      if (ws) {
        tryOr(() => sendJson(ws, { since: lastKnownRevision, type: 'pull' }));
      }
      return;
    }
    if (advanceRev(rev)) setStatus({ version: lastKnownRevision });
  };
  const resolveWireActor = (actorId: string) =>
    welcomeActor &&
    !matchesDelegatedActorList(welcomeDelegatedActors, actorId, 2) &&
    welcomeActor !== actorId
      ? welcomeActor
      : actorId;
  const bindWire = (
    wireActor: string,
    wireSeq: number,
    actorId: string,
    clientSeq: number
  ) => localEnvByWireKey.set(wireKey(wireActor, wireSeq), [actorId, clientSeq]);

  const emitEnvelope = (rawEnv: WireEnvelopeV4) => {
    const mapped = localEnvByWireKey.get(
      wireKey(rawEnv.actorId, rawEnv.clientSeq)
    );
    const env = mapped
      ? { ...rawEnv, actorId: mapped[0], clientSeq: mapped[1] }
      : rawEnv;
    if (isNumber(env.revision)) syncRev(env.revision);
    emitSet(listeners, env);
  };
  const emitIfEnvelope = (raw: unknown) => {
    const candidate = isWireEnvelopeCandidate(raw)
      ? raw
      : isObj(raw) && isWireEnvelopeCandidate(raw.envelope)
        ? raw.envelope
        : null;
    if (candidate) emitEnvelope(candidate);
  };
  const sendPresenceOnSocket = (
    ws: WebSocketLike,
    frame: Readonly<Record<string, unknown>>
  ) =>
    tryOr(() =>
      sendJson(
        ws,
        {
          ...frame,
          ...(welcomeActor && { actor: welcomeActor }),
          ...(status.peer && { peer: status.peer }),
        },
        'p:'
      )
    );

  const sendEnvelopeOnSocket = (ws: WebSocketLike, item: QueuedFrame) => {
    const { env } = item;
    const wireSeq = getOrInit(
      wireSeqByLocalKey,
      wireKey(env.actorId, env.clientSeq),
      () => seqOffset + env.clientSeq
    );
    const wireActor = resolveWireActor(env.actorId);
    bindWire(wireActor, wireSeq, env.actorId, env.clientSeq);
    const isEncrypted =
      'ciphertext' in env || env.encryptedPayload !== undefined;
    try {
      if (isEncrypted) pendingAckQueue.push(item);
      else pendingReceipts.set(wireSeq, item);
      sendJson(
        ws,
        isEncrypted
          ? { ...env, actorId: wireActor, clientSeq: wireSeq }
          : {
              actor: wireActor,
              base: env.baseRevision,
              change: { steps: env.steps, version: 4 },
              ...(welcomeProjectionToken !== undefined && {
                projectionToken: welcomeProjectionToken,
              }),
              seq: wireSeq,
              txId: wireKey(wireActor, wireSeq),
              type: 'submit',
              writer: wireActor,
            }
      );
    } catch (error) {
      pendingReceipts.delete(wireSeq);
      const ackIdx = pendingAckQueue.indexOf(item);
      if (ackIdx !== -1) pendingAckQueue.splice(ackIdx, 1);
      item.reject(error instanceof Error ? error : new Error(String(error)));
    }
  };

  const scheduleReconnect = (
    delay?: number,
    authRecovery = authRetryPending
  ) => {
    if (manualClose || timers[TIMER_RECONNECT]) return;
    const ms =
      delay ??
      Math.min(maxDelay, baseDelay * 2 ** Math.min(reconnectAttempt, 10));
    if (delay === undefined) reconnectAttempt += 1;
    setTimer(TIMER_RECONNECT, ms, () => {
      if (!manualClose) startConnect(authRecovery);
    });
  };

  const scheduleProactiveRefresh = (expiresAt: number | undefined) => {
    clearTimer(TIMER_REFRESH);
    if (!tokenGetter || manualClose || phase !== PHASE_READY || !expiresAt) {
      return;
    }
    const now = Date.now();
    const remaining = expiresAt - now;
    if (
      remaining <= 0 ||
      (lastProactiveRefreshAt > 0 &&
        now - lastProactiveRefreshAt < PROACTIVE_REFRESH_LEAD_MS &&
        remaining <= PROACTIVE_REFRESH_LEAD_MS)
    ) {
      return;
    }
    const delay = Math.max(
      1,
      remaining - Math.min(PROACTIVE_REFRESH_LEAD_MS, Math.floor(remaining / 4))
    );
    setTimer(TIMER_REFRESH, Math.min(delay, MAX_TIMEOUT_MS), () => {
      if (manualClose || !activeWs()) return;
      if (delay <= MAX_TIMEOUT_MS) runProactiveRefresh();
      else scheduleProactiveRefresh(activeExpiresAt);
    });
  };

  const tryAuthRecovery = (): boolean => {
    if (!tokenGetter || authRetryPending) return false;
    authRetryPending = true;
    rejectedAuthToken = activeToken;
    startConnect(true);
    return true;
  };

  const resolveToken = (authRecovery = false, targetSocket?: WebSocketLike) => {
    if (!tokenGetter) return;
    const generation = connectGeneration;
    Promise.resolve()
      .then(() => tokenGetter())
      .then((raw) => {
        if (
          generation !== connectGeneration ||
          manualClose ||
          (targetSocket &&
            (activeWs() !== targetSocket || status.connection === 'stopped'))
        ) {
          return;
        }
        tokenInFlight = false;
        const isStr = isString(raw);
        if (!isStr) {
          if ('stop' in raw) {
            if (targetSocket) closeSocket(socket, 'auth-stopped');
            stopTransport(raw.stop, `Sync stopped (${raw.stop})`);
            return;
          }
          if ('retryAfterMs' in raw) {
            const delay = Math.max(50, raw.retryAfterMs);
            if (targetSocket) {
              if (!activeExpiresAt || Date.now() + delay < activeExpiresAt) {
                setTimer(
                  TIMER_REFRESH,
                  Math.min(delay, MAX_TIMEOUT_MS),
                  runProactiveRefresh
                );
              }
            } else {
              scheduleReconnect(delay, authRecovery);
              setConn('offline', true);
            }
            return;
          }
        }
        const token = isStr ? raw : raw.token;
        const expiresAt = isStr
          ? undefined
          : resolveValidExpiresAt(raw.expiresAt);
        if (targetSocket) {
          if (
            token === activeToken &&
            (!expiresAt ||
              (activeExpiresAt !== undefined && expiresAt <= activeExpiresAt))
          ) {
            return;
          }
          lastProactiveRefreshAt = Date.now();
          connectGeneration += 1;
          closeSocket(socket, 'token-refresh');
          setConn('connecting');
        } else if (
          authRetryPending &&
          rejectedAuthToken !== undefined &&
          token === rejectedAuthToken
        ) {
          stopTransport('auth', 'Sync stopped (auth)');
          return;
        }
        openSocket(token, expiresAt);
      })
      .catch((error: unknown) => {
        if (generation !== connectGeneration || manualClose) return;
        if (targetSocket) {
          if (socket === targetSocket) tokenInFlight = false;
        } else {
          stopTransport(
            'auth',
            errMsg(error, 'Failed to resolve sync token'),
            true
          );
        }
      });
  };

  const runProactiveRefresh = () => {
    const ws = activeWs();
    if (
      tokenGetter &&
      !manualClose &&
      !tokenInFlight &&
      ws &&
      status.connection !== 'stopped'
    ) {
      tokenInFlight = true;
      resolveToken(false, ws);
    }
  };

  const completeWelcome = (ws: WebSocketLike) => {
    if (socket !== ws || manualClose) return;
    phase = PHASE_READY;
    resetAuth();
    setStatus({
      connection: 'connected',
      stalled: false,
      stoppedReason: undefined,
      ...(lastKnownRevision !== null && { version: lastKnownRevision }),
    });
    scheduleProactiveRefresh(activeExpiresAt);
    if (pendingPresence) {
      const nextPresence = pendingPresence;
      pendingPresence = null;
      sendPresenceOnSocket(ws, nextPresence);
    }
    while (queue.length > 0 && activeWs() === ws) {
      const next = queue.shift();
      if (next) sendEnvelopeOnSocket(ws, next);
    }
    setStatus();
  };

  const applyWelcomeOrGrant = (
    ws: WebSocketLike,
    msg: Record<string, unknown>
  ) => {
    const isWelcome = msg.type === 'welcome';
    const grant = isObj(msg.grant) ? msg.grant : null;
    const grantExp = resolveValidExpiresAt(grant?.expiresAt);
    if (grantExp !== undefined) {
      activeExpiresAt =
        isWelcome && activeExpiresAt !== undefined
          ? Math.min(activeExpiresAt, grantExp)
          : grantExp;
      if (!isWelcome && phase === PHASE_READY) {
        scheduleProactiveRefresh(activeExpiresAt);
      }
    }
    const projToken = isString(msg.projectionToken)
      ? msg.projectionToken
      : undefined;
    if (isWelcome || projToken !== undefined) {
      welcomeProjectionToken = projToken;
    }
    if (!isWelcome && !grant) return;
    const pick = <T>(k: string, ok: (v: unknown) => v is T) =>
      isWelcome && ok(msg[k])
        ? msg[k]
        : grant && ok(grant[k])
          ? grant[k]
          : undefined;
    const actor =
      nonEmptyString(grant?.actor) ??
      (isWelcome ? nonEmptyString(msg.actor) : undefined);
    const delegatedActors = Array.isArray(grant?.delegatedActors)
      ? (grant.delegatedActors as readonly unknown[])
      : undefined;
    if (isWelcome || actor !== undefined) welcomeActor = actor;
    welcomeDelegatedActors = delegatedActors;
    const access = pick(
      'access',
      (v): v is SyncAccess => isString(v) && VALID_ACCESS.has(v)
    );
    const decide = pick('decide', (v): v is boolean => typeof v === 'boolean');
    const statusActor = isWelcome
      ? actor
      : isString(grant?.actor)
        ? grant.actor
        : undefined;
    const patch: Record<string, unknown> = {
      ...(access !== undefined && { access }),
      ...(statusActor !== undefined && { actor: statusActor }),
      ...(decide !== undefined && { decide }),
      ...((!isWelcome || delegatedActors !== undefined) && { delegatedActors }),
    };
    if (!isWelcome) {
      setStatus(patch);
      return;
    }
    const peer = nonEmptyString(msg.peer);
    if (peer) patch.peer = peer;
    for (const b of pendingWireBindingsByKey.values()) {
      bindWire(
        resolveWireActor(b.actorId),
        b.wireClientSeq,
        b.actorId,
        b.clientSeq
      );
    }
    const nextPhase =
      msg.hasCatchup === true
        ? PHASE_CATCHUP
        : msg.hasSnapshot === true
          ? PHASE_SNAPSHOT
          : PHASE_READY;
    if (nextPhase === PHASE_READY) advanceRev(parseRev(msg));
    if (lastKnownRevision !== null) patch.version = lastKnownRevision;
    setStatus(patch);
    if (nextPhase === PHASE_READY) completeWelcome(ws);
    else phase = nextPhase;
  };

  const handleOpen = (ws: WebSocketLike) => {
    if (socket !== ws || manualClose) return;
    reconnectAttempt = 0;
    tryOr(() =>
      sendJson(ws, {
        epoch: null,
        protocol: 5,
        schema: null,
        ...(activeToken !== undefined && { token: activeToken }),
        type: 'hello',
        version: lastKnownRevision,
      })
    );
  };

  const handleMessage = (ws: WebSocketLike, event: unknown) => {
    if (socket !== ws) return;
    const rawData = isObj(event) && 'data' in event ? event.data : event;
    const text = isString(rawData)
      ? rawData
      : rawData instanceof Uint8Array || rawData instanceof ArrayBuffer
        ? UTF8_DECODER.decode(rawData)
        : null;
    if (text === null) {
      emitIfEnvelope(rawData);
      return;
    }
    if (text === 'pong') return;
    if (text.startsWith('p:')) {
      const p = parseJson(text.slice(2));
      if (isPlainObj(p)) tryOr(() => emitSet(presenceListeners, p));
      return;
    }
    const msg = parseJson(text);
    if (!isObj(msg)) return;

    const { type } = msg;
    if (type === 'error') {
      resetRun(false);
      const isUnauth = msg.reason === 'unauthorized';
      closeSocket(
        ws,
        isUnauth && tokenGetter && !authRetryPending
          ? 'auth-refresh'
          : 'server-error'
      );
      if (!isUnauth || !tryAuthRecovery()) {
        stopTransport(
          isUnauth ? 'auth' : 'error',
          isString(msg.message) ? msg.message : 'Sync server error'
        );
      }
      return;
    }

    if (type === 'welcome' || type === 'grant') {
      applyWelcomeOrGrant(ws, msg);
      return;
    }

    if (type === 'batch' || type === 'snapshot') {
      const isBatch = type === 'batch';
      if (!isBatch && phase === PHASE_CATCHUP) return;
      const rev = parseRev(msg);
      if (isBatch && Array.isArray(msg.envelopes)) {
        for (const item of msg.envelopes) {
          if (isWireEnvelopeCandidate(item)) emitEnvelope(item);
        }
      } else if (
        !isBatch &&
        isPlainObj(msg.document) &&
        Array.isArray(msg.document.children)
      ) {
        emitSet(snapshotListeners, {
          revision: rev ?? 0,
          value: msg.document as unknown as DocumentValue,
        });
      }
      const changed = advanceRev(rev, !isBatch && phase === PHASE_SNAPSHOT);
      if (phase !== PHASE_READY) completeWelcome(ws);
      else if (lastKnownRevision !== null && (isBatch || changed)) {
        setStatus({ version: lastKnownRevision });
      }
      return;
    }

    const isReceipt = type === 'receipt';
    const seq = isReceipt && isNumber(msg.seq) ? msg.seq : null;
    if (seq !== null || type === 'ack') {
      const pending =
        seq !== null ? pendingReceipts.get(seq) : pendingAckQueue.shift();
      if (!pending) return;
      if (seq !== null) pendingReceipts.delete(seq);
      const rawResult = isObj(msg.result)
        ? msg.result
        : isReceipt
          ? null
          : { accepted: true };
      const accepted = rawResult
        ? rawResult.accepted === true
        : msg.ok === true || msg.status === 'accepted';
      const rev = isNumber(rawResult?.revision)
        ? rawResult.revision
        : isReceipt && isNumber(msg.version)
          ? msg.version
          : null;
      if (accepted && (!isReceipt || (rev !== null && rev > 0))) {
        syncRev(rev, isReceipt);
      }
      pending.resolve(
        accepted && rawResult && isWireEnvelopeCandidate(rawResult.committed)
          ? {
              ...rawResult,
              committed: {
                ...rawResult.committed,
                actorId: pending.env.actorId,
                clientSeq: pending.env.clientSeq,
              },
            }
          : (rawResult ?? {
              accepted,
              ...(isString(msg.code) && { code: msg.code }),
              ...(isString(msg.reason) && { reason: msg.reason }),
              revision: rev ?? 0,
              status: accepted ? 'accepted' : 'refused',
            })
      );
      return;
    }

    if (type === 'event' && isObj(msg.event)) {
      emitSet(eventListeners, msg.event as unknown as SyncRoomEvent);
      return;
    }

    emitIfEnvelope(msg);
  };

  const handleClose = (ws: WebSocketLike, event: unknown) => {
    if (socket !== ws) return;
    resetRun(false);
    closeSocket(ws);
    if (manualClose) {
      setManualOffline();
      return;
    }
    const closeCode =
      isObj(event) && isNumber(event.code) ? event.code : undefined;
    if (closeCode !== undefined && AUTH_STOP_CLOSE_CODES.has(closeCode)) {
      if (!tryAuthRecovery()) {
        stopTransport('auth', `Sync stopped (auth: ${closeCode})`);
      }
      return;
    }
    failConn(
      'offline',
      'closed',
      'WebSocket connection closed before frame could be delivered',
      true
    );
    scheduleReconnect();
  };

  const openSocket = (token?: string, expiresAt?: number) => {
    if (manualClose) return;
    tokenInFlight = false;
    activeToken = token;
    activeExpiresAt = expiresAt;
    clearTimer(TIMER_REFRESH);
    const WsCtor =
      options.WebSocket ?? (typeof WebSocket === 'function' ? WebSocket : null);
    let ws: WebSocketLike;
    try {
      if (!WsCtor) {
        throw new Error('WebSocket is not available in this runtime');
      }
      const protocols = isString(options.protocols)
        ? [options.protocols]
        : [...(options.protocols ?? ['editor-sync.v4'])];
      const bearer = nonEmptyString(token) ? `bearer.${token}` : '';
      if (
        bearer &&
        VALID_WS_PROTOCOL_TOKEN_RE.test(bearer) &&
        !protocols.includes(bearer)
      ) {
        protocols.push(bearer);
      }
      ws = protocols.length
        ? new WsCtor(options.url, protocols)
        : new WsCtor(options.url);
    } catch (error) {
      stopTransport(
        'open-failed',
        errMsg(error, 'Failed to open WebSocket'),
        true
      );
      return;
    }

    socket = ws;
    phase = PHASE_INIT;
    const handlers = [
      ['open', () => handleOpen(ws)],
      ['message', (e: unknown) => handleMessage(ws, e)],
      [
        'error',
        () => {
          if (socket === ws && !manualClose) setStatus({ stalled: true });
        },
      ],
      ['close', (e: unknown) => handleClose(ws, e)],
    ] as const;
    for (const [type, fn] of handlers) ws.addEventListener(type, fn);
    detachSocketListeners = () => {
      for (const [type, fn] of handlers) ws.removeEventListener?.(type, fn);
    };
    if (ws.readyState === 1) handleOpen(ws);
  };

  const startConnect = (authRecovery = false) => {
    manualClose = false;
    if (
      tokenInFlight ||
      (socket && (socket.readyState === 0 || socket.readyState === 1))
    ) {
      return;
    }
    if (socket) closeSocket(socket, 'reconnect', false);
    resetRun();
    if (!authRecovery) {
      resetAuth();
      lastProactiveRefreshAt = 0;
    }
    tokenInFlight = true;
    setConn('connecting');
    if (tokenGetter) {
      resolveToken(authRecovery);
    } else {
      openSocket(isString(options.token) ? options.token : undefined);
    }
  };

  const connect = (connectOpts?: SyncTransportConnectOptions) => {
    const {
      pendingWireBindings,
      seqOffset: nextSeqOffset,
      version: nextVersion,
    } = connectOpts ?? {};
    if (posSafeInt(nextSeqOffset)) seqOffset = nextSeqOffset;
    for (const b of Array.isArray(pendingWireBindings)
      ? pendingWireBindings
      : []) {
      if (
        nonEmptyString(b.actorId) &&
        isNumber(b.clientSeq) &&
        posSafeInt(b.wireClientSeq)
      ) {
        const localKey = wireKey(b.actorId, b.clientSeq);
        pendingWireBindingsByKey.set(localKey, b);
        wireSeqByLocalKey.set(localKey, b.wireClientSeq);
        bindWire(b.actorId, b.wireClientSeq, b.actorId, b.clientSeq);
      }
    }
    if (lastKnownRevision === null && posSafeInt(nextVersion)) {
      lastKnownRevision = nextVersion;
    }
    startConnect();
  };

  const disconnect = () => {
    manualClose = true;
    lastProactiveRefreshAt = 0;
    activeExpiresAt = undefined;
    resetAuth();
    resetRun();
    closeSocket(socket, 'disconnect');
    setManualOffline();
  };

  return {
    close: disconnect,
    connect,
    disconnect,
    getStatus: () => status,
    onEnvelope: makeSub(listeners),
    onEvent: makeSub(eventListeners),
    onPresence: makeSub(presenceListeners),
    onSnapshot: makeSub(snapshotListeners),
    send: (env: WireEnvelopeV4) =>
      manualClose || status.connection === 'stopped'
        ? Promise.reject(
            new Error(
              `WebSocket transport cannot send while ${status.connection}`
            )
          )
        : new Promise((resolve, reject) => {
            const item: QueuedFrame = { env, reject, resolve };
            const ws = activeWs();
            if (ws) sendEnvelopeOnSocket(ws, item);
            else {
              queue.push(item);
              setStatus();
              if (status.connection === 'offline' && !timers[TIMER_RECONNECT]) {
                startConnect();
              }
            }
          }),
    sendPresence: (frame: Readonly<Record<string, unknown>>) => {
      if (manualClose || status.connection === 'stopped') return;
      const ws = activeWs();
      if (ws) sendPresenceOnSocket(ws, frame);
      else pendingPresence = frame;
    },
    subscribeStatus: makeSub(statusListeners),
    url: options.url,
  };
}
