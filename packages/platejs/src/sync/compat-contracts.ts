import type { DocumentValue, Range, SchemaIdentity } from '../core';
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

const SYNC_STOPPED_REASONS = new Set<string>([
  'access-revoked',
  'ahead',
  'auth',
  'closed',
  'epoch',
  'error',
  'invalid',
  'manual',
  'open-failed',
  'protocol',
  'protocol-mismatch',
  'room',
  'room-deleted',
  'size',
  'unservable',
]);

/** Type guard checking whether a value is a structured `SyncRefusal`. */
export function isSyncRefusal(value: unknown): value is SyncRefusal {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as { reason?: unknown; stoppedReason?: unknown };
  if (
    candidate.reason === 'sync-opening' ||
    candidate.reason === 'sync-read-only' ||
    candidate.reason === 'sync-decide-denied'
  ) {
    return true;
  }
  return (
    candidate.reason === 'sync-stopped' &&
    typeof candidate.stoppedReason === 'string' &&
    SYNC_STOPPED_REASONS.has(candidate.stoppedReason)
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
  readonly envelopeListeners: Set<(envelope: WireEnvelopeV4) => void>;
  readonly peerListeners: Set<
    (peers: ReadonlyArray<{ state: unknown; tabId: string }>) => void
  >;
  readonly peerStates: Map<string, unknown>;
  readonly topicListeners: Map<
    string,
    Set<
      (message: { readonly payload: unknown; readonly tabId: string }) => void
    >
  >;
}

const MULTI_TAB_HUBS = new Map<string, MultiTabHub>();
let nextMultiTabId = 0;

function getOrCreateMultiTabHub(channelName: string): MultiTabHub {
  let hub = MULTI_TAB_HUBS.get(channelName);
  if (!hub) {
    hub = {
      envelopeListeners: new Set(),
      peerListeners: new Set(),
      peerStates: new Map(),
      topicListeners: new Map(),
    };
    MULTI_TAB_HUBS.set(channelName, hub);
  }
  return hub;
}

function cleanupMultiTabHub(channelName: string, hub: MultiTabHub): void {
  if (
    hub.envelopeListeners.size === 0 &&
    hub.peerListeners.size === 0 &&
    hub.peerStates.size === 0 &&
    hub.topicListeners.size === 0
  ) {
    MULTI_TAB_HUBS.delete(channelName);
  }
}

/** Creates an in-process multi-tab coordinator bound to a named channel scope. */
export function createMultiTabCoordinator(
  channelOrOptions: string | Readonly<{ scope: string; [key: string]: unknown }>
): MultiTabCoordinator {
  const channelName =
    typeof channelOrOptions === 'string'
      ? channelOrOptions
      : channelOrOptions.scope;
  nextMultiTabId += 1;
  const tabId = `tab-${nextMultiTabId}`;
  const ownEnvelopes = new Set<(envelope: WireEnvelopeV4) => void>();
  const ownTopicListeners = new Map<
    string,
    Set<
      (message: { readonly payload: unknown; readonly tabId: string }) => void
    >
  >();
  const ownPeerListeners = new Set<
    (peers: ReadonlyArray<{ state: unknown; tabId: string }>) => void
  >();

  const snapshotPeers = (
    hub: MultiTabHub
  ): ReadonlyArray<{ state: unknown; tabId: string }> => {
    const out: Array<{ state: unknown; tabId: string }> = [];
    for (const [id, state] of hub.peerStates) {
      if (id !== tabId) out.push({ state, tabId: id });
    }
    return out;
  };

  const notifyPeers = (hub: MultiTabHub) => {
    const snapshot = snapshotPeers(hub);
    for (const listener of [...hub.peerListeners]) {
      if (!ownPeerListeners.has(listener)) {
        try {
          listener(snapshot);
        } catch {
          hub.peerListeners.delete(listener);
        }
      }
    }
  };

  getOrCreateMultiTabHub(channelName);

  const subscribe = ((
    topicOrListener: string | ((envelope: WireEnvelopeV4) => void),
    maybeListener?: (message: { readonly payload: unknown }) => void
  ): (() => void) => {
    const hub = getOrCreateMultiTabHub(channelName);
    if (typeof topicOrListener === 'function') {
      hub.envelopeListeners.add(topicOrListener);
      ownEnvelopes.add(topicOrListener);
      return () => {
        hub.envelopeListeners.delete(topicOrListener);
        ownEnvelopes.delete(topicOrListener);
        cleanupMultiTabHub(channelName, hub);
      };
    }
    const topic = topicOrListener;
    if (!maybeListener) return () => {};
    const wrapped = (msg: {
      readonly payload: unknown;
      readonly tabId: string;
    }) => {
      if (msg.tabId !== tabId) maybeListener({ payload: msg.payload });
    };
    let set = hub.topicListeners.get(topic);
    if (!set) {
      set = new Set();
      hub.topicListeners.set(topic, set);
    }
    set.add(wrapped);
    let ownSet = ownTopicListeners.get(topic);
    if (!ownSet) {
      ownSet = new Set();
      ownTopicListeners.set(topic, ownSet);
    }
    ownSet.add(wrapped);
    return () => {
      set?.delete(wrapped);
      if (set && set.size === 0) hub.topicListeners.delete(topic);
      ownSet?.delete(wrapped);
      if (ownSet && ownSet.size === 0) ownTopicListeners.delete(topic);
      cleanupMultiTabHub(channelName, hub);
    };
  }) as MultiTabCoordinator['subscribe'];

  return {
    broadcast: (envelope) => {
      const hub = MULTI_TAB_HUBS.get(channelName);
      if (!hub) return;
      for (const listener of [...hub.envelopeListeners]) {
        if (!ownEnvelopes.has(listener)) listener(envelope);
      }
    },
    close: () => {
      const hub = MULTI_TAB_HUBS.get(channelName);
      if (hub) {
        for (const l of ownEnvelopes) hub.envelopeListeners.delete(l);
        for (const [topic, listeners] of ownTopicListeners) {
          const set = hub.topicListeners.get(topic);
          if (set) {
            for (const l of listeners) set.delete(l);
            if (set.size === 0) hub.topicListeners.delete(topic);
          }
        }
        for (const l of ownPeerListeners) hub.peerListeners.delete(l);
        const hadState = hub.peerStates.delete(tabId);
        if (hadState) notifyPeers(hub);
        cleanupMultiTabHub(channelName, hub);
      }
      ownEnvelopes.clear();
      ownTopicListeners.clear();
      ownPeerListeners.clear();
    },
    peers: () => {
      const hub = MULTI_TAB_HUBS.get(channelName);
      return hub ? snapshotPeers(hub) : [];
    },
    publish: (topic, payload) => {
      const hub = MULTI_TAB_HUBS.get(channelName);
      const set = hub?.topicListeners.get(topic);
      if (!set) return;
      for (const listener of [...set]) {
        listener({ payload, tabId });
      }
    },
    setPeerState: (state) => {
      const hub = getOrCreateMultiTabHub(channelName);
      if (state === null || state === undefined) {
        hub.peerStates.delete(tabId);
      } else {
        hub.peerStates.set(tabId, state);
      }
      notifyPeers(hub);
    },
    subscribe,
    subscribePeers: (listener) => {
      const hub = getOrCreateMultiTabHub(channelName);
      hub.peerListeners.add(listener);
      ownPeerListeners.add(listener);
      return () => {
        hub.peerListeners.delete(listener);
        ownPeerListeners.delete(listener);
        cleanupMultiTabHub(channelName, hub);
      };
    },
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

const WS_CONNECTING = 0;
const WS_OPEN = 1;
const DEFAULT_RECONNECT_DELAY_MS = 500;
const DEFAULT_MAX_RECONNECT_DELAY_MS = 15_000;
const PROACTIVE_REFRESH_LEAD_MS = 15_000;
const MAX_TIMEOUT_MS = 0x7f_ff_ff_ff;
const DEFAULT_SYNC_WEBSOCKET_PROTOCOL = 'editor-sync.v4';
const VALID_WS_PROTOCOL_TOKEN_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const AUTH_STOP_CLOSE_CODES = new Set([4001, 4003, 4401, 4403]);

function resolveValidExpiresAt(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? value
    : undefined;
}

function pickEarlierExpiresAt(
  a: number | undefined,
  b: number | undefined
): number | undefined {
  if (a === undefined) return b;
  if (b === undefined) return a;
  return Math.min(a, b);
}

function createTransportSeqOffset(): number {
  const cryptoObj = globalThis.crypto as
    | { getRandomValues?: (arr: Uint32Array) => Uint32Array }
    | undefined;
  if (typeof cryptoObj?.getRandomValues === 'function') {
    const buf = new Uint32Array(1);
    cryptoObj.getRandomValues(buf);
    return ((buf[0] % 8_000_000) + 1) * 1_000_000;
  }
  return (Math.floor(Math.random() * 8_000_000) + 1) * 1_000_000;
}

function isWireEnvelopeCandidate(value: unknown): value is WireEnvelopeV4 {
  if (typeof value !== 'object' || value === null) return false;
  const rec = value as Record<string, unknown>;
  return (
    rec.version === 4 &&
    typeof rec.actorId === 'string' &&
    typeof rec.clientSeq === 'number'
  );
}

function readFrameText(raw: unknown): string | null {
  if (typeof raw === 'string') return raw;
  if (raw instanceof Uint8Array) {
    return new TextDecoder().decode(raw);
  }
  if (raw instanceof ArrayBuffer) {
    return new TextDecoder().decode(new Uint8Array(raw));
  }
  return null;
}

function resolveSocketProtocols(
  configured: WebSocketTransportOptions['protocols'],
  token?: string
): string[] {
  const base =
    configured === undefined
      ? [DEFAULT_SYNC_WEBSOCKET_PROTOCOL]
      : typeof configured === 'string'
        ? [configured]
        : [...configured];
  if (typeof token === 'string' && token.length > 0) {
    const bearerProto = `bearer.${token}`;
    if (
      VALID_WS_PROTOCOL_TOKEN_RE.test(bearerProto) &&
      !base.includes(bearerProto)
    ) {
      base.push(bearerProto);
    }
  }
  return base;
}

function isValidAccess(value: unknown): value is SyncAccess {
  return (
    value === 'edit' ||
    value === 'none' ||
    value === 'read' ||
    value === 'suggest' ||
    value === 'write'
  );
}

interface QueuedFrame {
  readonly env: WireEnvelopeV4;
  readonly reject: (error: Error) => void;
  readonly resolve: (value: unknown) => void;
}

interface PendingReceipt {
  readonly localEnv: WireEnvelopeV4;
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
  const pendingReceipts = new Map<number, PendingReceipt>();
  const pendingAckQueue: PendingReceipt[] = [];
  let seqOffset = createTransportSeqOffset();
  const pendingWireBindingsByKey = new Map<string, SyncPendingWireBinding>();
  const wireSeqByLocalKey = new Map<string, number>();
  const localEnvByWireKey = new Map<
    string,
    { readonly actorId: string; readonly clientSeq: number }
  >();
  let socket: WebSocketLike | null = null;
  let detachSocketListeners: (() => void) | null = null;
  let manualClose = false;
  let reconnectAttempt = 0;
  let reconnectTimer: ReturnType<typeof globalThis.setTimeout> | null = null;
  let refreshTimer: ReturnType<typeof globalThis.setTimeout> | null = null;
  let connectGeneration = 0;
  let connectingInFlight = false;
  let refreshInFlight = false;
  let lastProactiveRefreshAt = 0;
  let authRetryPending = false;
  let rejectedAuthToken: string | undefined;
  let welcomed = false;
  let awaitingCatchupBatch = false;
  let awaitingInitialSnapshot = false;
  let lastKnownRevision: number | null = null;
  let activeToken: string | undefined;
  let activeExpiresAt: number | undefined;
  let welcomeActor: string | undefined;
  let welcomeDelegatedActors: readonly unknown[] | undefined;
  let welcomeProjectionToken: string | undefined;
  let pendingPresence: Readonly<Record<string, unknown>> | null = null;

  const tokenGetter =
    options.getToken ??
    (typeof options.token === 'function' ? options.token : undefined);

  const baseDelay = Math.max(
    50,
    options.reconnectDelayMs ?? DEFAULT_RECONNECT_DELAY_MS
  );
  const maxDelay = Math.max(
    baseDelay,
    options.maxReconnectDelayMs ?? DEFAULT_MAX_RECONNECT_DELAY_MS
  );

  const setStatus = (next: Partial<SyncStatus>) => {
    status = Object.freeze({
      ...status,
      ...next,
      unsent: queue.length,
    });
    for (const listener of [...statusListeners]) {
      listener();
    }
  };

  const clearReconnectTimer = () => {
    if (reconnectTimer !== null) {
      globalThis.clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
  };

  const clearRefreshTimer = () => {
    if (refreshTimer !== null) {
      globalThis.clearTimeout(refreshTimer);
      refreshTimer = null;
    }
  };

  const rejectQueue = (reason: string) => {
    if (queue.length === 0) return;
    const pending = queue.splice(0);
    for (const item of pending) {
      item.reject(new Error(reason));
    }
  };

  const stopTransport = (
    reason: SyncStoppedReason,
    message: string,
    stalled = false
  ) => {
    connectGeneration += 1;
    clearReconnectTimer();
    clearRefreshTimer();
    connectingInFlight = false;
    refreshInFlight = false;
    authRetryPending = false;
    rejectedAuthToken = undefined;
    rejectQueue(message);
    setStatus({
      connection: 'stopped',
      stalled,
      stoppedReason: reason,
    });
  };

  const detachAndCloseSocket = (
    target: WebSocketLike | null,
    code: number,
    reason: string
  ) => {
    if (socket === target) {
      socket = null;
      welcomed = false;
      awaitingCatchupBatch = false;
      awaitingInitialSnapshot = false;
      detachSocketListeners?.();
      detachSocketListeners = null;
    }
    if (target) {
      try {
        target.close(code, reason);
      } catch {
        // Ignore close errors on already-closing sockets.
      }
    }
  };

  const settlePendingReceiptsAsDisconnected = (reason: string) => {
    if (pendingReceipts.size > 0) {
      for (const [, entry] of pendingReceipts) {
        entry.resolve({
          accepted: false,
          reason,
          retryable: true,
          revision: lastKnownRevision ?? 0,
          status: 'refused',
        });
      }
      pendingReceipts.clear();
    }
    if (pendingAckQueue.length > 0) {
      const items = pendingAckQueue.splice(0);
      for (const entry of items) {
        entry.resolve({
          accepted: false,
          reason,
          retryable: true,
          revision: lastKnownRevision ?? 0,
          status: 'refused',
        });
      }
    }
  };

  const remapInboundEnvelope = (env: WireEnvelopeV4): WireEnvelopeV4 => {
    const mapped = localEnvByWireKey.get(`${env.actorId}:${env.clientSeq}`);
    if (!mapped) return env;
    return {
      ...env,
      actorId: mapped.actorId,
      clientSeq: mapped.clientSeq,
    };
  };

  const emitEnvelope = (rawEnv: WireEnvelopeV4) => {
    const env = remapInboundEnvelope(rawEnv);
    if (
      typeof env.revision === 'number' &&
      (lastKnownRevision === null || env.revision > lastKnownRevision)
    ) {
      if (
        lastKnownRevision !== null &&
        env.revision > lastKnownRevision + 1 &&
        socket &&
        socket.readyState === WS_OPEN &&
        welcomed
      ) {
        try {
          socket.send(
            JSON.stringify({ since: lastKnownRevision, type: 'pull' })
          );
        } catch {
          // Ignore pull errors on closing socket.
        }
      }
      if (
        lastKnownRevision === null ||
        env.revision === lastKnownRevision + 1
      ) {
        lastKnownRevision = env.revision;
        setStatus({ version: lastKnownRevision });
      }
    }
    for (const listener of [...listeners]) {
      listener(env);
    }
  };

  const emitPresence = (frame: unknown) => {
    for (const listener of [...presenceListeners]) {
      listener(frame);
    }
  };

  const sendPresenceOnSocket = (
    ws: WebSocketLike,
    frame: Readonly<Record<string, unknown>>
  ) => {
    try {
      const payload: Record<string, unknown> = {
        ...frame,
        ...(welcomeActor ? { actor: welcomeActor } : {}),
        ...(status.peer ? { peer: status.peer } : {}),
      };
      ws.send(`p:${JSON.stringify(payload)}`);
    } catch {
      // Presence frames are best-effort.
    }
  };

  const isDelegatedActorMatch = (
    list: readonly unknown[] | undefined,
    actorId: string
  ): boolean => {
    if (!Array.isArray(list) || actorId.length === 0) return false;
    for (const entry of list) {
      if (typeof entry === 'string') {
        if (entry === actorId) return true;
        continue;
      }
      if (!entry || typeof entry !== 'object') continue;
      const rec = entry as {
        readonly actor?: unknown;
        readonly actorId?: unknown;
        readonly prefix?: unknown;
      };
      if (rec.actor === actorId || rec.actorId === actorId) return true;
      if (
        typeof rec.prefix === 'string' &&
        rec.prefix.length >= 2 &&
        actorId.startsWith(rec.prefix) &&
        actorId.length > rec.prefix.length
      ) {
        return true;
      }
    }
    return false;
  };

  const sendEnvelopeOnSocket = (ws: WebSocketLike, item: QueuedFrame) => {
    const { env } = item;
    const localKey = `${env.actorId}:${env.clientSeq}`;
    let wireClientSeq = wireSeqByLocalKey.get(localKey);
    if (wireClientSeq === undefined) {
      wireClientSeq = seqOffset + env.clientSeq;
      wireSeqByLocalKey.set(localKey, wireClientSeq);
    }
    const isDelegatedActor = isDelegatedActorMatch(
      welcomeDelegatedActors,
      env.actorId
    );
    const wireActorId =
      welcomeActor && !isDelegatedActor && welcomeActor !== env.actorId
        ? welcomeActor
        : env.actorId;
    localEnvByWireKey.set(`${wireActorId}:${wireClientSeq}`, {
      actorId: env.actorId,
      clientSeq: env.clientSeq,
    });

    const isEncrypted =
      'ciphertext' in env || env.encryptedPayload !== undefined;

    try {
      if (isEncrypted) {
        const wireEnv: WireEnvelopeV4 = {
          ...env,
          actorId: wireActorId,
          clientSeq: wireClientSeq,
        };
        pendingAckQueue.push({
          localEnv: env,
          reject: item.reject,
          resolve: item.resolve,
        });
        ws.send(JSON.stringify(wireEnv));
      } else {
        const submitFrame = JSON.stringify({
          actor: wireActorId,
          base: env.baseRevision,
          change: { steps: env.steps, version: 4 },
          ...(welcomeProjectionToken !== undefined
            ? { projectionToken: welcomeProjectionToken }
            : {}),
          seq: wireClientSeq,
          txId: `${wireActorId}:${wireClientSeq}`,
          type: 'submit',
          writer: wireActorId,
        });
        pendingReceipts.set(wireClientSeq, {
          localEnv: env,
          reject: item.reject,
          resolve: item.resolve,
        });
        ws.send(submitFrame);
      }
    } catch (error) {
      pendingReceipts.delete(wireClientSeq);
      const ackIdx = pendingAckQueue.findIndex(
        (entry) => entry.localEnv === env
      );
      if (ackIdx !== -1) pendingAckQueue.splice(ackIdx, 1);
      item.reject(error instanceof Error ? error : new Error(String(error)));
    }
  };

  const flushQueue = (ws: WebSocketLike) => {
    if (!welcomed || ws.readyState !== WS_OPEN) return;
    if (pendingPresence) {
      const nextPresence = pendingPresence;
      pendingPresence = null;
      sendPresenceOnSocket(ws, nextPresence);
    }
    while (queue.length > 0 && ws.readyState === WS_OPEN) {
      if (!welcomed) break;
      const next = queue.shift();
      if (!next) break;
      sendEnvelopeOnSocket(ws, next);
    }
    setStatus({ unsent: queue.length });
  };

  const scheduleReconnect = () => {
    if (manualClose || reconnectTimer !== null) return;
    const delay = Math.min(
      maxDelay,
      baseDelay * 2 ** Math.min(reconnectAttempt, 10)
    );
    reconnectAttempt += 1;
    reconnectTimer = globalThis.setTimeout(() => {
      reconnectTimer = null;
      if (!manualClose) {
        startConnect({ authRecovery: authRetryPending });
      }
    }, delay);
  };

  const scheduleProactiveRefresh = (expiresAt: number | undefined) => {
    clearRefreshTimer();
    if (!tokenGetter || manualClose || !welcomed || expiresAt === undefined) {
      return;
    }
    const now = Date.now();
    const remaining = expiresAt - now;
    if (remaining <= 0) {
      return;
    }
    if (
      lastProactiveRefreshAt > 0 &&
      now - lastProactiveRefreshAt < PROACTIVE_REFRESH_LEAD_MS &&
      remaining <= PROACTIVE_REFRESH_LEAD_MS
    ) {
      return;
    }
    const leadMs = Math.min(
      PROACTIVE_REFRESH_LEAD_MS,
      Math.floor(remaining / 4)
    );
    const delay = Math.max(1, remaining - leadMs);
    const isFinalWake = delay <= MAX_TIMEOUT_MS;
    refreshTimer = globalThis.setTimeout(
      () => {
        refreshTimer = null;
        if (
          manualClose ||
          !welcomed ||
          !socket ||
          socket.readyState !== WS_OPEN
        ) {
          return;
        }
        if (!isFinalWake) {
          scheduleProactiveRefresh(activeExpiresAt);
          return;
        }
        runProactiveRefresh();
      },
      Math.min(delay, MAX_TIMEOUT_MS)
    );
  };

  const invokeTokenGetter = async (
    getter: () => Promise<SyncTokenResult | string> | SyncTokenResult | string
  ): Promise<SyncTokenResult | string> => getter();

  const runProactiveRefresh = () => {
    if (
      !tokenGetter ||
      manualClose ||
      refreshInFlight ||
      connectingInFlight ||
      !socket ||
      socket.readyState !== WS_OPEN ||
      !welcomed ||
      status.connection === 'stopped'
    ) {
      return;
    }
    const generation = connectGeneration;
    const targetSocket = socket;
    refreshInFlight = true;
    invokeTokenGetter(tokenGetter)
      .then((result) => {
        if (
          generation !== connectGeneration ||
          manualClose ||
          socket !== targetSocket ||
          !welcomed ||
          status.connection === 'stopped'
        ) {
          return;
        }
        refreshInFlight = false;
        if (typeof result === 'object' && 'stop' in result) {
          detachAndCloseSocket(socket, 1000, 'auth-stopped');
          settlePendingReceiptsAsDisconnected('disconnected');
          stopTransport(result.stop, `Sync stopped (${result.stop})`);
          return;
        }
        if (typeof result === 'object' && 'retryAfterMs' in result) {
          const retryDelay = Math.max(50, result.retryAfterMs);
          if (
            !manualClose &&
            socket === targetSocket &&
            socket.readyState === WS_OPEN &&
            welcomed &&
            (activeExpiresAt === undefined ||
              Date.now() + retryDelay < activeExpiresAt)
          ) {
            clearRefreshTimer();
            refreshTimer = globalThis.setTimeout(
              () => {
                refreshTimer = null;
                runProactiveRefresh();
              },
              Math.min(retryDelay, MAX_TIMEOUT_MS)
            );
          }
          return;
        }
        const nextToken = typeof result === 'string' ? result : result.token;
        const nextExpiresAt =
          typeof result === 'string'
            ? undefined
            : resolveValidExpiresAt(result.expiresAt);
        if (
          nextToken === activeToken &&
          (nextExpiresAt === undefined ||
            (activeExpiresAt !== undefined && nextExpiresAt <= activeExpiresAt))
        ) {
          return;
        }
        lastProactiveRefreshAt = Date.now();
        const nextGeneration = connectGeneration + 1;
        connectGeneration = nextGeneration;
        detachAndCloseSocket(socket, 1000, 'token-refresh');
        settlePendingReceiptsAsDisconnected('disconnected');
        setStatus({
          connection: 'connecting',
          stalled: false,
          stoppedReason: undefined,
        });
        openSocket(options.url, nextGeneration, nextToken, nextExpiresAt);
      })
      .catch(() => {
        if (
          generation !== connectGeneration ||
          manualClose ||
          socket !== targetSocket
        ) {
          return;
        }
        refreshInFlight = false;
      });
  };

  const resolveWsConstructor = (): WebSocketConstructorLike | null => {
    if (options.WebSocket) return options.WebSocket;
    if (typeof WebSocket === 'function') {
      return WebSocket;
    }
    return null;
  };

  const openSocket = (
    resolvedUrl: string,
    generation: number,
    token?: string,
    expiresAt?: number
  ) => {
    if (manualClose || generation !== connectGeneration) return;
    connectingInFlight = false;
    activeToken = token;
    activeExpiresAt = expiresAt;
    clearRefreshTimer();
    const WsCtor = resolveWsConstructor();
    if (!WsCtor) {
      stopTransport(
        'open-failed',
        'WebSocket is not available in this runtime',
        true
      );
      return;
    }

    const protocols = resolveSocketProtocols(options.protocols, token);

    let ws: WebSocketLike;
    try {
      ws =
        protocols.length > 0
          ? new WsCtor(resolvedUrl, protocols)
          : new WsCtor(resolvedUrl);
    } catch (error) {
      stopTransport(
        'open-failed',
        error instanceof Error ? error.message : 'Failed to open WebSocket',
        true
      );
      return;
    }

    socket = ws;
    welcomed = false;
    awaitingCatchupBatch = false;
    awaitingInitialSnapshot = false;

    const sendHello = () => {
      try {
        ws.send(
          JSON.stringify({
            epoch: null,
            protocol: 5,
            schema: null,
            ...(activeToken !== undefined ? { token: activeToken } : {}),
            type: 'hello',
            version: lastKnownRevision,
          })
        );
      } catch {
        // Close handler will trigger reconnect if sending hello failed.
      }
    };

    const completeWelcome = () => {
      if (socket !== ws || manualClose) return;
      welcomed = true;
      awaitingCatchupBatch = false;
      awaitingInitialSnapshot = false;
      authRetryPending = false;
      rejectedAuthToken = undefined;
      setStatus({
        connection: 'connected',
        stalled: false,
        stoppedReason: undefined,
        ...(lastKnownRevision !== null ? { version: lastKnownRevision } : {}),
      });
      scheduleProactiveRefresh(activeExpiresAt);
      flushQueue(ws);
    };

    const handleOpen = () => {
      if (socket !== ws || manualClose) return;
      reconnectAttempt = 0;
      sendHello();
    };

    const handleMessage = (event: unknown) => {
      if (socket !== ws) return;
      const rawData =
        typeof event === 'object' && event !== null && 'data' in event
          ? (event as { readonly data: unknown }).data
          : event;
      const text = readFrameText(rawData);
      if (text === null) {
        if (isWireEnvelopeCandidate(rawData)) {
          emitEnvelope(rawData);
        } else if (
          typeof rawData === 'object' &&
          rawData !== null &&
          'envelope' in rawData &&
          isWireEnvelopeCandidate((rawData as { envelope?: unknown }).envelope)
        ) {
          emitEnvelope((rawData as { envelope: WireEnvelopeV4 }).envelope);
        }
        return;
      }
      if (text === 'pong') return;
      if (text.startsWith('p:')) {
        try {
          const parsedPresence: unknown = JSON.parse(text.slice(2));
          if (
            parsedPresence &&
            typeof parsedPresence === 'object' &&
            !Array.isArray(parsedPresence)
          ) {
            emitPresence(parsedPresence);
          }
        } catch {
          // Ignore malformed presence frames.
        }
        return;
      }

      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        return;
      }
      if (!parsed || typeof parsed !== 'object') return;
      const msg = parsed as Record<string, unknown>;

      if (msg.type === 'error') {
        clearRefreshTimer();
        settlePendingReceiptsAsDisconnected('disconnected');
        if (msg.reason === 'unauthorized' && tokenGetter && !authRetryPending) {
          detachAndCloseSocket(ws, 1000, 'auth-refresh');
          authRetryPending = true;
          rejectedAuthToken = activeToken;
          startConnect({ authRecovery: true });
          return;
        }
        detachAndCloseSocket(ws, 1000, 'server-error');
        stopTransport(
          msg.reason === 'unauthorized' ? 'auth' : 'error',
          typeof msg.message === 'string' ? msg.message : 'Sync server error'
        );
        return;
      }

      if (msg.type === 'welcome') {
        const grant =
          msg.grant && typeof msg.grant === 'object'
            ? (msg.grant as Record<string, unknown>)
            : null;
        const grantExpiresAt = resolveValidExpiresAt(grant?.expiresAt);
        if (grantExpiresAt !== undefined) {
          activeExpiresAt = pickEarlierExpiresAt(
            activeExpiresAt,
            grantExpiresAt
          );
        }
        const access = isValidAccess(msg.access)
          ? msg.access
          : isValidAccess(grant?.access)
            ? grant.access
            : undefined;
        const actor =
          typeof grant?.actor === 'string' && grant.actor.length > 0
            ? grant.actor
            : typeof msg.actor === 'string' && msg.actor.length > 0
              ? msg.actor
              : undefined;
        const decide =
          typeof msg.decide === 'boolean'
            ? msg.decide
            : typeof grant?.decide === 'boolean'
              ? grant.decide
              : undefined;
        const delegatedActors = Array.isArray(grant?.delegatedActors)
          ? (grant.delegatedActors as readonly unknown[])
          : undefined;
        const peer =
          typeof msg.peer === 'string' && msg.peer.length > 0
            ? msg.peer
            : undefined;
        welcomeActor = actor;
        welcomeDelegatedActors = delegatedActors;
        welcomeProjectionToken =
          typeof msg.projectionToken === 'string'
            ? msg.projectionToken
            : undefined;
        for (const binding of pendingWireBindingsByKey.values()) {
          const isDelegated = isDelegatedActorMatch(
            welcomeDelegatedActors,
            binding.actorId
          );
          const resolvedWireActor =
            welcomeActor && !isDelegated && welcomeActor !== binding.actorId
              ? welcomeActor
              : binding.actorId;
          localEnvByWireKey.set(
            `${resolvedWireActor}:${binding.wireClientSeq}`,
            { actorId: binding.actorId, clientSeq: binding.clientSeq }
          );
        }

        const welcomeRev =
          typeof msg.revision === 'number'
            ? msg.revision
            : typeof msg.version === 'number'
              ? msg.version
              : null;
        const hasCatchup = msg.hasCatchup === true;
        const hasSnapshot = msg.hasSnapshot === true;

        if (
          !hasCatchup &&
          !hasSnapshot &&
          welcomeRev !== null &&
          (lastKnownRevision === null || welcomeRev > lastKnownRevision)
        ) {
          lastKnownRevision = welcomeRev;
        }

        const metaPatch: Partial<SyncStatus> = {
          ...(access !== undefined ? { access } : {}),
          ...(actor !== undefined ? { actor } : {}),
          ...(decide !== undefined ? { decide } : {}),
          ...(delegatedActors !== undefined ? { delegatedActors } : {}),
          ...(peer !== undefined ? { peer } : {}),
          ...(lastKnownRevision !== null ? { version: lastKnownRevision } : {}),
        };

        if (hasCatchup) {
          awaitingCatchupBatch = true;
          setStatus(metaPatch);
        } else if (hasSnapshot) {
          awaitingInitialSnapshot = true;
          setStatus(metaPatch);
        } else {
          setStatus(metaPatch);
          completeWelcome();
        }
        return;
      }

      if (msg.type === 'grant') {
        const grant =
          msg.grant && typeof msg.grant === 'object'
            ? (msg.grant as Record<string, unknown>)
            : null;
        if (grant) {
          if (typeof grant.actor === 'string' && grant.actor.length > 0) {
            welcomeActor = grant.actor;
          }
          welcomeDelegatedActors = Array.isArray(grant.delegatedActors)
            ? (grant.delegatedActors as readonly unknown[])
            : undefined;
          setStatus({
            ...(isValidAccess(grant.access) ? { access: grant.access } : {}),
            ...(typeof grant.actor === 'string' ? { actor: grant.actor } : {}),
            ...(typeof grant.decide === 'boolean'
              ? { decide: grant.decide }
              : {}),
            delegatedActors: welcomeDelegatedActors,
          });
          const grantExpiresAt = resolveValidExpiresAt(grant.expiresAt);
          if (grantExpiresAt !== undefined) {
            activeExpiresAt = grantExpiresAt;
            if (welcomed) {
              scheduleProactiveRefresh(activeExpiresAt);
            }
          }
        }
        if (typeof msg.projectionToken === 'string') {
          welcomeProjectionToken = msg.projectionToken;
        }
        return;
      }

      if (msg.type === 'batch') {
        const envelopes = Array.isArray(msg.envelopes) ? msg.envelopes : [];
        for (const item of envelopes) {
          if (isWireEnvelopeCandidate(item)) {
            emitEnvelope(item);
          }
        }
        const batchRev =
          typeof msg.revision === 'number'
            ? msg.revision
            : typeof msg.version === 'number'
              ? msg.version
              : null;
        if (
          batchRev !== null &&
          (lastKnownRevision === null || batchRev > lastKnownRevision)
        ) {
          lastKnownRevision = batchRev;
        }
        if (awaitingCatchupBatch || !welcomed) {
          completeWelcome();
        } else if (lastKnownRevision !== null) {
          setStatus({ version: lastKnownRevision });
        }
        return;
      }

      if (msg.type === 'snapshot') {
        const snapRev =
          typeof msg.revision === 'number'
            ? msg.revision
            : typeof msg.version === 'number'
              ? msg.version
              : null;
        if (
          !awaitingCatchupBatch &&
          msg.document &&
          typeof msg.document === 'object' &&
          !Array.isArray(msg.document) &&
          Array.isArray(
            (msg.document as { readonly children?: unknown }).children
          )
        ) {
          const snap = {
            revision: snapRev ?? 0,
            value: msg.document as DocumentValue,
          };
          for (const listener of [...snapshotListeners]) {
            listener(snap);
          }
        }
        if (
          !awaitingCatchupBatch &&
          snapRev !== null &&
          (awaitingInitialSnapshot ||
            lastKnownRevision === null ||
            snapRev > lastKnownRevision)
        ) {
          lastKnownRevision = snapRev;
          if (!awaitingInitialSnapshot && welcomed) {
            setStatus({ version: lastKnownRevision });
          }
        }
        if (!awaitingCatchupBatch && (awaitingInitialSnapshot || !welcomed)) {
          completeWelcome();
        }
        return;
      }

      if (msg.type === 'receipt' && typeof msg.seq === 'number') {
        const pending = pendingReceipts.get(msg.seq);
        if (!pending) return;
        pendingReceipts.delete(msg.seq);
        const rawResult =
          msg.result && typeof msg.result === 'object'
            ? (msg.result as Record<string, unknown>)
            : null;
        const accepted =
          rawResult !== null
            ? rawResult.accepted === true
            : msg.ok === true || msg.status === 'accepted';
        const revision =
          rawResult && typeof rawResult.revision === 'number'
            ? rawResult.revision
            : typeof msg.version === 'number'
              ? msg.version
              : 0;
        if (
          accepted &&
          revision > 0 &&
          (lastKnownRevision === null || revision > lastKnownRevision)
        ) {
          if (
            lastKnownRevision !== null &&
            revision > lastKnownRevision + 1 &&
            socket &&
            socket.readyState === WS_OPEN &&
            welcomed
          ) {
            try {
              socket.send(
                JSON.stringify({ since: lastKnownRevision, type: 'pull' })
              );
            } catch {
              // Ignore pull errors on closing socket.
            }
          } else {
            lastKnownRevision = revision;
            setStatus({ version: lastKnownRevision });
          }
        }
        if (
          accepted &&
          rawResult &&
          isWireEnvelopeCandidate(rawResult.committed)
        ) {
          pending.resolve({
            ...rawResult,
            committed: {
              ...rawResult.committed,
              actorId: pending.localEnv.actorId,
              clientSeq: pending.localEnv.clientSeq,
            },
          });
          return;
        }
        if (rawResult) {
          pending.resolve(rawResult);
          return;
        }
        pending.resolve({
          accepted,
          ...(typeof msg.code === 'string' ? { code: msg.code } : {}),
          ...(typeof msg.reason === 'string' ? { reason: msg.reason } : {}),
          revision,
          status: accepted ? 'accepted' : 'refused',
        });
        return;
      }

      if (msg.type === 'ack') {
        const pending = pendingAckQueue.shift();
        if (!pending) return;
        const rawResult =
          msg.result && typeof msg.result === 'object'
            ? (msg.result as Record<string, unknown>)
            : { accepted: true };
        if (
          rawResult.accepted === true &&
          typeof rawResult.revision === 'number' &&
          (lastKnownRevision === null || rawResult.revision > lastKnownRevision)
        ) {
          lastKnownRevision = rawResult.revision;
          setStatus({ version: lastKnownRevision });
        }
        if (
          rawResult.accepted === true &&
          isWireEnvelopeCandidate(rawResult.committed)
        ) {
          pending.resolve({
            ...rawResult,
            committed: {
              ...rawResult.committed,
              actorId: pending.localEnv.actorId,
              clientSeq: pending.localEnv.clientSeq,
            },
          });
          return;
        }
        pending.resolve(rawResult);
        return;
      }

      if (msg.type === 'event' && msg.event && typeof msg.event === 'object') {
        const roomEvent = msg.event as SyncRoomEvent;
        for (const listener of [...eventListeners]) {
          listener(roomEvent);
        }
        return;
      }

      if (isWireEnvelopeCandidate(msg)) {
        emitEnvelope(msg);
        return;
      }
      if ('envelope' in msg && isWireEnvelopeCandidate(msg.envelope)) {
        emitEnvelope(msg.envelope);
      }
    };

    const handleError = () => {
      if (socket !== ws || manualClose) return;
      setStatus({ stalled: true });
    };

    const handleClose = (event: unknown) => {
      if (socket !== ws) return;
      connectGeneration += 1;
      connectingInFlight = false;
      detachSocketListeners?.();
      detachSocketListeners = null;
      socket = null;
      welcomed = false;
      awaitingCatchupBatch = false;
      refreshInFlight = false;
      clearRefreshTimer();
      const closeCode =
        typeof event === 'object' &&
        event !== null &&
        'code' in event &&
        typeof (event as { readonly code?: unknown }).code === 'number'
          ? (event as { readonly code: number }).code
          : undefined;

      settlePendingReceiptsAsDisconnected('disconnected');

      if (manualClose) {
        rejectQueue('WebSocket transport disconnected');
        setStatus({
          connection: 'offline',
          stalled: false,
          stoppedReason: 'manual',
        });
        return;
      }
      if (closeCode !== undefined && AUTH_STOP_CLOSE_CODES.has(closeCode)) {
        if (tokenGetter && !authRetryPending) {
          authRetryPending = true;
          rejectedAuthToken = activeToken;
          startConnect({ authRecovery: true });
          return;
        }
        stopTransport('auth', `Sync stopped (auth: ${closeCode})`);
        return;
      }
      rejectQueue(
        'WebSocket connection closed before frame could be delivered'
      );
      setStatus({
        connection: 'offline',
        stalled: true,
        stoppedReason: 'closed',
      });
      scheduleReconnect();
    };

    ws.addEventListener('open', handleOpen);
    ws.addEventListener('message', handleMessage);
    ws.addEventListener('error', handleError);
    ws.addEventListener('close', handleClose);
    detachSocketListeners = () => {
      ws.removeEventListener?.('open', handleOpen);
      ws.removeEventListener?.('message', handleMessage);
      ws.removeEventListener?.('error', handleError);
      ws.removeEventListener?.('close', handleClose);
    };

    if (ws.readyState === WS_OPEN) {
      reconnectAttempt = 0;
      sendHello();
    }
  };

  const startConnect = (connectOptions?: {
    readonly authRecovery?: boolean;
  }) => {
    const isAuthRecovery = connectOptions?.authRecovery === true;
    manualClose = false;
    if (
      connectingInFlight ||
      (socket &&
        (socket.readyState === WS_CONNECTING || socket.readyState === WS_OPEN))
    ) {
      return;
    }
    if (socket) {
      detachAndCloseSocket(socket, 1000, 'reconnect');
    }
    clearReconnectTimer();
    clearRefreshTimer();
    if (!isAuthRecovery) {
      authRetryPending = false;
      rejectedAuthToken = undefined;
      lastProactiveRefreshAt = 0;
    }
    const generation = connectGeneration + 1;
    connectGeneration = generation;
    connectingInFlight = true;
    refreshInFlight = false;
    setStatus({
      connection: 'connecting',
      stalled: false,
      stoppedReason: undefined,
    });

    if (!options.getToken && typeof options.token === 'string') {
      openSocket(options.url, generation, options.token);
      return;
    }
    if (!tokenGetter) {
      openSocket(options.url, generation);
      return;
    }

    invokeTokenGetter(tokenGetter)
      .then((result) => {
        if (generation !== connectGeneration || manualClose) return;
        if (typeof result === 'string') {
          if (
            authRetryPending &&
            rejectedAuthToken !== undefined &&
            result === rejectedAuthToken
          ) {
            stopTransport('auth', 'Sync stopped (auth)');
            return;
          }
          openSocket(options.url, generation, result);
          return;
        }
        if ('stop' in result) {
          stopTransport(result.stop, `Sync stopped (${result.stop})`);
          return;
        }
        if ('retryAfterMs' in result) {
          connectingInFlight = false;
          const retryDelay = Math.max(50, result.retryAfterMs);
          if (!manualClose && reconnectTimer === null) {
            reconnectTimer = globalThis.setTimeout(() => {
              reconnectTimer = null;
              if (!manualClose) {
                startConnect({ authRecovery: isAuthRecovery });
              }
            }, retryDelay);
          }
          setStatus({
            connection: 'offline',
            stalled: true,
          });
          return;
        }
        if (
          authRetryPending &&
          rejectedAuthToken !== undefined &&
          result.token === rejectedAuthToken
        ) {
          stopTransport('auth', 'Sync stopped (auth)');
          return;
        }
        openSocket(
          options.url,
          generation,
          result.token,
          resolveValidExpiresAt(result.expiresAt)
        );
      })
      .catch((error: unknown) => {
        if (generation !== connectGeneration || manualClose) return;
        stopTransport(
          'auth',
          error instanceof Error
            ? error.message
            : 'Failed to resolve sync token',
          true
        );
      });
  };

  const connect = (connectOpts?: SyncTransportConnectOptions) => {
    const nextSeqOffset = connectOpts?.seqOffset;
    if (
      typeof nextSeqOffset === 'number' &&
      Number.isSafeInteger(nextSeqOffset) &&
      nextSeqOffset > 0
    ) {
      seqOffset = nextSeqOffset;
    }
    if (Array.isArray(connectOpts?.pendingWireBindings)) {
      for (const binding of connectOpts.pendingWireBindings) {
        if (
          typeof binding.actorId !== 'string' ||
          binding.actorId.length === 0 ||
          typeof binding.clientSeq !== 'number' ||
          typeof binding.wireClientSeq !== 'number' ||
          !Number.isSafeInteger(binding.wireClientSeq) ||
          binding.wireClientSeq <= 0
        ) {
          continue;
        }
        const localKey = `${binding.actorId}:${binding.clientSeq}`;
        pendingWireBindingsByKey.set(localKey, binding);
        wireSeqByLocalKey.set(localKey, binding.wireClientSeq);
        localEnvByWireKey.set(`${binding.actorId}:${binding.wireClientSeq}`, {
          actorId: binding.actorId,
          clientSeq: binding.clientSeq,
        });
      }
    }
    if (
      lastKnownRevision === null &&
      typeof connectOpts?.version === 'number' &&
      Number.isSafeInteger(connectOpts.version) &&
      connectOpts.version > 0
    ) {
      lastKnownRevision = connectOpts.version;
    }
    startConnect();
  };

  const disconnect = () => {
    manualClose = true;
    connectingInFlight = false;
    refreshInFlight = false;
    lastProactiveRefreshAt = 0;
    authRetryPending = false;
    rejectedAuthToken = undefined;
    activeExpiresAt = undefined;
    connectGeneration += 1;
    clearReconnectTimer();
    clearRefreshTimer();
    detachAndCloseSocket(socket, 1000, 'disconnect');
    settlePendingReceiptsAsDisconnected('disconnected');
    rejectQueue('WebSocket transport disconnected');
    setStatus({
      connection: 'offline',
      stalled: false,
      stoppedReason: 'manual',
    });
  };

  return {
    close: disconnect,
    connect,
    disconnect,
    getStatus: () => status,
    onEnvelope: (listener: (env: WireEnvelopeV4) => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    onEvent: (listener: (event: SyncRoomEvent) => void) => {
      eventListeners.add(listener);
      return () => {
        eventListeners.delete(listener);
      };
    },
    onPresence: (listener: (frame: unknown) => void) => {
      presenceListeners.add(listener);
      return () => {
        presenceListeners.delete(listener);
      };
    },
    onSnapshot: (
      listener: (snap: {
        readonly revision: number;
        readonly value: DocumentValue;
      }) => void
    ) => {
      snapshotListeners.add(listener);
      return () => {
        snapshotListeners.delete(listener);
      };
    },
    send: (env: WireEnvelopeV4) => {
      if (manualClose || status.connection === 'stopped') {
        return Promise.reject(
          new Error(
            `WebSocket transport cannot send while ${status.connection}`
          )
        );
      }
      const activeSocket = socket;
      if (activeSocket && activeSocket.readyState === WS_OPEN && welcomed) {
        return new Promise((resolve, reject) => {
          sendEnvelopeOnSocket(activeSocket, { env, reject, resolve });
        });
      }
      return new Promise((resolve, reject) => {
        queue.push({ env, reject, resolve });
        setStatus({ unsent: queue.length });
        if (status.connection === 'offline' && reconnectTimer === null) {
          connect();
        }
      });
    },
    sendPresence: (frame: Readonly<Record<string, unknown>>) => {
      if (manualClose || status.connection === 'stopped') return;
      if (socket && socket.readyState === WS_OPEN && welcomed) {
        sendPresenceOnSocket(socket, frame);
        return;
      }
      pendingPresence = frame;
    },
    subscribeStatus: (listener: () => void) => {
      statusListeners.add(listener);
      return () => {
        statusListeners.delete(listener);
      };
    },
    url: options.url,
  };
}
