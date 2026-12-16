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

export interface WebSocketTransportOptions {
  readonly getToken?: () => Promise<SyncTokenResult | string> | string;
  readonly url: string;
}

export function webSocketTransport(
  options: WebSocketTransportOptions
): SyncTransport & { readonly url: string } {
  let status: SyncStatus = {
    connection: 'offline',
    stalled: false,
    unsent: 0,
    version: null,
  };
  const listeners = new Set<(env: WireEnvelopeV4) => void>();
  return {
    connect: () => {
      status = { ...status, connection: 'connected' };
    },
    disconnect: () => {
      status = { ...status, connection: 'offline' };
    },
    getStatus: () => status,
    onEnvelope: (listener: (env: WireEnvelopeV4) => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    send: (_env: WireEnvelopeV4) => Promise.resolve({ accepted: true }),
    url: options.url,
  };
}
