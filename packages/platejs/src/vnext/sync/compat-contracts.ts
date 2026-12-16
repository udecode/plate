import type { DocumentValue, Range } from '../core';
import type { WireEnvelopeV4 } from './wire';

export interface SyncTransport {
  readonly connect?: () => void;
  readonly disconnect?: () => void;
  readonly getStatus?: () => SyncStatus;
  readonly onEnvelope?: (listener: (env: WireEnvelopeV4) => void) => () => void;
  readonly send: (env: WireEnvelopeV4) => Promise<unknown>;
}

export const SYNC_MAX_PRESENCE_META_BYTES = 4096;

export type SyncConnectionState =
  | 'connected'
  | 'connecting'
  | 'offline'
  | 'opening'
  | 'stopped';

export type SyncAccess = 'edit' | 'none' | 'read' | 'suggest' | 'write';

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

export type SyncStatus = Readonly<{
  access?: SyncAccess;
  connection: SyncConnectionState;
  decide?: boolean;
  peer?: string;
  stalled: boolean;
  stoppedReason?: SyncStoppedReason;
  unsent: number;
  version: number | null;
}>;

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

export type SyncKeptAction = 'apply' | 'discard' | 'suggest';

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

export type SyncKeptResult =
  | Readonly<{ seq: number; status: 'applied'; threw?: true }>
  | Readonly<{ status: 'discarded' }>
  | Readonly<{ seq: number; status: 'suggested'; threw?: true }>
  | Readonly<{ reason: SyncKeptRefusal; status: 'refused'; threw?: true }>;

export type SyncRefusal =
  | Readonly<{ reason: 'sync-decide-denied' }>
  | Readonly<{ reason: 'sync-opening' }>
  | Readonly<{ reason: 'sync-read-only' }>
  | Readonly<{ reason: 'sync-stopped'; stoppedReason: SyncStoppedReason }>;

export type SyncPresenceMeta = Readonly<Record<string, unknown>>;

export interface SyncPresencePointer {
  readonly surface?: string;
  readonly x: number;
  readonly y: number;
}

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

export interface SyncLeaseReservation {
  readonly blockIds?: readonly string[];
  readonly expiresAt?: number;
  readonly mode?: 'exclusive' | 'shared';
  readonly ranges?: readonly Range[];
}

export interface SyncWireRecordSelection {
  readonly recordIds: readonly string[];
  readonly recordSet: string;
  readonly surface?: string;
}

export interface SyncRemoteCursor {
  readonly actor: string;
  readonly meta?: SyncPresenceMeta;
  readonly peer: string;
  readonly selection: Range | null;
}

export interface SyncRemotePointer {
  readonly actor: string;
  readonly meta?: SyncPresenceMeta;
  readonly peer: string;
  readonly pointer: SyncPresencePointer;
}

export interface SyncRemoteViewport {
  readonly actor: string;
  readonly meta?: SyncPresenceMeta;
  readonly peer: string;
  readonly viewport: SyncPresenceViewport;
}

export interface SyncRemoteReservation {
  readonly actor: string;
  readonly meta?: SyncPresenceMeta;
  readonly peer: string;
  readonly reservation: SyncLeaseReservation;
}

export interface SyncRemoteRecordSelection {
  readonly actor: string;
  readonly meta?: SyncPresenceMeta;
  readonly peer: string;
  readonly recordSelection: SyncWireRecordSelection;
}

export interface SyncRoomEvent {
  readonly data?: unknown;
  readonly name: string;
  readonly payload?: unknown;
  readonly seq?: number;
  readonly type?: string;
}

export interface SyncTokenResult {
  readonly expiresAt?: number;
  readonly token: string;
}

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

export interface MultiTabCoordinator {
  readonly broadcast: (envelope: WireEnvelopeV4) => void;
  readonly close: () => void;
  readonly subscribe: (
    listener: (envelope: WireEnvelopeV4) => void
  ) => () => void;
}

const MULTI_TAB_HUBS = new Map<
  string,
  Set<(envelope: WireEnvelopeV4) => void>
>();

export function createMultiTabCoordinator(
  channelName: string
): MultiTabCoordinator {
  let set = MULTI_TAB_HUBS.get(channelName);
  if (!set) {
    set = new Set();
    MULTI_TAB_HUBS.set(channelName, set);
  }
  const own = new Set<(envelope: WireEnvelopeV4) => void>();
  return {
    broadcast: (envelope) => {
      const current = MULTI_TAB_HUBS.get(channelName);
      if (!current) return;
      for (const listener of [...current]) {
        if (!own.has(listener)) listener(envelope);
      }
    },
    close: () => {
      const current = MULTI_TAB_HUBS.get(channelName);
      if (current) {
        for (const l of own) current.delete(l);
        if (current.size === 0) MULTI_TAB_HUBS.delete(channelName);
      }
      own.clear();
    },
    subscribe: (listener) => {
      let current = MULTI_TAB_HUBS.get(channelName);
      if (!current) {
        current = new Set();
        MULTI_TAB_HUBS.set(channelName, current);
      }
      current.add(listener);
      own.add(listener);
      return () => {
        current?.delete(listener);
        own.delete(listener);
      };
    },
  };
}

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

export type WebSocketConstructorLike = new (
  url: string,
  protocols?: string | string[]
) => WebSocketLike;

export interface WebSocketTransportOptions {
  readonly getToken?: () => Promise<SyncTokenResult | string> | string;
  readonly maxReconnectDelayMs?: number;
  readonly protocols?: string | readonly string[];
  readonly reconnectDelayMs?: number;
  readonly url: string;
  readonly WebSocket?: WebSocketConstructorLike;
}

const WS_CONNECTING = 0;
const WS_OPEN = 1;
const DEFAULT_RECONNECT_DELAY_MS = 500;
const DEFAULT_MAX_RECONNECT_DELAY_MS = 15_000;

function isWireEnvelopeCandidate(value: unknown): value is WireEnvelopeV4 {
  if (typeof value !== 'object' || value === null) return false;
  const rec = value as Record<string, unknown>;
  return (
    rec.version === 4 &&
    typeof rec.actorId === 'string' &&
    typeof rec.clientSeq === 'number'
  );
}

function decodeInboundFrame(raw: unknown): WireEnvelopeV4 | null {
  let text: string | null = null;
  if (typeof raw === 'string') {
    text = raw;
  } else if (raw instanceof Uint8Array) {
    text = new TextDecoder().decode(raw);
  } else if (raw instanceof ArrayBuffer) {
    text = new TextDecoder().decode(new Uint8Array(raw));
  }
  if (text === null) {
    if (isWireEnvelopeCandidate(raw)) return raw;
    if (
      typeof raw === 'object' &&
      raw !== null &&
      'envelope' in raw &&
      isWireEnvelopeCandidate((raw as { envelope?: unknown }).envelope)
    ) {
      return (raw as { envelope: WireEnvelopeV4 }).envelope;
    }
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(text);
    if (isWireEnvelopeCandidate(parsed)) return parsed;
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      'envelope' in parsed &&
      isWireEnvelopeCandidate((parsed as { envelope?: unknown }).envelope)
    ) {
      return (parsed as { envelope: WireEnvelopeV4 }).envelope;
    }
    return null;
  } catch {
    return null;
  }
}

function appendTokenToUrl(baseUrl: string, token: string): string {
  if (!token) return baseUrl;
  try {
    const parsed = new URL(baseUrl);
    parsed.searchParams.set('token', token);
    return parsed.toString();
  } catch {
    const sep = baseUrl.includes('?') ? '&' : '?';
    return `${baseUrl}${sep}token=${encodeURIComponent(token)}`;
  }
}

interface QueuedFrame {
  readonly env: WireEnvelopeV4;
  readonly reject: (error: Error) => void;
  readonly resolve: (value: {
    readonly accepted: true;
    readonly bytes: number;
  }) => void;
}

export function webSocketTransport(
  options: WebSocketTransportOptions
): SyncTransport & {
  readonly close: () => void;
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
  const statusListeners = new Set<() => void>();
  const queue: QueuedFrame[] = [];
  let socket: WebSocketLike | null = null;
  let detachSocketListeners: (() => void) | null = null;
  let manualClose = false;
  let reconnectAttempt = 0;
  let reconnectTimer: ReturnType<typeof globalThis.setTimeout> | null = null;
  let connectGeneration = 0;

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

  const rejectQueue = (reason: string) => {
    if (queue.length === 0) return;
    const pending = queue.splice(0);
    for (const item of pending) {
      item.reject(new Error(reason));
    }
  };

  const flushQueue = (ws: WebSocketLike) => {
    while (queue.length > 0 && ws.readyState === WS_OPEN) {
      const next = queue.shift();
      if (!next) break;
      try {
        const serialized = JSON.stringify(next.env);
        ws.send(serialized);
        next.resolve({ accepted: true, bytes: serialized.length });
      } catch (error) {
        next.reject(error instanceof Error ? error : new Error(String(error)));
      }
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
        connect();
      }
    }, delay);
  };

  const resolveWsConstructor = (): WebSocketConstructorLike | null => {
    if (options.WebSocket) return options.WebSocket;
    if (typeof WebSocket === 'function') {
      return WebSocket;
    }
    return null;
  };

  const openSocket = (resolvedUrl: string, generation: number) => {
    if (manualClose || generation !== connectGeneration) return;
    const WsCtor = resolveWsConstructor();
    if (!WsCtor) {
      rejectQueue('WebSocket is not available in this runtime');
      setStatus({
        connection: 'stopped',
        stalled: true,
        stoppedReason: 'open-failed',
      });
      return;
    }

    const protocols: string | string[] | undefined =
      options.protocols === undefined
        ? undefined
        : typeof options.protocols === 'string'
          ? options.protocols
          : [...options.protocols];

    let ws: WebSocketLike;
    try {
      ws = protocols
        ? new WsCtor(resolvedUrl, protocols)
        : new WsCtor(resolvedUrl);
    } catch (error) {
      rejectQueue(
        error instanceof Error ? error.message : 'Failed to open WebSocket'
      );
      setStatus({
        connection: 'stopped',
        stalled: true,
        stoppedReason: 'open-failed',
      });
      return;
    }

    socket = ws;

    const handleOpen = () => {
      if (socket !== ws || manualClose) return;
      reconnectAttempt = 0;
      setStatus({
        connection: 'connected',
        stalled: false,
        stoppedReason: undefined,
      });
      flushQueue(ws);
    };

    const handleMessage = (event: unknown) => {
      if (socket !== ws) return;
      const data =
        typeof event === 'object' && event !== null && 'data' in event
          ? (event as { readonly data: unknown }).data
          : event;
      const env = decodeInboundFrame(data);
      if (!env) return;
      if (typeof env.revision === 'number') {
        setStatus({ version: env.revision });
      }
      for (const listener of [...listeners]) {
        listener(env);
      }
    };

    const handleError = () => {
      if (socket !== ws || manualClose) return;
      setStatus({ stalled: true });
    };

    const handleClose = () => {
      if (socket !== ws) return;
      detachSocketListeners?.();
      detachSocketListeners = null;
      socket = null;
      if (manualClose) {
        rejectQueue('WebSocket transport disconnected');
        setStatus({
          connection: 'offline',
          stalled: false,
          stoppedReason: 'manual',
        });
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
      setStatus({
        connection: 'connected',
        stalled: false,
        stoppedReason: undefined,
      });
      flushQueue(ws);
    }
  };

  const connect = () => {
    manualClose = false;
    clearReconnectTimer();
    if (
      socket &&
      (socket.readyState === WS_CONNECTING || socket.readyState === WS_OPEN)
    ) {
      return;
    }
    const generation = connectGeneration + 1;
    connectGeneration = generation;
    setStatus({
      connection: 'connecting',
      stalled: false,
      stoppedReason: undefined,
    });

    if (!options.getToken) {
      openSocket(options.url, generation);
      return;
    }

    Promise.resolve(options.getToken())
      .then((result) => {
        const token = typeof result === 'string' ? result : result.token;
        openSocket(appendTokenToUrl(options.url, token), generation);
      })
      .catch((error: unknown) => {
        if (generation !== connectGeneration || manualClose) return;
        rejectQueue(
          error instanceof Error
            ? error.message
            : 'Failed to resolve sync token'
        );
        setStatus({
          connection: 'stopped',
          stalled: true,
          stoppedReason: 'auth',
        });
      });
  };

  const disconnect = () => {
    manualClose = true;
    connectGeneration += 1;
    clearReconnectTimer();
    const active = socket;
    socket = null;
    detachSocketListeners?.();
    detachSocketListeners = null;
    if (active) {
      try {
        active.close(1000, 'disconnect');
      } catch {
        // Ignore close errors on already-closing sockets.
      }
    }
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
    send: (env: WireEnvelopeV4) => {
      if (manualClose || status.connection === 'stopped') {
        return Promise.reject(
          new Error(
            `WebSocket transport cannot send while ${status.connection}`
          )
        );
      }
      if (socket && socket.readyState === WS_OPEN) {
        try {
          const serialized = JSON.stringify(env);
          socket.send(serialized);
          return Promise.resolve({ accepted: true, bytes: serialized.length });
        } catch (error) {
          return Promise.reject(
            error instanceof Error ? error : new Error(String(error))
          );
        }
      }
      return new Promise((resolve, reject) => {
        queue.push({ env, reject, resolve });
        setStatus({ unsent: queue.length });
        if (status.connection === 'offline') {
          connect();
        }
      });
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
