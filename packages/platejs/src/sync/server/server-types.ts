import type {
  DocumentValue,
  Editor,
  EditorLensPort,
  SchemaIdentity,
  Transaction,
} from '../../core';
import type { SyncTokenResult } from '../compat-contracts';
import type { WireEnvelopeV4 } from '../wire';
import type { PresencePayload } from './presence';
import type { SyncAdmitResult, SyncServerRoom } from './room';
import type {
  ServerAdmissionResult,
  SyncAccess,
  SyncAdmitCallOptions,
  SyncGrant,
  SyncLensContext,
  SyncRequest,
  SyncServerRoomOptions,
} from './types';

/** Maximum number of delegated actor entries permitted on a sync grant. */
export const SYNC_MAX_DELEGATED_ACTORS = 64;
/** Maximum UTF-8 byte length permitted for a serialized sync grant. */
export const SYNC_MAX_GRANT_BYTES = 16_384;
/** Maximum UTF-8 byte length permitted for sync grant metadata fields. */
export const SYNC_MAX_GRANT_META_BYTES = 4096;

/** Ed25519 signing identity paired with its `did:key` identifier. */
export interface SigningIdentity {
  readonly algorithm: 'Ed25519';
  readonly did: string;
  readonly privateKey: CryptoKey;
  readonly publicKey: CryptoKey;
  readonly signingPublicKey: string;
}

/** Scope filters selecting documents, rooms, spaces, or sensitivities under hold. */
export interface LegalHoldScope {
  readonly documents?: readonly string[];
  readonly rooms?: readonly string[];
  readonly sensitivity?: readonly string[];
  readonly spaces?: readonly string[];
  readonly [key: string]: unknown;
}

/** Options for issuing and signing a new legal hold record. */
export interface IssueLegalHoldOptions {
  readonly holdId: string;
  readonly issuedAt?: number;
  readonly issuer:
    | SigningIdentity
    | Readonly<{
        readonly did?: string;
        readonly privateKey?: CryptoKey;
        readonly signingKeyPair?: CryptoKeyPair;
        readonly [key: string]: unknown;
      }>;
  readonly matterId: string;
  readonly mode: 'compliance' | 'governance';
  readonly reason?: string;
  readonly releaseAuthorities?: readonly string[];
  readonly retainUntil: 'indefinite' | number;
  readonly scope: LegalHoldScope;
  readonly [key: string]: unknown;
}

/** Signed immutable legal hold record preventing deletion or compaction. */
export interface LegalHoldRecord {
  readonly holdHash: string;
  readonly holdId: string;
  readonly issuedAt: number;
  readonly issuer: string;
  readonly kind: 'legal-hold';
  readonly matterId: string;
  readonly mode: 'compliance' | 'governance';
  readonly reason?: string;
  readonly releaseAuthorities?: readonly string[];
  readonly retainUntil: 'indefinite' | number;
  readonly scope: LegalHoldScope;
  readonly sequence: number;
  readonly signature: string;
  readonly version: 1;
}

/** Union of legal hold creation, extension, and release ledger records. */
export type HoldLedgerRecord =
  | LegalHoldRecord
  | Readonly<{
      readonly holdId: string;
      readonly kind: 'legal-hold-extension' | 'legal-hold-release';
      readonly retainUntil?: 'indefinite' | number;
      readonly [key: string]: unknown;
    }>;

/** Exact actor ID or prefix rule allowed to act under a grant. */
export type SyncDelegatedActor =
  | string
  | Readonly<{
      readonly access?: SyncAccess;
      readonly actorId?: string;
      readonly prefix?: string;
      readonly [key: string]: unknown;
    }>;

/** Filter predicate or descriptor targeting specific peers during room broadcast. */
export type SyncBroadcastMatch =
  | ((grant: SyncGrant, peerId: string) => boolean)
  | Readonly<{
      readonly actor?: string;
      readonly actorId?: string;
      readonly peer?: string;
      readonly peerId?: string;
      readonly room?: string;
    }>;

/** Outcome returned after updating, resetting, or migrating a stored sync room. */
export type SyncRoomUpdateResult =
  | Readonly<{
      accepted?: boolean;
      committed?: WireEnvelopeV4;
      ok: true;
      revision?: number;
      room: StoredRoom;
    }>
  | Readonly<{
      accepted?: boolean;
      actual?: StoredRoom | null;
      ok: false;
      reason: 'legal-hold' | (string & {});
      revision?: number;
    }>;

/** Audit event emitted when a sync room settles an admitted change. */
export interface SyncSettledEvent {
  readonly actor: string;
  readonly at: number;
  readonly change?: WireEnvelopeV4;
  readonly entryMeta?: Readonly<Record<string, unknown>>;
  readonly epoch: string;
  readonly hopDepth?: number;
  readonly origin?: string;
  readonly principal: string;
  readonly revision?: number;
  readonly room: string;
  readonly seq: number;
  readonly source: 'peer' | 'server';
  readonly status: 'accepted' | 'satisfied';
  readonly version: number;
  readonly writer: string;
}

/** Audit event emitted when a sync room refuses a join, run, or submit. */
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

/** Context passed to `onBeforeCompact` before trimming a room's history. */
export interface SyncBeforeCompactContext {
  readonly epoch: string;
  readonly floor: number;
  readonly room: string;
  readonly throughVersion: number;
}

/** Options controlling authentication, projection, and version lookup for `getDocument`. */
export interface SyncGetDocumentOptions {
  readonly grant?: SyncGrant;
  readonly headers?: Readonly<Record<string, string | undefined>>;
  readonly raw?: boolean;
  readonly token?: string;
  readonly version?: number;
}

/** Snapshot of a server room document with digest, epoch, schema, and version. */
export interface SyncDocumentSnapshot {
  readonly digest: string;
  readonly document: DocumentValue;
  readonly epoch: string;
  readonly projected?: true;
  readonly revision: number;
  readonly schema: string;
  readonly version: number;
}

/** Persisted step-log entry recording version, writer, and wire envelope. */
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

/** Persisted room state containing document value, revision, schema, and log. */
export interface StoredRoom {
  readonly at?: number;
  readonly document: DocumentValue;
  readonly epoch?: string;
  readonly log: readonly WireEnvelopeV4[];
  readonly revision: number;
  readonly room: string;
  readonly schema: string;
  readonly schemaIdentity: SchemaIdentity | null;
  readonly schemaIdentityState?: 'corrupt';
  readonly version?: number;
}

/** Versioned document checkpoint stored by a `SyncStorage` backend. */
export interface SyncCheckpointRecord {
  readonly at: number;
  readonly document: DocumentValue;
  readonly version: number;
}

/** Persistence contract backing rooms, step logs, snapshots, and checkpoints. */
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
  readonly load: (room: string, create?: any) => Promise<StoredRoom>;
  readonly loadCheckpoint?: (
    room: string
  ) => Promise<SyncCheckpointRecord | null>;
  readonly loadRoom?: (room: string) => Promise<StoredRoom | null>;
  readonly loadStepsSince?: (
    room: string,
    sinceRevision: number
  ) => Promise<readonly WireEnvelopeV4[]>;
  readonly peek: (room: string) => Promise<StoredRoom | null>;
  readonly readSnapshot: (
    room: string,
    version?: number
  ) => Promise<Readonly<{
    readonly document: DocumentValue;
    readonly room: StoredRoom;
    readonly version: number;
  }> | null>;
  readonly reset: (
    room: string,
    create?: any,
    expected?: any
  ) => Promise<SyncRoomUpdateResult>;
  readonly saveCheckpoint?: (
    room: string,
    checkpoint: SyncCheckpointRecord
  ) => Promise<void>;
  readonly saveRoom?: (stored: StoredRoom) => Promise<void>;
  readonly updateSchema: (
    room: string,
    update?: any
  ) => Promise<SyncRoomUpdateResult>;
}

/** Minimal server-side socket interface for sending frames and closing connections. */
export interface SyncSocket {
  readonly close: (code?: number, reason?: string) => void;
  readonly send: (frame: string) => void;
}

/** Active server connection handle receiving inbound wire frames until closed. */
export interface SyncServerConnection {
  readonly close: () => void;
  readonly receive: (frame: string) => Promise<void>;
}

/** Connected peer metadata returned by `SyncServer.listPeers`. */
export interface SyncPeerInfo {
  readonly actor: string;
  readonly grant: SyncGrant;
  readonly id: string;
  readonly peerId: string;
  readonly room: string;
}

/** Filter matching connected peers by actor ID or peer ID. */
export interface SyncDisconnectFilter {
  readonly actor?: string;
  readonly peerId?: string;
}

/** Generic server sync connection descriptor with optional grant and transport hooks. */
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

/** Direct in-process peer connection registered on a `SyncServer` room. */
export interface SyncPeerConnection {
  readonly close: (code?: number, reason?: string) => void;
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

/** Per-call authorization, headers, and optimistic-concurrency options for server methods. */
export interface SyncServerCallOptions extends SyncAdmitCallOptions {
  readonly headers?: Readonly<Record<string, string | undefined>>;
  readonly ifHead?: any;
  readonly peerId?: string;
  readonly token?: string;
}

/** Configuration options for creating a multi-room `SyncServer`. */
export interface SyncServerOptions extends SyncServerRoomOptions {
  readonly authorize?: (
    request: SyncRequest
  ) => Promise<SyncGrant | null> | SyncGrant | null;
  readonly documentId?: string;
  readonly editor?: () => Editor;
  readonly initialValue?: DocumentValue;
  readonly migrate?: (ctx: {
    readonly document: DocumentValue;
    readonly from?: any;
  }) => DocumentValue | Promise<DocumentValue>;
  readonly onAdmit?: SyncServerRoomOptions['admit'];
  readonly onBeforeCompact?: (
    context: SyncBeforeCompactContext
  ) => Promise<boolean | void> | boolean | void;
  readonly onError?: (error: unknown) => void;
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

/** Result returned by `SyncServer.run` indicating committed value or refusal receipt. */
export type SyncServerRunResult<T = unknown> =
  | Readonly<{
      epoch: string;
      ok: true;
      receipt?: any;
      value: T;
      version: number;
    }>
  | Readonly<{
      ok: false;
      receipt: any;
    }>;

/** Authoritative multi-room sync server managing connections, admission, storage, and holds. */
export interface SyncServer<_TEditor = unknown> {
  readonly admit: (
    room: string,
    envelope: WireEnvelopeV4,
    options?: SyncServerCallOptions
  ) => Promise<SyncAdmitResult>;
  readonly applyHoldRecord: (
    room: string,
    record: HoldLedgerRecord,
    options?: Readonly<{ now?: number }>
  ) => Promise<
    Readonly<{ records: readonly HoldLedgerRecord[]; room: string }>
  >;
  readonly authorize?: (
    request: SyncRequest
  ) => Promise<SyncGrant | null> | SyncGrant | null;
  readonly broadcast: {
    (
      room: string,
      event: Readonly<{
        readonly name: string;
        readonly payload?: unknown;
        readonly [key: string]: unknown;
      }>,
      match?: SyncBroadcastMatch
    ): Promise<void>;
    (
      match: Readonly<{ readonly actorId?: string; readonly room: string }>,
      envelope: WireEnvelopeV4
    ): number;
  };
  readonly close: () => void;
  readonly connect: {
    (conn: SyncPeerConnection): () => void;
    (socket: SyncSocket, request: SyncRequest): SyncServerConnection;
  };
  readonly disconnect: (
    roomOrPeerId: string,
    filter?: SyncDisconnectFilter | ((grant: SyncGrant) => boolean)
  ) => Promise<number>;
  readonly evictRoom: (roomId: string) => void;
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
  readonly run: <T = unknown>(
    room: string,
    grantOrOptions: SyncGrant | SyncServerCallOptions,
    fn: (view: Editor) => Promise<T> | T,
    options?: SyncServerCallOptions
  ) => Promise<SyncServerRunResult<T>>;
  readonly setPresence: (
    room: string,
    grant: SyncGrant | SyncServerCallOptions,
    payload: unknown,
    options?: Readonly<Record<string, unknown>>
  ) => Promise<void>;
  readonly update: (
    room: string,
    grantOrOptions: SyncGrant | SyncServerCallOptions,
    fn: (tx: Transaction, editor: Editor) => void,
    options?: SyncServerCallOptions
  ) => Promise<ServerAdmissionResult>;
  readonly updateGrant: (
    room: string,
    match: SyncDisconnectFilter,
    grant: SyncGrant
  ) => Promise<number>;
}

/** Request parameters for opening an in-process loopback sync transport. */
export interface LoopbackTransportRequest {
  readonly headers?: Readonly<Record<string, string | undefined>>;
  readonly room: string;
  readonly token?: string | (() => SyncTokenResult | Promise<SyncTokenResult>);
}

interface PendingGrantUpdate {
  readonly actor?: string;
  readonly grant: SyncGrant;
}

export interface RegisteredPeer {
  actorId?: string;
  authorized: boolean;
  authPromise?: Promise<void>;
  closed: boolean;
  readonly conn: SyncPeerConnection;
  grant: SyncGrant | undefined;
  lastCanonicalDoc?: DocumentValue;
  lastProjectedDoc?: DocumentValue;
  lastProjectionToken?: string;
  pendingAuthorization?: { retry: boolean };
  pendingGrantUpdates?: PendingGrantUpdate[];
}

export type RoomPresenceEntry = Readonly<{
  readonly actor: string;
  readonly leaseId: string;
  readonly payload: PresencePayload;
  readonly sender?: { lens: EditorLensPort | null };
}>;

export function isThenable(value: unknown): value is PromiseLike<unknown> {
  return (
    value !== null &&
    (typeof value === 'object' || typeof value === 'function') &&
    typeof (value as { then?: unknown }).then === 'function'
  );
}

export function isValidGrant(grant: unknown): grant is SyncGrant {
  if (!grant || typeof grant !== 'object') return false;
  const g = grant as Record<string, unknown>;
  return (
    typeof g.actor === 'string' &&
    g.actor.length > 0 &&
    (g.access === 'edit' || g.access === 'read' || g.access === 'suggest')
  );
}

export function isGrantScopeActive(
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

export function isActiveGrant(
  grant: unknown,
  roomName: string,
  now = Date.now()
): grant is SyncGrant {
  return isValidGrant(grant) && isGrantScopeActive(grant, roomName, now);
}

export function isActivePeer(peer: RegisteredPeer, roomName: string): boolean {
  return (
    peer.authorized &&
    !peer.closed &&
    isGrantScopeActive(peer.grant, roomName, Date.now())
  );
}

export function safeCloseConn(
  conn: { readonly close: (code?: number, reason?: string) => void },
  code?: number,
  reason?: string
): void {
  try {
    conn.close(code, reason);
  } catch {
    // Ignore close callback errors
  }
}
