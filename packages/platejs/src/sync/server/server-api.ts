import {
  applyStep,
  AuthoredPolicyPort,
  cloneValue,
  contributionFacet,
  createEditor,
  type Descendant,
  type CompiledSchema,
  type DocumentValue,
  type Editor,
  type EditorAdmissionCheck,
  type EditorLensPort,
  type ElementNode,
  facet,
  getNodeAt,
  getNodeAtDoc,
  hasPlugin,
  isElementNode,
  isTextNode,
  type Path,
  sameValue,
  type SchemaIdentity,
  type Step,
  type Transaction,
  valueGet,
  valueReplace,
} from '../../core';
import { cloneDocument } from '../../core/clone';
import { EDITOR_INTERNALS } from '../../core/commit-pipeline';
import {
  allowSuggestedInk,
  isPluginDigitization,
} from '../../core/ink-admission';
import type {
  SyncPresenceMeta,
  SyncRemoteCursor,
  SyncRoomEvent,
  SyncStatus,
  SyncStoppedReason,
  SyncTokenResult,
  SyncTransport,
  SyncTransportConnectOptions,
} from '../compat-contracts';
import {
  encodeInjectiveFields,
  getSubtle,
  sha256HexFields,
  signEd25519,
  toBase64Url,
} from '../local/crypto';
import { buildDocumentDiffSteps } from '../ot-primitives';
import type { WireEnvelopeV4 } from '../wire';
import { canonicalAuditChange, resolveDelegatedActorGrant } from './audit';
import {
  parsePresence,
  type PresencePayload,
  projectPresenceSelection,
} from './presence';
import {
  bindServerDigitizations,
  isTrustedSyncRoomGrant,
  redactWireEnvelope,
  type SyncAdmitResult,
  SyncServerRoom,
  trustSyncRoomGrant,
} from './room';
import type {
  ServerAdmissionResult,
  SyncAccess,
  SyncAdmitCallOptions,
  SyncGrant,
  SyncLensContext,
  SyncRequest,
  SyncServerRoomOptions,
} from './types';

export type { SyncAdmitResult } from './room';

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

/** Generates an Ed25519 `SigningIdentity` with `did:key` and base64url public key. */
export async function generateSigningIdentity(
  options: Readonly<{ extractable?: boolean }> = {}
): Promise<SigningIdentity> {
  const subtle = getSubtle();
  const extractable = options.extractable ?? false;
  const keyPair = await subtle.generateKey('Ed25519', extractable, [
    'sign',
    'verify',
  ]);
  const raw = new Uint8Array(await subtle.exportKey('raw', keyPair.publicKey));
  const signingPublicKey = toBase64Url(raw);
  const did = `did:key:z${signingPublicKey}`;
  return Object.freeze({
    algorithm: 'Ed25519' as const,
    did,
    privateKey: keyPair.privateKey,
    publicKey: keyPair.publicKey,
    signingPublicKey,
  });
}

/** Creates and signs a frozen v1 legal hold record for retention enforcement. */
export async function issueLegalHold(
  options: IssueLegalHoldOptions
): Promise<LegalHoldRecord> {
  if (typeof options.holdId !== 'string' || options.holdId.length === 0) {
    throw new TypeError('issueLegalHold requires a valid holdId.');
  }
  if (typeof options.matterId !== 'string' || options.matterId.length === 0) {
    throw new TypeError('issueLegalHold requires a valid matterId.');
  }
  if (options.mode !== 'compliance' && options.mode !== 'governance') {
    throw new TypeError(
      'issueLegalHold mode must be "compliance" or "governance".'
    );
  }
  const issuedAt = options.issuedAt ?? Date.now();
  if (!Number.isFinite(issuedAt) || issuedAt <= 0) {
    throw new TypeError(
      'issueLegalHold issuedAt must be a positive timestamp.'
    );
  }
  if (
    options.retainUntil !== 'indefinite' &&
    (!Number.isFinite(options.retainUntil) || options.retainUntil < issuedAt)
  ) {
    throw new TypeError(
      'issueLegalHold retainUntil must be "indefinite" or a timestamp >= issuedAt.'
    );
  }

  const issuerDid =
    typeof options.issuer.did === 'string' && options.issuer.did.length > 0
      ? options.issuer.did
      : 'did:key:anonymous';
  const privateKey =
    options.issuer.privateKey ??
    ('signingKeyPair' in options.issuer
      ? options.issuer.signingKeyPair?.privateKey
      : undefined);
  const scopeCopy = cloneValue(options.scope);
  const holdHash = await sha256HexFields([
    'legal-hold-v1',
    options.holdId,
    options.matterId,
    options.mode,
    String(issuedAt),
    String(options.retainUntil),
    issuerDid,
    JSON.stringify(scopeCopy),
  ]);
  const signature = privateKey
    ? await signEd25519(
        privateKey,
        encodeInjectiveFields(['legal-hold-sig-v1', holdHash])
      )
    : '';

  return Object.freeze({
    holdHash,
    holdId: options.holdId,
    issuedAt,
    issuer: issuerDid,
    kind: 'legal-hold' as const,
    matterId: options.matterId,
    mode: options.mode,
    ...(options.reason !== undefined ? { reason: options.reason } : {}),
    ...(options.releaseAuthorities !== undefined
      ? { releaseAuthorities: Object.freeze([...options.releaseAuthorities]) }
      : {}),
    retainUntil: options.retainUntil,
    scope: scopeCopy,
    sequence: 1,
    signature,
    version: 1 as const,
  });
}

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

/** Creates an in-memory `SyncStorage` implementation for tests and local servers. */
export function memoryStorage(): SyncStorage {
  const rooms = new Map<string, StoredRoom>();
  const makeDefaultRoom = (room: string, create?: any): StoredRoom => {
    const raw = typeof create === 'function' ? create() : create;
    return {
      at: Date.now(),
      document: cloneDocument(raw?.document ?? { children: [] }),
      epoch: typeof raw?.epoch === 'string' ? raw.epoch : 'epoch-1',
      log: Array.isArray(raw?.log) ? cloneValue(raw.log) : [],
      revision: typeof raw?.revision === 'number' ? raw.revision : 0,
      room,
      schema: typeof raw?.schema === 'string' ? raw.schema : 'vnext',
      schemaIdentity:
        raw?.schemaIdentity !== undefined ? raw.schemaIdentity : null,
      version: typeof raw?.version === 'number' ? raw.version : 0,
    };
  };
  const normalizeRoom = (found: StoredRoom): StoredRoom => ({
    at: found.at ?? found.log.at(-1)?.timestamp ?? 0,
    document: cloneDocument(found.document),
    epoch: found.epoch ?? 'epoch-1',
    log: cloneValue(found.log),
    revision: found.revision,
    room: found.room,
    schema: found.schema ?? 'vnext',
    schemaIdentity: found.schemaIdentity ?? null,
    version: found.version ?? found.revision,
  });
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
          change: canonicalAuditChange(env),
          ...(env.entryMeta ? { entryMeta: cloneValue(env.entryMeta) } : {}),
          version: ver,
          writer: env.actorId,
        });
      }
      return Promise.resolve(out);
    },
    load: async (room, create) => {
      const existing = rooms.get(room);
      if (existing) return normalizeRoom(existing);
      const created = makeDefaultRoom(
        room,
        typeof create === 'function' ? await create() : create
      );
      rooms.set(room, normalizeRoom(created));
      return normalizeRoom(created);
    },
    loadRoom: (room) => {
      const found = rooms.get(room);
      return Promise.resolve(found ? normalizeRoom(found) : null);
    },
    peek: (room) => {
      const found = rooms.get(room);
      return Promise.resolve(found ? normalizeRoom(found) : null);
    },
    readSnapshot: (room) => {
      const found = rooms.get(room);
      if (!found) return Promise.resolve(null);
      const normalized = normalizeRoom(found);
      return Promise.resolve({
        document: cloneDocument(normalized.document ?? { children: [] }),
        room: normalized,
        version: normalized.version ?? normalized.revision,
      });
    },
    reset: async (room, create) => {
      const created = makeDefaultRoom(
        room,
        typeof create === 'function' ? await create() : create
      );
      rooms.set(room, normalizeRoom(created));
      return {
        ok: true,
        revision: created.revision,
        room: normalizeRoom(created),
      };
    },
    saveRoom: (stored) => {
      rooms.set(stored.room, normalizeRoom(stored));
      return Promise.resolve();
    },
    updateSchema: (room, update) => {
      const existing = rooms.get(room);
      if (!existing) {
        return Promise.resolve({ actual: null, ok: false, reason: 'missing' });
      }
      const next: StoredRoom = {
        ...existing,
        ...(update?.document
          ? { document: cloneDocument(update.document) }
          : {}),
        ...(typeof update?.schema === 'string'
          ? { schema: update.schema }
          : {}),
        ...(update?.schemaIdentity !== undefined
          ? { schemaIdentity: update.schemaIdentity }
          : {}),
      };
      rooms.set(room, normalizeRoom(next));
      return Promise.resolve({
        ok: true,
        revision: next.revision,
        room: normalizeRoom(next),
      });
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
  lastCanonicalDoc?: DocumentValue;
  lastProjectedDoc?: DocumentValue;
  lastProjectionToken?: string;
  pendingGrantUpdates?: PendingGrantUpdate[];
  pendingAuthorization?: { retry: boolean };
}

interface MaskedSpan {
  readonly cEnd: number;
  readonly cStart: number;
  readonly pEnd: number;
  readonly pStart: number;
}

interface MaskDiffToken {
  readonly end: number;
  readonly start: number;
  readonly text: string;
}

const MASK_TOKEN_RE = /\[[^\]\s]+\]|\s+|[\p{L}\p{N}_]+|([^\s\p{L}\p{N}_])\1*/gu;
const BRACKET_PLACEHOLDER_RE = /^\[[^\]\s]+\]$/;

function tokenizeForMaskDiff(text: string): MaskDiffToken[] {
  const tokens: MaskDiffToken[] = [];
  MASK_TOKEN_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = MASK_TOKEN_RE.exec(text)) !== null) {
    tokens.push({
      end: match.index + match[0].length,
      start: match.index,
      text: match[0],
    });
  }
  return tokens;
}

function refineMaskedSpan(
  canonicalText: string,
  projectedText: string,
  cStart: number,
  cEnd: number,
  pStart: number,
  pEnd: number
): MaskedSpan | null {
  if (cStart === cEnd && pStart === pEnd) return null;
  if (BRACKET_PLACEHOLDER_RE.test(projectedText.slice(pStart, pEnd))) {
    return { cEnd, cStart, pEnd, pStart };
  }
  const minLen = Math.min(cEnd - cStart, pEnd - pStart);
  let pref = 0;
  while (
    pref < minLen &&
    canonicalText.charCodeAt(cStart + pref) ===
      projectedText.charCodeAt(pStart + pref)
  ) {
    pref += 1;
  }
  let suff = 0;
  const maxSuff = minLen - pref;
  while (
    suff < maxSuff &&
    canonicalText.charCodeAt(cEnd - 1 - suff) ===
      projectedText.charCodeAt(pEnd - 1 - suff)
  ) {
    suff += 1;
  }
  const nextCStart = cStart + pref;
  const nextCEnd = cEnd - suff;
  const nextPStart = pStart + pref;
  const nextPEnd = pEnd - suff;
  if (nextCStart === nextCEnd && nextPStart === nextPEnd) return null;
  return {
    cEnd: nextCEnd,
    cStart: nextCStart,
    pEnd: nextPEnd,
    pStart: nextPStart,
  };
}

function computeMaskedSpans(
  canonicalText: string,
  projectedText: string
): MaskedSpan[] {
  const cTokens = tokenizeForMaskDiff(canonicalText);
  const pTokens = tokenizeForMaskDiff(projectedText);
  const minTok = Math.min(cTokens.length, pTokens.length);
  let prefTok = 0;
  while (prefTok < minTok && cTokens[prefTok].text === pTokens[prefTok].text) {
    prefTok += 1;
  }
  let suffTok = 0;
  const maxSuffTok = minTok - prefTok;
  while (
    suffTok < maxSuffTok &&
    cTokens[cTokens.length - 1 - suffTok].text ===
      pTokens[pTokens.length - 1 - suffTok].text
  ) {
    suffTok += 1;
  }

  const cMidStart = prefTok;
  const cMidEnd = cTokens.length - suffTok;
  const pMidStart = prefTok;
  const pMidEnd = pTokens.length - suffTok;
  const m = cMidEnd - cMidStart;
  const n = pMidEnd - pMidStart;
  const cBase =
    cMidStart < cTokens.length
      ? cTokens[cMidStart].start
      : canonicalText.length;
  const cLimit = cMidEnd === cMidStart ? cBase : cTokens[cMidEnd - 1].end;
  const pBase =
    pMidStart < pTokens.length
      ? pTokens[pMidStart].start
      : projectedText.length;
  const pLimit = pMidEnd === pMidStart ? pBase : pTokens[pMidEnd - 1].end;

  if (m === 0 || n === 0 || m * n > 250_000) {
    const single = refineMaskedSpan(
      canonicalText,
      projectedText,
      cBase,
      cLimit,
      pBase,
      pLimit
    );
    return single ? [single] : [];
  }

  const cols = n + 1;
  const dp = new Int32Array((m + 1) * cols);
  for (let i = m - 1; i >= 0; i -= 1) {
    const cText = cTokens[cMidStart + i].text;
    const row = i * cols;
    const nextRow = (i + 1) * cols;
    for (let j = n - 1; j >= 0; j -= 1) {
      if (cText === pTokens[pMidStart + j].text) {
        dp[row + j] = dp[nextRow + j + 1] + 1;
      } else {
        const down = dp[nextRow + j];
        const right = dp[row + j + 1];
        dp[row + j] = down >= right ? down : right;
      }
    }
  }

  const spans: MaskedSpan[] = [];
  let i = 0;
  let j = 0;
  let curCStart = cBase;
  let curPStart = pBase;
  while (i < m && j < n) {
    if (cTokens[cMidStart + i].text === pTokens[pMidStart + j].text) {
      const cTok = cTokens[cMidStart + i];
      const pTok = pTokens[pMidStart + j];
      if (curCStart < cTok.start || curPStart < pTok.start) {
        const span = refineMaskedSpan(
          canonicalText,
          projectedText,
          curCStart,
          cTok.start,
          curPStart,
          pTok.start
        );
        if (span) spans.push(span);
      }
      curCStart = cTok.end;
      curPStart = pTok.end;
      i += 1;
      j += 1;
    } else if (dp[(i + 1) * cols + j] >= dp[i * cols + j + 1]) {
      i += 1;
    } else {
      j += 1;
    }
  }
  if (curCStart < cLimit || curPStart < pLimit) {
    const span = refineMaskedSpan(
      canonicalText,
      projectedText,
      curCStart,
      cLimit,
      curPStart,
      pLimit
    );
    if (span) spans.push(span);
  }
  return spans;
}

function liftProjectedOffset(
  canonicalText: string,
  projectedText: string,
  offset: number,
  deleteLength = 0
): { readonly offset: number; readonly ok: true } | { readonly ok: false } {
  if (canonicalText === projectedText) {
    return { offset, ok: true };
  }
  const spans = computeMaskedSpans(canonicalText, projectedText);
  const delEnd = offset + deleteLength;
  let delta = 0;

  for (const span of spans) {
    if (deleteLength > 0) {
      if (offset < span.pEnd && delEnd > span.pStart) {
        return { ok: false };
      }
    } else if (offset > span.pStart && offset < span.pEnd) {
      return { ok: false };
    }

    if (offset < span.pStart) {
      break;
    }
    if (offset === span.pStart) {
      if (span.pStart === span.pEnd && deleteLength > 0) {
        delta += span.cEnd - span.cStart;
        continue;
      }
      break;
    }
    delta += span.cEnd - span.cStart - (span.pEnd - span.pStart);
  }

  return { offset: Math.max(0, offset + delta), ok: true };
}

function liftProjectedStepsToCanonical(
  projectedDoc: DocumentValue,
  canonicalDoc: DocumentValue,
  rawSteps: readonly Step[]
):
  | { readonly ok: true; readonly steps: readonly Step[] }
  | { readonly ok: false; readonly reason: string } {
  const rootMappers = new Map<
    string,
    {
      readonly cNodes: readonly Descendant[];
      readonly mapPath: (path: readonly number[]) => number[];
      readonly mapTopIndex: (pIdx: number) => number;
      readonly pNodes: readonly Descendant[];
    }
  >();

  const getRootMapper = (root?: string) => {
    const key = !root || root === 'main' ? 'main' : root;
    const cached = rootMappers.get(key);
    if (cached) return cached;
    const pNodes =
      key === 'main'
        ? projectedDoc.children
        : projectedDoc.roots && Object.hasOwn(projectedDoc.roots, key)
          ? projectedDoc.roots[key]
          : undefined;
    const cNodes =
      key === 'main'
        ? canonicalDoc.children
        : canonicalDoc.roots && Object.hasOwn(canonicalDoc.roots, key)
          ? canonicalDoc.roots[key]
          : undefined;
    if (!pNodes || !cNodes) return null;
    const canIndexById = new Map<string, number>();
    for (let i = 0; i < cNodes.length; i += 1) {
      const node = cNodes[i] as Record<string, unknown>;
      if (typeof node?.id === 'string' && node.id.length > 0) {
        canIndexById.set(node.id, i);
      }
    }
    const mapTopIndex = (pIdx: number): number => {
      const pNode = pNodes[pIdx] as Record<string, unknown> | undefined;
      const mappedIdx =
        typeof pNode?.id === 'string' ? canIndexById.get(pNode.id) : undefined;
      return mappedIdx !== undefined ? mappedIdx : pIdx;
    };
    const mapPath = (path: readonly number[]): number[] =>
      path.length === 0 ? [] : [mapTopIndex(path[0]), ...path.slice(1)];
    const mapper = { cNodes, mapPath, mapTopIndex, pNodes };
    rootMappers.set(key, mapper);
    return mapper;
  };

  const lifted: Step[] = [];
  for (const step of rawSteps) {
    if (step.kind === 'spliceText') {
      const mapper = getRootMapper(step.root);
      if (!mapper) {
        lifted.push(step);
        continue;
      }
      const cPath = mapper.mapPath(step.path);
      const pLeaf = getNodeAt(mapper.pNodes, step.path);
      const cLeaf = getNodeAt(mapper.cNodes, cPath);
      if (pLeaf && isTextNode(pLeaf) && cLeaf && isTextNode(cLeaf)) {
        const mapped = liftProjectedOffset(
          cLeaf.text,
          pLeaf.text,
          step.offset,
          step.removed.length
        );
        if (!mapped.ok) return { ok: false, reason: 'grant' };
        lifted.push({ ...step, offset: mapped.offset, path: cPath });
        continue;
      }
      lifted.push({ ...step, path: cPath });
      continue;
    }
    if (
      step.kind === 'recordOp' &&
      step.collection === 'suggestions' &&
      step.next &&
      typeof step.next === 'object' &&
      !Array.isArray(step.next)
    ) {
      const sug = step.next as Record<string, unknown>;
      if (Array.isArray(sug.path) && typeof sug.offset === 'number') {
        const sugRoot = typeof sug.root === 'string' ? sug.root : undefined;
        const mapper = getRootMapper(sugRoot);
        if (mapper) {
          const pPath = sug.path as number[];
          const cPath = mapper.mapPath(pPath);
          const pLeaf = getNodeAt(mapper.pNodes, pPath);
          const cLeaf = getNodeAt(mapper.cNodes, cPath);
          let nextOffset = sug.offset;
          if (pLeaf && isTextNode(pLeaf) && cLeaf && isTextNode(cLeaf)) {
            const delLen =
              sug.kind === 'delete' && typeof sug.text === 'string'
                ? sug.text.length
                : 0;
            const mapped = liftProjectedOffset(
              cLeaf.text,
              pLeaf.text,
              sug.offset,
              delLen
            );
            if (!mapped.ok) return { ok: false, reason: 'grant' };
            nextOffset = mapped.offset;
          }
          lifted.push({
            ...step,
            next: {
              ...sug,
              offset: nextOffset,
              path: cPath,
            },
          });
          continue;
        }
      }
    }
    if (
      step.kind === 'setProps' ||
      step.kind === 'setLeafMarks' ||
      step.kind === 'splitNode' ||
      step.kind === 'joinNodes'
    ) {
      const mapper = getRootMapper(step.root);
      lifted.push(mapper ? { ...step, path: mapper.mapPath(step.path) } : step);
      continue;
    }
    if (step.kind === 'moveNode') {
      const fromMapper = getRootMapper(step.fromRoot);
      const toMapper = getRootMapper(step.toRoot);
      lifted.push({
        ...step,
        from: fromMapper ? fromMapper.mapPath(step.from) : step.from,
        to: toMapper ? toMapper.mapPath(step.to) : step.to,
      });
      continue;
    }
    if (step.kind === 'spliceChildren') {
      const mapper = getRootMapper(step.root);
      if (!mapper) {
        lifted.push(step);
        continue;
      }
      if (step.path.length === 0) {
        const cIdx =
          step.index < mapper.pNodes.length
            ? mapper.mapTopIndex(step.index)
            : mapper.cNodes.length;
        lifted.push({ ...step, index: cIdx });
      } else {
        lifted.push({ ...step, path: mapper.mapPath(step.path) });
      }
      continue;
    }
    lifted.push(step);
  }
  return { ok: true, steps: lifted };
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

function isActivePeer(peer: RegisteredPeer, roomName: string): boolean {
  return (
    peer.authorized &&
    !peer.closed &&
    isGrantScopeActive(peer.grant, roomName, Date.now())
  );
}

function safeCloseConn(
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
    if (!projectRead || grant.access !== 'read') return baseLens;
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

const SERVER_LOCK_EXEMPTION_TAG = Symbol.for(
  'platejs.vnext.lock.writeExemption'
);

interface ServerLockExemptionSpec {
  readonly [SERVER_LOCK_EXEMPTION_TAG]?: true;
  readonly allow?: (ctx: {
    readonly element: ElementNode;
    readonly modifications: Readonly<Record<string, unknown>>;
    readonly path: Path;
    readonly root?: string;
  }) => boolean;
  readonly properties?: readonly string[];
}

function isServerNodeLocked(node: Descendant | null | undefined): boolean {
  return Boolean(
    node &&
    isElementNode(node) &&
    (node as { readonly locked?: unknown }).locked === true
  );
}

function serverTreeHasLocked(nodes: readonly Descendant[]): boolean {
  for (const node of nodes) {
    if (!isElementNode(node)) continue;
    if (isServerNodeLocked(node) || serverTreeHasLocked(node.children)) {
      return true;
    }
  }
  return false;
}

function isServerNamedRootLocked(
  doc: DocumentValue,
  rootName: string | undefined,
  visited = new Set<string>()
): boolean {
  if (!rootName || rootName === 'main') return false;
  if (visited.has(rootName)) return false;
  visited.add(rootName);

  const searchNodes = (
    nodes: readonly Descendant[],
    ancestorLocked: boolean,
    ownerRoot?: string
  ): boolean => {
    for (const node of nodes) {
      if (!isElementNode(node)) continue;
      const lockedHere = ancestorLocked || isServerNodeLocked(node);
      const cr = (node as { readonly childRoots?: unknown }).childRoots;
      if (cr && typeof cr === 'object' && !Array.isArray(cr)) {
        for (const refKey of Object.values(cr as Record<string, unknown>)) {
          if (refKey === rootName) {
            if (lockedHere) return true;
            if (ownerRoot && isServerNamedRootLocked(doc, ownerRoot, visited)) {
              return true;
            }
          }
        }
      }
      if (
        node.children.length > 0 &&
        searchNodes(node.children, lockedHere, ownerRoot)
      ) {
        return true;
      }
    }
    return false;
  };

  if (searchNodes(doc.children, false, undefined)) return true;
  if (doc.roots) {
    for (const [rKey, rNodes] of Object.entries(doc.roots)) {
      if (!Array.isArray(rNodes)) continue;
      if (searchNodes(rNodes, false, rKey)) return true;
    }
  }
  return false;
}

function hasServerLockedAncestor(
  doc: DocumentValue,
  path: Path,
  root: string | undefined,
  strictlyAbove = false
): boolean {
  const docRoot = root === 'main' ? undefined : root;
  if (docRoot && isServerNamedRootLocked(doc, docRoot)) return true;
  const limit = strictlyAbove ? path.length - 1 : path.length;
  for (let depth = 1; depth <= limit; depth += 1) {
    if (isServerNodeLocked(getNodeAtDoc(doc, path.slice(0, depth), docRoot))) {
      return true;
    }
  }
  return false;
}

function isServerLockPropOnlyStep(
  step: Step
): step is Extract<Step, { readonly kind: 'setProps' }> {
  if (step.kind !== 'setProps') return false;
  const allKeys = new Set<string>([
    ...Object.keys(step.next),
    ...Object.keys(step.prev ?? {}),
  ]);
  return allKeys.size === 1 && allKeys.has('locked');
}

function isServerSetPropsExempt(
  step: Extract<Step, { readonly kind: 'setProps' }>,
  targetNode: Descendant | null | undefined,
  exemptions: readonly ServerLockExemptionSpec[]
): boolean {
  if (!targetNode || !isElementNode(targetNode) || exemptions.length === 0) {
    return false;
  }
  const touched = new Set<string>([
    ...Object.keys(step.next),
    ...Object.keys(step.prev ?? {}),
  ]);
  if (touched.size === 0 || touched.has('locked')) return false;
  for (const ex of exemptions) {
    if (typeof ex.allow === 'function') {
      try {
        if (
          ex.allow({
            element: targetNode,
            modifications: step.next,
            path: step.path,
            root: step.root,
          })
        ) {
          return true;
        }
      } catch {
        // Ignore failing exemption predicates.
      }
    }
    if (Array.isArray(ex.properties) && ex.properties.length > 0) {
      const allowed = new Set(ex.properties);
      let ok = true;
      for (const k of touched) {
        if (!allowed.has(k)) {
          ok = false;
          break;
        }
      }
      if (ok) return true;
    }
  }
  return false;
}

function isServerNodePendingAuthoredInsert(
  node: Descendant | null | undefined
): boolean {
  if (!node || !isElementNode(node)) return false;
  const hasInsertMark = (target: Descendant): boolean => {
    const rec = target as Readonly<Record<string, unknown>>;
    const { authored } = rec;
    if (
      Array.isArray(authored) &&
      authored.some(
        (entry) =>
          entry &&
          typeof entry === 'object' &&
          ((entry as { readonly kind?: unknown }).kind === 'insert' ||
            (entry as { readonly kind?: unknown }).kind === 'block-insert')
      )
    ) {
      return true;
    }
    for (const key of Object.keys(rec)) {
      if (!key.startsWith('suggestion_')) continue;
      const val = rec[key];
      if (
        val &&
        typeof val === 'object' &&
        (val as { readonly type?: unknown }).type === 'insert'
      ) {
        return true;
      }
    }
    return false;
  };
  if (hasInsertMark(node)) {
    return true;
  }
  let sawText = false;
  let allTextInserted = true;
  const walk = (children: readonly Descendant[]): void => {
    for (const child of children) {
      if (isTextNode(child)) {
        if (child.text.length === 0) continue;
        sawText = true;
        if (!hasInsertMark(child)) {
          allTextInserted = false;
        }
      } else if (isElementNode(child) && !hasInsertMark(child)) {
        walk(child.children);
      }
    }
  };
  walk(node.children);
  return sawText && allTextInserted;
}

function evaluateServerLockPeerAdmission(
  ctx: {
    readonly before: DocumentValue;
    readonly grant?: SyncGrant;
    readonly steps: readonly Step[];
  },
  exemptions: readonly ServerLockExemptionSpec[]
): {
  readonly allow: false;
  readonly code: string;
  readonly reason: string;
} | null {
  const deny = () =>
    ({ allow: false, code: 'block-locked', reason: 'policy' }) as const;
  const { before, grant, steps } = ctx;
  const isSuggest = grant?.access === 'suggest';

  const nonSelectionSteps = steps.filter((s) => s.kind !== 'setSelection');
  if (nonSelectionSteps.length === 0) return null;

  // Suggest peers may never lock/unlock, insert locked nodes, or forge locked props.
  if (isSuggest) {
    for (const step of nonSelectionSteps) {
      if (
        step.kind === 'setProps' &&
        (Object.hasOwn(step.next, 'locked') ||
          Object.hasOwn(step.prev ?? {}, 'locked'))
      ) {
        return deny();
      }
      if (step.kind === 'spliceChildren' && serverTreeHasLocked(step.insert)) {
        return deny();
      }
      if (step.kind === 'recordOp' && step.collection === 'suggestions') {
        const nextRec = step.next as Record<string, unknown> | undefined;
        if (nextRec) {
          const recPath = Array.isArray(nextRec.path)
            ? (nextRec.path as Path)
            : null;
          const recRoot =
            typeof nextRec.root === 'string' ? nextRec.root : undefined;
          if (recPath && hasServerLockedAncestor(before, recPath, recRoot)) {
            return deny();
          }
          const propsObj =
            nextRec.props ??
            nextRec.nextProps ??
            nextRec.format ??
            nextRec.after;
          if (
            propsObj &&
            typeof propsObj === 'object' &&
            Object.hasOwn(propsObj, 'locked')
          ) {
            return deny();
          }
        }
      }
    }
  }

  const isPureLockToggle =
    !isSuggest && nonSelectionSteps.every(isServerLockPropOnlyStep);

  if (isPureLockToggle) {
    let curDoc = before;
    for (let i = 0; i < steps.length; i += 1) {
      const step = steps[i];
      if (!isServerLockPropOnlyStep(step)) continue;
      const docRoot = step.root === 'main' ? undefined : step.root;
      if (hasServerLockedAncestor(curDoc, step.path, docRoot, true)) {
        return deny();
      }
      if (step.next.locked === true) {
        const target = getNodeAtDoc(curDoc, step.path, docRoot);
        if (isServerNodePendingAuthoredInsert(target)) {
          return deny();
        }
      }
      if (i + 1 < steps.length) {
        curDoc = applyStep(curDoc, step);
      }
    }
    return null;
  }

  let curDoc = before;
  for (let i = 0; i < steps.length; i += 1) {
    const step = steps[i];
    if (step.kind === 'setSelection') continue;

    if (
      step.kind === 'setProps' &&
      (Object.hasOwn(step.next, 'locked') ||
        Object.hasOwn(step.prev ?? {}, 'locked'))
    ) {
      // Combined unlock/lock with other mutations in a peer submit is refused.
      return deny();
    }

    if (step.kind === 'moveNode') {
      const fromRoot = step.fromRoot === 'main' ? undefined : step.fromRoot;
      const toRoot = step.toRoot === 'main' ? undefined : step.toRoot;
      const movedNode = getNodeAtDoc(curDoc, step.from, fromRoot);
      if (
        hasServerLockedAncestor(curDoc, step.from, fromRoot) ||
        hasServerLockedAncestor(before, step.from, fromRoot) ||
        (movedNode &&
          isElementNode(movedNode) &&
          serverTreeHasLocked(movedNode.children))
      ) {
        return deny();
      }
      const toParent = step.to.slice(0, -1);
      if (
        (toRoot && isServerNamedRootLocked(curDoc, toRoot)) ||
        (toParent.length > 0 &&
          hasServerLockedAncestor(curDoc, toParent, toRoot))
      ) {
        return deny();
      }
    } else if (step.kind === 'rootOp') {
      const docRoot = step.root === 'main' ? undefined : step.root;
      if (docRoot && isServerNamedRootLocked(curDoc, docRoot)) return deny();
      const existing =
        step.root === 'main'
          ? curDoc.children
          : curDoc.roots && Object.hasOwn(curDoc.roots, step.root)
            ? curDoc.roots[step.root]
            : undefined;
      if (existing && serverTreeHasLocked(existing)) return deny();
    } else if (step.kind === 'recordOp') {
      if (step.collection === 'suggestions') {
        for (const rec of [
          step.next,
          before.records?.suggestions?.[step.id],
          curDoc.records?.suggestions?.[step.id],
        ]) {
          if (
            rec &&
            typeof rec === 'object' &&
            !Array.isArray(rec) &&
            Array.isArray((rec as { readonly path?: unknown }).path)
          ) {
            const sugPath = (rec as { readonly path: Path }).path;
            const sugRoot =
              typeof (rec as { readonly root?: unknown }).root === 'string'
                ? (rec as { readonly root: string }).root
                : undefined;
            if (hasServerLockedAncestor(curDoc, sugPath, sugRoot)) {
              return deny();
            }
          }
        }
      }
    } else if (step.kind === 'setProps') {
      const docRoot = step.root === 'main' ? undefined : step.root;
      const targetNode = getNodeAtDoc(curDoc, step.path, docRoot);
      const isIdOnly =
        Object.keys(step.next).length === 1 &&
        Object.hasOwn(step.next, 'id') &&
        (!step.prev || Object.keys(step.prev).every((k) => k === 'id'));
      if (
        !isIdOnly &&
        !isServerSetPropsExempt(step, targetNode, exemptions) &&
        (hasServerLockedAncestor(curDoc, step.path, docRoot) ||
          (targetNode &&
            isElementNode(targetNode) &&
            serverTreeHasLocked(targetNode.children)))
      ) {
        return deny();
      }
    } else if (step.kind === 'spliceChildren') {
      const docRoot = step.root === 'main' ? undefined : step.root;
      if (docRoot && isServerNamedRootLocked(curDoc, docRoot)) return deny();
      if (
        step.path.length > 0 &&
        hasServerLockedAncestor(curDoc, step.path, docRoot)
      ) {
        return deny();
      }
      if (step.removed.length > 0 && serverTreeHasLocked(step.removed)) {
        return deny();
      }
      for (let r = 0; r < step.removed.length; r += 1) {
        const remPath = [...step.path, step.index + r];
        if (hasServerLockedAncestor(curDoc, remPath, docRoot)) {
          return deny();
        }
      }
    } else if (step.kind === 'joinNodes') {
      const docRoot = step.root === 'main' ? undefined : step.root;
      const prevIdx = (step.path.at(-1) ?? 0) - 1;
      const prevPath =
        prevIdx >= 0 ? [...step.path.slice(0, -1), prevIdx] : null;
      if (
        hasServerLockedAncestor(curDoc, step.path, docRoot) ||
        (prevPath && hasServerLockedAncestor(curDoc, prevPath, docRoot))
      ) {
        return deny();
      }
      const target = getNodeAtDoc(curDoc, step.path, docRoot);
      if (
        target &&
        isElementNode(target) &&
        serverTreeHasLocked(target.children)
      ) {
        return deny();
      }
    } else if (step.kind === 'splitNode') {
      const docRoot = step.root === 'main' ? undefined : step.root;
      if (hasServerLockedAncestor(curDoc, step.path, docRoot)) return deny();
      const target = getNodeAtDoc(curDoc, step.path, docRoot);
      if (
        target &&
        isElementNode(target) &&
        serverTreeHasLocked(target.children.slice(step.position))
      ) {
        return deny();
      }
    } else if ('path' in step && Array.isArray(step.path)) {
      const docRoot =
        'root' in step && typeof step.root === 'string' && step.root !== 'main'
          ? step.root
          : undefined;
      if (hasServerLockedAncestor(curDoc, step.path, docRoot)) {
        return deny();
      }
    }

    if (i + 1 < steps.length) {
      curDoc = applyStep(curDoc, step);
    }
  }

  return null;
}

/** Creates a multi-room authoritative `SyncServer` with storage and admission hooks. */
export function createSyncServer<TEditor = unknown>(
  options: SyncServerOptions = {}
): SyncServer<TEditor> {
  const defaultRoom = options.documentId ?? options.room ?? 'default';
  const effectiveLensResolver = unifyLensResolver(
    options.lens,
    options.projectRead
  );
  let lockPolicyInit = false;
  let lockPolicyConfig: {
    readonly enabled: boolean;
    readonly exemptions: readonly ServerLockExemptionSpec[];
  } = { enabled: false, exemptions: [] };
  const getLockPolicyConfig = () => {
    if (lockPolicyInit) return lockPolicyConfig;
    lockPolicyInit = true;
    if (!options.editor) return lockPolicyConfig;
    try {
      const probe = options.editor();
      const hasLock = hasPlugin(probe, 'lock');
      const exemptions: ServerLockExemptionSpec[] = [];
      if (hasLock) {
        for (const item of facet(probe, contributionFacet)) {
          const val = item.value;
          if (
            val &&
            typeof val === 'object' &&
            (item.id === 'lock.writeExemption' ||
              (val as ServerLockExemptionSpec)[SERVER_LOCK_EXEMPTION_TAG] ===
                true)
          ) {
            exemptions.push(val);
          }
        }
      }
      probe.destroy();
      lockPolicyConfig = { enabled: hasLock, exemptions };
    } catch {
      lockPolicyConfig = { enabled: false, exemptions: [] };
    }
    return lockPolicyConfig;
  };
  const userAdmitHook = options.admit ?? options.onAdmit;
  const composedAdmitHook = options.editor
    ? (ctx: Parameters<NonNullable<SyncServerRoomOptions['admit']>>[0]) => {
        if (
          ctx.source !== 'server' &&
          !ctx.envelope?.encryptedPayload &&
          Array.isArray(ctx.steps) &&
          ctx.steps.length > 0
        ) {
          const cfg = getLockPolicyConfig();
          if (cfg.enabled) {
            const refused = evaluateServerLockPeerAdmission(
              {
                before: ctx.before,
                ...(ctx.grant ? { grant: ctx.grant } : {}),
                steps: ctx.steps,
              },
              cfg.exemptions
            );
            if (refused) return refused;
          }
        }
        return userAdmitHook ? userAdmitHook(ctx) : { allow: true as const };
      }
    : userAdmitHook;
  const roomOptions: SyncServerRoomOptions = {
    ...options,
    ...(composedAdmitHook ? { admit: composedAdmitHook } : {}),
    ...(effectiveLensResolver ? { lens: effectiveLensResolver } : {}),
  };
  const rooms = new Map<string, SyncServerRoom>();
  const roomEpochNums = new Map<string, number>();
  const roomEpochOverrides = new Map<string, string>();
  const loadedRooms = new Set<string>();
  const roomQueues = new Map<string, Promise<unknown>>();
  const connections = new Map<string, Map<string, RegisteredPeer>>();
  const roomHolds = new Map<string, HoldLedgerRecord[]>();
  const roomPresence = new Map<
    string,
    Map<
      string,
      Readonly<{
        readonly actor: string;
        readonly leaseId: string;
        readonly payload: PresencePayload;
        readonly sender?: { lens: EditorLensPort | null };
      }>
    >
  >();

  // The snapshot is shared only within one broadcast. Recheck each grant and
  // resolve its lens again on the next frame, even when the revision is unchanged.
  const presenceViews = new WeakMap<
    DocumentValue,
    WeakMap<EditorLensPort, DocumentValue>
  >();
  const presenceView = (value: DocumentValue, lens?: EditorLensPort | null) => {
    if (!lens) return value;
    let views = presenceViews.get(value);
    if (!views) {
      views = new WeakMap();
      presenceViews.set(value, views);
    }
    const cached = views.get(lens);
    if (cached) return cached;
    const projected = lens.projectValue(cloneDocument(value));
    views.set(lens, projected);
    return projected;
  };

  const deliverPresenceToPeer = (
    roomName: string,
    peer: RegisteredPeer,
    entry: { actor: string; leaseId: string; payload: PresencePayload | null },
    snapshot: () => { value: DocumentValue; revision: number },
    sender?: { lens: EditorLensPort | null }
  ): void => {
    if (!isActivePeer(peer, roomName)) return;
    const resolved = resolvePeerLens(peer, roomName);
    if (!resolved.allowed) return;

    const { actor, leaseId, payload } = entry;
    const projected = Boolean(sender?.lens || resolved.lens);
    let selection = payload?.selection;
    let version = payload?.version;
    if (payload && (projected || !sender)) {
      const { revision, value } = snapshot();
      version ??= revision;
      if (selection) {
        try {
          const source = presenceView(value, sender?.lens);
          const target = presenceView(value, resolved.lens);
          selection = projectPresenceSelection(selection, source, target);
          if (!selection) return;
        } catch {
          return;
        }
      }
    }
    const frame = payload
      ? {
          ...(projected ? {} : payload),
          actor,
          peer: leaseId,
          selection: projected ? (selection ?? null) : selection,
          version,
        }
      : { actor, peer: leaseId, removed: true, selection: null };
    try {
      peer.conn.send(`p:${JSON.stringify(frame)}`);
    } catch {
      evictPeer(roomName, peer, false);
    }
  };
  let serverClientSeq = 0;
  let socketPeerCounter = 0;

  const nextServerClientSeqFor = (
    room: SyncServerRoom,
    actorId: string
  ): number => {
    serverClientSeq = Math.max(
      serverClientSeq + 1,
      room.getNextClientSeqForActor(actorId)
    );
    return serverClientSeq;
  };

  const findActiveHold = (
    roomName: string,
    now = Date.now()
  ): LegalHoldRecord | null => {
    const records = roomHolds.get(roomName);
    if (!records || records.length === 0) return null;
    const holds = new Map<string, LegalHoldRecord>();
    const released = new Set<string>();
    for (const rec of records) {
      if (rec.kind === 'legal-hold') {
        holds.set(rec.holdId, rec);
      } else if (rec.kind === 'legal-hold-extension') {
        const existing = holds.get(rec.holdId);
        if (existing && rec.retainUntil !== undefined) {
          holds.set(rec.holdId, { ...existing, retainUntil: rec.retainUntil });
        }
      } else if (rec.kind === 'legal-hold-release') {
        released.add(rec.holdId);
      }
    }
    for (const hold of holds.values()) {
      if (released.has(hold.holdId)) continue;
      if (hold.retainUntil === 'indefinite' || hold.retainUntil > now) {
        return hold;
      }
    }
    return null;
  };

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

  let roomSchema: CompiledSchema | undefined;
  let cachedSchemaIdentityInit = false;
  let cachedSchemaIdentityValue: SchemaIdentity | null = null;
  const getCurrentSchemaIdentity = (): SchemaIdentity | null => {
    if (cachedSchemaIdentityInit) return cachedSchemaIdentityValue;
    cachedSchemaIdentityInit = true;
    if (options.editor) {
      try {
        const ed = options.editor();
        roomSchema = ed.state.schema;
        const id = ed.state.schema.identity();
        if (id && typeof id === 'object') {
          cachedSchemaIdentityValue = cloneValue(id);
        }
      } catch {
        cachedSchemaIdentityValue = null;
      }
    }
    return cachedSchemaIdentityValue;
  };

  const stampMissingBlockIds = (
    doc: DocumentValue,
    schema?: {
      readonly property?: (name: string) => unknown;
      readonly unknown?: unknown;
    }
  ): DocumentValue => {
    if (schema?.unknown === 'reject' && schema.property?.('id') === undefined) {
      return doc;
    }
    const claimed = new Set<string>();
    for (const child of doc.children) {
      if (isElementNode(child) && typeof child.id === 'string' && child.id) {
        claimed.add(child.id);
      }
    }
    let next = 1;
    let changed = false;
    const nextChildren = doc.children.map((child) => {
      if (!isElementNode(child)) return child;
      if (typeof child.id === 'string' && child.id.length > 0) return child;
      let id = `el_${next}`;
      next += 1;
      while (claimed.has(id)) {
        id = `el_${next}`;
        next += 1;
      }
      claimed.add(id);
      changed = true;
      return { ...child, id };
    });
    return changed ? { ...doc, children: nextChildren } : doc;
  };

  const createInitialDocument = (): DocumentValue => {
    if (options.initialValue) return cloneDocument(options.initialValue);
    if (options.editor) {
      try {
        const ed = options.editor();
        roomSchema = ed.state.schema;
        return stampMissingBlockIds(
          cloneDocument(valueGet(ed)),
          ed.state.schema
        );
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
      r = new SyncServerRoom(
        createInitialDocument(),
        {
          ...roomOptions,
          epoch: getRoomEpoch(resolved),
          room: resolved,
        },
        roomSchema
      );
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
        schema: 'vnext',
        schemaIdentity: null,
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
    roomName: string,
    persistSeed = false
  ): Promise<SyncServerRoom | null> => {
    if (loadedRooms.has(roomName)) return rooms.get(roomName) ?? null;
    if (options.storage) {
      const stored = persistSeed
        ? await options.storage.load(roomName, () => ({
            document: createInitialDocument(),
            epoch: getRoomEpoch(roomName),
            schema: 'vnext',
            schemaIdentity: getCurrentSchemaIdentity(),
            version: 0,
          }))
        : await loadStoredRoom(roomName);
      if (stored) {
        if (stored.schemaIdentityState === 'corrupt') {
          throw new Error(`corrupt-schema-identity in room "${roomName}"`);
        }
        let hydratedDoc = stored.document ?? createInitialDocument();
        const targetIdentity = getCurrentSchemaIdentity();
        if (
          targetIdentity &&
          !sameValue(stored.schemaIdentity, targetIdentity)
        ) {
          if (typeof options.migrate === 'function') {
            hydratedDoc = await options.migrate({
              document: cloneDocument(hydratedDoc),
              from: stored.schemaIdentity,
            });
          }
          if (typeof options.storage.updateSchema === 'function') {
            await options.storage.updateSchema(roomName, {
              document: hydratedDoc,
              schema: 'vnext',
              schemaIdentity: targetIdentity,
            });
          }
        }
        const epoch = syncHydratedEpoch(roomName, stored.epoch);
        const hydrated = new SyncServerRoom(
          hydratedDoc,
          {
            ...roomOptions,
            epoch,
            initialLog: stored.log,
            initialRevision: stored.revision,
            room: roomName,
          },
          roomSchema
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
    roomName: string,
    persistSeed = false
  ): Promise<SyncServerRoom> => {
    const hydrated = await hydrateRoomIfPresent(roomName, persistSeed);
    if (hydrated) return hydrated;
    const created = getRoom(roomName);
    loadedRooms.add(roomName);
    return created;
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
    afterDoc: DocumentValue | null,
    originPeerId?: string
  ): WireEnvelopeV4 | null => {
    if (!isActivePeer(peer, roomName)) return null;

    const resolved = resolvePeerLens(peer, roomName);
    if (!resolved.allowed) return null;
    const peerLens = resolved.lens;
    if (!peerLens) return cloneValue(committed);
    if (!beforeDoc || !afterDoc) {
      return redactWireEnvelope(committed, 'foreign-redacted');
    }
    try {
      const projBefore = peerLens.projectValue(cloneDocument(beforeDoc));
      const projAfter = peerLens.projectValue(cloneDocument(afterDoc));
      const projectedSteps = buildDocumentDiffSteps(projBefore, projAfter);
      if (projectedSteps.length > 0) {
        return {
          ...redactWireEnvelope(committed, 'self-ack-stripped'),
          ...(committed.entryMeta
            ? { entryMeta: cloneValue(committed.entryMeta) }
            : {}),
          steps: projectedSteps,
        };
      }
      const isSelfPeer =
        originPeerId !== undefined && peer.conn.id === originPeerId;
      if (!isSelfPeer) return null;
      return redactWireEnvelope(committed, 'self-ack-stripped');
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

  const emptySnapshot = (r: SyncServerRoom) => ({
    revision: r.getRevision(),
    value: { children: [] } as DocumentValue,
  });

  const buildPeerSnapshotOpts = (
    resolvedRoom: string,
    registeredPeer: RegisteredPeer,
    safeOpts: SyncServerCallOptions
  ): SyncAdmitCallOptions | null => {
    if (
      registeredPeer.closed ||
      !registeredPeer.authorized ||
      findRegisteredPeer(resolvedRoom, registeredPeer.conn.id) !==
        registeredPeer
    ) {
      return null;
    }
    const {
      grant: _droppedGrant,
      headers: _droppedHeaders,
      peerId: _droppedPeerId,
      token: _droppedToken,
      ...rest
    } = safeOpts;
    const lensPatch =
      !effectiveLensResolver && registeredPeer.conn.lens !== undefined
        ? { lens: registeredPeer.conn.lens }
        : {};
    if (registeredPeer.grant) {
      if (
        !isValidGrant(registeredPeer.grant) ||
        !isGrantScopeActive(registeredPeer.grant, resolvedRoom, Date.now())
      ) {
        return null;
      }
      return {
        ...rest,
        ...lensPatch,
        grant: registeredPeer.grant,
        room: resolvedRoom,
      };
    }
    if (options.authorize) return null;
    return { ...rest, ...lensPatch, room: resolvedRoom };
  };

  const getSnapshotAsync = (
    roomName?: string,
    callOpts?: SyncServerCallOptions
  ): Promise<{ readonly revision: number; readonly value: DocumentValue }> => {
    const resolvedRoom = resolveRoomName(roomName);
    const safeOpts = sanitizeCallOpts(callOpts);
    return enqueueRoom(resolvedRoom, async () => {
      const r = await ensureRoomLoaded(resolvedRoom);
      if (safeOpts?.peerId !== undefined) {
        const registeredPeer = findRegisteredPeer(
          resolvedRoom,
          safeOpts.peerId
        );
        if (!registeredPeer || registeredPeer.closed) return emptySnapshot(r);
        if (!registeredPeer.authorized && registeredPeer.authPromise) {
          await registeredPeer.authPromise;
        }
        const peerOpts = buildPeerSnapshotOpts(
          resolvedRoom,
          registeredPeer,
          safeOpts
        );
        return peerOpts ? r.getSnapshot(peerOpts) : emptySnapshot(r);
      }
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
        if (!grant) return emptySnapshot(r);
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
  ): RegisteredPeer | undefined => connections.get(roomName)?.get(peerId);

  const evictPeer = (
    roomName: string,
    peer: RegisteredPeer,
    closeConn = true,
    closeCode?: number,
    closeReason?: string
  ) => {
    const wasAuthorized = peer.authorized && !peer.closed;
    peer.closed = true;
    peer.authorized = false;
    peer.pendingGrantUpdates = undefined;
    const roomPeers = connections.get(roomName);
    if (roomPeers && roomPeers.get(peer.conn.id) === peer) {
      roomPeers.delete(peer.conn.id);
      const activePresence = roomPresence.get(roomName);
      if (activePresence) {
        activePresence.delete(peer.conn.id);
        if (activePresence.size === 0) roomPresence.delete(roomName);
      }
      if (roomPeers.size === 0) {
        connections.delete(roomName);
        roomPresence.delete(roomName);
        if (!findActiveHold(roomName)) {
          roomHolds.delete(roomName);
          if (
            options.storage &&
            options.unload !== 'host' &&
            options.unload !== 'manual'
          ) {
            rooms.delete(roomName);
            loadedRooms.delete(roomName);
            if (!roomEpochOverrides.has(roomName)) {
              roomEpochNums.delete(roomName);
            }
          }
        }
      }
    }
    if (wasAuthorized && roomPeers && roomPeers.size > 0) {
      const leaveFrame = `p:${JSON.stringify({
        kind: 'peer:leave',
        peer: peer.conn.id,
        selection: null,
      })}`;
      for (const other of [...roomPeers.values()]) {
        if (!isActivePeer(other, roomName)) continue;
        try {
          other.conn.send(leaveFrame);
        } catch {
          safeCloseConn(other.conn);
        }
      }
    }
    if (closeConn) safeCloseConn(peer.conn, closeCode, closeReason);
  };

  const registerPeer = (roomName: string, entry: RegisteredPeer) => {
    let roomPeers = connections.get(roomName);
    if (!roomPeers) {
      roomPeers = new Map();
      connections.set(roomName, roomPeers);
    }
    const existing = roomPeers.get(entry.conn.id);
    roomPeers.set(entry.conn.id, entry);
    if (existing && existing !== entry) {
      evictPeer(roomName, existing, true);
    }
  };

  const listPeers = (roomName?: string): readonly SyncPeerInfo[] => {
    const out: SyncPeerInfo[] = [];
    const targetRooms =
      roomName !== undefined ? [roomName] : [...connections.keys()];
    for (const rName of targetRooms) {
      const roomPeers = connections.get(rName);
      if (!roomPeers) continue;
      for (const peer of roomPeers.values()) {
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

  const disconnect = (
    roomOrPeerId: string,
    filter?: SyncDisconnectFilter | ((grant: SyncGrant) => boolean)
  ): Promise<number> => {
    let count = 0;
    const closePeer = (roomName: string, peer: RegisteredPeer) => {
      evictPeer(roomName, peer, true, 4403, 'revoked');
      count += 1;
    };

    if (typeof filter === 'function') {
      const roomPeers = connections.get(roomOrPeerId);
      if (roomPeers) {
        for (const peer of [...roomPeers.values()]) {
          if (!peer.grant) continue;
          let matched = false;
          try {
            matched = Boolean(filter(peer.grant));
          } catch {
            matched = false;
          }
          if (matched) {
            closePeer(roomOrPeerId, peer);
          }
        }
      }
      return Promise.resolve(count);
    }

    if (filter) {
      const roomPeers = connections.get(roomOrPeerId);
      if (roomPeers) {
        for (const peer of [...roomPeers.values()]) {
          const actorMatch =
            filter.actor === undefined || matchesPeerActor(peer, filter.actor);
          const idMatch =
            filter.peerId === undefined || peer.conn.id === filter.peerId;
          if (actorMatch && idMatch) closePeer(roomOrPeerId, peer);
        }
      }
      return Promise.resolve(count);
    }

    // Prefer exact room match before falling back to peerId lookup.
    const roomPeers = connections.get(roomOrPeerId);
    if ((roomPeers && roomPeers.size > 0) || rooms.has(roomOrPeerId)) {
      if (roomPeers) {
        for (const peer of [...roomPeers.values()]) {
          closePeer(roomOrPeerId, peer);
        }
      }
      return Promise.resolve(count);
    }

    for (const [rName, peers] of [...connections.entries()]) {
      const found = peers.get(roomOrPeerId);
      if (found) closePeer(rName, found);
    }
    return Promise.resolve(count);
  };

  const evictRoom = (roomId: string): void => {
    const resolvedRoom = resolveRoomName(roomId);
    const roomPeers = connections.get(resolvedRoom);
    if (roomPeers) {
      for (const peer of [...roomPeers.values()]) {
        evictPeer(resolvedRoom, peer, true, 1001, 'room-evicted');
      }
    }
    connections.delete(resolvedRoom);
    rooms.delete(resolvedRoom);
    roomEpochNums.delete(resolvedRoom);
    roomEpochOverrides.delete(resolvedRoom);
    loadedRooms.delete(resolvedRoom);
    roomQueues.delete(resolvedRoom);
    roomHolds.delete(resolvedRoom);
    roomPresence.delete(resolvedRoom);
  };

  const close = (): void => {
    for (const [roomName, roomPeers] of [...connections.entries()]) {
      for (const peer of [...roomPeers.values()]) {
        evictPeer(roomName, peer, true, 1001, 'server-closed');
      }
    }
    connections.clear();
    rooms.clear();
    roomEpochNums.clear();
    roomEpochOverrides.clear();
    loadedRooms.clear();
    roomQueues.clear();
    roomHolds.clear();
    roomPresence.clear();
  };

  const resetEpoch = (roomName?: string): Promise<void> => {
    const resolvedRoom = resolveRoomName(roomName);
    return enqueueRoom(resolvedRoom, async () => {
      const activeHold = findActiveHold(resolvedRoom);
      if (activeHold) {
        throw new Error(
          `Cannot reset epoch for room "${resolvedRoom}" under active legal hold "${activeHold.holdId}"`
        );
      }
      roomEpochOverrides.delete(resolvedRoom);
      const nextEpochNum = (roomEpochNums.get(resolvedRoom) ?? 1) + 1;
      roomEpochNums.set(resolvedRoom, nextEpochNum);
      const nextEpoch = `epoch-${nextEpochNum}`;
      rooms.delete(resolvedRoom);
      loadedRooms.delete(resolvedRoom);
      roomHolds.delete(resolvedRoom);
      roomPresence.delete(resolvedRoom);
      if (typeof options.storage?.reset === 'function') {
        await options.storage.reset(resolvedRoom, {
          document: createInitialDocument(),
          epoch: nextEpoch,
          revision: 0,
          schema: 'vnext',
          schemaIdentity: getCurrentSchemaIdentity(),
          version: 0,
        });
      } else if (options.storage?.deleteRoom) {
        await options.storage.deleteRoom(resolvedRoom);
      } else if (options.storage?.clearRoom) {
        await options.storage.clearRoom(resolvedRoom);
      }
      const roomPeers = connections.get(resolvedRoom);
      if (roomPeers) {
        const frame = JSON.stringify({
          epoch: nextEpoch,
          reason: 'epoch',
          type: 'refused',
        });
        for (const peer of [...roomPeers.values()]) {
          // The authorizer can reset the room when its owner changes. A pending
          // handshake must obtain a fresh grant for the replacement room.
          if (
            !peer.authorized &&
            peer.pendingAuthorization &&
            !peer.pendingAuthorization.retry &&
            !peer.pendingGrantUpdates
          ) {
            peer.pendingAuthorization.retry = true;
            continue;
          }
          let sendFailed = false;
          try {
            peer.conn.send(frame);
          } catch {
            sendFailed = true;
            safeCloseConn(peer.conn, 4409, 'epoch');
          }
          evictPeer(resolvedRoom, peer, !sendFailed, 4409, 'epoch');
        }
      }
    });
  };

  const getDocument = (
    roomName?: string,
    docOpts?: SyncGetDocumentOptions
  ): Promise<SyncDocumentSnapshot | null> => {
    const resolvedRoom = resolveRoomName(roomName);
    return enqueueRoom(resolvedRoom, async () => {
      const raw = docOpts?.raw === true;
      let effectiveGrant = docOpts?.grant;
      if (!raw) {
        if (effectiveGrant !== undefined) {
          if (
            !isValidGrant(effectiveGrant) ||
            !isGrantScopeActive(effectiveGrant, resolvedRoom, Date.now())
          ) {
            return null;
          }
        } else if (
          options.authorize &&
          (docOpts?.token !== undefined ||
            docOpts?.headers !== undefined ||
            effectiveLensResolver !== undefined)
        ) {
          const resolved = await resolveAuthorizedGrant(
            resolvedRoom,
            {
              room: resolvedRoom,
              ...(docOpts?.headers ? { headers: docOpts.headers } : {}),
              ...(docOpts?.token !== undefined ? { token: docOpts.token } : {}),
            },
            undefined
          );
          if (!resolved) return null;
          effectiveGrant = resolved;
        }
      }

      const r = options.storage
        ? await hydrateRoomIfPresent(resolvedRoom)
        : await ensureRoomLoaded(resolvedRoom);
      if (!r) return null;

      const epoch = getRoomEpoch(resolvedRoom);
      let resolvedDocLens: EditorLensPort | null = null;
      if (!raw && effectiveLensResolver) {
        if (!effectiveGrant) return null;
        resolvedDocLens = effectiveLensResolver(effectiveGrant, {
          room: resolvedRoom,
        });
      }
      const hasProjection = Boolean(resolvedDocLens);
      const rawSnap = r.getRawSnapshot();
      const snap =
        raw || !resolvedDocLens
          ? rawSnap
          : {
              revision: rawSnap.revision,
              value: resolvedDocLens.projectValue(rawSnap.value),
            };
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

  let projectionTokenSeq = 0;
  const nextProjectionToken = (
    epoch: string,
    revision: number,
    peerId: string
  ): string => {
    projectionTokenSeq += 1;
    return `pt_${epoch}_${revision}_${peerId}_${projectionTokenSeq}`;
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
    const roomPeers = connections.get(roomName);
    if (!roomPeers) return Promise.resolve(0);
    const epoch = getRoomEpoch(roomName);
    const r = rooms.get(roomName);
    const persisted = r?.getPersistedState();
    let updated = 0;
    for (const peer of [...roomPeers.values()]) {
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
        const nextGrant = cloneValue(grant);
        peer.grant = nextGrant;
        peer.actorId = nextGrant.actor;
        const resolved = resolvePeerLens(peer, roomName);
        const isProjected = Boolean(resolved.allowed && resolved.lens);
        const rotatedToken = isProjected
          ? nextProjectionToken(epoch, persisted?.revision ?? 0, peer.conn.id)
          : undefined;
        peer.lastProjectionToken = rotatedToken;
        if (isProjected && resolved.lens && persisted) {
          peer.lastCanonicalDoc = cloneDocument(persisted.value);
          peer.lastProjectedDoc = resolved.lens.projectValue(
            cloneDocument(persisted.value)
          );
        } else {
          peer.lastCanonicalDoc = undefined;
          peer.lastProjectedDoc = undefined;
        }
        try {
          peer.conn.onGrantUpdate?.(cloneValue(nextGrant));
        } catch {
          // Ignore grant update callback errors
        }
        try {
          peer.conn.send(
            JSON.stringify({
              access: nextGrant.access,
              actor: nextGrant.actor,
              ...(nextGrant.decide !== undefined
                ? { decide: nextGrant.decide }
                : {}),
              grant: nextGrant,
              ...(isProjected
                ? { projected: true, projectionToken: rotatedToken }
                : {}),
              room: roomName,
              type: 'grant',
            })
          );
        } catch {
          safeCloseConn(peer.conn);
        }
        updated += 1;
      }
    }
    return Promise.resolve(updated);
  };

  const resolveHandshakeGrant = async (
    peer: RegisteredPeer,
    request: SyncRequest,
    result = resolveAuthorizedGrant(request.room, request)
  ): Promise<SyncGrant | null> => {
    const pending = { retry: false };
    peer.pendingAuthorization = pending;
    try {
      const initial = await result;
      if (
        peer.closed ||
        !isValidGrant(initial) ||
        !isGrantScopeActive(initial, request.room, Date.now())
      ) {
        return null;
      }
      if (!pending.retry) return initial;
      const fresh = await resolveAuthorizedGrant(request.room, request);
      return fresh?.actor === initial.actor ? fresh : null;
    } finally {
      peer.pendingAuthorization = undefined;
    }
  };

  const registerPeerConnWithEntry = (
    conn: SyncPeerConnection,
    deferAuthIfNoCredentials = false
  ): { readonly disconnect: () => void; readonly entry: RegisteredPeer } => {
    const entry: RegisteredPeer = {
      authorized: false,
      closed: false,
      conn,
      grant: undefined,
    };

    const rejectUnauthorized = () => {
      entry.closed = true;
      entry.authorized = false;
      try {
        conn.send(
          JSON.stringify({
            message: 'Unauthorized sync connection.',
            reason: 'unauthorized',
            type: 'error',
          })
        );
      } catch {
        // Ignore send failure
      }
      evictPeer(conn.room, entry, true, 4401, 'unauthorized');
    };

    if (isTrustedSyncRoomGrant(conn.grant)) {
      if (
        !isValidGrant(conn.grant) ||
        !isGrantScopeActive(conn.grant, conn.room, Date.now())
      ) {
        rejectUnauthorized();
        return { disconnect: () => {}, entry };
      }
      entry.grant = conn.grant;
      entry.actorId = conn.grant.actor;
      entry.authorized = true;
      registerPeer(conn.room, entry);
    } else if (options.authorize) {
      const hasConnectCredentials =
        conn.token !== undefined ||
        conn.grant !== undefined ||
        conn.headers !== undefined;
      if (deferAuthIfNoCredentials && !hasConnectCredentials) {
        registerPeer(conn.room, entry);
      } else {
        const req: SyncRequest = {
          room: conn.room,
          ...(conn.headers ? { headers: conn.headers } : {}),
          ...(conn.token !== undefined ? { token: conn.token } : {}),
          ...(conn.grant ? { actor: conn.grant.actor, grant: conn.grant } : {}),
        };
        try {
          const authResult = options.authorize(req);
          if (isThenable(authResult)) {
            registerPeer(conn.room, entry);
            entry.authPromise = resolveHandshakeGrant(
              entry,
              req,
              authResult
            ).then(
              (resolved) => {
                if (
                  entry.closed ||
                  !isValidGrant(resolved) ||
                  !isGrantScopeActive(resolved, conn.room, Date.now())
                ) {
                  rejectUnauthorized();
                  return;
                }
                let finalGrant = cloneValue(resolved);
                let grantUpdated = false;
                if (entry.pendingGrantUpdates) {
                  for (const pending of entry.pendingGrantUpdates) {
                    if (
                      pending.actor === undefined ||
                      finalGrant.actor === pending.actor
                    ) {
                      finalGrant = cloneValue(pending.grant);
                      grantUpdated = true;
                    }
                  }
                  entry.pendingGrantUpdates = undefined;
                }
                if (
                  entry.closed ||
                  !isValidGrant(finalGrant) ||
                  !isGrantScopeActive(finalGrant, conn.room, Date.now())
                ) {
                  rejectUnauthorized();
                  return;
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
                rejectUnauthorized();
              }
            );
          } else if (
            isValidGrant(authResult) &&
            isGrantScopeActive(authResult, conn.room, Date.now())
          ) {
            const clonedGrant = cloneValue(authResult);
            entry.grant = clonedGrant;
            entry.actorId = clonedGrant.actor;
            entry.authorized = true;
            registerPeer(conn.room, entry);
          } else {
            rejectUnauthorized();
            return { disconnect: () => {}, entry };
          }
        } catch {
          rejectUnauthorized();
          return { disconnect: () => {}, entry };
        }
      }
    } else {
      if (
        conn.grant !== undefined &&
        (!isValidGrant(conn.grant) ||
          !isGrantScopeActive(conn.grant, conn.room, Date.now()))
      ) {
        rejectUnauthorized();
        return { disconnect: () => {}, entry };
      }
      entry.grant = conn.grant ? cloneValue(conn.grant) : undefined;
      entry.actorId = entry.grant?.actor;
      entry.authorized = true;
      registerPeer(conn.room, entry);
    }

    if (options.storage && !loadedRooms.has(conn.room)) {
      void enqueueRoom(conn.room, () => hydrateRoomIfPresent(conn.room)).catch(
        () => {}
      );
    }

    return {
      disconnect: () => {
        evictPeer(conn.room, entry, false);
      },
      entry,
    };
  };

  const registerPeerConn = (conn: SyncPeerConnection): (() => void) =>
    registerPeerConnWithEntry(conn, false).disconnect;

  const server: SyncServer<TEditor> = {
    admit: (roomName, envelope, callOpts) => {
      const resolvedRoom = resolveRoomName(roomName);
      const safeOpts = sanitizeCallOpts(callOpts);
      return enqueueRoom(resolvedRoom, async () => {
        const r = await ensureRoomLoaded(resolvedRoom);
        const currentEpoch = safeOpts?.epoch ?? getRoomEpoch(resolvedRoom);
        const source = safeOpts?.source ?? 'peer';

        const emitRefused = async (
          reason: string,
          actor: string,
          code?: string
        ) => {
          try {
            await options.onRefused?.({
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
          } catch {
            // Observer errors never disrupt admission control flow.
          }
        };

        if (safeOpts?.ifHead && typeof safeOpts.ifHead === 'object') {
          const head = safeOpts.ifHead as {
            readonly epoch?: unknown;
            readonly revision?: unknown;
            readonly version?: unknown;
          };
          const currentRev = r.getRevision();
          const epochMismatch =
            typeof head.epoch === 'string' && head.epoch !== currentEpoch;
          const versionMismatch =
            typeof head.version === 'number' && head.version !== currentRev;
          const revisionMismatch =
            typeof head.revision === 'number' && head.revision !== currentRev;
          if (epochMismatch || versionMismatch || revisionMismatch) {
            await emitRefused(
              'room-head',
              safeOpts.grant?.actor ?? envelope.actorId
            );
            return {
              accepted: false,
              reason: 'room-head',
              revision: currentRev,
              status: 'refused',
            };
          }
        }

        const { peerId: boundPeerId, ...callOptsWithoutPeerId } =
          safeOpts ?? {};
        let boundPeer: RegisteredPeer | undefined;
        let boundGrantAtStart: SyncGrant | undefined;
        let effectiveCallOpts: SyncAdmitCallOptions = {
          ...callOptsWithoutPeerId,
          epoch: currentEpoch,
          room: resolvedRoom,
          source,
        };

        if (boundPeerId !== undefined) {
          const registeredPeer = findRegisteredPeer(resolvedRoom, boundPeerId);
          if (!registeredPeer || registeredPeer.closed) {
            await emitRefused(
              'disconnected',
              safeOpts?.actorId ?? envelope.actorId
            );
            return {
              accepted: false,
              reason: 'disconnected',
              revision: r.getRevision(),
              status: 'refused',
            };
          }
          if (!registeredPeer.authorized && registeredPeer.authPromise) {
            await registeredPeer.authPromise;
          }
          if (
            registeredPeer.closed ||
            !registeredPeer.authorized ||
            findRegisteredPeer(resolvedRoom, boundPeerId) !== registeredPeer
          ) {
            const reason = registeredPeer.closed
              ? 'disconnected'
              : 'unauthorized';
            await emitRefused(reason, safeOpts?.actorId ?? envelope.actorId);
            return {
              accepted: false,
              reason,
              revision: r.getRevision(),
              status: 'refused',
            };
          }
          boundPeer = registeredPeer;
          boundGrantAtStart = registeredPeer.grant;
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
              await emitRefused('unauthorized', envelope.actorId);
              return {
                accepted: false,
                reason: 'unauthorized',
                revision: r.getRevision(),
                status: 'refused',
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
            await emitRefused('unauthorized', envelope.actorId);
            return {
              accepted: false,
              reason: 'unauthorized',
              revision: r.getRevision(),
              status: 'refused',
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

        const delegation =
          effectiveCallOpts.grant !== undefined
            ? resolveDelegatedActorGrant(
                effectiveCallOpts.grant,
                envelope.actorId
              )
            : null;
        if (
          effectiveCallOpts.actorId !== undefined &&
          effectiveCallOpts.actorId !== envelope.actorId &&
          !(delegation?.allowed && delegation.delegated)
        ) {
          await emitRefused('actor-mismatch', effectiveCallOpts.actorId);
          return {
            accepted: false,
            reason: 'actor-mismatch',
            revision: r.getRevision(),
            status: 'refused',
          };
        }

        const roomAdmitOpts: SyncAdmitCallOptions =
          effectiveCallOpts.grant && delegation?.allowed && delegation.delegated
            ? {
                ...effectiveCallOpts,
                actorId: envelope.actorId,
                grant: {
                  ...effectiveCallOpts.grant,
                  access: delegation.access,
                  actor: envelope.actorId,
                  decide: false,
                },
                principal: effectiveCallOpts.grant.actor,
              }
            : effectiveCallOpts;

        const validateLivePeer = boundPeer
          ? (): string | null => {
              if (
                boundPeer.closed ||
                findRegisteredPeer(resolvedRoom, boundPeer.conn.id) !==
                  boundPeer
              ) {
                return 'disconnected';
              }
              if (!boundPeer.authorized) return 'unauthorized';
              if (
                boundPeer.grant !== boundGrantAtStart &&
                !sameValue(boundPeer.grant, boundGrantAtStart)
              ) {
                return boundPeer.grant?.access === 'read'
                  ? 'read-only-grant'
                  : 'grant-changed';
              }
              if (
                !isGrantScopeActive(boundPeer.grant, resolvedRoom, Date.now())
              ) {
                return 'grant-expired';
              }
              return null;
            }
          : undefined;

        const prevState = r.getPersistedState();
        const res = await r.admitAsync(
          envelope,
          roomAdmitOpts,
          validateLivePeer
        );
        if (!res.accepted) {
          await emitRefused(
            res.reason ?? 'refused',
            effectiveCallOpts.grant?.actor ?? envelope.actorId,
            res.code
          );
          return { ...res, status: res.status ?? 'refused' };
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
                  schema: 'vnext',
                  schemaIdentity: getCurrentSchemaIdentity(),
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
            const roomPeers = connections.get(resolvedRoom);
            if (roomPeers) {
              for (const peer of [...roomPeers.values()]) {
                const payload = projectEnvelopeForPeer(
                  peer,
                  resolvedRoom,
                  res.committed,
                  prevState.value,
                  nextState.value,
                  boundPeerId
                );
                if (!payload) continue;
                try {
                  peer.conn.send(payload);
                } catch {
                  evictPeer(resolvedRoom, peer, false);
                }
              }
            }
            const principal =
              effectiveCallOpts.grant?.actor ?? envelope.actorId;
            const isDelegated = Boolean(
              delegation?.allowed && delegation.delegated
            );
            const actor = isDelegated ? res.committed.actorId : principal;
            try {
              await options.onSettled?.({
                actor,
                at: Date.now(),
                change: res.committed,
                ...(res.committed.entryMeta
                  ? { entryMeta: cloneValue(res.committed.entryMeta) }
                  : {}),
                epoch: currentEpoch,
                principal,
                revision: nextState.revision,
                room: resolvedRoom,
                seq: res.committed.clientSeq,
                source,
                status: 'accepted',
                version: nextState.revision,
                writer: res.committed.actorId,
              });
            } catch {
              // Observer errors never fail an already-committed admission.
            }
          }
        }
        return { ...res, status: res.status ?? 'accepted' };
      });
    },
    applyHoldRecord: (roomName, record) => {
      const resolvedRoom = resolveRoomName(roomName);
      return enqueueRoom(resolvedRoom, () => {
        const list = roomHolds.get(resolvedRoom) ?? [];
        list.push(cloneValue(record));
        roomHolds.set(resolvedRoom, list);
        return Promise.resolve(
          Object.freeze({
            records: Object.freeze(cloneValue(list)),
            room: resolvedRoom,
          })
        );
      });
    },
    ...(options.authorize ? { authorize: options.authorize } : {}),
    broadcast: ((
      matchOrRoom:
        | Readonly<{ readonly actorId?: string; readonly room: string }>
        | string,
      envelopeOrEvent: WireEnvelopeV4 | SyncRoomEvent,
      optionalMatch?: SyncBroadcastMatch
    ): number | Promise<void> => {
      if (typeof matchOrRoom === 'string') {
        const roomName = resolveRoomName(matchOrRoom);
        const roomPeers = connections.get(roomName);
        if (!roomPeers) return Promise.resolve();
        const serialized = JSON.stringify({
          event: envelopeOrEvent,
          type: 'event',
        });
        for (const peer of [...roomPeers.values()]) {
          if (!isActivePeer(peer, roomName)) continue;
          const resolvedPeer = resolvePeerLens(peer, roomName);
          if (!resolvedPeer.allowed) continue;
          const isProjectedPeer = Boolean(resolvedPeer.lens);
          if (optionalMatch === undefined && isProjectedPeer) {
            continue;
          }
          const peerGrant: SyncGrant = peer.grant ?? {
            access: 'read',
            actor: getPeerActor(peer),
          };
          if (typeof optionalMatch === 'function') {
            let allowed = false;
            try {
              allowed = Boolean(optionalMatch(peerGrant, peer.conn.id));
            } catch {
              allowed = false;
            }
            if (!allowed) continue;
          } else if (optionalMatch) {
            const targetActor = optionalMatch.actor ?? optionalMatch.actorId;
            if (
              targetActor !== undefined &&
              !matchesPeerActor(peer, targetActor)
            ) {
              continue;
            }
            const targetPeer = optionalMatch.peer ?? optionalMatch.peerId;
            if (targetPeer !== undefined && peer.conn.id !== targetPeer) {
              continue;
            }
          }
          try {
            peer.conn.send(serialized);
          } catch {
            evictPeer(roomName, peer, false);
          }
        }
        return Promise.resolve();
      }

      const match = matchOrRoom;
      const envelope = envelopeOrEvent as WireEnvelopeV4;
      const roomPeers = connections.get(match.room);
      if (!roomPeers) return 0;
      let count = 0;
      for (const peer of [...roomPeers.values()]) {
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
          evictPeer(match.room, peer, false);
        }
      }
      return count;
    }) as SyncServer['broadcast'],
    connect: ((connOrSocket: any, opts?: SyncRequest) => {
      if (opts && typeof opts === 'object' && typeof opts.room === 'string') {
        socketPeerCounter += 1;
        const peerId =
          typeof opts.peerId === 'string' && opts.peerId.length > 0
            ? opts.peerId
            : typeof opts.id === 'string' && opts.id.length > 0
              ? opts.id
              : `peer_${socketPeerCounter}`;
        const roomName = opts.room;
        const grant = isValidGrant(opts.grant) ? opts.grant : undefined;
        const token = typeof opts.token === 'string' ? opts.token : undefined;
        const headers =
          opts.headers && typeof opts.headers === 'object'
            ? opts.headers
            : undefined;
        const optLens =
          'lens' in opts && opts.lens !== undefined
            ? (opts.lens as EditorLensPort | null)
            : undefined;
        const wrapped: SyncPeerConnection = {
          close: (code?: number, reason?: string) => {
            if (typeof connOrSocket?.close === 'function') {
              connOrSocket.close(code, reason);
            }
          },
          ...(grant ? { grant } : {}),
          ...(headers ? { headers } : {}),
          id: peerId,
          ...(optLens !== undefined ? { lens: optLens } : {}),
          onGrantUpdate: connOrSocket.onGrantUpdate,
          room: roomName,
          send: (msg) => {
            if (typeof connOrSocket?.send === 'function') {
              connOrSocket.send(
                typeof msg === 'string' ? msg : JSON.stringify(msg)
              );
            }
          },
          ...(token !== undefined ? { token } : {}),
        };
        const { disconnect: disconnectPeer, entry } = registerPeerConnWithEntry(
          wrapped,
          true
        );
        const assertGrantActive = (): boolean => {
          if (!isGrantScopeActive(entry.grant, roomName, Date.now())) {
            evictPeer(roomName, entry, true, 4401, 'expired');
            return false;
          }
          return true;
        };

        return {
          close: () => {
            disconnectPeer();
          },
          receive: async (frame: string) => {
            if (frame === 'ping') {
              wrapped.send('pong');
              return;
            }
            if (entry.authPromise) {
              await entry.authPromise;
            }
            if (entry.closed) return;

            if (frame.startsWith('p:')) {
              if (!entry.authorized) return;
              if (!assertGrantActive()) return;
              const roomPeers = connections.get(roomName);
              if (!roomPeers) return;
              const payload = parsePresence(frame.slice(2));
              if (!payload) return;
              const room = loadedRooms.has(roomName)
                ? getRoom(roomName)
                : await enqueueRoom(roomName, () => ensureRoomLoaded(roomName));
              if (entry.closed || !assertGrantActive()) return;
              const sender = resolvePeerLens(entry, roomName);
              if (!sender.allowed) return;
              const presence = {
                actor: entry.grant?.actor ?? payload.actor ?? peerId,
                leaseId: peerId,
                payload,
              };
              const isLeave =
                (payload as Record<string, unknown>).removed === true ||
                (payload as Record<string, unknown>).kind === 'peer:leave';
              let activePresence = roomPresence.get(roomName);
              if (isLeave) {
                if (activePresence) {
                  activePresence.delete(peerId);
                  if (activePresence.size === 0) roomPresence.delete(roomName);
                }
              } else {
                if (!activePresence) {
                  activePresence = new Map();
                  roomPresence.set(roomName, activePresence);
                }
                activePresence.set(peerId, { ...presence, sender });
              }
              let snapshot:
                | ReturnType<SyncServerRoom['getRawSnapshot']>
                | undefined;
              const getSnapshot = () => (snapshot ??= room.getRawSnapshot());
              for (const peer of [...roomPeers.values()]) {
                if (peer !== entry) {
                  deliverPresenceToPeer(
                    roomName,
                    peer,
                    presence,
                    getSnapshot,
                    sender
                  );
                }
              }
              return;
            }

            let parsed: unknown;
            try {
              parsed = JSON.parse(frame);
            } catch {
              return;
            }
            if (!parsed || typeof parsed !== 'object') return;
            const msg = parsed as Record<string, unknown>;

            if (msg.type === 'hello') {
              const helloToken =
                typeof msg.token === 'string' ? msg.token : token;
              if (
                options.authorize &&
                (!entry.authorized || typeof msg.token === 'string')
              ) {
                if (entry.pendingAuthorization) return;
                const resolvedGrant = await resolveHandshakeGrant(entry, {
                  room: roomName,
                  ...(headers ? { headers } : {}),
                  ...(helloToken !== undefined ? { token: helloToken } : {}),
                  ...(grant ? { actor: grant.actor, grant } : {}),
                });
                if (
                  entry.closed ||
                  !isValidGrant(resolvedGrant) ||
                  !isGrantScopeActive(resolvedGrant, roomName, Date.now())
                ) {
                  evictPeer(roomName, entry, true, 4401, 'unauthorized');
                  return;
                }
                const clonedGrant = cloneValue(resolvedGrant);
                entry.grant = clonedGrant;
                entry.actorId = clonedGrant.actor;
                entry.authorized = true;
                registerPeer(roomName, entry);
              }
              if (!entry.authorized || entry.closed) {
                evictPeer(roomName, entry, true, 4401, 'unauthorized');
                return;
              }
              if (!assertGrantActive()) return;
              let r: SyncServerRoom;
              try {
                r = await enqueueRoom(roomName, () =>
                  ensureRoomLoaded(roomName, true)
                );
              } catch (error) {
                try {
                  wrapped.send(
                    JSON.stringify({ reason: 'unservable', type: 'refused' })
                  );
                } finally {
                  evictPeer(roomName, entry, true, 1011, 'unservable');
                  options.onError?.(error);
                }
                return;
              }
              if (entry.closed || !assertGrantActive()) return;
              const serverSchema = getCurrentSchemaIdentity();
              const clientSchema =
                msg.schema && typeof msg.schema === 'object'
                  ? (msg.schema as Partial<SchemaIdentity>)
                  : msg.schemaIdentity && typeof msg.schemaIdentity === 'object'
                    ? (msg.schemaIdentity as Partial<SchemaIdentity>)
                    : null;
              const schemaMismatch =
                serverSchema && clientSchema
                  ? serverSchema.kind === 'named' &&
                    clientSchema.kind === 'named'
                    ? clientSchema.id !== serverSchema.id ||
                      clientSchema.version !== serverSchema.version
                    : serverSchema.kind !== 'named' &&
                      clientSchema.kind !== 'named' &&
                      typeof clientSchema.fingerprint === 'string' &&
                      typeof serverSchema.fingerprint === 'string' &&
                      clientSchema.fingerprint !== serverSchema.fingerprint
                  : false;
              if (schemaMismatch) {
                wrapped.send(
                  JSON.stringify({
                    message: 'Schema identity mismatch.',
                    reason: 'protocol',
                    type: 'error',
                  })
                );
                evictPeer(roomName, entry, true, 4409, 'protocol');
                return;
              }
              const epoch = getRoomEpoch(roomName);
              const persisted = r.getPersistedState();
              const resolved = resolvePeerLens(entry, roomName);
              if (!resolved.allowed) {
                evictPeer(roomName, entry, true);
                return;
              }
              const peerLens = resolved.lens;
              let projectedDoc: DocumentValue;
              let isProjected = false;
              if (peerLens) {
                projectedDoc = peerLens.projectValue(
                  cloneDocument(persisted.value)
                );
                isProjected = true;
              } else {
                projectedDoc = cloneDocument(persisted.value);
              }
              const projectionToken = isProjected
                ? nextProjectionToken(epoch, persisted.revision, peerId)
                : undefined;
              entry.lastProjectionToken = projectionToken;
              if (isProjected) {
                entry.lastCanonicalDoc = cloneDocument(persisted.value);
                entry.lastProjectedDoc = cloneDocument(projectedDoc);
              } else {
                entry.lastCanonicalDoc = undefined;
                entry.lastProjectedDoc = undefined;
              }
              const clientVersion =
                typeof msg.version === 'number' &&
                Number.isSafeInteger(msg.version) &&
                msg.version >= 0
                  ? msg.version
                  : null;
              const sinceRev = clientVersion ?? 0;
              const missed =
                !isProjected && persisted.revision > sinceRev
                  ? r.getEnvelopesSince(sinceRev, {
                      ...(entry.grant ? { grant: entry.grant } : {}),
                      room: roomName,
                    })
                  : [];
              const isEncryptedCatchup = missed.some(
                (env) =>
                  'ciphertext' in env || env.encryptedPayload !== undefined
              );
              const shouldSendSnapshot =
                clientVersion === null && !isEncryptedCatchup;
              const hasCatchup =
                !shouldSendSnapshot &&
                missed.length > 0 &&
                (missed[0].revision ?? 0) === sinceRev + 1;
              wrapped.send(
                JSON.stringify({
                  ...(entry.grant?.access
                    ? { access: entry.grant.access }
                    : {}),
                  ...(entry.grant?.actor ? { actor: entry.grant.actor } : {}),
                  ...(entry.grant?.decide !== undefined
                    ? { decide: entry.grant.decide }
                    : {}),
                  ...(entry.grant ? { grant: entry.grant } : {}),
                  ...(hasCatchup ? { hasCatchup: true } : {}),
                  ...(shouldSendSnapshot ? { hasSnapshot: true } : {}),
                  epoch,
                  peer: peerId,
                  ...(isProjected ? { projected: true, projectionToken } : {}),
                  revision: persisted.revision,
                  room: roomName,
                  schema: 'vnext',
                  type: 'welcome',
                  version: persisted.revision,
                })
              );
              wrapped.send(
                JSON.stringify({
                  document: projectedDoc,
                  epoch,
                  ...(isProjected ? { projected: true } : {}),
                  revision: persisted.revision,
                  room: roomName,
                  schema: 'vnext',
                  type: 'snapshot',
                  version: persisted.revision,
                })
              );
              if (hasCatchup) {
                wrapped.send(
                  JSON.stringify({
                    envelopes: missed,
                    epoch,
                    revision: persisted.revision,
                    room: roomName,
                    type: 'batch',
                    version: persisted.revision,
                  })
                );
              }
              const activePresence = roomPresence.get(roomName);
              if (activePresence && activePresence.size > 0) {
                for (const presenceEntry of activePresence.values()) {
                  if (presenceEntry.leaseId === peerId) continue;
                  deliverPresenceToPeer(
                    roomName,
                    entry,
                    presenceEntry,
                    () => persisted,
                    presenceEntry.sender
                  );
                }
              }
              return;
            }

            if (!entry.authorized) return;

            if (msg.type === 'pull') {
              if (!assertGrantActive()) return;
              const resolvedLens = resolvePeerLens(entry, roomName);
              if (!resolvedLens.allowed || resolvedLens.lens) return;
              const since =
                typeof msg.since === 'number' &&
                Number.isSafeInteger(msg.since) &&
                msg.since >= 0
                  ? msg.since
                  : 0;
              if (entry.closed) return;
              const r = await enqueueRoom(roomName, () =>
                ensureRoomLoaded(roomName)
              );
              if (!entry.closed) {
                const envelopes = r.getEnvelopesSince(since, {
                  ...(entry.grant ? { grant: entry.grant } : {}),
                  room: roomName,
                });
                const currentRev = r.getRevision();
                wrapped.send(
                  JSON.stringify({
                    envelopes,
                    epoch: getRoomEpoch(roomName),
                    revision: currentRev,
                    room: roomName,
                    type: 'batch',
                    version: currentRev,
                  })
                );
              }
              return;
            }

            if (msg.type === 'submit') {
              if (!assertGrantActive()) return;
              const changeObj =
                msg.change && typeof msg.change === 'object'
                  ? (msg.change as Record<string, unknown>)
                  : null;
              const rawSteps = Array.isArray(changeObj?.steps)
                ? (changeObj.steps as readonly Step[]).filter(
                    (s) =>
                      !s || typeof s !== 'object' || s.kind !== 'setSelection'
                  )
                : [];
              const seqNum =
                typeof msg.seq === 'number' && Number.isSafeInteger(msg.seq)
                  ? msg.seq
                  : 1;
              const baseRev =
                typeof msg.base === 'number' && Number.isSafeInteger(msg.base)
                  ? msg.base
                  : 0;
              const claimedActor =
                typeof msg.actor === 'string' && msg.actor.length > 0
                  ? msg.actor
                  : undefined;
              if (
                claimedActor !== undefined &&
                entry.grant &&
                claimedActor !== entry.grant.actor &&
                !resolveDelegatedActorGrant(entry.grant, claimedActor).allowed
              ) {
                wrapped.send(
                  JSON.stringify({
                    ok: false,
                    reason: 'actor-mismatch',
                    seq: seqNum,
                    status: 'refused',
                    type: 'receipt',
                  })
                );
                return;
              }
              const actorId =
                claimedActor ??
                entry.grant?.actor ??
                (typeof msg.writer === 'string' && msg.writer.length > 0
                  ? msg.writer
                  : peerId);

              const resolvedLens = resolvePeerLens(entry, roomName);
              const peerLens = resolvedLens.allowed ? resolvedLens.lens : null;
              let effectiveSteps: readonly Step[] = rawSteps;

              if (entry.lastProjectionToken !== undefined) {
                const suppliedToken =
                  typeof msg.projectionToken === 'string'
                    ? msg.projectionToken
                    : undefined;
                if (suppliedToken !== entry.lastProjectionToken) {
                  wrapped.send(
                    JSON.stringify({
                      ok: false,
                      reason: 'expired',
                      seq: seqNum,
                      status: 'refused',
                      type: 'receipt',
                    })
                  );
                  return;
                }
              }

              if (
                peerLens &&
                entry.lastProjectedDoc &&
                entry.lastCanonicalDoc
              ) {
                const lifted = liftProjectedStepsToCanonical(
                  entry.lastProjectedDoc,
                  entry.lastCanonicalDoc,
                  rawSteps
                );
                if (!lifted.ok) {
                  wrapped.send(
                    JSON.stringify({
                      ok: false,
                      reason: lifted.reason,
                      seq: seqNum,
                      status: 'refused',
                      type: 'receipt',
                    })
                  );
                  return;
                }
                effectiveSteps = lifted.steps;
              }

              const env: WireEnvelopeV4 = {
                actorId,
                baseRevision: baseRev,
                ...(changeObj ? { change: changeObj } : {}),
                clientSeq: seqNum,
                steps: effectiveSteps,
                timestamp: Date.now(),
                version: 4,
              };
              const res = await server.admit(roomName, env, {
                ...(headers ? { headers } : {}),
                peerId,
                room: roomName,
                ...(token !== undefined ? { token } : {}),
              });
              const normalizedReason =
                !res.accepted &&
                (res.reason === 'suggest-grant-direct-edit-denied' ||
                  (peerLens &&
                    (res.reason === 'lens-write-denied' ||
                      res.reason?.startsWith('lens-') ||
                      res.reason === 'read-only' ||
                      res.code === 'scoped-lens-block-write-denied' ||
                      res.code === 'scoped-lens-masked-span-mutation')))
                  ? 'grant'
                  : (res.reason ?? 'refused');
              wrapped.send(
                JSON.stringify({
                  ...(res.accepted
                    ? { version: res.revision }
                    : {
                        ...(res.code ? { code: res.code } : {}),
                        reason: normalizedReason,
                      }),
                  ok: res.accepted,
                  result: res,
                  seq: seqNum,
                  status: res.accepted ? 'accepted' : 'refused',
                  type: 'receipt',
                })
              );
              return;
            }

            if (msg.version === 4 && typeof msg.actorId === 'string') {
              const res = await server.admit(
                roomName,
                msg as unknown as WireEnvelopeV4,
                {
                  ...(headers ? { headers } : {}),
                  peerId,
                  room: roomName,
                  ...(token !== undefined ? { token } : {}),
                }
              );
              wrapped.send(JSON.stringify({ result: res, type: 'ack' }));
            }
          },
        };
      }
      return registerPeerConn(connOrSocket as SyncPeerConnection);
    }) as SyncServer['connect'],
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
      if (safeOpts?.peerId !== undefined) {
        const registeredPeer = findRegisteredPeer(
          resolvedRoom,
          safeOpts.peerId
        );
        if (!registeredPeer || registeredPeer.closed) return emptySnapshot(r);
        if (!registeredPeer.authorized && registeredPeer.authPromise) {
          return getSnapshotAsync(resolvedRoom, safeOpts);
        }
        const peerOpts = buildPeerSnapshotOpts(
          resolvedRoom,
          registeredPeer,
          safeOpts
        );
        return peerOpts ? r.getSnapshot(peerOpts) : emptySnapshot(r);
      }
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
                  : emptySnapshot(r),
              () => emptySnapshot(r)
            );
          }
          if (
            !isValidGrant(resolved) ||
            !isGrantScopeActive(resolved, resolvedRoom, Date.now())
          ) {
            return emptySnapshot(r);
          }
          return r.getSnapshot({
            ...safeOpts,
            grant: resolved,
            room: resolvedRoom,
          });
        } catch {
          return emptySnapshot(r);
        }
      }
      return r.getSnapshot({ ...safeOpts, room: resolvedRoom });
    },
    close,
    evictRoom,
    getSnapshotAsync,
    listPeers,
    resetEpoch,
    run: async <T = unknown>(
      roomName: string,
      grantOrOptions: SyncGrant | SyncServerCallOptions,
      fn: (view: Editor) => Promise<T> | T,
      extraOpts?: SyncServerCallOptions
    ): Promise<SyncServerRunResult<T>> => {
      const resolvedRoom = resolveRoomName(roomName);
      if (options.storage && !loadedRooms.has(resolvedRoom)) {
        await enqueueRoom(resolvedRoom, () => ensureRoomLoaded(resolvedRoom));
      }
      const r = getRoom(resolvedRoom);
      const persistedRun = r.getPersistedState();
      const snap = {
        revision: persistedRun.revision,
        value: persistedRun.value,
      };
      const rawGrantObj = grantOrOptions as Record<string, unknown>;
      const isDirectGrant =
        typeof rawGrantObj.actor === 'string' &&
        typeof rawGrantObj.access === 'string';
      const isActorIdGrant =
        !isDirectGrant &&
        typeof rawGrantObj.actorId === 'string' &&
        typeof rawGrantObj.access === 'string';
      const grant: SyncGrant | undefined = isDirectGrant
        ? (grantOrOptions as SyncGrant)
        : isActorIdGrant
          ? {
              ...rawGrantObj,
              access: rawGrantObj.access as SyncAccess,
              actor: rawGrantObj.actorId as string,
            }
          : (grantOrOptions as SyncServerCallOptions).grant;
      const callOpts: SyncServerCallOptions =
        isDirectGrant || isActorIdGrant
          ? { ...extraOpts, grant }
          : { ...grantOrOptions, ...extraOpts };
      const view = options.editor
        ? options.editor()
        : createEditor({
            plugins: [],
            value: cloneDocument(snap.value),
          });
      if (options.editor) {
        view.tx(
          (t) => {
            valueReplace(t, cloneDocument(snap.value));
          },
          { origin: 'sync:server-run-init', save: false }
        );
      }
      if (grant?.access === 'suggest') {
        const authoredPort = view.getPort(AuthoredPolicyPort) as
          | {
              readonly setAuthor?: (authorId?: string) => void;
              readonly setMode?: (mode: 'editing' | 'suggesting') => void;
            }
          | undefined;
        authoredPort?.setAuthor?.(grant.actor);
        authoredPort?.setMode?.('suggesting');
      }
      let refusedInk = false;
      const removeInkGuard =
        grant?.access === 'suggest'
          ? (() => {
              const check: EditorAdmissionCheck = (draft) => {
                if (
                  !allowSuggestedInk(
                    view.state.schema,
                    draft.before,
                    draft.steps,
                    grant.actor,
                    (step) => isPluginDigitization(draft.after, step)
                  )
                ) {
                  refusedInk = true;
                  return {
                    allow: false,
                    reason: 'suggest-grant-direct-edit-denied',
                  };
                }
                return true;
              };
              const internals = EDITOR_INTERNALS.get(view);
              if (internals?.registerAdmissionCheck) {
                return internals.registerAdmissionCheck(check);
              }
              internals?.admissionChecks.add(check);
              return () => {
                internals?.admissionChecks.delete(check);
              };
            })()
          : undefined;
      const proofs = new Map<string, Step>();
      const recordedSteps: Step[] = [];
      const unsub = view.subscribeCommit((commit) => {
        if (commit.meta.origin === 'sync:server-run-init') return;
        for (const step of commit.steps) {
          if (step.kind !== 'setSelection') {
            if (
              grant?.access === 'suggest' &&
              step.kind === 'recordOp' &&
              isPluginDigitization(commit.after, step)
            ) {
              proofs.set(step.id, cloneValue(step));
            }
            recordedSteps.push(step);
          }
        }
      });
      let value: T;
      try {
        value = await fn(view);
      } finally {
        removeInkGuard?.();
        unsub();
      }
      const epoch = getRoomEpoch(resolvedRoom);
      if (recordedSteps.length === 0) {
        if (options.storage) {
          const existing = await options.storage.peek?.(resolvedRoom);
          if (!existing) {
            const persisted = r.getPersistedState();
            await saveStoredRoom({
              at: Date.now(),
              document: persisted.value,
              epoch,
              log: persisted.log,
              revision: persisted.revision,
              room: resolvedRoom,
              schema: 'vnext',
              schemaIdentity: getCurrentSchemaIdentity(),
              version: persisted.revision,
            });
          }
        }
        return {
          epoch,
          ok: true,
          ...(refusedInk ? { receipt: null } : {}),
          value,
          version: snap.revision,
        };
      }
      const actorId = grant?.actor ?? callOpts.actorId ?? 'server';
      const normalizedSteps: Step[] =
        grant?.access === 'suggest' && grant.actor
          ? recordedSteps.map((step) => {
              if (
                step.kind === 'recordOp' &&
                (step.collection === 'suggestions' ||
                  step.collection === 'authored-changes') &&
                step.next &&
                typeof step.next === 'object' &&
                !Array.isArray(step.next)
              ) {
                const rec = step.next as Record<string, unknown>;
                if (
                  !rec.authorId ||
                  rec.authorId === 'anon' ||
                  rec.author === 'anon'
                ) {
                  return {
                    ...step,
                    next: {
                      ...rec,
                      ...(step.collection === 'authored-changes'
                        ? { author: grant.actor }
                        : {}),
                      authorId: grant.actor,
                    },
                  };
                }
              }
              return step;
            })
          : recordedSteps;
      const envelope: WireEnvelopeV4 = {
        actorId,
        baseRevision: snap.revision,
        clientSeq: nextServerClientSeqFor(r, actorId),
        steps: normalizedSteps,
        timestamp: Date.now(),
        version: 4,
      };
      if (grant?.access === 'suggest') {
        bindServerDigitizations(envelope, proofs);
      }
      const receipt = await server.admit(resolvedRoom, envelope, {
        ...callOpts,
        ...(grant ? { grant: trustSyncRoomGrant(grant) } : {}),
        source: 'server',
      });
      if (!receipt.accepted) {
        return { ok: false, receipt };
      }
      return {
        epoch,
        ok: true,
        receipt,
        value,
        version: receipt.revision,
      };
    },
    setPresence: async (roomName, grantOrOptions, payload, presenceOptions) => {
      const resolvedRoom = resolveRoomName(roomName);
      const grantFromOpts =
        'grant' in grantOrOptions &&
        grantOrOptions.grant &&
        typeof grantOrOptions.grant === 'object'
          ? (grantOrOptions.grant as SyncGrant)
          : undefined;
      const actor =
        'actor' in grantOrOptions && typeof grantOrOptions.actor === 'string'
          ? grantOrOptions.actor
          : (grantFromOpts?.actor ?? 'server');
      const leaseId =
        typeof presenceOptions?.leaseId === 'string'
          ? presenceOptions.leaseId
          : actor;
      let clonedPayload: PresencePayload | null = null;
      if (payload != null) {
        try {
          clonedPayload = parsePresence(JSON.stringify(payload));
        } catch {
          return;
        }
        if (!clonedPayload) return;
      }
      let map = roomPresence.get(resolvedRoom);
      if (!map) {
        map = new Map();
        roomPresence.set(resolvedRoom, map);
      }
      if (clonedPayload === null) {
        map.delete(leaseId);
        if (map.size === 0) roomPresence.delete(resolvedRoom);
      } else {
        map.set(leaseId, { actor, leaseId, payload: clonedPayload });
      }
      const roomPeers = connections.get(resolvedRoom);
      if (!roomPeers || roomPeers.size === 0) return;
      const r =
        options.storage && !loadedRooms.has(resolvedRoom)
          ? await enqueueRoom(resolvedRoom, () =>
              ensureRoomLoaded(resolvedRoom)
            )
          : getRoom(resolvedRoom);
      const persisted = r.getRawSnapshot();
      for (const peer of [...roomPeers.values()]) {
        deliverPresenceToPeer(
          resolvedRoom,
          peer,
          { actor, leaseId, payload: clonedPayload },
          () => persisted
        );
      }
    },
    update: async (roomName, grantOrOptions, fn, extraOpts) => {
      const resolvedRoom = resolveRoomName(roomName);
      if (options.storage && !loadedRooms.has(resolvedRoom)) {
        try {
          await enqueueRoom(resolvedRoom, () => ensureRoomLoaded(resolvedRoom));
        } catch {
          return {
            accepted: false,
            reason: 'unservable',
            revision: 0,
            status: 'refused',
          };
        }
      }
      const r = getRoom(resolvedRoom);
      const persistedUpdate = r.getPersistedState();
      const snap = {
        revision: persistedUpdate.revision,
        value: persistedUpdate.value,
      };
      const rawGrantObj = grantOrOptions as Record<string, unknown>;
      const isDirectGrant =
        typeof rawGrantObj.actor === 'string' &&
        typeof rawGrantObj.access === 'string';
      const isActorIdGrant =
        !isDirectGrant &&
        typeof rawGrantObj.actorId === 'string' &&
        typeof rawGrantObj.access === 'string';
      const grant: SyncGrant | undefined = isDirectGrant
        ? (grantOrOptions as SyncGrant)
        : isActorIdGrant
          ? {
              ...rawGrantObj,
              access: rawGrantObj.access as SyncAccess,
              actor: rawGrantObj.actorId as string,
            }
          : (grantOrOptions as SyncServerCallOptions).grant;
      const callOpts: SyncServerCallOptions =
        isDirectGrant || isActorIdGrant
          ? { ...extraOpts, grant }
          : { ...grantOrOptions, ...extraOpts };
      const tempEditor = options.editor
        ? options.editor()
        : createEditor({
            plugins: [],
            value: cloneDocument(snap.value),
          });
      if (options.editor) {
        tempEditor.tx(
          (t) => {
            valueReplace(t, cloneDocument(snap.value));
          },
          { origin: 'sync:server-update-init', save: false }
        );
      }
      const commit = tempEditor.tx((tx) => fn(tx, tempEditor), {
        origin: 'sync:server-update',
      });
      if (callOpts.ifHead && typeof callOpts.ifHead === 'object') {
        const head = callOpts.ifHead as {
          readonly epoch?: unknown;
          readonly revision?: unknown;
          readonly version?: unknown;
        };
        const currentEpoch = callOpts.epoch ?? getRoomEpoch(resolvedRoom);
        const currentRev = r.getRevision();
        if (
          (typeof head.epoch === 'string' && head.epoch !== currentEpoch) ||
          (typeof head.version === 'number' && head.version !== currentRev) ||
          (typeof head.revision === 'number' && head.revision !== currentRev)
        ) {
          return {
            accepted: false,
            reason: 'room-head',
            revision: currentRev,
            status: 'refused',
          };
        }
      }
      if (!commit) {
        const refusal = EDITOR_INTERNALS.get(tempEditor)?.getLastRefusal?.() as
          | { readonly code?: string; readonly reason?: string }
          | null
          | undefined;
        if (refusal) {
          const reason =
            typeof refusal.reason === 'string' && refusal.reason.length > 0
              ? refusal.reason
              : 'refused';
          const code =
            typeof refusal.code === 'string' && refusal.code.length > 0
              ? refusal.code
              : undefined;
          const actorId = grant?.actor ?? callOpts.actorId ?? 'server';
          try {
            await options.onRefused?.({
              actor: actorId,
              ...(code ? { code } : {}),
              epoch: callOpts.epoch ?? getRoomEpoch(resolvedRoom),
              kind: 'submit',
              principal: actorId,
              reason,
              room: resolvedRoom,
              writer: actorId,
            });
          } catch {
            // Observer errors never disrupt admission control flow.
          }
          return {
            accepted: false,
            ...(code ? { code } : {}),
            reason,
            revision: snap.revision,
            status: 'refused',
          };
        }
        return { accepted: true, revision: snap.revision, status: 'accepted' };
      }
      if (commit.steps.length === 0) {
        return { accepted: true, revision: snap.revision, status: 'accepted' };
      }
      const actorId = grant?.actor ?? callOpts.actorId ?? 'server';
      const envelope: WireEnvelopeV4 = {
        actorId,
        baseRevision: snap.revision,
        clientSeq: nextServerClientSeqFor(r, actorId),
        steps: commit.steps,
        timestamp: Date.now(),
        version: 4,
      };
      return server.admit(resolvedRoom, envelope, {
        ...callOpts,
        ...(grant
          ? { grant: trustSyncRoomGrant(grant), source: 'server' as const }
          : {}),
      });
    },
    updateGrant,
  };
  return server;
}

/** Request parameters for opening an in-process loopback sync transport. */
export interface LoopbackTransportRequest {
  readonly headers?: Readonly<Record<string, string | undefined>>;
  readonly room: string;
  readonly token?: string | (() => SyncTokenResult | Promise<SyncTokenResult>);
}

type ResolvedLoopbackToken =
  | { readonly kind: 'stop'; readonly stop: 'auth' | 'room' }
  | { readonly kind: 'token'; readonly token: string | undefined };

function unwrapTokenResult(
  raw: SyncTokenResult | undefined
): ResolvedLoopbackToken {
  if (typeof raw === 'string') return { kind: 'token', token: raw };
  if (raw && typeof raw === 'object') {
    if ('stop' in raw && (raw.stop === 'auth' || raw.stop === 'room')) {
      return { kind: 'stop', stop: raw.stop };
    }
    if ('token' in raw && typeof raw.token === 'string') {
      return { kind: 'token', token: raw.token };
    }
  }
  return { kind: 'token', token: undefined };
}

let loopbackSessionCounter = 0;

/** Creates an in-process `SyncTransport` wired directly to a `SyncServer`. */
export function loopbackTransport(
  server: SyncServer,
  roomOrRequest: string | LoopbackTransportRequest,
  options?: SyncServerCallOptions
): SyncTransport {
  loopbackSessionCounter += 1;
  const seqOffset = loopbackSessionCounter * 1_000_000;
  const localEnvByWireKey = new Map<
    string,
    { readonly actorId: string; readonly clientSeq: number }
  >();
  let welcomeGrant: SyncGrant | undefined;
  let welcomePromise: Promise<void> | null = null;
  let resolveWelcome: (() => void) | null = null;
  const room =
    typeof roomOrRequest === 'string' ? roomOrRequest : roomOrRequest.room;
  const reqHeaders =
    typeof roomOrRequest === 'string'
      ? options?.headers
      : (roomOrRequest.headers ?? options?.headers);
  const rawToken =
    typeof roomOrRequest === 'string' ? options?.token : roomOrRequest.token;
  const listeners = new Set<(env: WireEnvelopeV4) => void>();
  const eventListeners = new Set<(event: SyncRoomEvent) => void>();
  const presenceListeners = new Set<(cursor: SyncRemoteCursor) => void>();
  const statusListeners = new Set<() => void>();
  let activeConn: SyncServerConnection | null = null;
  let activePeerId: string | null = null;
  let connectAttempted = false;
  let connectGen = 0;
  let connectPromise: Promise<void> | null = null;
  let disconnected = false;
  let receivedWelcome = false;
  let awaitingCatchupBatch = false;
  let lastKnownRevision: number | null = null;
  let pendingWelcomeStatus: Partial<SyncStatus> | null = null;
  const advanceRevision = (rev: unknown) => {
    if (
      typeof rev === 'number' &&
      (lastKnownRevision === null || rev > lastKnownRevision)
    ) {
      lastKnownRevision = rev;
    }
  };
  let welcomeProjectionToken: string | undefined;
  let lastSchemaIdentity: SchemaIdentity | null = null;
  const pendingReceipts = new Map<
    number,
    Array<(res: ServerAdmissionResult) => void>
  >();
  const flushPendingReceipts = (reason: string) => {
    for (const [, resolvers] of pendingReceipts) {
      for (const resolve of resolvers) {
        resolve({
          accepted: false,
          reason,
          revision: 0,
          status: 'refused',
        });
      }
    }
    pendingReceipts.clear();
  };
  let status: SyncStatus = Object.freeze({
    connection: 'offline',
    stalled: false,
    unsent: 0,
    version: null,
  });

  const setStatus = (patch: Partial<SyncStatus>) => {
    status = Object.freeze({ ...status, ...patch });
    for (const listener of [...statusListeners]) {
      listener();
    }
  };

  const resolveTokenResult = async (): Promise<ResolvedLoopbackToken> => {
    if (typeof rawToken === 'function') {
      return unwrapTokenResult(await rawToken());
    }
    return { kind: 'token', token: rawToken ?? options?.token };
  };

  return {
    connect: (connectOpts?: SyncTransportConnectOptions) => {
      if (connectOpts?.schemaIdentity !== undefined) {
        lastSchemaIdentity = connectOpts.schemaIdentity;
      }
      connectAttempted = true;
      disconnected = false;
      connectGen += 1;
      const gen = connectGen;
      activePeerId = null;
      activeConn?.close();
      activeConn = null;
      receivedWelcome = false;
      awaitingCatchupBatch = false;
      pendingWelcomeStatus = null;
      welcomeGrant = undefined;
      welcomeProjectionToken = undefined;
      welcomePromise = new Promise<void>((resolve) => {
        resolveWelcome = resolve;
      });
      setStatus({
        connection: 'connecting',
        stalled: false,
        stoppedReason: undefined,
      });
      const attach = (resolved: ResolvedLoopbackToken) => {
        if (disconnected || gen !== connectGen) {
          resolveWelcome?.();
          return;
        }
        if (resolved.kind === 'stop') {
          setStatus({
            connection: 'stopped',
            stalled: false,
            stoppedReason: resolved.stop,
          });
          resolveWelcome?.();
          return;
        }
        const { token } = resolved;
        const peerId = `loopback-${Math.random().toString(36).slice(2, 8)}`;
        activePeerId = peerId;
        const conn = server.connect(
          {
            close: (code?: number) => {
              if (gen !== connectGen) return;
              if (activeConn === conn) {
                activeConn = null;
                activePeerId = null;
              }
              flushPendingReceipts('closed');
              if (
                !disconnected &&
                status.connection !== 'stopped' &&
                (code === 4401 || code === 4403 || !receivedWelcome)
              ) {
                setStatus({
                  connection: 'stopped',
                  stalled: false,
                  stoppedReason: 'auth',
                });
              }
              resolveWelcome?.();
            },
            send: (frame: string) => {
              if (typeof frame !== 'string') return;
              if (frame.startsWith('p:')) {
                try {
                  const p = JSON.parse(frame.slice(2)) as Record<
                    string,
                    unknown
                  >;
                  if (p && typeof p === 'object') {
                    const hasSelection = 'selection' in p;
                    const cursor: SyncRemoteCursor & Record<string, unknown> = {
                      ...p,
                      actor:
                        typeof p.actor === 'string' && p.actor.length > 0
                          ? p.actor
                          : typeof p.peer === 'string'
                            ? p.peer
                            : 'remote',
                      ...(typeof p.kind === 'string' ? { kind: p.kind } : {}),
                      ...(p.meta && typeof p.meta === 'object'
                        ? { meta: p.meta as SyncPresenceMeta }
                        : {}),
                      peer:
                        typeof p.peer === 'string' && p.peer.length > 0
                          ? p.peer
                          : 'remote',
                      ...(typeof p.removed === 'boolean'
                        ? { removed: p.removed }
                        : {}),
                      ...(hasSelection
                        ? {
                            selection:
                              (p.selection as SyncRemoteCursor['selection']) ??
                              null,
                          }
                        : {}),
                    } as SyncRemoteCursor & Record<string, unknown>;
                    for (const l of [...presenceListeners]) {
                      l(cursor);
                    }
                  }
                } catch {
                  // Ignore malformed presence frame
                }
                return;
              }
              try {
                const parsed = JSON.parse(frame) as Record<string, unknown>;
                if (parsed?.type === 'error' || parsed?.type === 'refused') {
                  awaitingCatchupBatch = false;
                  pendingWelcomeStatus = null;
                  if (parsed.reason === 'epoch') {
                    lastKnownRevision = null;
                  }
                  const stoppedReason: SyncStoppedReason =
                    parsed.reason === 'unauthorized'
                      ? 'auth'
                      : parsed.reason === 'epoch' ||
                          parsed.reason === 'protocol' ||
                          parsed.reason === 'unservable'
                        ? parsed.reason
                        : 'error';
                  setStatus({
                    connection: 'stopped',
                    stalled: false,
                    stoppedReason,
                  });
                  resolveWelcome?.();
                  return;
                }
                if (parsed?.type === 'welcome') {
                  receivedWelcome = true;
                  if (isValidGrant(parsed.grant)) {
                    welcomeGrant = parsed.grant;
                  }
                  if (typeof parsed.projectionToken === 'string') {
                    welcomeProjectionToken = parsed.projectionToken;
                  } else {
                    welcomeProjectionToken = undefined;
                  }
                  const access =
                    parsed.access === 'edit' ||
                    parsed.access === 'read' ||
                    parsed.access === 'suggest'
                      ? parsed.access
                      : welcomeGrant?.access;
                  const hasCatchup = parsed.hasCatchup === true;
                  if (!hasCatchup) {
                    advanceRevision(parsed.revision ?? parsed.version);
                  }
                  const metaPatch: Partial<SyncStatus> = {
                    ...(access ? { access } : {}),
                    ...(welcomeGrant?.actor
                      ? { actor: welcomeGrant.actor }
                      : typeof parsed.actor === 'string'
                        ? { actor: parsed.actor }
                        : {}),
                    ...(typeof parsed.decide === 'boolean'
                      ? { decide: parsed.decide }
                      : {}),
                    ...(welcomeGrant?.delegatedActors !== undefined
                      ? { delegatedActors: welcomeGrant.delegatedActors }
                      : {}),
                    ...(typeof parsed.peer === 'string'
                      ? { peer: parsed.peer }
                      : {}),
                  };
                  if (hasCatchup) {
                    awaitingCatchupBatch = true;
                    pendingWelcomeStatus = metaPatch;
                  } else {
                    awaitingCatchupBatch = false;
                    pendingWelcomeStatus = null;
                    setStatus({
                      ...metaPatch,
                      connection: 'connected',
                      stalled: false,
                      stoppedReason: undefined,
                      ...(lastKnownRevision !== null
                        ? { version: lastKnownRevision }
                        : {}),
                    });
                    resolveWelcome?.();
                  }
                  return;
                }
                if (parsed?.type === 'grant') {
                  if (isValidGrant(parsed.grant)) {
                    welcomeGrant = parsed.grant;
                    setStatus({
                      access: welcomeGrant.access,
                      actor: welcomeGrant.actor,
                      ...(welcomeGrant.decide !== undefined
                        ? { decide: welcomeGrant.decide }
                        : {}),
                      delegatedActors: welcomeGrant.delegatedActors,
                    });
                  }
                  if (typeof parsed.projectionToken === 'string') {
                    welcomeProjectionToken = parsed.projectionToken;
                  }
                  return;
                }
                if (
                  parsed?.type === 'receipt' &&
                  typeof parsed.seq === 'number'
                ) {
                  const resolvers = pendingReceipts.get(parsed.seq);
                  if (resolvers && resolvers.length > 0) {
                    pendingReceipts.delete(parsed.seq);
                    const rawRes =
                      parsed.result && typeof parsed.result === 'object'
                        ? (parsed.result as ServerAdmissionResult)
                        : ({
                            accepted: parsed.ok === true,
                            ...(typeof parsed.code === 'string'
                              ? { code: parsed.code }
                              : {}),
                            ...(typeof parsed.reason === 'string'
                              ? { reason: parsed.reason }
                              : {}),
                            revision:
                              typeof parsed.version === 'number'
                                ? parsed.version
                                : 0,
                            status:
                              parsed.status === 'accepted'
                                ? 'accepted'
                                : 'refused',
                          } as ServerAdmissionResult);
                    for (const resolver of resolvers) {
                      resolver(rawRes);
                    }
                  }
                  return;
                }
                if (parsed?.type === 'event' && parsed.event) {
                  for (const l of [...eventListeners]) {
                    l(parsed.event as SyncRoomEvent);
                  }
                  return;
                }
                if (
                  parsed?.type === 'batch' &&
                  Array.isArray(parsed.envelopes)
                ) {
                  for (const rawEnv of parsed.envelopes) {
                    if (
                      rawEnv &&
                      typeof rawEnv === 'object' &&
                      (rawEnv as Record<string, unknown>).version === 4 &&
                      typeof (rawEnv as Record<string, unknown>).actorId ===
                        'string'
                    ) {
                      let env = rawEnv as WireEnvelopeV4;
                      advanceRevision(env.revision);
                      const mapped = localEnvByWireKey.get(
                        `${env.actorId}:${env.clientSeq}`
                      );
                      if (mapped) {
                        env = {
                          ...env,
                          actorId: mapped.actorId,
                          clientSeq: mapped.clientSeq,
                        };
                      }
                      for (const l of [...listeners]) {
                        l(env);
                      }
                    }
                  }
                  advanceRevision(parsed.revision ?? parsed.version);
                  if (awaitingCatchupBatch) {
                    awaitingCatchupBatch = false;
                    const welcomePatch = pendingWelcomeStatus ?? {};
                    pendingWelcomeStatus = null;
                    setStatus({
                      ...welcomePatch,
                      connection: 'connected',
                      stalled: false,
                      stoppedReason: undefined,
                      ...(lastKnownRevision !== null
                        ? { version: lastKnownRevision }
                        : {}),
                    });
                    resolveWelcome?.();
                  } else if (lastKnownRevision !== null) {
                    setStatus({ version: lastKnownRevision });
                  }
                  return;
                }
                if (
                  parsed?.version === 4 &&
                  typeof parsed.actorId === 'string'
                ) {
                  let env = parsed as unknown as WireEnvelopeV4;
                  advanceRevision(env.revision);
                  const mapped = localEnvByWireKey.get(
                    `${env.actorId}:${env.clientSeq}`
                  );
                  if (mapped) {
                    env = {
                      ...env,
                      actorId: mapped.actorId,
                      clientSeq: mapped.clientSeq,
                    };
                  }
                  for (const l of [...listeners]) {
                    l(env);
                  }
                }
              } catch {
                // Ignore non-JSON string messages
              }
            },
          },
          {
            ...(options?.grant ? { grant: options.grant } : {}),
            ...(reqHeaders ? { headers: reqHeaders } : {}),
            ...(options?.lens !== undefined ? { lens: options.lens } : {}),
            peerId,
            room,
            ...(token !== undefined ? { token } : {}),
          }
        );
        if (disconnected || gen !== connectGen) {
          conn.close();
          if (activePeerId === peerId) activePeerId = null;
          return;
        }
        activeConn = conn;
        if (status.connection !== 'stopped') {
          void conn.receive(
            JSON.stringify({
              epoch: null,
              protocol: 5,
              room,
              schema: lastSchemaIdentity,
              ...(token !== undefined ? { token } : {}),
              type: 'hello',
              version: lastKnownRevision,
            })
          );
        }
      };

      if (typeof rawToken === 'function') {
        try {
          const res = rawToken();
          if (isThenable(res)) {
            connectPromise = Promise.resolve(res).then(
              (val) => {
                if (gen !== connectGen) return;
                connectPromise = null;
                attach(unwrapTokenResult(val));
              },
              () => {
                if (gen !== connectGen) return;
                connectPromise = null;
                activePeerId = null;
                if (!disconnected) {
                  setStatus({
                    connection: 'stopped',
                    stalled: true,
                    stoppedReason: 'auth',
                  });
                }
                resolveWelcome?.();
              }
            );
          } else {
            connectPromise = null;
            attach(unwrapTokenResult(res));
          }
        } catch {
          connectPromise = null;
          activePeerId = null;
          if (!disconnected) {
            setStatus({
              connection: 'stopped',
              stalled: true,
              stoppedReason: 'auth',
            });
          }
          resolveWelcome?.();
        }
      } else {
        connectPromise = null;
        attach({ kind: 'token', token: rawToken ?? options?.token });
      }
    },
    disconnect: () => {
      connectGen += 1;
      disconnected = true;
      activePeerId = null;
      connectPromise = null;
      activeConn?.close();
      activeConn = null;
      awaitingCatchupBatch = false;
      pendingWelcomeStatus = null;
      flushPendingReceipts('disconnected');
      resolveWelcome?.();
      setStatus({
        connection: 'offline',
        stalled: false,
        stoppedReason: 'manual',
      });
    },
    getInitialSnapshot: async () => {
      if (connectPromise) await connectPromise;
      if (welcomePromise) {
        await welcomePromise;
      }
      if (status.connection === 'stopped') {
        throw new Error(
          `Sync transport stopped: ${status.stoppedReason ?? 'auth'}`
        );
      }
      if (activePeerId) {
        return server.getSnapshotAsync(room, {
          ...options,
          ...(reqHeaders ? { headers: reqHeaders } : {}),
          peerId: activePeerId,
        });
      }
      const resolved = await resolveTokenResult();
      if (resolved.kind === 'stop') {
        setStatus({
          connection: 'stopped',
          stalled: false,
          stoppedReason: resolved.stop,
        });
        return null;
      }
      return server.getSnapshotAsync(room, {
        ...options,
        ...(reqHeaders ? { headers: reqHeaders } : {}),
        ...(resolved.token !== undefined ? { token: resolved.token } : {}),
      });
    },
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
    onPresence: (listener: (cursor: SyncRemoteCursor) => void) => {
      presenceListeners.add(listener);
      return () => {
        presenceListeners.delete(listener);
      };
    },
    sendPresence: (payload) => {
      if (!activeConn || disconnected || status.connection === 'stopped') {
        return;
      }
      const raw = payload as Record<string, unknown>;
      void activeConn.receive(
        `p:${JSON.stringify({
          ...raw,
          actor: welcomeGrant?.actor ?? payload.actor,
          ...(payload.meta ? { meta: payload.meta } : {}),
          ...(status.peer ? { peer: status.peer } : {}),
          ...('selection' in raw ? { selection: payload.selection } : {}),
        })}`
      );
    },
    send: async (env: WireEnvelopeV4) => {
      const makeDisconnected = () => ({
        accepted: false,
        reason: 'disconnected',
        retryable: true,
        revision: server.getRoom(room).getRevision(),
        status: 'refused' as const,
      });
      if (connectPromise) await connectPromise;
      const sendGen = connectGen;
      if (disconnected || (connectAttempted && !activePeerId)) {
        return makeDisconnected();
      }
      if (welcomePromise) {
        await welcomePromise;
      }
      if (
        disconnected ||
        sendGen !== connectGen ||
        (connectAttempted && !activePeerId)
      ) {
        return makeDisconnected();
      }
      const peerId = activePeerId;
      const resolved: ResolvedLoopbackToken = peerId
        ? { kind: 'token', token: undefined }
        : await resolveTokenResult();
      if (resolved.kind === 'stop') {
        setStatus({
          connection: 'stopped',
          stalled: false,
          stoppedReason: resolved.stop,
        });
        return {
          accepted: false,
          reason: resolved.stop,
          revision: 0,
          status: 'refused',
        };
      }
      if (
        disconnected ||
        sendGen !== connectGen ||
        (connectAttempted && !activePeerId)
      ) {
        return makeDisconnected();
      }
      const grant = welcomeGrant ?? options?.grant;
      const hasDelegation = Boolean(grant?.delegatedActors?.length);
      const wireActorId =
        grant && !hasDelegation && grant.actor !== env.actorId
          ? grant.actor
          : env.actorId;
      const wireClientSeq = seqOffset + env.clientSeq;
      const wireEnv: WireEnvelopeV4 = {
        ...env,
        actorId: wireActorId,
        clientSeq: wireClientSeq,
      };
      localEnvByWireKey.set(`${wireActorId}:${wireClientSeq}`, {
        actorId: env.actorId,
        clientSeq: env.clientSeq,
      });
      let res: ServerAdmissionResult;
      const conn = activeConn;
      if (
        conn &&
        !disconnected &&
        status.connection !== 'stopped' &&
        !('ciphertext' in wireEnv) &&
        wireEnv.encryptedPayload === undefined
      ) {
        const submitFrame = JSON.stringify({
          actor: wireActorId,
          base: wireEnv.baseRevision,
          change: { steps: wireEnv.steps, version: 4 },
          ...(welcomeProjectionToken !== undefined
            ? { projectionToken: welcomeProjectionToken }
            : {}),
          seq: wireClientSeq,
          txId: `${wireActorId}:${wireClientSeq}`,
          type: 'submit',
          writer: wireActorId,
        });
        res = await new Promise<ServerAdmissionResult>((resolve) => {
          let list = pendingReceipts.get(wireClientSeq);
          if (!list) {
            list = [];
            pendingReceipts.set(wireClientSeq, list);
          }
          list.push(resolve);
          const settlePending = (reason: string) => {
            const current = pendingReceipts.get(wireClientSeq);
            if (!current) return;
            const idx = current.indexOf(resolve);
            if (idx !== -1) {
              current.splice(idx, 1);
              if (current.length === 0) pendingReceipts.delete(wireClientSeq);
              resolve({
                accepted: false,
                reason,
                revision: 0,
                status: 'refused',
              });
            }
          };
          void Promise.resolve(conn.receive(submitFrame)).then(
            () => {
              // If the server closed or silently dropped the frame without sending a receipt, settle cleanly.
              settlePending('refused');
            },
            () => {
              settlePending('error');
            }
          );
        });
      } else {
        res = await server.admit(room, wireEnv, {
          ...options,
          ...(reqHeaders ? { headers: reqHeaders } : {}),
          ...(peerId ? { peerId } : {}),
          ...(resolved.token !== undefined ? { token: resolved.token } : {}),
        });
      }
      if (res.accepted) {
        advanceRevision(res.revision);
      }
      if (res.accepted && res.committed) {
        return {
          ...res,
          committed: {
            ...res.committed,
            actorId: env.actorId,
            clientSeq: env.clientSeq,
          },
        };
      }
      return res;
    },
    subscribeStatus: (listener: () => void) => {
      statusListeners.add(listener);
      return () => {
        statusListeners.delete(listener);
      };
    },
  };
}

function isBearerProtocolPart(part: string): boolean {
  return part.toLowerCase().startsWith('bearer.');
}

function readUpgradeProtocolHeader(
  input:
    | Request
    | Readonly<{
        readonly headers?:
          | Headers
          | Readonly<Record<string, string | readonly string[] | undefined>>;
      }>
    | string
    | null
    | undefined
): string | null {
  if (!input) return null;
  if (typeof input === 'string') return input;
  if (typeof input === 'object' && 'headers' in input && input.headers) {
    const { headers } = input;
    if (typeof (headers as Headers).get === 'function') {
      return (headers as Headers).get('sec-websocket-protocol');
    }
    const rec = headers as Record<
      string,
      string | readonly string[] | undefined
    >;
    const raw = rec['sec-websocket-protocol'] ?? rec['Sec-WebSocket-Protocol'];
    if (typeof raw === 'string') return raw;
    if (Array.isArray(raw)) return raw.join(', ');
  }
  return null;
}

/** Extracts the negotiated sync subprotocol and bearer token from upgrade headers. */
export function parseSyncUpgradeProtocol(
  input:
    | Request
    | Readonly<{
        readonly headers?:
          | Headers
          | Readonly<Record<string, string | readonly string[] | undefined>>;
      }>
    | string
    | null
    | undefined
): {
  readonly protocol: string;
  readonly token: string | null;
} | null {
  const header = readUpgradeProtocolHeader(input);
  if (!header) return null;
  const parts = header
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean);
  const nonBearerParts = parts.filter((p) => !isBearerProtocolPart(p));
  const protocol =
    nonBearerParts.find((p) => p.toLowerCase().startsWith('editor-sync')) ??
    null;
  if (!protocol) return null;
  const tokenPart = parts.find(isBearerProtocolPart);
  const token = tokenPart ? tokenPart.slice('bearer.'.length).trim() : '';
  return {
    protocol,
    token: token.length > 0 ? token : null,
  };
}
