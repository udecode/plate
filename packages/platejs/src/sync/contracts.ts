import type { DocumentValue, Range, SchemaIdentity } from '../core';
import { isObj, isString } from '../core/plugin-utils';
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

const SYNC_STOPPED_REASONS =
  /*#__PURE__*/
  new Set(
    'access-revoked ahead auth closed epoch error invalid manual open-failed protocol protocol-mismatch room room-deleted size unservable'.split(
      ' '
    )
  );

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
