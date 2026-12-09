import {
  getAuthoredSyncCapability,
  readAuthoredView,
} from '../../core/authored-runtime';
import { canonicalJsonString } from '../../core/canonical-digest';
import {
  DocumentChange,
  type DocumentChangeJson,
  getV4Steps,
  documentChangeBetween,
} from '../../core/change/document-change';
import { jsonEqual } from '../../core/change/json';
import type { DocumentSetPropertyResolver } from '../../core/change/root-change';
import {
  isElementNode,
  type JsonEditorValue,
  type JsonNode,
} from '../../core/change/tokens';
import {
  collectRepairIdsFromSteps,
  type GridSchemaSpec,
  gridSchemaSpecOf,
} from '../../core/change/v4/grid';
import { collectAllValueElementIds } from '../../core/change/v4/ids';
import {
  mapV4StreamPoints,
  type MapV4PointOptions,
} from '../../core/change/v4/map-point';
import { cloneValue } from '../../core/clone';
import { withoutRepairOrphans } from '../../core/document-admission';
import {
  getEditorRuntimeOwner,
  getEditorSchema,
} from '../../core/editor-runtime';
import { getInternalEditorLens, isEditorLens } from '../../core/lens';
import {
  liftLensChange,
  mapCanonicalPresenceToLens,
  mapLensPresenceToCanonical,
  projectDocumentChangeFromSnapshots,
  projectDocumentWithLens,
  verifyLensCanonicalTransition,
} from '../../core/lens-change-project';
import {
  mapCanonicalReservationRangeToLens,
  mapLensReservationRangeToCanonical,
  verifyLensWritableBlock,
} from '../../core/lens-reservation';
import type { LensProjectionSnapshot } from '../../core/lens-runtime';
import {
  collectMutationFootprint,
  type MutationBudget,
  mutationBudgetRefusalCode,
  validateMutationBudget,
} from '../../core/mutation-budget';
import { getCompiledEditorSchema } from '../../core/plugin-registry';
import { applyDocumentChange } from '../../core/public-state';
import { withRecordConstraintReplayExempt } from '../../core/record-constraints';
import { getValueRecords, withValueRecords } from '../../core/record-store';
import { EditorReadOnlyError } from '../../core/refusal';
import {
  createElementIdMint,
  type ElementIdMint,
  parseScopedElementId,
} from '../../core/reserved-element-id';
import {
  type CompiledEditorSchema,
  schemaSetValuedResolver,
} from '../../core/schema-compiler';
import {
  getSchemaLensGraphValidator,
  isForwardSchemaTransition,
  isSchemaLensGraph,
  isSchemaLensWrapperId,
  SchemaLensError,
  translateDocumentChangeWithSchemaLens,
  translateDocumentChangeWithSchemaLensDetailed,
  translateDocumentWithSchemaLens,
  translateElementNodeWithSchemaLens,
} from '../../core/schema-lens';
import {
  DEFAULT_SENSITIVITY_LATTICE,
  type SensitivityLattice,
} from '../../core/sensitivity';
import { createSensitivityLens } from '../../core/sensitivity-lens';
import {
  bindSharedRoom,
  registerSyncActorElementMint,
  registerSyncWriterScope,
} from '../../core/shared-room';
import {
  commitOrigin,
  evaluateTriggers,
  isValidIdempotencyKey,
  isValidOrigin,
  isValidOutboxTopic,
  normalizeOutboxPayload,
  OUTBOX_MAX_ATTEMPTS,
  OUTBOX_MAX_INTENTS_PER_COMMIT,
  TRIGGER_MAX_HOP_DEPTH,
  type CommitOrigin,
  type EditorTriggerContext,
  type OutboxIntentDraft,
  type TriggerDefinition,
} from '../../core/trigger';
import { createAuthoredEditorView } from '../../editor-runtime-view';
import type {
  AnyEditor,
  Editor,
  EditorCommitChanged,
  EditorUpdateTransaction,
  EditorView,
  Value,
} from '../../interfaces/editor';
import { type EditorLens, EditorLensError } from '../../interfaces/lens';
import type {
  EditorSchemaIdentity,
  NamedEditorSchemaIdentity,
} from '../../interfaces/schema';
import type { SchemaLens, SchemaLensGraph } from '../../interfaces/schema-lens';
import {
  getAttachedTelemetrySink,
  registerTelemetryHost,
  TELEMETRY_WORK_COUNTER_INDEX,
} from '../../telemetry/internal';
import { TelemetryOp } from '../../telemetry/types';
import { capabilityScopeToLens, composeLenses } from '../wire/capability-lens';
import {
  createWireChunkBudget,
  createWireChunkReceiver,
  createWireChunkSender,
  encodeChunkAbort,
  isChunkFrame,
  normalizeChunkBytes,
  normalizeMaxDocumentBytes,
  parseChunkFrame,
  SYNC_DEFAULT_MAX_AGGREGATE_TRANSFER_BYTES,
  SYNC_DEFAULT_MAX_DOCUMENT_BYTES,
  SYNC_MAX_CHUNKED_CHANGE_BYTES,
  utf8ByteLength,
  type WireCreditPool,
} from '../wire/chunking';
import {
  computeDestroyedKeyDigest,
  type ErasureBasis,
  type ErasureCertificate,
  issueErasureCertificate,
  verifyErasureCertificate,
} from '../wire/crypto-shred';
import type { DidKey, SigningInput } from '../wire/did-key';
import {
  buildComplianceLedger,
  type ComplianceLedger,
  complianceEntryTimestamp,
  createEDiscoveryManifest,
  type EDiscoveryManifest,
  materializeHoldStates,
  type SpoliationConflict,
} from '../wire/ediscovery';
import { isPlainObject, readRoomEventFrame } from '../wire/json';
import type {
  LegalHoldExtensionRecord,
  LegalHoldRecord,
  LegalHoldReleaseRecord,
} from '../wire/legal-hold';
import { evaluateActiveLegalHolds } from '../wire/legal-hold-eval';
import {
  cloneWireSelection,
  encodePresenceServerFrame,
  isWireSelection,
  parsePresenceClientFrame,
  readLeaseReservation,
  readPresenceFollowPeerId,
  readPresenceMeta,
  readPresencePeerState,
  readPresencePointer,
  readPresenceViewport,
  sameLeaseReservation,
  SYNC_MAX_PRESENCE_STATE_FRAME_BYTES,
  SYNC_PRESENCE_PREFIX,
  type SyncLeaseConflict,
  type SyncLeaseRange,
  type SyncLeaseReservation,
  type SyncPresenceMeta,
  type SyncPresencePeerState,
  type SyncPresencePointer,
  type SyncPresenceViewport,
  type SyncWireSelection,
} from '../wire/presence';
import {
  type SyncBlocksRequest,
  type SyncClientMessage,
  type SyncDocumentSnapshot,
  type SyncEntry,
  type SyncHello,
  type SyncReauth,
  type SyncReceipt,
  type SyncRoomEvent,
  type SyncServerMessage,
  type SyncSkeletonRequest,
  type SyncSubmit,
  type SyncSubmitRefusal,
  SYNC_CLOSE,
  SYNC_LENS_WRITER,
  SYNC_MAX_BEFORE_WELCOME_BYTES,
  SYNC_MAX_EVENT_BYTES,
  SYNC_MAX_MESSAGE_BYTES,
  SYNC_MAX_RETRY_AFTER_MS,
  SYNC_MAX_TOKEN_LENGTH,
  SYNC_PING,
  SYNC_PONG,
  SYNC_PROTOCOL,
  SYNC_RULES,
  digestOf,
  dispositionOf,
  documentDigestOf,
  documentOf,
  judgeV4DecisionSpan,
  measureMessage,
  rebaseOver,
  sameDocument,
  setValuedIn,
  schemaFingerprintOf,
} from '../wire/protocol';
import { sha256HexSync } from '../wire/sha256';
import {
  buildIndexedDocumentBlocks,
  type DocumentBlockBatch,
  type DocumentBlockQuery,
  type DocumentSkeleton,
  pageIndexedSkeleton,
  sliceIndexedDocumentBlocks,
} from '../wire/skeleton';
import { type SyncClock, systemClock, uuidForClock } from '../wire/transport';
import { type MalformedSubmit, readClientMessage } from './client-message';
import {
  type ChangeClaim,
  delegatedAccessOf,
  isGrantExpired,
  isValidPolicyCode,
  readEntryMeta,
  readSyncGrant,
  type SyncAtHead,
  type SyncAuthored,
  type SyncCover,
  type SyncGrant,
  type SyncHead,
  type SyncJudgeView,
  type SyncStep,
  type SyncTakeBack,
} from './grant';
import { ownersToBind, seedOwnersOf } from './owners';
import type {
  ChangeOwner,
  Checkpoint,
  ClaimedOutboxIntent,
  ExpectedActorLease,
  OutboxIntent,
  OutboxIntentInput,
  RemappedLeaseReservation,
  ScopeRecord,
  StoredEntry,
  StoredReceipt,
  StoredRoom,
  SyncActorLease,
  SyncOutboxAckOptions,
  SyncOutboxAckResult,
  SyncOutboxClaimOptions,
  SyncOutboxDiscardOptions,
  SyncOutboxDiscardResult,
  SyncOutboxListOptions,
  SyncOutboxNackOptions,
  SyncOutboxNackResult,
  SyncOutboxReplayOptions,
  SyncOutboxReplayResult,
  SyncProjectionCursor,
  SyncProjectionCursorCommit,
  SyncProjectionCursorCommitResult,
  SyncProjectionDelta,
  SyncSchemaBoundary,
  SyncStorageExpected,
  SyncStorage,
} from './storage';
import {
  canonicalElementHash,
  checkV4Admission,
  EVENT_SCOPE_PREFIX,
} from './v4-admission';
import {
  type LaterEntry,
  v4OwnTakeBack,
  v4PutAllIndexOf,
  v4PutEntryAt,
  v4TakeBack,
} from './v4-take-back';

const IDLE_MS = 60_000;
const CHECKPOINT_EVERY = 256;
const CHECKPOINT_BYTES = SYNC_MAX_MESSAGE_BYTES;
const TAKE_BACK_SCAN = 256;
const RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_WAITING = 8;
const MAX_REFUSED = MAX_WAITING;
const MAX_WAITING_BYTES =
  SYNC_MAX_MESSAGE_BYTES + SYNC_MAX_BEFORE_WELCOME_BYTES;

const ABUSE_REFUSALS: ReadonlySet<string> = new Set<SyncSubmitRefusal>([
  'digest',
  'grant',
  'invalid',
  'reused',
  'writer',
]);
const TERMINAL_PEER_REFUSALS: ReadonlySet<string> = new Set<SyncSubmitRefusal>([
  'digest',
  'expired',
  'grant',
  'invalid',
  'lease',
  'lost',
  'normalized',
  'policy',
  'record',
  'root-lifecycle',
  'size',
  'writer',
]);
const MAX_CACHED_PEER_REFUSALS = 256;

const REMOTE = { tags: ['collaboration', 'history-skip'] } as const;
const SERVER_ADMIT = {
  tags: ['collaboration', 'history-skip', 'sync-admit'],
} as const;
const SERVER_WRITER = 'server';

const seedScopesOf = (document: JsonEditorValue): readonly ScopeRecord[] => {
  const seen = new Map<string, number>();
  const visit = (nodes: readonly JsonNode[]) => {
    for (const node of nodes) {
      if (!isElementNode(node)) continue;
      if (typeof node.id === 'string' && !isSchemaLensWrapperId(node.id)) {
        const parsed = parseScopedElementId(node.id);

        if (parsed) {
          const prior = seen.get(parsed.scope);

          if (prior === undefined || parsed.counter > prior) {
            seen.set(parsed.scope, parsed.counter);
          }
        }
      }
      visit(node.children);
    }
  };

  visit(document.children);
  if (document.roots) {
    for (const nodes of Object.values(document.roots)) {
      visit(nodes);
    }
  }
  const eventRecords = document.records?.['authored-events'];

  if (eventRecords) {
    for (const entry of Object.values(eventRecords)) {
      const scope =
        entry && typeof entry === 'object' ? entry.scope : undefined;

      if (typeof scope === 'string' && scope.length > 0) {
        seen.set(`${EVENT_SCOPE_PREFIX}${scope}`, -1);
      }
    }
  }

  return [...seen.entries()].map(([scope, maxCounter]) => ({
    maxCounter,
    scope,
    writer: null,
  }));
};

const AUTHORED_RECORD_SET_NAMES = new Set([
  'authored-contexts',
  'authored-events',
  'authored-meta',
  'authored-verdicts',
]);

function plainCovers(
  step: SyncStep,
  grant: SyncGrant,
  schema: CompiledEditorSchema
): SyncCover;
function plainCovers(
  step: SyncStep,
  grant: SyncGrant,
  schema: CompiledEditorSchema,
  head: SyncHead | undefined
): SyncAtHead | SyncCover;
function plainCovers(
  _step: SyncStep,
  grant: SyncGrant,
  _schema: CompiledEditorSchema,
  head?: SyncHead
): SyncAtHead | SyncCover {
  if (grant.access !== 'edit') {
    return { kind: 'refused', why: { kind: 'uncovered' } };
  }

  return head ? { kind: 'at-head' } : { claims: [], kind: 'covered' };
}

const PLAIN_AUTHORED: SyncAuthored = Object.freeze({
  claimsIn: () => [],
  covers: plainCovers,
  decidedIn: () => [],
});

const resolveRoomAuthored = (
  editor: AnyEditor,
  explicit?: SyncAuthored
): Readonly<{ authored: SyncAuthored; hasAuthored: boolean }> => {
  const capability = explicit ?? getAuthoredSyncCapability(editor);
  const compiled = getCompiledEditorSchema(editor);

  if (!capability) {
    for (const setName of compiled.recordSets.keys()) {
      if (AUTHORED_RECORD_SET_NAMES.has(setName)) {
        throw new Error(
          `Sync room schema declares authored record set "${setName}", so authored() must be installed on the room editor.`
        );
      }
    }

    return { authored: PLAIN_AUTHORED, hasAuthored: false };
  }

  return { authored: capability, hasAuthored: true };
};

export type { SyncAccess, SyncDelegatedActor, SyncGrant } from './grant';

/**
 * Full-replace durable non-socket presence update for a server actor (such as
 * an AI agent). Each call replaces the lease's complete presence snapshot
 * (`selection`, `pointer`, `meta`); pass `null` to `server.setPresence` to
 * clear the lease. Because leases persist durably in `SyncStorage`, use
 * WebSocket `p:` frames for high-frequency spatial pointer streaming.
 */
export type SyncServerPresenceInput = Readonly<{
  /** Optional room epoch guard; updates for a mismatched loaded epoch return `{ ok: false, reason: 'epoch' }`. */
  epoch?: string;
  /** Optional 1-hop `followPeerId` target (`1..512` chars; cannot equal own lease peer ID). */
  followPeerId?: string;
  meta?: SyncPresenceMeta;
  /** Optional spatial pointer coordinate (`{ surface?, x, y }`). Omitting clears any prior pointer on this lease. */
  pointer?: SyncPresencePointer;
  /** Optional TTL-leased soft block/range reservation (`{ blocks?, ranges?, mode? }`). */
  reservation?: SyncLeaseReservation;
  /** Optional wire selection (defaults to `null` when omitted). */
  selection?: SyncWireSelection | null;
  /** Lease duration in ms (default 30_000; throws RangeError outside 1_000..300_000; clamped by grant.expiresAt). */
  ttlMs?: number;
  /** Authoritative room version that produced `selection` (required when `selection` is non-null on an unloaded room). */
  version?: number;
  /** Optional collaborative viewport (`{ x?, y?, width?, height?, zoom?, anchorBlockId?, root?, surface?, spotlight? }`). */
  viewport?: SyncPresenceViewport;
}>;

/** Options identifying one durable server presence lease slot and optional fencing generation. */
export type SyncServerPresenceOptions = Readonly<{
  /**
   * Optional monotonic generation CAS fence. Pass `0` to require no active lease;
   * pass the active lease's `generation` to renew (preserving `generation`) or
   * clear without clobbering a newer holder.
   */
  expectedGeneration?: number;
  /** Optional lease slot ID (1..64 of `[A-Za-z0-9._-]`, default `'default'`). */
  leaseId?: string;
}>;

/** Outcome of `SyncServer.setPresence`. */
export type SyncActorLeaseResult =
  | Readonly<{ lease: SyncActorLease | null; ok: true }>
  | Readonly<{
      actualGeneration: number | null;
      conflicts: readonly SyncLeaseConflict[];
      ok: false;
      reason: 'conflict';
    }>
  | Readonly<{
      actualGeneration: number | null;
      ok: false;
      reason: 'epoch' | 'generation' | 'grant';
    }>;

/** Trigger context passed to `SyncServerOptions.triggers` on canonical candidate commits. */
export type SyncTriggerContext<TEditor extends AnyEditor = AnyEditor> =
  EditorTriggerContext<TEditor> &
    Readonly<{
      actor: string;
      epoch: string;
      principal: string;
      revision: number;
      room: string;
      txId?: string;
    }>;

/** Internal host notification callbacks wired by platform hosts such as `SyncRoomHost`. */
export type SyncServerHostHooks = Readonly<{
  onLeaseDeadline?: (room: string, expiresAt: number) => Promise<void> | void;
  onOutboxDeadline?: (room: string, deadline: number) => Promise<void> | void;
  onOutboxPending?: (room: string) => Promise<void> | void;
  registerPruner?: (
    prune: (room: string, now: number) => Promise<void>
  ) => void;
}>;

/** Room identifier and strict auth token passed to `authorize(request)`. */
export type SyncRequest = Readonly<{ room: string; token: string }>;

/** Host-supplied connection request. `token` is optional because protocol v2 sends it in `hello`. */
export type SyncConnectRequest = Readonly<{ room: string; token?: string }>;

/** Selector targeting connected peers in `disconnect` and `updateGrant`. */
export type SyncPeerMatch =
  | Readonly<{ actor: string; peer?: string }>
  | Readonly<{ actor?: string; peer: string }>;

/**
 * Selects live joined peers for `SyncServer.broadcast` and `SyncServer.disconnect`.
 * Predicate functions must be synchronous and return literal `true` to match.
 */
export type SyncBroadcastMatch =
  | SyncPeerMatch
  | ((grant: SyncGrant, peer: string) => boolean);

/** Snapshot of one live joined peer connected to a sync room. */
export type SyncConnectedPeer = Readonly<{
  grant: SyncGrant;
  peer: string;
}>;

/** Room context passed to `SyncServerOptions.lens` and `projectionKey`. */
export type SyncLensContext = Readonly<{
  room: string;
}>;

/** Compact projected stream cursor persisted across Durable Object hibernation. */
export type SyncProjectedConnectionCursor = Readonly<{
  projectedVersion: number;
  projectionToken: string;
  ring: ReadonlyArray<readonly [number, number]>;
  sentCanonicalVersion: number;
}>;

/**
 * What a connection holds between two messages, as plain data, so a host
 * whose platform drops its memory can keep the connection alive across it.
 */
export type SyncConnectionSnapshot =
  | Readonly<{ kind: 'closed' }>
  | Readonly<{ kind: 'pending'; peer: string; since: number }>
  | Readonly<{
      epoch: string;
      grant: SyncGrant;
      installing?: true;
      kind: 'joined';
      lensCursor?: SyncProjectedConnectionCursor;
      peer: string;
      presence: SyncPresencePeerState | null;
      protocol: number;
      refused: number;
      schema: string;
    }>;

/** Handle for one connected peer socket managed by a sync server. */
export type SyncConnection = Readonly<{
  close: () => void;
  /** Settles once the message is handled; turn failures call `onError` and close with 1011. */
  receive: (data: string) => Promise<void>;
}>;

/** Room view passed to `server.run` and `server.update` callbacks. */
export type SyncServerEditorView<TEditor> = Omit<TEditor, 'root'> &
  Pick<EditorView, 'root'>;

type SyncServerUpdateTransaction<TEditor extends AnyEditor> =
  TEditor extends Editor<infer V, infer TPlugins>
    ? EditorUpdateTransaction<V, TPlugins>
    : EditorUpdateTransaction;

/** Outcome of one serialized room turn run via `server.run`. */
export type SyncServerRunResult<T> =
  | Readonly<{
      duplicate?: false;
      epoch?: string;
      ok: true;
      outbox?: readonly OutboxIntent[];
      receipt: SyncReceipt | null;
      revision?: number;
      value: T;
      version?: number;
    }>
  | Readonly<{
      duplicate: true;
      epoch: string;
      ok: true;
      outbox?: readonly OutboxIntent[];
      receipt: SyncReceipt & Readonly<{ status: 'duplicate' }>;
      revision?: number;
      version: number;
    }>
  | Readonly<{
      epoch?: string;
      ok: false;
      receipt: SyncReceipt;
      revision?: number;
    }>;

/**
 * Connects a socket host. A `restored` snapshot reinstates a connection the
 * host kept across a restart without a new hello: nothing is sent or authorized.
 */
export type SyncConnect = (
  host: Readonly<{
    close: (code?: number, reason?: string) => void;
    creditPool?: WireCreditPool;
    onSnapshot?: (snapshot: SyncConnectionSnapshot) => void;
    send: (data: string) => void;
  }>,
  request: SyncConnectRequest,
  restored?: SyncConnectionSnapshot
) => SyncConnection;

/** Options for `SyncServer.getSkeleton`. */
export type SyncGetSkeletonOptions = SyncGetDocumentOptions &
  Readonly<{
    heightHints?: Readonly<Record<string, number>>;
    limit?: number;
    start?: number;
  }>;

/** Options for `SyncServer.getDocument`. */
export type SyncGetDocumentOptions =
  | Readonly<{
      grant?: undefined;
      raw?: false;
      schema?: string | EditorSchemaIdentity;
      version?: number;
    }>
  | Readonly<{
      grant: SyncGrant;
      raw?: false;
      schema?: string | EditorSchemaIdentity;
      version?: number;
    }>
  | Readonly<{
      grant?: undefined;
      raw: true;
      schema?: string | EditorSchemaIdentity;
      version?: number;
    }>;

/** Conditional head, revision, lease, idempotency, and provenance options for `server.run` and `server.update`. */
export type SyncServerTurnOptions = Readonly<{
  /** Deterministic per-turn mutation ceiling (`maxBytes`, `maxOps`, `maxTouchedBlocks`) enforced before triggers/settlement. */
  budget?: MutationBudget;
  /** Outbox intent that triggered this turn; automatically derives `origin`, `hopDepth`, and a default `idempotencyKey`. */
  cause?: Pick<OutboxIntent, 'epoch' | 'hopDepth' | 'origin' | 'seq'>;
  /** Non-negative trigger cascade depth (0..32, default 0 or `cause.hopDepth`). */
  hopDepth?: number;
  /** Durable per-(room, epoch, actor) idempotency key; retries return `{ ok: true, duplicate: true, receipt }` without re-running `fn`. */
  idempotencyKey?: string;
  /** Epoch-bound head version and/or monotonic revision guard. */
  ifHead?:
    | Readonly<{ epoch: string; revision?: number; version: number }>
    | Readonly<{ epoch: string; revision: number; version?: number }>;
  /** Durable actor lease ownership fence verified before `fn` and atomically inside `SyncStorage.settle`. */
  lease?: Readonly<{ generation: number; leaseId?: string }>;
  /** Mutation origin propagated to `commitOrigin`, `StoredEntry`, triggers, and settled events. */
  origin?: string;
  /**
   * Opt-in block-level conflict check against other peers' active exclusive soft
   * reservations inside `SyncStorage.settle` (refuses with `reason: 'lease'`,
   * `code: 'lease-conflict'`). Pass `{ leaseId }` to exclude this actor's own
   * lease slot without requiring a generation fence.
   */
  respectReservations?: boolean | Readonly<{ leaseId?: string }>;
}>;

/** Options for `SyncServer.cryptoShred`. */
export type SyncServerCryptoShredOptions = Readonly<{
  /** Must be `true` for plaintext `SyncServer` storage purge (`method: 'storage-purge'`). */
  allowPlaintextPurge?: boolean;
  /** Legal or policy basis (defaults to `'gdpr-art-17'`). */
  basis?: ErasureBasis;
  /** Optional wall-clock override (ms). */
  now?: number;
  /** Optional reason string recorded in the signed `ErasureCertificate`. */
  reason?: string;
  /** Ed25519 signer attesting the `ErasureCertificate`. */
  signer: SigningInput;
}>;

/** Options for `SyncServer.exportEDiscoveryManifest`. */
export type SyncServerEDiscoveryOptions = Readonly<{
  /** Optional audit chain head hash to pin into the manifest. */
  auditChainHeadHash?: string;
  /** Optional external case reference. */
  caseRef?: string;
  /** Include the canonical digest of the current room document (defaults to `true`). */
  includeDocument?: boolean;
  /** Litigation or compliance matter ID (defaults to `room`). */
  matterId?: string;
  /** Optional wall-clock override (ms). */
  now?: number;
  /** Ed25519 signer attesting the `EDiscoveryManifest`. */
  signer: SigningInput;
}>;

/** Reserved commit origin used exclusively by `SyncServer.applyFederated` to suppress duplicate regional triggers and capture loops. */
export const SYNC_FEDERATION_ORIGIN = 'sync:federation';

/** Input for `SyncServer.applyFederated`. */
export type SyncServerApplyFederatedInput = Readonly<{
  document: JsonEditorValue;
  expected: Readonly<{ epoch: string; version: number }>;
  idempotencyKey: string;
  regionId: string;
  scopes?: readonly ScopeRecord[];
}>;

/** Result of `SyncServer.applyFederated`. */
export type SyncServerApplyFederatedResult =
  | Readonly<{
      epoch: string;
      revision: number;
      status: 'applied';
      version: number;
    }>
  | Readonly<{ epoch: string; status: 'duplicate'; version: number }>
  | Readonly<{ epoch: string; status: 'noop'; version: number }>
  | Readonly<{ epoch: string; status: 'stale'; version: number }>;

/** Options for `SyncServer.applyFederatedErasure`. */
export type SyncServerApplyFederatedErasureOptions = Readonly<{
  erasureTrustRoots?: Iterable<DidKey>;
  now?: number;
}>;

/** Result of `SyncServer.applyFederatedErasure`. */
export type SyncServerApplyFederatedErasureResult =
  | Readonly<{ status: 'already-applied' }>
  | Readonly<{ status: 'applied' }>
  | Readonly<{ reason: string; status: 'invalid' }>
  | Readonly<{
      blockingHoldIds: readonly string[];
      conflict: SpoliationConflict;
      status: 'spoliation-conflict';
    }>;

/** Authoritative sync server returned by `createSyncServer`. */
export type SyncServer<TEditor extends AnyEditor = Editor> = Readonly<{
  /** Acknowledges claimed outbox intents matching `{ consumer, claimToken }`. */
  ackOutbox: (
    name: string,
    options: SyncOutboxAckOptions
  ) => Promise<SyncOutboxAckResult>;
  /**
   * Atomically applies a converged multi-region federated state inside the room's
   * serialized turn, suppressing regional triggers/outbox emission and preserving
   * `#24` authored owners and client V4 scopes.
   */
  applyFederated: (
    name: string,
    input: SyncServerApplyFederatedInput
  ) => Promise<SyncServerApplyFederatedResult>;
  /**
   * Verifies and applies a replicated `#41` `ErasureCertificate` to `name`,
   * enforcing active WORM legal holds before purging storage.
   */
  applyFederatedErasure: (
    name: string,
    certificate: ErasureCertificate,
    options?: SyncServerApplyFederatedErasureOptions
  ) => Promise<SyncServerApplyFederatedErasureResult>;
  /** Validates and appends a signed WORM legal hold, extension, or release record for `name`. */
  applyHoldRecord: (
    name: string,
    record: LegalHoldExtensionRecord | LegalHoldRecord | LegalHoldReleaseRecord,
    options?: Readonly<{ now?: number }>
  ) => Promise<ComplianceLedger>;
  /**
   * Pushes one ephemeral JSON room event to live joined peers on this server
   * instance without writing to `SyncStorage`. Serialized after prior turns in
   * `name`; best-effort and does not certify catch-up after a host restart.
   */
  broadcast: (
    name: string,
    event: SyncRoomEvent,
    match?: SyncBroadcastMatch
  ) => Promise<void>;
  /** Claims pending unacked outbox intents for `name` with a visibility lease. */
  claimOutbox: (
    name: string,
    options: SyncOutboxClaimOptions
  ) => Promise<readonly ClaimedOutboxIntent[]>;
  /** Monotonically advances a durable projection cursor under CAS. */
  commitProjectionCursor: (
    name: string,
    consumer: string,
    update: SyncProjectionCursorCommit
  ) => Promise<SyncProjectionCursorCommitResult>;
  connect: SyncConnect;
  /**
   * Purges plaintext room history when `allowPlaintextPurge: true` and no WORM legal hold is active,
   * returning a signed `ErasureCertificate` with `method: 'storage-purge'`.
   */
  cryptoShred: (
    name: string,
    options: SyncServerCryptoShredOptions
  ) => Promise<ErasureCertificate>;
  /** Permanently deletes quarantined dead-letter intents in `name` while preserving dedup keys. */
  discardDeadLetter: (
    name: string,
    options?: SyncOutboxDiscardOptions
  ) => Promise<SyncOutboxDiscardResult>;
  disconnect: (name: string, match?: SyncBroadcastMatch) => Promise<void>;
  /** Exports a signed, offline-verifiable `EDiscoveryManifest` covering the room's full compliance ledger. */
  exportEDiscoveryManifest: (
    name: string,
    options: SyncServerEDiscoveryOptions
  ) => Promise<EDiscoveryManifest>;
  getBlocks: (
    name: string,
    query: DocumentBlockQuery,
    options?: SyncGetDocumentOptions
  ) => Promise<DocumentBlockBatch | null>;
  getDocument: (
    name: string,
    options?: SyncGetDocumentOptions
  ) => Promise<SyncDocumentSnapshot | null>;
  getSkeleton: (
    name: string,
    options?: SyncGetSkeletonOptions
  ) => Promise<DocumentSkeleton | null>;
  /** Reads a durable projection cursor without creating a room. */
  getProjectionCursor: (
    name: string,
    consumer: string
  ) => Promise<SyncProjectionCursor | null>;
  /** Lists active durable headless actor leases in `name` without creating a room. */
  listActorLeases: (name: string) => Promise<readonly SyncActorLease[]>;
  /** Returns the hash-chained WORM compliance ledger for `name`. */
  listComplianceLedger: (
    name: string,
    options?: Readonly<{ signer?: SigningInput }>
  ) => Promise<ComplianceLedger>;
  /** Lists outbox intents in `name` (without live claim tokens) without creating a room. */
  listOutbox: (
    name: string,
    options?: SyncOutboxListOptions
  ) => Promise<readonly OutboxIntent[]>;
  /** Lists rooms that currently have claimable outbox intents. */
  listOutboxRooms: (limit?: number) => Promise<readonly string[]>;
  /** Returns a frozen snapshot of live joined peers and their grants in `name`. */
  listPeers: (name: string) => readonly SyncConnectedPeer[];
  /** Negatively acknowledges claimed outbox intents with deterministic backoff or dead-letter quarantine. */
  nackOutbox: (
    name: string,
    options: SyncOutboxNackOptions
  ) => Promise<SyncOutboxNackResult>;
  /** Earliest wake timestamp for live outbox work in `name`, or `null` when idle. */
  nextOutboxDeadline: (name: string, now?: number) => Promise<number | null>;
  /** Atomically reads incremental document deltas or a materialized snapshot fallback for a projection consumer. */
  readProjectionDelta: (
    name: string,
    consumer: string,
    options?: Readonly<{ limit?: number }>
  ) => Promise<SyncProjectionDelta | null>;
  /** Replays quarantined dead-letter intents in `name` back to `'pending'`. */
  replayDeadLetter: (
    name: string,
    options?: SyncOutboxReplayOptions
  ) => Promise<SyncOutboxReplayResult>;
  resetEpoch: (name: string) => Promise<StoredRoom>;
  run: {
    <T>(
      name: string,
      grant: SyncGrant,
      fn: (view: SyncServerEditorView<TEditor>) => T,
      options?: Omit<SyncServerTurnOptions, 'cause' | 'idempotencyKey'> &
        Readonly<{ cause?: undefined; idempotencyKey?: undefined }>
    ): Promise<Exclude<SyncServerRunResult<T>, { duplicate: true }>>;
    <T>(
      name: string,
      grant: SyncGrant,
      fn: (view: SyncServerEditorView<TEditor>) => T,
      options?: SyncServerTurnOptions
    ): Promise<SyncServerRunResult<T>>;
  };
  /**
   * Acquires, renews, or clears (`presence: null`) a durable TTL-leased
   * headless actor presence slot in `SyncStorage` and broadcasts live presence.
   */
  setPresence: (
    name: string,
    grant: SyncGrant,
    presence: SyncServerPresenceInput | null,
    options?: SyncServerPresenceOptions
  ) => Promise<SyncActorLeaseResult>;
  update: (
    name: string,
    grant: SyncGrant,
    fn: (
      tx: SyncServerUpdateTransaction<TEditor>,
      view: SyncServerEditorView<TEditor>
    ) => void,
    options?: SyncServerTurnOptions
  ) => Promise<SyncReceipt | null>;
  updateGrant: (
    name: string,
    match: SyncPeerMatch,
    grant: SyncGrant
  ) => Promise<void>;
}>;

/** Context passed to `SyncServerOptions.migrate` when an ascending named schema loads an older room. */
export type SyncMigrateContext = Readonly<{
  document: JsonEditorValue;
  from: NamedEditorSchemaIdentity;
  room: string;
  to: NamedEditorSchemaIdentity;
}>;

/** Context passed to `SyncServerOptions.onAdmit` for non-empty candidate writes. */
export type SyncAdmitContext = Readonly<{
  after: JsonEditorValue;
  before: JsonEditorValue;
  change: DocumentChangeJson;
  epoch: string;
  grant: SyncGrant;
  hopDepth?: number;
  origin?: string;
  principal: string;
  room: string;
  source: 'peer' | 'server';
  version: number;
  writer: string;
}>;

/** Decision returned by `SyncServerOptions.onAdmit`. */
export type SyncAdmitDecision =
  | Readonly<{
      allow: true;
      entryMeta?: Readonly<Record<string, unknown>>;
      outbox?: readonly OutboxIntentDraft[];
    }>
  | Readonly<{
      allow: false;
      code?: string;
      reason: 'grant' | 'policy';
      retryAfterMs?: number;
    }>;

/** Context passed to `SyncServerOptions.onBeforeCompact` before pruning history through `throughVersion`. */
export type SyncBeforeCompactContext = Readonly<{
  epoch: string;
  floor: number;
  room: string;
  throughVersion: number;
}>;

/** Event delivered to `SyncServerOptions.onSettled` on an out-of-turn per-room observer chain. */
export type SyncSettledEvent = Readonly<{
  actor: string;
  at: number;
  change?: DocumentChangeJson;
  entryMeta?: Readonly<Record<string, unknown>>;
  epoch: string;
  hopDepth?: number;
  origin?: string;
  outbox?: readonly OutboxIntent[];
  principal: string;
  revision?: number;
  room: string;
  seq: number;
  source: 'peer' | 'server';
  status: 'accepted' | 'satisfied';
  version: number;
  writer: string;
}>;

/** Event delivered to `SyncServerOptions.onRefused` on an out-of-turn per-room observer chain. */
export type SyncRefusedEvent = Readonly<{
  actor?: string;
  code?: string;
  epoch?: string;
  kind: 'join' | 'run' | 'submit';
  peer?: string;
  reason: string;
  room: string;
  seq?: number;
  writer?: string;
}>;

export type SyncServerOptions<
  V extends Value = Value,
  TPlugins extends readonly unknown[] = readonly [],
  TEditor extends AnyEditor = Editor<V, TPlugins>,
> = Readonly<{
  /** Null refuses the connection. */
  authorize: (
    request: SyncRequest
  ) => Promise<SyncGrant | null> | SyncGrant | null;
  authored?: SyncAuthored;
  /** A fresh headless editor with the schema every tab of the room uses. */
  editor: () => TEditor;
  /**
   * Optional checkpoint interval in entries (positive integer, default 256).
   */
  checkpointEvery?: number;
  /** Optional deterministic clock for virtual-time simulation and testing. */
  clock?: SyncClock;
  /**
   * The most bytes of change JSON the room logs in one entry, at most and by
   * default `SYNC_MAX_MESSAGE_BYTES`.
   */
  maxChangeBytes?: number;
  /**
   * Optional app-boundary migration hook called when loading a room stored
   * under an older version of the same named schema lineage. Returning `null`
   * or `undefined` fails closed.
   */
  migrate?: (
    context: SyncMigrateContext
  ) =>
    | Promise<JsonEditorValue | null | undefined>
    | JsonEditorValue
    | null
    | undefined;
  /**
   * Optional server policy admission hook called on non-empty candidate writes
   * after core schema/grant/v4 admission and before durable settlement.
   */
  onAdmit?: (
    context: SyncAdmitContext
  ) => Promise<SyncAdmitDecision> | SyncAdmitDecision;
  /**
   * Optional pre-compaction archival/veto hook called only when a checkpoint
   * would advance `floor` (`throughVersion > floor`). Returning `false` or
   * throwing preserves history while still writing the new checkpoint.
   */
  onBeforeCompact?: (
    context: SyncBeforeCompactContext
  ) => Promise<boolean | void> | boolean | void;
  /** Called when an inbound connection turn fails (defaults to `console.error`). */
  onError?: (error: unknown) => void;
  /**
   * Optional detached per-room observer for terminal join, submit, and server
   * run refusals. Runs outside the room turn so callbacks may call `server.*`.
   */
  onRefused?: (event: SyncRefusedEvent) => Promise<void> | void;
  /**
   * Optional detached per-room observer for accepted and satisfied settlements
   * (never duplicate retries). Runs outside the room turn in settlement order.
   */
  onSettled?: (event: SyncSettledEvent) => Promise<void> | void;
  /** Internal host hooks for platform alarm coordination (omitted from public `SyncServerOptions`). */
  hostHooks?: SyncServerHostHooks;
  /** Per-chunk UTF-8 byte ceiling for outbound framed messages (default 256 KiB). */
  chunkBytes?: number;
  /** Maximum active durable headless actor leases per room (1..1024, default 256). */
  maxActorLeases?: number;
  /** Aggregate in-progress inbound chunk memory ceiling across all peers (default 32 MiB). */
  maxAggregateTransferBytes?: number;
  /** Maximum logical document/message byte size for chunked snapshots and catch-up (default 16 MiB, max 64 MiB). */
  maxDocumentBytes?: number;
  /**
   * Optional pure synchronous triggers evaluated on canonical candidate writes
   * after core admission and before `SyncStorage.settle`.
   */
  triggers?: ReadonlyArray<
    TriggerDefinition<unknown, SyncTriggerContext<TEditor>>
  >;
  /**
   * Optional live revocation check invoked on active peer submits, rejoins, and
   * `server.getDocument({ grant })`. Returning `true` tears down the session
   * immediately even before `grant.expiresAt`.
   */
  isGrantRevoked?: (
    grant: SyncGrant,
    context: Readonly<{ room: string }>
  ) => Promise<boolean> | boolean;
  /**
   * Optional grant-bound bidirectional `#4` `EditorLens` resolver for `read`,
   * `edit`, and `suggest` peers, `server.run`, `server.update`, and
   * `server.getDocument`. Return `null` for full canonical access (or to fall
   * back to `projectRead` for `access: 'read'`).
   */
  lens?: (grant: SyncGrant, context: SyncLensContext) => EditorLens | null;
  /**
   * Optional read projection hook for `access: 'read'` peers and
   * `server.getDocument(..., { grant })` when `lens` returns `null` or is unset.
   * Runs on a deep clone of the canonical document.
   */
  projectRead?: (
    document: JsonEditorValue,
    grant: SyncGrant
  ) => JsonEditorValue;
  /**
   * Optional cache key for memoizing `lens` and `projectRead` across peers
   * sharing the same effective projection within one room version (defaults to
   * `JSON.stringify(grant)`).
   */
  projectionKey?: (grant: SyncGrant, context?: SyncLensContext) => string;
  /**
   * History retention window in milliseconds before checkpoint compaction
   * (default 30 days). Pass `null` to disable compaction completely.
   */
  retentionMs?: number | null;
  /**
   * Optional trusted root `did:key`s authorized to place, extend, and release
   * WORM `LegalHold` records via `server.applyHoldRecord`.
   */
  holdTrustRoots?: readonly DidKey[];
  /**
   * Optional sensitivity lattice used to validate `SyncGrantScope.clearance` and
   * compile sensitivity clearance lenses.
   */
  sensitivityLattice?: SensitivityLattice;
  /**
   * Optional Cambria-style schema-lens graph enabling zero-reset room upgrades
   * and live multi-version delta translation across peer `EditorSchemaIdentity` versions.
   */
  schemaLenses?: SchemaLensGraph;
  storage: SyncStorage;
  /**
   * `idle` unloads a room 60 s after its last message. `host` never unloads,
   * for a host whose platform drops the whole server when it idles.
   */
  unload?: 'host' | 'idle';
}>;

type CachedProjectionEntry = Readonly<{
  document: JsonEditorValue;
  snapshot?: LensProjectionSnapshot;
}>;

type Peer = {
  abortInFlight: (reason: string) => void;
  canonicalToProjected: Map<number, number>;
  clearPending: (reason?: string) => void;
  deliver: (message: SyncServerMessage, preSerialized?: string) => void;
  emitSnapshot: () => void;
  grant: SyncGrant | null;
  grantRevision: number;
  id: string;
  installing: boolean;
  lastCanonicalProjected: JsonEditorValue | null;
  lastDeliveredPresence: Map<string, string>;
  lastProjected: JsonEditorValue | null;
  lens: EditorLens | null;
  lensVersion: number;
  needsRestoredPresenceSeed: boolean;
  open: boolean;
  pendingColdLeaves: Map<string, SyncPresencePeerState>;
  presence: SyncPresencePeerState | null;
  projectedToCanonical: Map<number, number>;
  projectionToken: string | null;
  rejoining: boolean;
  schema: string;
  sendRaw: (data: string) => void;
  sentThrough: number | null;
  teardown: (code?: number, reason?: string) => void;
  welcomedEpoch: string | null;
};

type LoadedRoom = {
  actorMints: Map<string, ElementIdMint>;
  authored: SyncAuthored;
  checkpointed: number;
  editor: AnyEditor;
  epoch: string;
  estimatedDocBytes: number | null;
  floor: number;
  gridSpec: GridSchemaSpec | null;
  hasAuthored: boolean;
  head: number;
  headEntry: SyncEntry | null;
  isSetValued: DocumentSetPropertyResolver;
  logged: number;
  name: string;
  pendingRollback: DocumentChange | null;
  prevProjectionCache: Map<string, CachedProjectionEntry>;
  prevProjectionCacheVersion: number;
  projectionCache: Map<string, CachedProjectionEntry>;
  projectionCacheVersion: number;
  revision: number;
  rules: number;
  schema: string;
  schemaBoundaries: readonly SyncSchemaBoundary[];
  schemaIdentity: EditorSchemaIdentity | null;
  serving: boolean;
  upgradeVersion: number;
  value: JsonEditorValue;
};

type ServerPresenceLease = {
  actor: string;
  epoch: string | null;
  expiresAt: number;
  generation: number;
  peer: string;
  presence: SyncPresencePeerState;
  renewedAt: number;
  timer?: () => void;
};

const MAX_HOOK_DEPTH = 4;

type HookAsyncFrame = Readonly<{
  depth: number;
  room: string;
  serverToken: object;
}>;

type HookAsyncStorageLike = Readonly<{
  getStore: () => HookAsyncFrame | undefined;
  run: <T>(store: HookAsyncFrame, callback: () => T) => T;
}>;

const createHookAsyncStorage = (): HookAsyncStorageLike | null => {
  try {
    const proc = (
      globalThis as {
        process?: { getBuiltinModule?: (id: string) => unknown };
      }
    ).process;
    const mod = proc?.getBuiltinModule?.('node:async_hooks') as
      | { AsyncLocalStorage?: new () => HookAsyncStorageLike }
      | undefined;

    return mod?.AsyncLocalStorage ? new mod.AsyncLocalStorage() : null;
  } catch {
    return null;
  }
};

const HOOK_ASYNC_STORAGE = createHookAsyncStorage();

const sameGrantAuthorization = (
  left: SyncGrant | null,
  right: SyncGrant | null
): boolean => {
  if (left === right) return true;
  if (!left || !right) return false;
  if (
    left.access !== right.access ||
    left.actor !== right.actor ||
    left.decide !== right.decide
  ) {
    return false;
  }

  return (
    JSON.stringify(left.delegatedActors ?? null) ===
      JSON.stringify(right.delegatedActors ?? null) &&
    JSON.stringify(left.meta ?? null) === JSON.stringify(right.meta ?? null) &&
    JSON.stringify(left.scope ?? null) === JSON.stringify(right.scope ?? null)
  );
};

type Slot = {
  actorGrantEpoch: Map<string, number>;
  connections: Set<Peer>;
  grantEpoch: number;
  hookDepth: number;
  hookTurns: Array<Promise<unknown>>;
  hydratedLeases: boolean;
  idle?: () => void;
  lastKnownSchema: string | null;
  name: string;
  needsReconcile: boolean;
  observerChain: Promise<void>;
  peers: Set<Peer>;
  pendingObservers: number;
  pendingTurns: number;
  room: LoadedRoom | null;
  serverPresence: Map<string, ServerPresenceLease>;
  syncHookDepth: number;
};

const DEFAULT_SERVER_PRESENCE_TTL_MS = 30_000;
const MIN_SERVER_PRESENCE_TTL_MS = 1000;
const MAX_SERVER_PRESENCE_TTL_MS = 300_000;
const DEFAULT_MAX_ACTOR_LEASES = 256;
const MAX_ALLOWED_ACTOR_LEASES = 1024;
const SERVER_LEASE_ID_PATTERN = /^[A-Za-z0-9._-]{1,64}$/;
const SERVER_PRESENCE_POINT_OPTIONS: MapV4PointOptions = {
  insertAssociation: 1,
  splitAssociation: -1,
};

const serverPresencePeerIdOf = (actor: string, leaseId: string): string =>
  `server:${actor.length}:${actor}:${leaseId}`;

type Member = Readonly<{ epoch: string; grant: SyncGrant; schema: string }>;

declare const coveredByGrant: unique symbol;

type CoveredStep = SyncStep &
  Readonly<{
    [coveredByGrant]: true;
    judge?: SyncJudgeView;
    matchesRebased?: (
      rebased: JsonEditorValue,
      decided: JsonEditorValue
    ) => boolean;
    owners: readonly ChangeOwner[];
    replayedIds?: ReadonlySet<string>;
    structure: boolean;
  }>;

type Admission =
  | Readonly<{
      bytes: number;
      changed: EditorCommitChanged;
      commit: DocumentChange;
      headValue: JsonEditorValue;
      kind: 'admitted';
      nextEstimatedDocBytes: number;
      published: DocumentChangeJson;
      text: string;
    }>
  | Readonly<{
      code?: string;
      countAbuse?: boolean;
      kind: 'refused';
      reason: SyncSubmitRefusal;
    }>;

const attempt = <T>(fn: () => T): T | null => {
  try {
    return fn();
  } catch {
    return null;
  }
};

const refusal = (
  {
    seq,
    txId,
    writer,
  }: Readonly<{ seq: number; txId?: string; writer: string }>,
  reason: SyncSubmitRefusal,
  version: number,
  code?: string,
  retryAfterMs?: number
): SyncReceipt => ({
  ...(code === undefined ? {} : { code }),
  reason,
  ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
  seq,
  status: 'refused',
  ...(txId === undefined ? {} : { txId }),
  type: 'receipt',
  version,
  writer,
});

const entryOf = ({ change, seq, version, writer }: StoredEntry): SyncEntry => ({
  change,
  seq,
  version,
  writer,
});

const valueOf = (editor: AnyEditor): JsonEditorValue =>
  documentOf(editor.read.value());

const entrySchemaAt = (
  boundaries: readonly SyncSchemaBoundary[],
  currentSchema: string,
  entryVersion: number
): string => {
  for (const boundary of boundaries) {
    if (entryVersion <= boundary.version) return boundary.fromSchema;
  }

  return currentSchema;
};

const checkpointSchemaAt = (
  boundaries: readonly SyncSchemaBoundary[],
  currentSchema: string,
  checkpointVersion: number
): string => {
  for (const boundary of boundaries) {
    if (checkpointVersion < boundary.version) return boundary.fromSchema;
  }

  return currentSchema;
};

const hasElementIdInDocument = (
  doc: JsonEditorValue,
  targetId: string
): boolean => {
  const walk = (nodes: readonly JsonNode[]): boolean => {
    for (const node of nodes) {
      if (!isElementNode(node)) continue;
      if (node.id === targetId) return true;
      if (walk(node.children)) return true;
    }

    return false;
  };

  if (walk(doc.children)) return true;
  if (doc.roots) {
    for (const list of Object.values(doc.roots)) {
      if (walk(list)) return true;
    }
  }

  return false;
};

/**
 * The authority for sync rooms. It admits each batch once, in log order, and
 * answers every retry from the receipt it stored with the entry.
 */
export const createSyncServer = <TEditor extends AnyEditor = Editor>({
  authorize,
  authored,
  checkpointEvery = CHECKPOINT_EVERY,
  chunkBytes,
  clock,
  editor: createEditor,
  holdTrustRoots,
  hostHooks,
  isGrantRevoked,
  lens: resolveLensOption,
  maxActorLeases = DEFAULT_MAX_ACTOR_LEASES,
  maxAggregateTransferBytes,
  maxChangeBytes = SYNC_MAX_MESSAGE_BYTES,
  maxDocumentBytes,
  migrate,
  onAdmit,
  onBeforeCompact,
  onError = (error) => {
    console.error('The sync room failed a turn.', error);
  },
  onRefused,
  onSettled,
  projectRead,
  projectionKey,
  retentionMs = RETENTION_MS,
  schemaLenses,
  sensitivityLattice: configuredSensitivityLattice,
  storage,
  triggers = [],
  unload: unloadAfter = 'idle',
}: SyncServerOptions<Value, readonly [], TEditor>): SyncServer<TEditor> => {
  if (schemaLenses !== undefined && !isSchemaLensGraph(schemaLenses)) {
    throw new TypeError(
      'SyncServerOptions.schemaLenses must be a SchemaLensGraph created with defineSchemaLensGraph().'
    );
  }
  const serverClock = clock ?? systemClock;
  const sensitivityLattice =
    configuredSensitivityLattice ?? DEFAULT_SENSITIVITY_LATTICE;
  const grantReadOptions = { sensitivityLattice } as const;
  const configuredHoldTrustRoots = holdTrustRoots
    ? [...holdTrustRoots]
    : undefined;
  const nowMs = () => serverClock.now();
  const waitUnref = (ms: number, fire: () => void): (() => void) => {
    if (clock) return clock.wait(ms, fire);
    const timer = setTimeout(fire, ms);

    unrefTimer(timer);

    return () => {
      clearTimeout(timer);
    };
  };
  const normalizePeerSchema = (peerSchema: string): string => {
    if (!schemaLenses) return peerSchema;

    return (
      attempt(() => schemaLenses.version(peerSchema)?.schema) ?? peerSchema
    );
  };
  const servesSchema = (room: LoadedRoom, peerSchema: string): boolean => {
    if (!room.serving) return false;
    const normalized = normalizePeerSchema(peerSchema);

    if (normalized === room.schema) return true;

    return Boolean(
      schemaLenses &&
      attempt(() => schemaLenses.resolve(room.schema, normalized))
    );
  };
  let cachedServerSchema: string | null = null;
  const getServerSchema = async (): Promise<string> => {
    if (cachedServerSchema !== null) return cachedServerSchema;
    const probe = createRoomEditor();

    try {
      cachedServerSchema = await schemaFingerprintOf(probe);

      return cachedServerSchema;
    } finally {
      probe.destroy();
    }
  };
  const resolveLensBetween = (
    fromSchema: string,
    toSchema: string
  ): SchemaLens | null => {
    if (fromSchema === toSchema) return null;

    return schemaLenses?.resolve(fromSchema, toSchema) ?? null;
  };
  const translateDocForPeer = (
    room: LoadedRoom,
    canonicalDoc: JsonEditorValue,
    peerSchema: string
  ):
    | Readonly<{ document: JsonEditorValue; ok: true }>
    | Readonly<{ ok: false }> => {
    if (peerSchema === room.schema) {
      return { document: canonicalDoc, ok: true };
    }
    const lens = resolveLensBetween(room.schema, peerSchema);

    if (!lens) return { ok: false };
    const translated = attempt(() =>
      documentOf(translateDocumentWithSchemaLens(canonicalDoc, lens))
    );

    if (!translated) return { ok: false };
    const validator = schemaLenses
      ? getSchemaLensGraphValidator(schemaLenses, peerSchema)
      : null;

    if (validator && !validator.validateDocument(translated)) {
      return { ok: false };
    }

    return { document: translated, ok: true };
  };
  if (!Number.isSafeInteger(checkpointEvery) || checkpointEvery < 1) {
    throw new RangeError(
      'checkpointEvery must be a positive safe whole number.'
    );
  }
  if (
    !Number.isSafeInteger(maxActorLeases) ||
    maxActorLeases < 1 ||
    maxActorLeases > MAX_ALLOWED_ACTOR_LEASES
  ) {
    throw new RangeError(
      `maxActorLeases must be an integer between 1 and ${MAX_ALLOWED_ACTOR_LEASES}.`
    );
  }
  if (!Array.isArray(triggers)) {
    throw new TypeError('SyncServerOptions.triggers must be an array.');
  }
  if (
    retentionMs !== null &&
    (typeof retentionMs !== 'number' ||
      !Number.isFinite(retentionMs) ||
      retentionMs < 0)
  ) {
    throw new RangeError(
      'retentionMs must be a non-negative finite number or null.'
    );
  }
  if (
    !Number.isSafeInteger(maxChangeBytes) ||
    maxChangeBytes <= 0 ||
    maxChangeBytes > SYNC_MAX_CHUNKED_CHANGE_BYTES
  ) {
    throw new RangeError(
      `maxChangeBytes must be a whole number from 1 to ${SYNC_MAX_CHUNKED_CHANGE_BYTES}.`
    );
  }
  const resolvedChunkBytes = normalizeChunkBytes(chunkBytes);
  const resolvedMaxDocumentBytes = normalizeMaxDocumentBytes(
    maxDocumentBytes,
    Math.max(SYNC_DEFAULT_MAX_DOCUMENT_BYTES, maxChangeBytes)
  );
  const resolvedAggregateBudgetBytes =
    maxAggregateTransferBytes !== undefined &&
    Number.isSafeInteger(maxAggregateTransferBytes) &&
    maxAggregateTransferBytes >= resolvedMaxDocumentBytes
      ? maxAggregateTransferBytes
      : Math.max(
          SYNC_DEFAULT_MAX_AGGREGATE_TRANSFER_BYTES,
          resolvedMaxDocumentBytes * 2
        );
  const chunkBudget = createWireChunkBudget(resolvedAggregateBudgetBytes);
  const effectiveCheckpointBytes = Math.max(CHECKPOINT_BYTES, maxChangeBytes);
  const effectiveReadBytes = effectiveCheckpointBytes + maxChangeBytes;
  const effectiveMaxWaitingBytes = Math.max(
    MAX_WAITING_BYTES,
    maxChangeBytes + SYNC_MAX_BEFORE_WELCOME_BYTES
  );
  const effectiveMaxInboundLogicalBytes = Math.max(
    SYNC_MAX_MESSAGE_BYTES,
    maxChangeBytes + SYNC_MAX_BEFORE_WELCOME_BYTES
  );

  const createRoomEditor = () => {
    const editor = createEditor();

    bindSharedRoom(editor);

    return editor;
  };
  const reportError = (error: unknown) => {
    try {
      const reporter: (error: unknown) => unknown = onError;

      void Promise.resolve(reporter(error)).catch(() => {});
    } catch {
      // Never let a failing error reporter abort connection teardown.
    }
  };

  const slots = new Map<string, Slot>();

  const withUncertainStorageWrite = async <T>(
    slot: Slot | null,
    fn: () => Promise<T>
  ): Promise<T> => {
    if (!slot) return await fn();

    slot.needsReconcile = true;
    const result = await fn();

    slot.needsReconcile = false;

    return result;
  };

  const validateZeroRewrite = (
    candidate: JsonEditorValue,
    isSetValued: DocumentSetPropertyResolver
  ): boolean => {
    try {
      const probe: AnyEditor = createRoomEditor();
      const normalized = documentOf(candidate);

      probe.read.schema.assertDocument(normalized);

      const change = documentChangeBetween(valueOf(probe), normalized, {
        isSetValued,
      });

      if (!change.empty) {
        withRecordConstraintReplayExempt(() => {
          probe.update(REMOTE, () => {
            applyDocumentChange(getEditorRuntimeOwner(probe), change);
          });
        });
      }

      return sameDocument(valueOf(probe), normalized);
    } catch {
      return false;
    }
  };

  const load = async (name: string): Promise<LoadedRoom> => {
    const editor = createRoomEditor();
    const { authored: roomAuthored, hasAuthored } = resolveRoomAuthored(
      editor,
      authored
    );
    const schema = await schemaFingerprintOf(editor);
    const schemaIdentity = editor.read.schema.identity();
    const document = valueOf(editor);
    const isSetValued = setValuedIn(editor);
    const makeRoom = (stored: StoredRoom): LoadedRoom => ({
      actorMints: new Map(),
      authored: roomAuthored,
      checkpointed: stored.floor,
      editor,
      epoch: stored.epoch,
      estimatedDocBytes: null,
      floor: stored.floor,
      gridSpec: gridSchemaSpecOf(getCompiledEditorSchema(editor)),
      hasAuthored,
      head: stored.head,
      headEntry: null,
      isSetValued,
      logged: 0,
      name,
      pendingRollback: null,
      prevProjectionCache: new Map(),
      prevProjectionCacheVersion: -1,
      projectionCache: new Map(),
      projectionCacheVersion: -1,
      revision: stored.revision,
      rules: stored.rules,
      schema,
      schemaBoundaries: stored.schemaBoundaries ?? [],
      schemaIdentity: stored.schemaIdentity,
      serving: false,
      upgradeVersion: stored.upgradeVersion,
      value: document,
    });

    for (let loadAttempt = 0; loadAttempt < 8; loadAttempt += 1) {
      await storage.load(name, {
        checkpoint: { at: nowMs(), document, version: 0 },
        owners: () =>
          seedOwnersOf(
            roomAuthored.claimsIn(document),
            roomAuthored.decidedIn(document)
          ),
        rules: SYNC_RULES,
        schema,
        schemaIdentity,
        scopes: () => seedScopesOf(document),
      });

      const snapshot = await storage.readSnapshot(name);

      if (!snapshot) {
        throw new Error(`Room ${name} has no consistent snapshot at load.`);
      }

      let stored = snapshot.room;
      const room = makeRoom(stored);

      // Exact schema match: backfill legacy pre-Lane-2 rooms lacking schemaIdentity.
      if (stored.schema === schema) {
        if (stored.schemaIdentity === null) {
          const backfilled = await withUncertainStorageWrite(
            slots.get(name) ?? null,
            () =>
              storage.updateSchema(name, {
                expected: {
                  epoch: stored.epoch,
                  head: stored.head,
                  revision: stored.revision,
                },
                expectedSchema: stored.schema,
                rules: SYNC_RULES,
                schema,
                schemaIdentity,
                upgradeVersion: stored.upgradeVersion,
              })
          );

          if (!backfilled.ok) continue;
          stored = backfilled.room;
          room.revision = stored.revision;
          room.rules = stored.rules;
          room.schemaIdentity = stored.schemaIdentity;
        }

        const { baseValue } = replayEntries(
          name,
          snapshot.checkpoint,
          snapshot.entries,
          stored.head,
          stored.schemaBoundaries ?? [],
          stored.schema
        );

        room.value = baseValue;
        room.estimatedDocBytes = null;
        room.checkpointed = snapshot.checkpoint.version;
        room.logged = snapshot.logged;
        serveFromHead(room);

        return room;
      }

      // Live schema-lens forward boundary promotion: preserves epoch, history, floor,
      // outbox, receipts, and deleted IDs without calling storage.reset().
      // Strictly forward-only (forbids warm older servers from downgrading a newer room).
      const isDescendingNamedVersion =
        stored.schemaIdentity?.kind === 'named' &&
        schemaIdentity.kind === 'named' &&
        stored.schemaIdentity.id === schemaIdentity.id &&
        stored.schemaIdentity.version > schemaIdentity.version;

      if (
        schemaLenses &&
        stored.rules <= SYNC_RULES &&
        !isDescendingNamedVersion
      ) {
        let forwardLens: SchemaLens | null = null;
        let resolvedFromSchema = stored.schema;

        try {
          if (isForwardSchemaTransition(schemaLenses, stored.schema, schema)) {
            forwardLens = schemaLenses.resolve(stored.schema, schema);
          } else if (
            stored.rules < SYNC_RULES &&
            stored.schemaIdentity !== null &&
            isForwardSchemaTransition(
              schemaLenses,
              stored.schemaIdentity,
              schema
            )
          ) {
            forwardLens = schemaLenses.resolve(stored.schemaIdentity, schema);
            resolvedFromSchema =
              schemaLenses.version(stored.schemaIdentity)?.schema ??
              stored.schema;
          }
        } catch {
          forwardLens = null;
        }

        if (forwardLens !== null) {
          const replayed = attempt(() =>
            replayEntries(
              name,
              snapshot.checkpoint,
              snapshot.entries,
              stored.head,
              stored.schemaBoundaries ?? [],
              resolvedFromSchema
            )
          );

          if (!replayed) return room;

          const translated = attempt(() =>
            documentOf(
              translateDocumentWithSchemaLens(replayed.baseValue, forwardLens)
            )
          );

          if (!translated || !validateZeroRewrite(translated, isSetValued)) {
            return room;
          }

          const expected = {
            epoch: stored.epoch,
            head: stored.head,
            revision: stored.revision,
          };
          const promoted = await withUncertainStorageWrite(
            slots.get(name) ?? null,
            () =>
              storage.updateSchema(name, {
                boundary: {
                  checkpoint: {
                    at: nowMs(),
                    document: translated,
                    version: stored.head,
                  },
                  fromSchema: resolvedFromSchema,
                  owners: seedOwnersOf(
                    roomAuthored.claimsIn(translated),
                    roomAuthored.decidedIn(translated)
                  ),
                  scopes: seedScopesOf(translated),
                  version: stored.head,
                },
                expected,
                expectedSchema: stored.schema,
                rules: SYNC_RULES,
                schema,
                schemaIdentity,
                upgradeVersion:
                  stored.rules === SYNC_RULES
                    ? stored.upgradeVersion
                    : stored.head,
              })
          );

          if (!promoted.ok) continue;

          const promotedRoom = makeRoom(promoted.room);

          promotedRoom.value = translated;
          promotedRoom.checkpointed = stored.head;
          promotedRoom.logged = 0;
          serveFromHead(promotedRoom);

          return promotedRoom;
        }
      }

      // Lineage-ordered ascending schema evolution: requires named identity,
      // matching lineage id, and non-decreasing version and rules.
      const from = stored.schemaIdentity;

      if (
        !from ||
        from.kind !== 'named' ||
        schemaIdentity.kind !== 'named' ||
        from.id !== schemaIdentity.id ||
        from.version > schemaIdentity.version ||
        stored.rules > SYNC_RULES
      ) {
        return room;
      }

      const { baseValue } = replayEntries(
        name,
        snapshot.checkpoint,
        snapshot.entries,
        stored.head
      );
      const expected = {
        epoch: stored.epoch,
        head: stored.head,
        revision: stored.revision,
      };

      if (from.version < schemaIdentity.version) {
        if (migrate) {
          let migrated: JsonEditorValue | null | undefined;

          try {
            migrated = await migrate({
              document: cloneValue(documentOf(baseValue)),
              from,
              room: name,
              to: schemaIdentity,
            });
          } catch (error) {
            reportError(error);

            return room;
          }

          if (
            !migrated ||
            typeof migrated !== 'object' ||
            !validateZeroRewrite(migrated, isSetValued)
          ) {
            return room;
          }

          const nextDoc = documentOf(migrated);

          if (sameDocument(nextDoc, baseValue) && stored.rules === SYNC_RULES) {
            const promoted = await withUncertainStorageWrite(
              slots.get(name) ?? null,
              () =>
                storage.updateSchema(name, {
                  expected,
                  expectedSchema: stored.schema,
                  rules: SYNC_RULES,
                  schema,
                  schemaIdentity,
                  upgradeVersion: stored.head,
                })
            );

            if (!promoted.ok) continue;
            const promotedRoom = makeRoom(promoted.room);

            promotedRoom.value = baseValue;
            promotedRoom.checkpointed = snapshot.checkpoint.version;
            promotedRoom.logged = snapshot.logged;
            serveFromHead(promotedRoom);

            return promotedRoom;
          }

          const resetResult = await withUncertainStorageWrite(
            slots.get(name) ?? null,
            () =>
              storage.reset(
                name,
                {
                  checkpoint: {
                    at: nowMs(),
                    document: nextDoc,
                    version: 0,
                  },
                  owners: () =>
                    seedOwnersOf(
                      roomAuthored.claimsIn(nextDoc),
                      roomAuthored.decidedIn(nextDoc)
                    ),
                  rules: SYNC_RULES,
                  schema,
                  schemaIdentity,
                  scopes: () => seedScopesOf(nextDoc),
                },
                expected
              )
          );

          if (!resetResult.ok) {
            if (resetResult.reason === 'legal-hold') {
              return room;
            }
            continue;
          }

          const migratedRoom = makeRoom(resetResult.room);

          migratedRoom.value = nextDoc;
          migratedRoom.checkpointed = 0;
          migratedRoom.logged = 0;
          serveFromHead(migratedRoom);

          return migratedRoom;
        }

        if (
          stored.rules !== SYNC_RULES ||
          !validateZeroRewrite(baseValue, isSetValued)
        ) {
          return room;
        }

        const promoted = await withUncertainStorageWrite(
          slots.get(name) ?? null,
          () =>
            storage.updateSchema(name, {
              expected,
              expectedSchema: stored.schema,
              rules: SYNC_RULES,
              schema,
              schemaIdentity,
              upgradeVersion: stored.head,
            })
        );

        if (!promoted.ok) continue;

        const promotedRoom = makeRoom(promoted.room);

        promotedRoom.value = baseValue;
        promotedRoom.checkpointed = snapshot.checkpoint.version;
        promotedRoom.logged = snapshot.logged;
        serveFromHead(promotedRoom);

        return promotedRoom;
      }

      // Same named version: allow rules-only promotion only when fingerprint is identical.
      if (
        from.fingerprint === schemaIdentity.fingerprint &&
        stored.rules < SYNC_RULES &&
        validateZeroRewrite(baseValue, isSetValued)
      ) {
        const promoted = await withUncertainStorageWrite(
          slots.get(name) ?? null,
          () =>
            storage.updateSchema(name, {
              expected,
              expectedSchema: stored.schema,
              rules: SYNC_RULES,
              schema,
              schemaIdentity,
              upgradeVersion: stored.head,
            })
        );

        if (!promoted.ok) continue;

        const promotedRoom = makeRoom(promoted.room);

        promotedRoom.value = baseValue;
        promotedRoom.checkpointed = snapshot.checkpoint.version;
        promotedRoom.logged = snapshot.logged;
        serveFromHead(promotedRoom);

        return promotedRoom;
      }

      return room;
    }

    throw new Error(`Room ${name} could not resolve concurrent schema update.`);
  };

  const serveFromHead = (room: LoadedRoom) => {
    const { editor, isSetValued, value } = room;
    const change = documentChangeBetween(
      valueOf(editor),
      withValueRecords({ ...value }, getValueRecords(value)),
      {
        isSetValued,
      }
    );

    if (!change.empty) {
      withRecordConstraintReplayExempt(() => {
        editor.update(REMOTE, () => {
          applyDocumentChange(getEditorRuntimeOwner(editor), change);
        });
      });
    }
    room.serving = sameDocument(valueOf(editor), value);
  };

  const renewEditor = (room: LoadedRoom) => {
    room.editor = createRoomEditor();
    serveFromHead(room);
  };

  const rollbackRoomEditor = (room: LoadedRoom, changes: DocumentChange) => {
    const inverse = attempt(() => changes.invert(room.value));

    if (!inverse) {
      renewEditor(room);

      return;
    }

    try {
      withRecordConstraintReplayExempt(() => {
        room.editor.update(REMOTE, () => {
          applyDocumentChange(getEditorRuntimeOwner(room.editor), inverse);
        });
      });
    } catch {
      renewEditor(room);

      return;
    }

    if (!sameDocument(valueOf(room.editor), room.value)) {
      renewEditor(room);
    }
  };

  const flushPendingRollback = (room: LoadedRoom) => {
    const pending = room.pendingRollback;

    if (!pending) return;

    room.pendingRollback = null;
    rollbackRoomEditor(room, pending);
  };

  const actorMintOf = (room: LoadedRoom, actor: string): ElementIdMint => {
    let mint = room.actorMints.get(actor);

    if (!mint) {
      mint = createElementIdMint();
      room.actorMints.set(actor, mint);
    }

    return mint;
  };

  const checkpointAt = async (name: string, version: number) => {
    const checkpoint = await storage.checkpoint(name, version);

    if (!checkpoint) {
      throw new Error(`Room ${name} has no checkpoint at ${version}.`);
    }

    return checkpoint;
  };

  const replayEntries = (
    name: string,
    checkpoint: Checkpoint,
    entries: readonly StoredEntry[],
    base: number,
    boundaries: readonly SyncSchemaBoundary[] = [],
    currentSchema?: string
  ) => {
    let baseValue: JsonEditorValue = checkpoint.document;
    let expectedVersion = checkpoint.version + 1;
    const gap: Array<Readonly<{ change: DocumentChange; writer: string }>> = [];

    if (boundaries.length === 0 || !currentSchema || !schemaLenses) {
      for (const entry of entries) {
        if (entry.version !== expectedVersion) {
          throw new Error(
            `Room ${name} entry log gap at version ${expectedVersion} (saw ${entry.version}).`
          );
        }
        expectedVersion += 1;

        const change = DocumentChange.fromJSON(entry.change);

        if (entry.version <= base) baseValue = change.apply(baseValue);
        else gap.push({ change, writer: entry.writer });
      }
      if (expectedVersion <= base) {
        throw new Error(
          `Room ${name} entry log ended at ${expectedVersion - 1} before base ${base}.`
        );
      }

      return { baseValue, gap };
    }

    let docSchema = checkpointSchemaAt(
      boundaries,
      currentSchema,
      checkpoint.version
    );
    let runningDoc = baseValue;

    for (const entry of entries) {
      if (entry.version !== expectedVersion) {
        throw new Error(
          `Room ${name} entry log gap at version ${expectedVersion} (saw ${entry.version}).`
        );
      }
      expectedVersion += 1;

      const eSchema = entrySchemaAt(boundaries, currentSchema, entry.version);
      const rawChange = DocumentChange.fromJSON(entry.change);

      if (eSchema !== docSchema) {
        const stepLens = resolveLensBetween(docSchema, eSchema);

        if (!stepLens) {
          throw new Error(
            `Room ${name} missing schema lens from ${docSchema} to ${eSchema} at version ${entry.version}.`
          );
        }
        runningDoc = documentOf(
          translateDocumentWithSchemaLens(runningDoc, stepLens)
        );
        docSchema = eSchema;
      }

      if (entry.version <= base) {
        runningDoc = rawChange.apply(runningDoc);
        baseValue = runningDoc;
      } else {
        let gapChange = rawChange;

        if (eSchema !== currentSchema) {
          const toCurrent = resolveLensBetween(eSchema, currentSchema);

          if (!toCurrent) {
            throw new Error(
              `Room ${name} missing schema lens from ${eSchema} to ${currentSchema} at gap version ${entry.version}.`
            );
          }
          gapChange = translateDocumentChangeWithSchemaLens({
            base: runningDoc,
            change: rawChange,
            lens: toCurrent,
          });
        }
        runningDoc = rawChange.apply(runningDoc);
        gap.push({ change: gapChange, writer: entry.writer });
      }
    }
    if (expectedVersion <= base) {
      throw new Error(
        `Room ${name} entry log ended at ${expectedVersion - 1} before base ${base}.`
      );
    }

    const nativeBaseValue = baseValue;
    const baseDocSchema =
      base === checkpoint.version
        ? checkpointSchemaAt(boundaries, currentSchema, checkpoint.version)
        : entrySchemaAt(boundaries, currentSchema, base);

    if (baseDocSchema !== currentSchema) {
      const toCurrent = resolveLensBetween(baseDocSchema, currentSchema);

      if (!toCurrent) {
        throw new Error(
          `Room ${name} missing schema lens from ${baseDocSchema} to ${currentSchema} at base ${base}.`
        );
      }
      baseValue = documentOf(
        translateDocumentWithSchemaLens(baseValue, toCurrent)
      );
    }

    return {
      baseValue,
      gap,
      nativeBaseSchema: baseDocSchema,
      nativeBaseValue,
    };
  };

  const replay = async (
    name: string,
    checkpoint: Checkpoint,
    base: number,
    boundaries: readonly SyncSchemaBoundary[] = [],
    currentSchema?: string
  ) =>
    replayEntries(
      name,
      checkpoint,
      await storage.entries(name, checkpoint.version),
      base,
      boundaries,
      currentSchema
    );

  const storedHistory = async (room: LoadedRoom, base: number) => {
    if (
      base < room.floor ||
      base < (await storage.reach(room.name, effectiveReadBytes))
    ) {
      return null;
    }

    const [at] = await storage.checkpoints(room.name, base);

    if (at === undefined) return null;

    return replay(
      room.name,
      await checkpointAt(room.name, at.version),
      base,
      room.schemaBoundaries,
      room.schema
    );
  };

  const historyOf = (room: LoadedRoom, base: number) =>
    base === room.head
      ? {
          baseValue: room.value,
          gap: [],
          nativeBaseSchema: room.schema,
          nativeBaseValue: room.value,
        }
      : storedHistory(room, base);

  const unload = (name: string, slot: Slot) => {
    if (slot.room !== null) {
      slot.lastKnownSchema = slot.room.schema;
    }
    slot.room = null;
    if (
      slots.get(name) === slot &&
      slot.connections.size === 0 &&
      slot.peers.size === 0 &&
      slot.pendingTurns === 0 &&
      slot.pendingObservers === 0 &&
      slot.serverPresence.size === 0
    ) {
      slot.idle?.();
      slot.idle = undefined;
      slots.delete(name);
    }
  };

  const unrefTimer = (timer: ReturnType<typeof setTimeout>) => {
    if (
      typeof timer === 'object' &&
      timer !== null &&
      'unref' in timer &&
      typeof timer.unref === 'function'
    ) {
      timer.unref();
    }
  };

  const touch = (name: string, slot: Slot) => {
    if (unloadAfter === 'host') return;
    slot.idle?.();
    slot.idle = waitUnref(IDLE_MS, () => {
      slot.hookTurns[0] = (slot.hookTurns[0] ?? Promise.resolve()).then(() => {
        unload(name, slot);
      });
    });
  };

  const slotOf = (name: string) => {
    let slot = slots.get(name);

    if (!slot) {
      slot = {
        actorGrantEpoch: new Map(),
        connections: new Set(),
        grantEpoch: 0,
        hookDepth: 0,
        hookTurns: [Promise.resolve()],
        hydratedLeases: false,
        lastKnownSchema: null,
        name,
        needsReconcile: false,
        observerChain: Promise.resolve(),
        peers: new Set(),
        pendingObservers: 0,
        pendingTurns: 0,
        room: null,
        serverPresence: new Map(),
        syncHookDepth: 0,
      };
      slots.set(name, slot);
    }

    return slot;
  };

  const serverHookToken = {};

  const resolveHookDepth = (
    name: string,
    slot: Slot,
    nestedKind: 'control' | 'none' | 'write'
  ): number => {
    if (nestedKind === 'none' || slot.hookDepth === 0) return 0;

    if (HOOK_ASYNC_STORAGE) {
      const frame = HOOK_ASYNC_STORAGE.getStore();

      if (
        frame &&
        frame.serverToken === serverHookToken &&
        frame.room === name
      ) {
        return frame.depth;
      }

      return 0;
    }

    // Without AsyncLocalStorage (e.g. pure browsers), control ops never mutate
    // room.head/value so they can safely run on the hook queue, while write ops
    // only enter nested mode on the synchronous hook call stack.
    return nestedKind === 'control' ? slot.hookDepth : slot.syncHookDepth;
  };

  const enqueueSlotTurn = <T>(
    name: string,
    slot: Slot,
    fn: () => Promise<T> | T,
    options?: Readonly<{
      checkUnload?: boolean;
      nestedKind?: 'control' | 'none' | 'write';
      touchIdle?: boolean;
    }>
  ): Promise<T> => {
    const depth = resolveHookDepth(name, slot, options?.nestedKind ?? 'none');

    if (depth >= MAX_HOOK_DEPTH) {
      return Promise.reject(
        new RangeError(
          'SyncServer exceeded maximum re-entrant hook depth inside onAdmit or onBeforeCompact.'
        )
      );
    }
    while (slot.hookTurns.length <= depth) {
      slot.hookTurns.push(Promise.resolve());
    }
    if (options?.touchIdle !== false) touch(name, slot);
    slot.pendingTurns += 1;

    const prev = slot.hookTurns[depth] ?? Promise.resolve();
    const task = prev.then(() => {
      if (slot.room?.pendingRollback) {
        flushPendingRollback(slot.room);
      }

      return fn();
    });

    slot.hookTurns[depth] = task.catch(() => {});

    return task.finally(() => {
      slot.pendingTurns -= 1;
      if (
        options?.checkUnload &&
        slot.pendingTurns === 0 &&
        !slot.room &&
        slot.connections.size === 0 &&
        slot.peers.size === 0 &&
        slot.serverPresence.size === 0
      ) {
        unload(name, slot);
      }
    });
  };

  const enqueueObserver = (name: string, fn: () => Promise<void> | void) => {
    const slot = slotOf(name);

    slot.pendingObservers += 1;
    slot.observerChain = slot.observerChain
      .then(() => fn())
      .catch((error: unknown) => {
        reportError(error);
      })
      .finally(() => {
        slot.pendingObservers -= 1;
        if (
          slot.pendingObservers === 0 &&
          slot.pendingTurns === 0 &&
          !slot.room &&
          slot.connections.size === 0 &&
          slot.peers.size === 0 &&
          slot.serverPresence.size === 0
        ) {
          unload(name, slot);
        }
      });
  };

  const emitSettled = (event: SyncSettledEvent) => {
    if (!onSettled) return;
    const frozen = Object.freeze({
      ...event,
      ...(event.change === undefined
        ? {}
        : { change: cloneValue(event.change) }),
      ...(event.entryMeta === undefined
        ? {}
        : { entryMeta: cloneValue(event.entryMeta) }),
      ...(event.outbox === undefined
        ? {}
        : { outbox: Object.freeze(cloneValue(event.outbox)) }),
    });

    enqueueObserver(event.room, () => onSettled(frozen));
  };

  const emitRefused = (event: SyncRefusedEvent) => {
    if (!onRefused) return;
    const frozen = Object.freeze(event);

    enqueueObserver(event.room, () => onRefused(frozen));
  };

  const live = (peer: Peer, now = nowMs()): boolean => {
    if (!peer.open) return false;
    if (peer.grant && isGrantExpired(peer.grant, now)) {
      peer.teardown(SYNC_CLOSE.unauthorized, 'The sync grant expired.');

      return false;
    }

    return true;
  };

  const matchesPeer = (peer: Peer, match: SyncPeerMatch): boolean => {
    if (match.actor === undefined && match.peer === undefined) return false;
    if (match.peer !== undefined && peer.id !== match.peer) return false;
    if (match.actor !== undefined && peer.grant?.actor !== match.actor) {
      return false;
    }

    return true;
  };

  const freezeGrantForPredicate = (grant: SyncGrant): SyncGrant => {
    const meta =
      grant.meta === undefined
        ? undefined
        : Object.freeze(cloneValue(grant.meta));

    return grant.access === 'read'
      ? Object.freeze({
          ...grant,
          ...(meta === undefined ? {} : { meta }),
        })
      : Object.freeze({
          ...grant,
          ...(grant.delegatedActors === undefined
            ? {}
            : { delegatedActors: Object.freeze([...grant.delegatedActors]) }),
          ...(meta === undefined ? {} : { meta }),
        });
  };

  const refuseOtherEpochsForEpoch = (
    epoch: string,
    slot: Slot,
    excludePeer?: Peer
  ) => {
    const now = nowMs();

    for (const peer of [...slot.peers]) {
      if (peer === excludePeer || !live(peer, now)) continue;
      if (peer.welcomedEpoch === epoch) continue;
      peer.deliver({ epoch, reason: 'epoch', type: 'refused' });
      peer.teardown(SYNC_CLOSE.epoch, 'The room epoch changed.');
    }
  };

  const refuseOtherEpochs = (
    room: LoadedRoom,
    slot: Slot,
    excludePeer?: Peer
  ) => {
    refuseOtherEpochsForEpoch(room.epoch, slot, excludePeer);
  };

  const initRestoredPeers = (
    room: LoadedRoom,
    slot: Slot,
    excludePeer?: Peer
  ) => {
    const derivedCursor = Math.max(room.head - 1, 0);

    for (const peer of [...slot.peers]) {
      if (peer === excludePeer) continue;
      if (
        peer.grant !== null &&
        peer.lens === null &&
        (resolveLensOption || peer.grant.scope !== undefined)
      ) {
        const resolved = resolveGrantLens(room.name, peer.grant);

        if (!resolved.ok) {
          reportError(resolved.error);
          peer.teardown(SYNC_CLOSE.error, 'Lens resolution failed.');
          continue;
        }
        peer.lens = resolved.lens;
      }
      if (peer.sentThrough === null) {
        peer.sentThrough = derivedCursor;
      }
      // Seed delivered presence tracking once for restored lens peers so
      // post-hibernation disconnects still deliver presence_leave for peers visible
      // before wake without swallowing newly visible cursors on live peers.
      if (peer.lens !== null && peer.needsRestoredPresenceSeed) {
        peer.needsRestoredPresenceSeed = false;
        const now = nowMs();

        for (const [departedId, departedState] of peer.pendingColdLeaves) {
          const proj = presenceForRecipient(
            departedState,
            peer,
            room,
            room.name,
            false
          );

          if (hasVisiblePresence(proj) && live(peer, now)) {
            peer.sendRaw(
              encodePresenceServerFrame({
                peer: departedId,
                type: 'presence_leave',
              })
            );
          }
        }
        peer.pendingColdLeaves.clear();
        for (const [leaseId, lease] of slot.serverPresence) {
          if (lease.expiresAt <= now) continue;
          const proj = presenceForRecipient(
            lease.presence,
            peer,
            room,
            room.name
          );

          if (hasVisiblePresence(proj)) {
            peer.lastDeliveredPresence.set(leaseId, presenceDedupKey(proj));
          }
        }
        for (const other of slot.peers) {
          if (other === peer || !live(other, now) || other.presence === null) {
            continue;
          }
          const proj = presenceForRecipient(
            other.presence,
            peer,
            room,
            room.name
          );

          if (proj.selection !== null || proj.meta !== undefined) {
            peer.lastDeliveredPresence.set(other.id, presenceDedupKey(proj));
          }
        }
      }
    }
  };

  const hasLivePeers = (slot: Slot, excludePeer?: Peer): boolean => {
    const now = nowMs();

    for (const peer of slot.peers) {
      if (peer !== excludePeer && live(peer, now)) return true;
    }

    return false;
  };

  const closeLivePeersOnError = (slot: Slot, excludePeer?: Peer) => {
    const now = nowMs();

    for (const peer of [...slot.peers]) {
      if (peer !== excludePeer && live(peer, now)) {
        peer.teardown(SYNC_CLOSE.error, 'The sync room failed a turn.');
      }
    }
  };

  const prepareSlotRoom = async (
    name: string,
    slot: Slot,
    room: LoadedRoom,
    options?: Readonly<{ excludePeer?: Peer; forceHydrateLeases?: boolean }>
  ): Promise<LoadedRoom> => {
    slot.room = room;
    refuseOtherEpochs(room, slot, options?.excludePeer);
    if (options?.forceHydrateLeases || !slot.hydratedLeases) {
      await hydrateSlotLeases(name, slot, nowMs());
    } else {
      for (const lease of slot.serverPresence.values()) {
        lease.presence = normalizeHydratedPresence(slot, lease.presence);
      }
    }
    initRestoredPeers(room, slot, options?.excludePeer);

    return room;
  };

  const reloadSlotFromStorage = async (
    name: string,
    slot: Slot,
    options?: Readonly<{
      bringUpPeers?: boolean;
      excludePeer?: Peer;
      forceHydrateLeases?: boolean;
    }>
  ): Promise<LoadedRoom> => {
    const reloaded = await load(name);

    await prepareSlotRoom(name, slot, reloaded, {
      excludePeer: options?.excludePeer,
      forceHydrateLeases: options?.forceHydrateLeases ?? true,
    });
    if (options?.bringUpPeers !== false) {
      await bringUp(reloaded, slot, options?.excludePeer);
    }
    slot.needsReconcile = false;

    return reloaded;
  };

  const recoverSlotFailClosed = async (
    name: string,
    slot: Slot,
    options?: Readonly<{ excludePeer?: Peer }>
  ): Promise<void> => {
    const excludePeer = options?.excludePeer;

    slot.room = null;
    slot.needsReconcile = false;
    slot.hydratedLeases = false;
    if (!hasLivePeers(slot, excludePeer)) {
      clearServerPresenceLeases(name, slot, false);

      return;
    }

    try {
      await reloadSlotFromStorage(name, slot, {
        bringUpPeers: true,
        excludePeer,
        forceHydrateLeases: true,
      });
    } catch {
      slot.room = null;
      slot.needsReconcile = false;
      slot.hydratedLeases = false;
      clearServerPresenceLeases(name, slot, false);
      closeLivePeersOnError(slot, excludePeer);
    }
  };

  const hasLaggingInMemoryPeer = (
    slot: Slot,
    head: number,
    excludePeer?: Peer
  ): boolean => {
    const now = nowMs();

    for (const peer of slot.peers) {
      if (peer === excludePeer || peer.rejoining || !live(peer, now)) continue;
      if (peer.sentThrough !== null && peer.sentThrough < head) return true;
    }

    return false;
  };

  const inRoom = <T>(
    name: string,
    fn: (room: LoadedRoom, slot: Slot) => Promise<T> | T,
    options?: Readonly<{
      excludePeer?: Peer;
      nestedKind?: 'control' | 'none' | 'write';
    }>
  ): Promise<T> => {
    const slot = slotOf(name);

    return enqueueSlotTurn(
      name,
      slot,
      async () => {
        try {
          let loaded = slot.room;
          let reloadedFromStorage = false;

          if (loaded) {
            const peeked = await storage.peek(name);

            if (
              !peeked ||
              peeked.epoch !== loaded.epoch ||
              peeked.schema !== loaded.schema ||
              peeked.revision !== loaded.revision
            ) {
              slot.needsReconcile = true;
              loaded = await load(name);
              reloadedFromStorage = true;
            }
          } else {
            loaded = await load(name);
            reloadedFromStorage = true;
          }
          const shouldBringUpPeers =
            slot.needsReconcile ||
            (reloadedFromStorage &&
              hasLaggingInMemoryPeer(slot, loaded.head, options?.excludePeer));

          await prepareSlotRoom(name, slot, loaded, {
            forceHydrateLeases: reloadedFromStorage,
          });
          if (shouldBringUpPeers) {
            await bringUp(loaded, slot, options?.excludePeer);
          }
          slot.needsReconcile = false;

          return await fn(loaded, slot);
        } catch (error) {
          const shouldRecover = slot.needsReconcile;

          slot.room = null;
          if (shouldRecover) {
            await recoverSlotFailClosed(name, slot, {
              excludePeer: options?.excludePeer,
            });
          }
          throw error;
        }
      },
      { nestedKind: options?.nestedKind ?? 'none' }
    );
  };

  const coveredStepOf = async (
    room: LoadedRoom,
    step: SyncStep,
    grant: SyncGrant,
    cover: SyncCover | null,
    head: JsonEditorValue | undefined
  ): Promise<
    CoveredStep | Extract<SyncSubmitRefusal, 'grant' | 'invalid' | 'lost'>
  > => {
    if (!cover) return 'invalid';
    if (cover.kind === 'stale') return 'lost';
    if (cover.kind === 'refused' || cover.kind === 'takes-back') return 'grant';

    const before = head ?? step.before;
    const logged = cover.change;
    const own = logged
      ? attempt(() => ({
          after: logged.apply(before),
          before,
          change: logged,
        }))
      : step;

    if (!own) return 'invalid';

    const changes = [...new Set(cover.claims.map(({ change }) => change))];
    const bound =
      changes.length === 0 ? [] : await storage.owners(room.name, changes);
    const owners = ownersToBind(cover.claims, bound, grant.actor);

    return owners
      ? ({
          ...own,
          ...(cover.judge ? { judge: cover.judge } : {}),
          ...(cover.matchesRebased
            ? { matchesRebased: cover.matchesRebased }
            : {}),
          owners,
          ...(cover.replayedIds ? { replayedIds: cover.replayedIds } : {}),
          structure: cover.structure === true,
        } as CoveredStep)
      : 'grant';
  };

  const withdrawsOwn = async (
    room: LoadedRoom,
    rejected: readonly string[] | null,
    actor: string
  ) => {
    if (!rejected) return false;

    const owners = await storage.owners(room.name, rejected);

    return rejected.every((change) =>
      owners.some((owner) => owner.change === change && owner.author === actor)
    );
  };

  const recentEntries = async (room: LoadedRoom) => {
    const from = Math.max(
      room.floor,
      room.upgradeVersion,
      room.head - TAKE_BACK_SCAN
    );
    const [reach, checkpoints] = await Promise.all([
      storage.reach(room.name, effectiveReadBytes),
      storage.checkpoints(room.name, from),
    ]);
    const at = checkpoints.find((checkpoint) => checkpoint.version >= reach);

    if (at === undefined) return null;

    const { baseValue, gap } = await replay(
      room.name,
      await checkpointAt(room.name, at.version),
      Math.max(at.version, from)
    );
    const entries: LaterEntry[] = [];
    let value = baseValue;

    for (const { change, writer } of gap) {
      const after = change.apply(value);

      entries.push({ after, before: value, change, writer });
      value = after;
    }

    return entries;
  };

  const takenBackStep = async (
    room: LoadedRoom,
    change: DocumentChange,
    after: JsonEditorValue,
    claims: readonly ChangeClaim[],
    actor: string
  ): Promise<CoveredStep | 'grant'> => {
    const changes = [...new Set(claims.map((claim) => claim.change))];
    const bound =
      changes.length === 0 ? [] : await storage.owners(room.name, changes);
    const owners = ownersToBind(claims, bound, actor);

    return owners
      ? ({
          after,
          before: room.value,
          change,
          owners,
          structure: false,
        } as CoveredStep)
      : 'grant';
  };

  const takenBackStepOf = async (
    room: LoadedRoom,
    cover: SyncTakeBack,
    batch: SyncStep,
    grant: SyncGrant,
    writer: string
  ): Promise<CoveredStep | Extract<SyncSubmitRefusal, 'grant' | 'lost'>> => {
    if (
      !grant.decide &&
      !(await withdrawsOwn(room, cover.rejected, grant.actor))
    ) {
      return 'grant';
    }

    const entries = await recentEntries(room);

    if (!entries) return 'grant';

    const index = v4PutAllIndexOf(
      entries.map(({ change }) => change),
      cover.set,
      cover.verdicts
    );

    if (index === null || entries[index].writer !== writer) return 'grant';

    const change = v4TakeBack(
      v4PutEntryAt(entries, index),
      room.value,
      getCompiledEditorSchema(room.editor),
      room.gridSpec
    );

    if (!change) return 'lost';

    const after = attempt(() => change.apply(room.value));

    if (!after || !sameDocument(after, batch.after)) return 'grant';

    return takenBackStep(room, change, after, cover.claims, grant.actor);
  };

  const ownTakenBackStepOf = async (
    room: LoadedRoom,
    batch: SyncStep,
    grant: SyncGrant,
    writer: string
  ): Promise<CoveredStep | 'grant'> => {
    const entries = await recentEntries(room);
    const change =
      entries &&
      v4OwnTakeBack(
        entries,
        writer,
        grant,
        room.authored.covers,
        room.value,
        batch.after,
        getCompiledEditorSchema(room.editor),
        room.gridSpec
      );

    const after = change && attempt(() => change.apply(room.value));

    if (!change || !after) return 'grant';

    const held = new Set(
      room.authored.claimsIn(room.value).map((claim) => claim.change)
    );

    return takenBackStep(
      room,
      change,
      after,
      room.authored
        .claimsIn(batch.after)
        .filter((claim) => !held.has(claim.change)),
      grant.actor
    );
  };

  const admit = (
    room: LoadedRoom,
    { after: expected, change }: CoveredStep,
    source: 'peer' | 'server'
  ): Admission => {
    let published: DocumentChange | undefined;
    let commitChanged: EditorCommitChanged | undefined;
    const stop = room.editor.subscribeCommit((commit) => {
      published = commit.changes;
      commitChanged = commit.changed;
    });
    const policy = source === 'peer' ? SERVER_ADMIT : REMOTE;
    let result: ReturnType<typeof room.editor.update.result>;

    try {
      result = withRecordConstraintReplayExempt(() =>
        room.editor.update.result(policy, () => {
          applyDocumentChange(getEditorRuntimeOwner(room.editor), change);
        })
      );
    } catch {
      renewEditor(room);

      return { kind: 'refused', reason: 'invalid' };
    } finally {
      stop();
    }

    if (result.status === 'refused') {
      const refusalRecord =
        typeof result.refusal === 'object' && result.refusal !== null
          ? (result.refusal as Record<string, unknown>)
          : null;
      const code =
        typeof refusalRecord?.reason === 'string' &&
        isValidPolicyCode(refusalRecord.reason)
          ? refusalRecord.reason
          : undefined;

      if (!sameDocument(valueOf(room.editor), room.value)) {
        renewEditor(room);
      }

      return { code, countAbuse: false, kind: 'refused', reason: 'policy' };
    }

    const commit = published;
    const headValue = commit && attempt(() => commit.apply(room.value));

    if (
      !commit ||
      !commitChanged ||
      !headValue ||
      !sameDocument(headValue, expected) ||
      !sameDocument(valueOf(room.editor), expected)
    ) {
      renewEditor(room);

      return { kind: 'refused', reason: 'normalized' };
    }

    const json = commit.toJSON();
    const text = JSON.stringify(json);
    const bytes = measureMessage(text, maxChangeBytes);

    if (bytes === null) {
      renewEditor(room);

      return { kind: 'refused', reason: 'size' };
    }

    const maxAdmittedDocBytes = Math.max(1024, resolvedMaxDocumentBytes - 256);

    if (room.estimatedDocBytes === null) {
      room.estimatedDocBytes = utf8ByteLength(
        JSON.stringify(documentOf(room.value))
      );
    }
    // Structural steps such as `split_node` or `format_text` can duplicate existing
    // node properties/leaves by more than `bytes * 2`, so double the conservative bound
    // whenever any non-plain-text step is present.
    const hasAmplifyingStep =
      Array.isArray(json.steps) &&
      json.steps.some(
        (step) =>
          step.type !== 'insert_text' &&
          step.type !== 'remove_text' &&
          step.type !== 'remove_node'
      );
    const conservativeGrowth = hasAmplifyingStep
      ? room.estimatedDocBytes + bytes * 2
      : bytes * 2;
    const upperBoundDocBytes =
      room.estimatedDocBytes + Math.max(conservativeGrowth, 64 * 1024);
    let nextEstimatedDocBytes = room.estimatedDocBytes + conservativeGrowth;

    if (upperBoundDocBytes > maxAdmittedDocBytes) {
      const exactDocBytes = utf8ByteLength(
        JSON.stringify(documentOf(headValue)),
        maxAdmittedDocBytes
      );

      if (exactDocBytes < 0) {
        // If the room already exceeded the cap (e.g. cap lowered across reload), allow
        // strictly shrinking edits so the document can recover step by step.
        const beforeExactBytes = utf8ByteLength(
          JSON.stringify(documentOf(room.value))
        );
        const afterExactBytes = utf8ByteLength(
          JSON.stringify(documentOf(headValue))
        );

        if (afterExactBytes >= beforeExactBytes) {
          renewEditor(room);

          return { kind: 'refused', reason: 'size' };
        }
        nextEstimatedDocBytes = afterExactBytes;
      } else {
        nextEstimatedDocBytes = exactDocBytes;
      }
    }

    return {
      bytes,
      changed: commitChanged,
      commit,
      headValue,
      kind: 'admitted',
      nextEstimatedDocBytes,
      published: json,
      text,
    };
  };

  type SettleTurnMeta = Readonly<{
    budget?: MutationBudget;
    expectedLease?: ExpectedActorLease;
    hopDepth: number;
    origin: string;
    respectReservations?: Readonly<{ excludePeer?: string }>;
    turnIdempotencyKey?: Readonly<{ actor: string; key: string }>;
  }>;

  type SettleOutcome =
    | Readonly<{ actual: StoredRoom | null; kind: 'conflict' }>
    | Readonly<{
        kind: 'duplicate-turn';
        outbox: readonly OutboxIntent[];
        receipt: StoredReceipt;
        revision: number;
      }>
    | Readonly<{
        countAbuse?: boolean;
        kind: 'receipt';
        outbox?: readonly OutboxIntent[];
        receipt: SyncReceipt | null;
      }>
    | Readonly<{ kind: 'retry-hook' }>;

  const runInsideRoomHook = async <T>(
    room: LoadedRoom,
    admittedCommit: DocumentChange,
    alreadyRolledBack: boolean,
    fn: () => Promise<T> | T
  ): Promise<T> => {
    const slot = slots.get(room.name);

    if (!slot) return await fn();
    if (!alreadyRolledBack && room.pendingRollback === null) {
      room.pendingRollback = admittedCommit;
    }

    const nextDepth = slot.hookDepth + 1;

    while (slot.hookTurns.length <= nextDepth) {
      slot.hookTurns.push(Promise.resolve());
    }
    slot.hookDepth = nextDepth;

    const invoke = (): Promise<T> | T => {
      slot.syncHookDepth = nextDepth;
      try {
        return fn();
      } finally {
        slot.syncHookDepth = nextDepth - 1;
      }
    };

    try {
      const pending = HOOK_ASYNC_STORAGE
        ? HOOK_ASYNC_STORAGE.run(
            { depth: nextDepth, room: room.name, serverToken: serverHookToken },
            invoke
          )
        : invoke();

      return await pending;
    } finally {
      await slot.hookTurns[nextDepth];
      slot.hookDepth = nextDepth - 1;
    }
  };

  const settleIn = async (
    room: LoadedRoom,
    member: Member,
    submit: SyncSubmit,
    source: 'peer' | 'server' = 'peer',
    beforeSettle: () => boolean = () => true,
    hasGrantChanged: () => boolean = () => false,
    allowOwnGap = false,
    lensPeer?: Peer,
    verifyLens?: EditorLens | null,
    turnMeta?: SettleTurnMeta
  ): Promise<SettleOutcome> => {
    const settleStorage = async (
      settlement: Parameters<SyncStorage['settle']>[1]
    ) => {
      const sink = getAttachedTelemetrySink(server);
      const startMs = sink ? sink.now() : 0;
      let statusByte: 0 | 1 = 0;

      try {
        const settled = await withUncertainStorageWrite(
          slots.get(room.name) ?? null,
          () => storage.settle(room.name, settlement)
        );

        if (sink) {
          sink.countWorkByIndex(
            TELEMETRY_WORK_COUNTER_INDEX.syncEntriesSettled,
            1
          );
        }

        return settled;
      } catch (error) {
        statusByte = 1;
        throw error;
      } finally {
        if (sink) {
          sink.recordSpanFast(
            TelemetryOp.SyncSettle,
            startMs,
            sink.now(),
            statusByte,
            1,
            0,
            0
          );
        }
      }
    };

    const commitOriginValue =
      turnMeta?.origin ?? (source === 'peer' ? 'peer' : 'server');
    const commitHopDepth = turnMeta?.hopDepth ?? 0;
    const { base: rawBase, seq, txId, writer } = submit;
    const activeLens = source === 'peer' ? (lensPeer?.lens ?? null) : null;
    const isLensSubmit = activeLens !== null && lensPeer !== undefined;
    const receiptHeadVersion = () =>
      isLensSubmit ? lensPeer.lensVersion : room.head;
    const done = (receipt: SyncReceipt | null): SettleOutcome => ({
      kind: 'receipt',
      receipt,
    });
    const refuse = (
      reason: SyncSubmitRefusal,
      options?: Readonly<{ code?: string; countAbuse?: boolean }>
    ): SettleOutcome => ({
      ...(options?.countAbuse === undefined
        ? {}
        : { countAbuse: options.countAbuse }),
      kind: 'receipt',
      receipt: refusal(submit, reason, receiptHeadVersion(), options?.code),
    });

    if (!servesSchema(room, member.schema)) return refuse('schema');
    if (member.epoch !== room.epoch) {
      return done({
        epoch: room.epoch,
        reason: 'epoch',
        seq,
        status: 'refused',
        ...(txId === undefined ? {} : { txId }),
        type: 'receipt',
        version: receiptHeadVersion(),
        writer,
      });
    }
    if (member.grant.access === 'read') return refuse('grant');

    const digest = await digestOf(submit, serverClock);

    if (digest !== submit.digest) return refuse('digest');

    if (
      source === 'peer' &&
      (writer === SERVER_WRITER || writer.startsWith('server:'))
    ) {
      return refuse('writer');
    }

    const hasAuthored = readAuthoredView(room.editor) !== undefined;
    let effectiveGrant: SyncGrant = member.grant;

    if (submit.actor !== undefined && submit.actor !== member.grant.actor) {
      const delegatedAccess =
        source === 'peer'
          ? delegatedAccessOf(member.grant, submit.actor)
          : null;

      if (
        delegatedAccess === null ||
        (delegatedAccess === 'suggest' && !hasAuthored)
      ) {
        return refuse('grant');
      }
      effectiveGrant = Object.freeze({
        access: delegatedAccess,
        actor: submit.actor,
        decide: false,
        ...(member.grant.expiresAt === undefined
          ? {}
          : { expiresAt: member.grant.expiresAt }),
        ...(member.grant.meta === undefined ? {} : { meta: member.grant.meta }),
        ...(member.grant.scope === undefined
          ? {}
          : { scope: member.grant.scope }),
      });
    }

    const writerMark = await storage.mark(room.name, writer);

    if (
      source === 'peer' &&
      writerMark &&
      writerMark.actor !== effectiveGrant.actor
    ) {
      return refuse('writer');
    }

    const isSchemaPeer = member.schema !== room.schema;
    const toPeerLens = isSchemaPeer
      ? resolveLensBetween(room.schema, member.schema)
      : null;
    const toCanonicalLens = isSchemaPeer
      ? resolveLensBetween(member.schema, room.schema)
      : null;

    if (isSchemaPeer && (!toPeerLens || !toCanonicalLens)) {
      return refuse('schema');
    }

    const key = { epoch: room.epoch, seq, writer };
    const prior = await storage.receipt(room.name, key);

    if (prior) {
      if (prior.digest !== digest) return refuse('reused');
      if (isLensSubmit) {
        const mappedVersion =
          lensPeer.canonicalToProjected.get(prior.version) ??
          lensPeer.lensVersion;
        let duplicatePublished: Readonly<{ published?: DocumentChangeJson }> =
          {};

        if (
          prior.status === 'accepted' &&
          prior.version > room.floor &&
          prior.version <= room.head
        ) {
          const histBefore = await historyOf(room, prior.version - 1);
          const histAfter =
            prior.version === room.head
              ? { baseValue: room.value }
              : await historyOf(room, prior.version);

          if (histBefore && histAfter) {
            const pBefore = attempt(() =>
              projectDocumentWithLens(
                room.editor,
                histBefore.baseValue,
                activeLens
              )
            );
            const pAfter = attempt(() =>
              projectDocumentWithLens(
                room.editor,
                histAfter.baseValue,
                activeLens
              )
            );

            if (pBefore && pAfter) {
              const dupDeltaV2 = projectDocumentChangeFromSnapshots(
                room.editor,
                pBefore.document,
                pAfter.document
              );
              const dupDelta =
                toPeerLens !== null
                  ? attempt(() =>
                      translateDocumentChangeWithSchemaLens({
                        base: pBefore.document,
                        change: dupDeltaV2,
                        lens: toPeerLens,
                      })
                    )
                  : dupDeltaV2;

              if (dupDelta && !dupDelta.empty) {
                const dupJson = dupDelta.toJSON();

                if (!jsonEqual(dupJson, submit.change)) {
                  duplicatePublished = { published: dupJson };
                }
              }
            }
          }
        }

        return done({
          ...duplicatePublished,
          seq,
          status: 'duplicate',
          ...(txId === undefined ? {} : { txId }),
          type: 'receipt',
          version: mappedVersion,
          writer,
        });
      }

      const priorEntrySchema =
        prior.status === 'accepted' &&
        prior.version > room.floor &&
        prior.version <= room.head
          ? entrySchemaAt(room.schemaBoundaries, room.schema, prior.version)
          : member.schema;

      if (
        isSchemaPeer &&
        toPeerLens !== null &&
        prior.status === 'accepted' &&
        prior.version > room.floor &&
        prior.version <= room.head &&
        priorEntrySchema !== member.schema
      ) {
        let translatedPublished: Readonly<{ published?: DocumentChangeJson }> =
          {};
        const histBefore = await historyOf(room, prior.version - 1);
        const [storedEntry] = await storage.entries(
          room.name,
          prior.version - 1,
          prior.version
        );
        const entryToPeerLens = resolveLensBetween(
          priorEntrySchema,
          member.schema
        );

        if (histBefore && storedEntry && entryToPeerLens) {
          const entryChange = attempt(() =>
            DocumentChange.fromJSON(storedEntry.change)
          );
          const roomToEntryLens =
            priorEntrySchema === room.schema
              ? null
              : resolveLensBetween(room.schema, priorEntrySchema);
          const entryBaseDoc =
            histBefore.nativeBaseSchema === priorEntrySchema
              ? histBefore.nativeBaseValue
              : priorEntrySchema === room.schema
                ? histBefore.baseValue
                : roomToEntryLens
                  ? attempt(() =>
                      documentOf(
                        translateDocumentWithSchemaLens(
                          histBefore.baseValue,
                          roomToEntryLens
                        )
                      )
                    )
                  : null;
          const peerDelta =
            entryChange &&
            entryBaseDoc &&
            attempt(() =>
              translateDocumentChangeWithSchemaLens({
                base: entryBaseDoc,
                change: entryChange,
                lens: entryToPeerLens,
              })
            );

          if (!peerDelta) {
            if (lensPeer) {
              lensPeer.deliver({ reason: 'schema', type: 'refused' });
              lensPeer.teardown(
                SYNC_CLOSE.refused,
                'Duplicate receipt could not be translated to peer schema.'
              );
            }

            return done(null);
          }

          const peerJson = peerDelta.toJSON();

          if (!jsonEqual(peerJson, submit.change)) {
            translatedPublished = { published: peerJson };
          }
        } else if (storedEntry) {
          if (lensPeer) {
            lensPeer.deliver({ reason: 'schema', type: 'refused' });
            lensPeer.teardown(
              SYNC_CLOSE.refused,
              'Duplicate receipt could not be translated to peer schema.'
            );
          }

          return done(null);
        }

        return done({
          ...translatedPublished,
          seq,
          status: 'duplicate',
          ...(txId === undefined ? {} : { txId }),
          type: 'receipt',
          version: prior.version,
          writer,
        });
      }

      return done({
        ...(prior.published ? { published: prior.published } : {}),
        seq,
        status: 'duplicate',
        ...(txId === undefined ? {} : { txId }),
        type: 'receipt',
        version: prior.version,
        writer,
      });
    }

    if (isLensSubmit) {
      if (
        !lensPeer.projectionToken ||
        submit.projectionToken !== lensPeer.projectionToken
      ) {
        return refuse('expired', { countAbuse: false });
      }
    } else if (submit.projectionToken !== undefined) {
      return refuse('expired', { countAbuse: false });
    }

    let base = rawBase;

    if (isLensSubmit) {
      if (
        submit.exactHead === true &&
        ((submit.expectedEpoch !== undefined &&
          submit.expectedEpoch !== room.epoch) ||
          rawBase !== lensPeer.lensVersion)
      ) {
        return refuse('room-head', { countAbuse: false });
      }
      const mappedCanonicalBase = lensPeer.projectedToCanonical.get(rawBase);

      if (mappedCanonicalBase === undefined) {
        return refuse('expired', { countAbuse: false });
      }
      base = mappedCanonicalBase;
    } else if (
      submit.exactHead === true &&
      ((submit.expectedEpoch !== undefined &&
        submit.expectedEpoch !== room.epoch) ||
        base !== room.head)
    ) {
      return {
        countAbuse: false,
        kind: 'receipt',
        receipt: refusal(submit, 'room-head', room.head),
      };
    }

    if (base > room.head) return refuse('ahead');
    if (base < room.floor || base < room.upgradeVersion) {
      return refuse('expired');
    }

    const submittedChange = attempt(() =>
      DocumentChange.fromJSON(submit.change)
    );

    if (!submittedChange) return refuse('invalid');

    const history = await historyOf(room, base);

    if (!history) return refuse('expired');

    const { baseValue, gap } = history;
    let change: DocumentChange = submittedChange;
    let synthesizedWrapperIds: ReadonlySet<string> = new Set();

    if (isLensSubmit) {
      const projectedBase = attempt(() =>
        projectDocumentWithLens(room.editor, baseValue, activeLens)
      );

      if (!projectedBase) return refuse('grant', { countAbuse: false });
      let changeInCanonicalLens = submittedChange;

      if (isSchemaPeer && toPeerLens && toCanonicalLens) {
        const peerBase = attempt(() =>
          documentOf(
            translateDocumentWithSchemaLens(projectedBase.document, toPeerLens)
          )
        );

        if (!peerBase) return refuse('schema', { countAbuse: false });
        const peerApplied = attempt(() => submittedChange.apply(peerBase));

        if (!peerApplied) return refuse('invalid');
        const peerValidator = schemaLenses
          ? getSchemaLensGraphValidator(schemaLenses, member.schema)
          : null;

        if (peerValidator && !peerValidator.validateDocument(peerApplied)) {
          return refuse('schema', { countAbuse: false });
        }
        const translated = attempt(() =>
          translateDocumentChangeWithSchemaLensDetailed({
            base: peerBase,
            change: submittedChange,
            lens: toCanonicalLens,
            targetBase: projectedBase.document,
          })
        );

        if (!translated) return refuse('schema', { countAbuse: false });
        ({ change: changeInCanonicalLens, synthesizedWrapperIds } = translated);
      }

      const projectedApplied = attempt(() =>
        changeInCanonicalLens.apply(projectedBase.document)
      );

      if (!projectedApplied) return refuse('invalid');

      try {
        change = liftLensChange(
          {
            ...(effectiveGrant.access === 'suggest' && hasAuthored
              ? {
                  authored: {
                    authorId: effectiveGrant.actor,
                    intent: 'propose' as const,
                    ...(effectiveGrant.decide
                      ? {}
                      : { writePolicy: 'propose-only' as const }),
                    writerScope: writer,
                  },
                }
              : {}),
            base: baseValue,
            change: changeInCanonicalLens,
            editor: room.editor,
            lens: activeLens,
          },
          { skipHiddenIdRemint: true }
        );
      } catch (error) {
        if (
          error instanceof EditorLensError ||
          error instanceof EditorReadOnlyError
        ) {
          return refuse('grant', { countAbuse: false });
        }
        return refuse('invalid');
      }
    } else if (isSchemaPeer && toPeerLens && toCanonicalLens) {
      const peerBase = attempt(() =>
        documentOf(translateDocumentWithSchemaLens(baseValue, toPeerLens))
      );

      if (!peerBase) return refuse('schema', { countAbuse: false });
      const peerApplied = attempt(() => submittedChange.apply(peerBase));

      if (!peerApplied) return refuse('invalid');
      const peerValidator = schemaLenses
        ? getSchemaLensGraphValidator(schemaLenses, member.schema)
        : null;

      if (peerValidator && !peerValidator.validateDocument(peerApplied)) {
        return refuse('schema', { countAbuse: false });
      }
      const translated = attempt(() =>
        translateDocumentChangeWithSchemaLensDetailed({
          base: peerBase,
          change: submittedChange,
          lens: toCanonicalLens,
          targetBase: baseValue,
        })
      );

      if (!translated) return refuse('schema', { countAbuse: false });
      ({ change, synthesizedWrapperIds } = translated);
    }

    const own = attempt(() => ({
      after: change.apply(baseValue),
      before: baseValue,
      change,
    }));

    if (!own) return refuse('invalid');

    const skipsOwnEntry =
      !allowOwnGap && gap.some((entry) => entry.writer === writer);

    if (skipsOwnEntry) return refuse('invalid');

    const accepted = gap.map((entry) => entry.change);
    const schema = getCompiledEditorSchema(room.editor);
    let rebasedSatisfied = false;
    const rebased = () => {
      const rebase = attempt(() =>
        rebaseOver(accepted, change, baseValue, {
          gridSpec: room.gridSpec,
          isSetValued: room.isSetValued,
        })
      );

      if (!rebase) return 'invalid';
      if (rebase.kind === 'v4-escalation') return 'lost';
      if (rebase.kind !== 'rebased') return rebase.kind;

      rebasedSatisfied = rebase.satisfied;

      const moved = rebase.change;
      const applied = attempt(() => moved.apply(room.value));

      if (!applied) return 'invalid';
      if (own.after.children.length > 0 && applied.children.length === 0) {
        return 'lost';
      }

      const cleaned = attempt(() =>
        withoutRepairOrphans(schema, room.value, {
          change: moved,
          value: applied,
        })
      );

      if (!cleaned) return 'invalid';

      if (
        cleaned.value !== applied &&
        effectiveGrant.access === 'suggest' &&
        applied.roots
      ) {
        const droppedRoots: Record<string, readonly JsonNode[]> = {};

        for (const [rootName, nodes] of Object.entries(applied.roots)) {
          if (
            !cleaned.value.roots ||
            !Object.hasOwn(cleaned.value.roots, rootName)
          ) {
            droppedRoots[rootName] = nodes;
          }
        }
        if (
          Object.keys(droppedRoots).length > 0 &&
          room.authored
            .claimsIn({ children: [], roots: droppedRoots })
            .some((claim) => claim.author !== effectiveGrant.actor)
        ) {
          return 'grant';
        }
      }

      return {
        after: cleaned.value,
        before: room.value,
        change: cleaned.change,
      };
    };
    const head = gap.length > 0 ? room.value : undefined;
    const cover = attempt(() =>
      room.authored.covers(
        own,
        effectiveGrant,
        schema,
        head && { gap: accepted, value: head }
      )
    );
    const judged =
      cover?.kind === 'at-head' || (cover?.kind === 'takes-back' && head)
        ? rebased()
        : own;

    if (typeof judged === 'string') return refuse(judged);

    const judgedCover =
      cover?.kind === 'at-head'
        ? attempt(() => room.authored.covers(judged, effectiveGrant, schema))
        : cover;
    const isTakeBack =
      judgedCover?.kind === 'takes-back' ||
      (judgedCover?.kind === 'refused' && judgedCover.why.kind === 'uncovered');
    const covered =
      judgedCover?.kind === 'takes-back'
        ? await takenBackStepOf(
            room,
            judgedCover,
            judged,
            effectiveGrant,
            writer
          )
        : judgedCover?.kind === 'refused' &&
            judgedCover.why.kind === 'uncovered'
          ? await ownTakenBackStepOf(room, judged, effectiveGrant, writer)
          : await coveredStepOf(
              room,
              judged,
              effectiveGrant,
              judgedCover,
              head
            );

    if (typeof covered === 'string') return refuse(covered);
    if (covered.structure && gap.length > 0) {
      const step = rebased();
      const matches = covered.matchesRebased ?? sameDocument;

      if (typeof step === 'string' || !matches(step.after, covered.after)) {
        return refuse('lost');
      }
    }

    const logged = covered.change;
    const mark = { actor: effectiveGrant.actor, writer };
    const judgeDecision = () => {
      const ownChange = covered.judge?.own ?? change;
      const mergedChange = covered.judge?.merged ?? logged;

      return judgeV4DecisionSpan({
        accepted,
        base: baseValue,
        isSetValued: room.isSetValued,
        merged: mergedChange,
        own: ownChange,
      });
    };

    if (logged.empty) {
      const emptyHeld = covered.judge
        ? judgeDecision() === 'held'
        : gap.length === 0 || change.empty || rebasedSatisfied;

      if (!emptyHeld) return refuse('lost');
      if (!beforeSettle()) return done(null);

      const settled = await settleStorage({
        expected: {
          epoch: room.epoch,
          head: room.head,
          revision: room.revision,
        },
        ...(turnMeta?.expectedLease === undefined
          ? {}
          : {
              expectedLease: {
                ...turnMeta.expectedLease,
                now: nowMs(),
              },
            }),
        mark,
        receipt: { digest, key, status: 'satisfied', version: room.head },
        ...(turnMeta?.turnIdempotencyKey === undefined
          ? {}
          : { turnIdempotencyKey: turnMeta.turnIdempotencyKey }),
      });

      if (!settled.ok) {
        if (settled.reason === 'duplicate') {
          return {
            kind: 'duplicate-turn',
            outbox: settled.outbox,
            receipt: settled.receipt,
            revision: settled.revision,
          };
        }
        if (settled.reason === 'lease') {
          return {
            countAbuse: false,
            kind: 'receipt',
            receipt: refusal(submit, 'lease', receiptHeadVersion()),
          };
        }
        if (settled.reason === 'outbox-limit') {
          return {
            countAbuse: false,
            kind: 'receipt',
            receipt: refusal(
              submit,
              'policy',
              receiptHeadVersion(),
              'outbox-limit'
            ),
          };
        }
        if (settled.reason === 'reservation') {
          return {
            countAbuse: false,
            kind: 'receipt',
            receipt: refusal(
              submit,
              'lease',
              receiptHeadVersion(),
              'lease-conflict'
            ),
          };
        }

        return { actual: settled.actual, kind: 'conflict' };
      }
      if (settled.floor > room.floor && room.schemaBoundaries.length > 0) {
        room.schemaBoundaries = room.schemaBoundaries.filter(
          (boundary) => boundary.version >= settled.floor
        );
      }
      room.floor = settled.floor;
      room.revision = settled.revision;
      emitSettled({
        actor: effectiveGrant.actor,
        at: nowMs(),
        epoch: room.epoch,
        hopDepth: commitHopDepth,
        origin: commitOriginValue,
        principal: member.grant.actor,
        revision: room.revision,
        room: room.name,
        seq,
        source,
        status: 'satisfied',
        version: room.head,
        writer,
      });

      return done({
        seq,
        status: 'satisfied',
        ...(txId === undefined ? {} : { txId }),
        type: 'receipt',
        version: receiptHeadVersion(),
        writer,
      });
    }
    if (
      gap.length > 0 &&
      covered.judge &&
      dispositionOf(judgeDecision(), 'live') !== 'send'
    ) {
      return refuse('lost');
    }

    const admission = admit(room, covered, source);

    if (admission.kind === 'refused') {
      return {
        ...(admission.countAbuse === undefined
          ? {}
          : { countAbuse: admission.countAbuse }),
        kind: 'receipt',
        receipt: refusal(
          submit,
          admission.reason,
          receiptHeadVersion(),
          admission.code
        ),
      };
    }

    const { bytes, commit: admittedCommit, headValue, published } = admission;

    // Post-rebase confinement check at canonical head before onAdmit / settlement:
    // ensures concurrent gap edits (or server.run retry-hook mutations) that hid
    // blocks or masked text cannot be mutated.
    const confinementLens =
      activeLens ?? (gap.length > 0 ? (verifyLens ?? null) : null);

    if (confinementLens !== null) {
      try {
        verifyLensCanonicalTransition(
          room.editor,
          confinementLens,
          room.value,
          headValue,
          admittedCommit
        );
      } catch (error) {
        renewEditor(room);
        if (
          error instanceof EditorLensError ||
          error instanceof EditorReadOnlyError
        ) {
          return refuse('grant', { countAbuse: false });
        }

        return refuse('invalid');
      }
    }
    const version = room.head + 1;
    const finalSteps =
      published.steps ?? getV4Steps(admittedCommit) ?? getV4Steps(logged) ?? [];
    const submittedRepairIds = collectRepairIdsFromSteps(
      getV4Steps(change) ?? []
    );
    const allowedRepairIds = new Set(
      [...collectRepairIdsFromSteps(getV4Steps(logged) ?? [])].filter(
        (id) => !submittedRepairIds.has(id)
      )
    );
    const v4Check = await checkV4Admission({
      after: headValue,
      allowedRepairIds:
        allowedRepairIds.size > 0 ? allowedRepairIds : undefined,
      allowedWrapperIds:
        synthesizedWrapperIds.size > 0 ? synthesizedWrapperIds : undefined,
      before: room.value,
      change: admittedCommit,
      grant: effectiveGrant,
      isRoomDecisionReplay: covered.judge !== undefined,
      isTakeBack,
      ...(room.schemaBoundaries.length > 0 && schemaLenses
        ? {
            matchDeletedNodeHash: async (node, deleted) => {
              if (deleted.nodeHash === null) return false;
              const delSchema = entrySchemaAt(
                room.schemaBoundaries,
                room.schema,
                deleted.version
              );

              if (delSchema === room.schema) return false;
              const toDeletedSchema = resolveLensBetween(
                room.schema,
                delSchema
              );

              if (!toDeletedSchema) return false;
              const translatedNode = attempt(() =>
                translateElementNodeWithSchemaLens(node, toDeletedSchema)
              );

              if (!translatedNode) return false;

              return (
                (await canonicalElementHash(translatedNode)) ===
                deleted.nodeHash
              );
            },
          }
        : {}),
      ...(covered.replayedIds ? { replayedIds: covered.replayedIds } : {}),
      roomName: room.name,
      source,
      steps: finalSteps,
      storage,
      version,
      writer,
    });

    if (!v4Check.ok) {
      renewEditor(room);

      return refuse(v4Check.reason);
    }

    if (!beforeSettle()) {
      renewEditor(room);

      return done(null);
    }

    let reservationBlocks: readonly string[] | undefined;

    if (
      turnMeta?.budget !== undefined ||
      turnMeta?.respectReservations !== undefined
    ) {
      const footprint = collectMutationFootprint(published, {
        after: documentOf(headValue),
        before: documentOf(room.value),
        schema: getEditorSchema(room.editor),
      });

      if (turnMeta.budget !== undefined) {
        const { maxBytes, maxOps, maxTouchedBlocks } = turnMeta.budget;
        const exceeded =
          maxBytes !== undefined && footprint.usage.bytes > maxBytes
            ? 'bytes'
            : maxOps !== undefined && footprint.usage.ops > maxOps
              ? 'ops'
              : maxTouchedBlocks !== undefined &&
                  footprint.usage.touchedBlocks > maxTouchedBlocks
                ? 'touchedBlocks'
                : null;

        if (exceeded !== null) {
          renewEditor(room);

          return {
            countAbuse: false,
            kind: 'receipt',
            receipt: refusal(
              submit,
              'policy',
              receiptHeadVersion(),
              mutationBudgetRefusalCode(exceeded)
            ),
          };
        }
      }

      if (
        turnMeta.respectReservations !== undefined &&
        footprint.blockIdsWithAncestors.size > 0
      ) {
        reservationBlocks = [...footprint.blockIdsWithAncestors];
      }
    }

    const at = nowMs();
    const outboxInputs: OutboxIntentInput[] = [];

    // Evaluate synchronous pure triggers while `room.editor` is cleanly at `after`
    // (before `onAdmit` / `onBeforeCompact` roll back `room.editor` for async hooks).
    if (triggers.length > 0) {
      const triggerCtx: SyncTriggerContext<TEditor> = {
        actor: effectiveGrant.actor,
        after: cloneValue(documentOf(headValue)),
        at,
        before: cloneValue(documentOf(room.value)),
        change: admittedCommit,
        changed: admission.changed,
        epoch: room.epoch,
        hopDepth: commitHopDepth,
        origin: commitOriginValue,
        principal: member.grant.actor,
        read: (room.editor as TEditor).read,
        revision: room.revision + 1,
        room: room.name,
        ...(txId === undefined ? {} : { txId }),
        version,
      };

      try {
        const evaluated = evaluateTriggers(triggers, triggerCtx);

        for (let idx = 0; idx < evaluated.length; idx += 1) {
          const item = evaluated[idx];

          outboxInputs.push({
            actor: effectiveGrant.actor,
            at,
            epoch: room.epoch,
            hopDepth: item.hopDepth,
            idempotencyKey:
              item.idempotencyKey ??
              `trigger:${item.trigger}:${room.epoch}:${version}:${idx}`,
            ...(item.maxAttempts === undefined
              ? {}
              : { maxAttempts: item.maxAttempts }),
            origin: item.origin,
            payload: item.payload,
            principal: member.grant.actor,
            topic: item.topic,
            trigger: item.trigger,
            ...(txId === undefined ? {} : { txId }),
            version,
          });
        }
      } catch (error) {
        renewEditor(room);
        reportError(error);

        return {
          countAbuse: false,
          kind: 'receipt',
          receipt: refusal(submit, 'policy', receiptHeadVersion()),
        };
      }
    }

    let entryMeta: Readonly<Record<string, unknown>> | undefined;
    let enteredHook = false;
    const snapEpoch = room.epoch;
    const snapHead = room.head;
    const snapRevision = room.revision;
    const roomOrGrantMutated = (): boolean => {
      const currentSlot = slots.get(room.name);

      return (
        hasGrantChanged() ||
        currentSlot?.room !== room ||
        room.epoch !== snapEpoch ||
        room.head !== snapHead ||
        room.revision !== snapRevision
      );
    };

    const rewritten =
      admission.text === JSON.stringify(submit.change) ? {} : { published };
    let settled: Extract<
      Awaited<ReturnType<typeof storage.settle>>,
      { ok: true }
    >;
    let beforeValue: JsonEditorValue;

    try {
      if (onAdmit) {
        let decision: SyncAdmitDecision;
        const admitContext: SyncAdmitContext = {
          after: cloneValue(documentOf(headValue)),
          before: cloneValue(documentOf(room.value)),
          change: cloneValue(published),
          epoch: room.epoch,
          grant: effectiveGrant,
          hopDepth: commitHopDepth,
          origin: commitOriginValue,
          principal: member.grant.actor,
          room: room.name,
          source,
          version,
          writer,
        };

        try {
          enteredHook = true;
          decision = await runInsideRoomHook(room, admittedCommit, false, () =>
            onAdmit(admitContext)
          );
        } catch (error) {
          reportError(error);

          return {
            countAbuse: false,
            kind: 'receipt',
            receipt: refusal(submit, 'policy', receiptHeadVersion()),
          };
        }

        if (
          typeof decision !== 'object' ||
          decision === null ||
          typeof decision.allow !== 'boolean'
        ) {
          reportError(
            new TypeError(
              'SyncServerOptions.onAdmit returned an invalid decision.'
            )
          );

          return {
            countAbuse: false,
            kind: 'receipt',
            receipt: refusal(submit, 'policy', receiptHeadVersion()),
          };
        }

        if (!decision.allow) {
          const reasonValid =
            decision.reason === 'policy' || decision.reason === 'grant';
          const codeValid =
            decision.code === undefined || isValidPolicyCode(decision.code);
          const retryAfterValid =
            decision.retryAfterMs === undefined ||
            (typeof decision.retryAfterMs === 'number' &&
              Number.isSafeInteger(decision.retryAfterMs) &&
              decision.retryAfterMs > 0 &&
              decision.retryAfterMs <= SYNC_MAX_RETRY_AFTER_MS);

          if (!reasonValid || !codeValid || !retryAfterValid) {
            reportError(
              new TypeError(
                'SyncServerOptions.onAdmit returned an invalid refusal reason, code, or retryAfterMs.'
              )
            );

            return {
              countAbuse: false,
              kind: 'receipt',
              receipt: refusal(submit, 'policy', receiptHeadVersion()),
            };
          }

          return {
            countAbuse: false,
            kind: 'receipt',
            receipt: refusal(
              submit,
              decision.reason,
              receiptHeadVersion(),
              decision.code,
              decision.retryAfterMs
            ),
          };
        }

        if (decision.entryMeta !== undefined) {
          const parsedMeta = readEntryMeta(decision.entryMeta);

          if (parsedMeta === null) {
            reportError(
              new RangeError(
                'SyncServerOptions.onAdmit returned invalid or oversized entryMeta.'
              )
            );

            return {
              countAbuse: false,
              kind: 'receipt',
              receipt: refusal(submit, 'policy', receiptHeadVersion()),
            };
          }
          entryMeta = parsedMeta;
        }

        if (decision.outbox !== undefined) {
          if (!Array.isArray(decision.outbox)) {
            reportError(
              new TypeError(
                'SyncServerOptions.onAdmit outbox must be an array of OutboxIntentDraft objects.'
              )
            );

            return {
              countAbuse: false,
              kind: 'receipt',
              receipt: refusal(submit, 'policy', receiptHeadVersion()),
            };
          }

          try {
            for (let idx = 0; idx < decision.outbox.length; idx += 1) {
              const draft = decision.outbox[idx];

              if (!isPlainObject(draft) || !isValidOutboxTopic(draft.topic)) {
                throw new TypeError(
                  'SyncServerOptions.onAdmit emitted an invalid outbox intent draft.'
                );
              }
              if (
                draft.idempotencyKey !== undefined &&
                !isValidIdempotencyKey(draft.idempotencyKey)
              ) {
                throw new TypeError(
                  'SyncServerOptions.onAdmit emitted an invalid outbox idempotencyKey.'
                );
              }
              if (
                draft.maxAttempts !== undefined &&
                (typeof draft.maxAttempts !== 'number' ||
                  !Number.isSafeInteger(draft.maxAttempts) ||
                  draft.maxAttempts < 1 ||
                  draft.maxAttempts > OUTBOX_MAX_ATTEMPTS)
              ) {
                throw new RangeError(
                  `SyncServerOptions.onAdmit emitted an invalid outbox maxAttempts (must be an integer between 1 and ${OUTBOX_MAX_ATTEMPTS}).`
                );
              }
              if (outboxInputs.length >= OUTBOX_MAX_INTENTS_PER_COMMIT) {
                throw new RangeError(
                  `Commit exceeded ${OUTBOX_MAX_INTENTS_PER_COMMIT} outbox intents.`
                );
              }
              const normalized = normalizeOutboxPayload(draft.payload);

              outboxInputs.push({
                actor: effectiveGrant.actor,
                at,
                epoch: room.epoch,
                hopDepth: Math.min(commitHopDepth + 1, TRIGGER_MAX_HOP_DEPTH),
                idempotencyKey:
                  draft.idempotencyKey ??
                  `admit:${room.epoch}:${version}:${idx}`,
                ...(draft.maxAttempts === undefined
                  ? {}
                  : { maxAttempts: draft.maxAttempts }),
                origin: 'admit',
                payload: normalized.value,
                principal: member.grant.actor,
                topic: draft.topic,
                ...(txId === undefined ? {} : { txId }),
                version,
              });
            }
          } catch (error) {
            reportError(error);

            return {
              countAbuse: false,
              kind: 'receipt',
              receipt: refusal(submit, 'policy', receiptHeadVersion()),
            };
          }
        }

        if (!beforeSettle()) {
          return done(null);
        }
        if (roomOrGrantMutated()) {
          return { kind: 'retry-hook' };
        }
      }

      const due =
        version - room.checkpointed >= checkpointEvery ||
        room.logged + bytes >= effectiveCheckpointBytes;

      let compactThrough: number | undefined;

      if (due && retentionMs !== null) {
        const compactBefore = at - retentionMs;
        const checkpoints = await storage.checkpoints(room.name, room.floor);
        const eligible = checkpoints.findLast(
          (checkpoint) => checkpoint.at <= compactBefore
        );

        if (eligible && eligible.version > room.floor) {
          if (onBeforeCompact) {
            let allowCompact = true;
            const compactContext: SyncBeforeCompactContext = {
              epoch: room.epoch,
              floor: room.floor,
              room: room.name,
              throughVersion: eligible.version,
            };

            try {
              const wasRolledBack =
                enteredHook && room.pendingRollback !== admittedCommit;

              enteredHook = true;
              const decision = await runInsideRoomHook(
                room,
                admittedCommit,
                wasRolledBack,
                () => onBeforeCompact(compactContext)
              );

              if (decision === false) allowCompact = false;
            } catch (error) {
              reportError(error);
              allowCompact = false;
            }
            if (allowCompact) {
              compactThrough = eligible.version;
            }
          } else {
            compactThrough = eligible.version;
          }
        }
        if (!beforeSettle()) {
          if (!enteredHook) rollbackRoomEditor(room, admittedCommit);

          return done(null);
        }
        if (enteredHook && roomOrGrantMutated()) {
          return { kind: 'retry-hook' };
        }
      }

      const remapSteps = getV4Steps(admittedCommit);
      const canAffectReservationRanges =
        remapSteps !== null &&
        remapSteps.some(
          (step) =>
            step.op === 'insert_text' ||
            step.op === 'delete_text' ||
            step.op === 'remove_node' ||
            step.op === 'split_node' ||
            step.op === 'join_nodes' ||
            step.op === 'delete_root'
        );
      let remappedReservations: RemappedLeaseReservation[] | undefined;

      if (canAffectReservationRanges && remapSteps) {
        const storedLeases = await storage.listActorLeases(room.name, nowMs());

        for (const entry of storedLeases) {
          if (entry.epoch !== null && entry.epoch !== room.epoch) {
            continue;
          }
          const currentReservation =
            entry.reservation ?? entry.presence.reservation;

          if (!currentReservation?.ranges?.length) continue;

          const remapped = remapReservationThroughSteps(
            currentReservation,
            remapSteps,
            room.value
          );

          if (!remapped.changed) continue;
          remappedReservations ??= [];
          remappedReservations.push({
            generation: entry.generation,
            peer: entry.peer,
            reservation: remapped.next ?? null,
          });
        }
      }

      const grantCapCid =
        member.grant.meta &&
        typeof member.grant.meta.capabilityCid === 'string' &&
        member.grant.meta.capabilityCid.length > 0
          ? member.grant.meta.capabilityCid
          : undefined;

      if (
        grantCapCid !== undefined &&
        (entryMeta === undefined || entryMeta.capabilityCid === undefined)
      ) {
        entryMeta = Object.freeze({
          ...entryMeta,
          capabilityCid: grantCapCid,
        });
      }

      const settleResult = await settleStorage({
        ...(due
          ? {
              checkpoint: {
                ...(compactThrough === undefined ? {} : { compactThrough }),
                document: documentOf(headValue),
              },
            }
          : {}),
        ...(v4Check.deletedIds.length > 0
          ? { deletedIds: v4Check.deletedIds }
          : {}),
        entry: {
          at,
          bytes,
          change: published,
          ...(entryMeta === undefined ? {} : { entryMeta }),
          hopDepth: commitHopDepth,
          origin: commitOriginValue,
          principal: member.grant.actor,
          seq,
          version,
          writer,
        },
        expected: {
          epoch: room.epoch,
          head: room.head,
          revision: room.revision,
        },
        ...(turnMeta?.expectedLease === undefined
          ? {}
          : {
              expectedLease: {
                ...turnMeta.expectedLease,
                now: nowMs(),
              },
            }),
        mark,
        ...(outboxInputs.length > 0 ? { outbox: outboxInputs } : {}),
        owners: covered.owners,
        receipt: {
          digest,
          key,
          status: 'accepted',
          ...(txId === undefined ? {} : { txId }),
          version,
          ...rewritten,
        },
        ...(remappedReservations && remappedReservations.length > 0
          ? { remappedReservations }
          : {}),
        ...(reservationBlocks !== undefined &&
        turnMeta?.respectReservations !== undefined
          ? {
              reservationCheck: {
                blocks: reservationBlocks,
                ...(turnMeta.respectReservations.excludePeer === undefined
                  ? {}
                  : { excludePeer: turnMeta.respectReservations.excludePeer }),
                now: nowMs(),
              },
            }
          : {}),
        ...(v4Check.restoredIds.length > 0
          ? { restoredIds: v4Check.restoredIds }
          : {}),
        ...(v4Check.scopes.length > 0 ? { scopes: v4Check.scopes } : {}),
        ...(turnMeta?.turnIdempotencyKey === undefined
          ? {}
          : { turnIdempotencyKey: turnMeta.turnIdempotencyKey }),
      });

      if (!settleResult.ok) {
        if (!enteredHook) rollbackRoomEditor(room, admittedCommit);

        if (settleResult.reason === 'duplicate') {
          return {
            kind: 'duplicate-turn',
            outbox: settleResult.outbox,
            receipt: settleResult.receipt,
            revision: settleResult.revision,
          };
        }
        if (settleResult.reason === 'lease') {
          return {
            countAbuse: false,
            kind: 'receipt',
            receipt: refusal(submit, 'lease', receiptHeadVersion()),
          };
        }
        if (settleResult.reason === 'reservation') {
          return {
            countAbuse: false,
            kind: 'receipt',
            receipt: refusal(
              submit,
              'lease',
              receiptHeadVersion(),
              'lease-conflict'
            ),
          };
        }
        if (settleResult.reason === 'outbox-limit') {
          return {
            countAbuse: false,
            kind: 'receipt',
            receipt: refusal(
              submit,
              'policy',
              receiptHeadVersion(),
              'outbox-limit'
            ),
          };
        }

        return { actual: settleResult.actual, kind: 'conflict' };
      }

      settled = settleResult;
      beforeValue = room.value;

      if (settled.floor > room.floor && room.schemaBoundaries.length > 0) {
        room.schemaBoundaries = room.schemaBoundaries.filter(
          (boundary) => boundary.version >= settled.floor
        );
      }
      room.floor = settled.floor;
      room.revision = settled.revision;
      room.head = version;
      room.headEntry = { change: published, seq, version, writer };
      room.value = headValue;
      room.estimatedDocBytes = admission.nextEstimatedDocBytes;
      room.checkpointed = due ? version : room.checkpointed;
      room.logged = due ? 0 : room.logged + bytes;

      if (room.pendingRollback === admittedCommit) {
        room.pendingRollback = null;
      } else if (enteredHook) {
        try {
          withRecordConstraintReplayExempt(() => {
            room.editor.update(REMOTE, () => {
              applyDocumentChange(
                getEditorRuntimeOwner(room.editor),
                admittedCommit
              );
            });
          });
        } catch {
          renewEditor(room);
        }
        if (!sameDocument(valueOf(room.editor), room.value)) {
          renewEditor(room);
        }
      }
    } finally {
      if (room.pendingRollback === admittedCommit) {
        flushPendingRollback(room);
      }
    }

    const activeSlot = slots.get(room.name);

    if (activeSlot && activeSlot.serverPresence.size > 0) {
      advanceServerPresenceLeases(
        room.name,
        activeSlot,
        room.epoch,
        version,
        admittedCommit,
        beforeValue,
        at
      );
    }

    if (settled.outbox.length > 0) {
      void hostHooks?.onOutboxPending?.(room.name);
    }

    emitSettled({
      actor: effectiveGrant.actor,
      at,
      change: published,
      ...(entryMeta === undefined ? {} : { entryMeta }),
      epoch: room.epoch,
      hopDepth: commitHopDepth,
      origin: commitOriginValue,
      ...(settled.outbox.length > 0 ? { outbox: settled.outbox } : {}),
      principal: member.grant.actor,
      revision: room.revision,
      room: room.name,
      seq,
      source,
      status: 'accepted',
      version,
      writer,
    });

    if (isLensSubmit) {
      const originAfter = projectLensForRoom(room, member.grant, activeLens);

      if (!originAfter.ok) {
        reportError(originAfter.error);
        lensPeer.teardown(SYNC_CLOSE.error, 'Lens projection failed.');

        return done(null);
      }

      const originBeforeCanonical =
        lensPeer.lastCanonicalProjected ??
        projectDocumentWithLens(room.editor, beforeValue, activeLens).document;
      const originDeltaV2 = projectDocumentChangeFromSnapshots(
        room.editor,
        originBeforeCanonical,
        originAfter.document
      );
      let originDelta = originDeltaV2;
      let nextPeerProjected = originAfter.document;

      if (isSchemaPeer && toPeerLens) {
        const peerDocRes = translateDocForPeer(
          room,
          originAfter.document,
          member.schema
        );

        if (!peerDocRes.ok) {
          lensPeer.deliver({ reason: 'schema', type: 'refused' });
          lensPeer.teardown(
            SYNC_CLOSE.refused,
            'Translated lens view is incompatible with peer schema.'
          );

          return done(null);
        }
        nextPeerProjected = peerDocRes.document;
        const translatedOrigin = attempt(() =>
          translateDocumentChangeWithSchemaLens({
            base: originBeforeCanonical,
            change: originDeltaV2,
            lens: toPeerLens,
            ...(lensPeer.lastProjected
              ? { targetBase: lensPeer.lastProjected }
              : {}),
          })
        );

        if (!translatedOrigin) {
          lensPeer.deliver({ reason: 'schema', type: 'refused' });
          lensPeer.teardown(
            SYNC_CLOSE.refused,
            'Translated lens delta is incompatible with peer schema.'
          );

          return done(null);
        }
        originDelta = translatedOrigin;
      }

      lensPeer.sentThrough = version;
      lensPeer.lastCanonicalProjected = originAfter.document;
      lensPeer.lastProjected = nextPeerProjected;

      if (originDelta.empty) {
        recordPeerLensMapping(lensPeer, lensPeer.lensVersion, version);
        lensPeer.emitSnapshot();

        return done({
          seq,
          status: 'satisfied',
          ...(txId === undefined ? {} : { txId }),
          type: 'receipt',
          version: lensPeer.lensVersion,
          writer,
        });
      }

      const nextProjectedVersion = lensPeer.lensVersion + 1;

      lensPeer.lensVersion = nextProjectedVersion;
      recordPeerLensMapping(lensPeer, nextProjectedVersion, version);
      lensPeer.emitSnapshot();

      const originDeltaJson = originDelta.toJSON();
      const projectedRewritten = jsonEqual(originDeltaJson, submit.change)
        ? {}
        : { published: originDeltaJson };

      return done({
        ...projectedRewritten,
        seq,
        status: 'accepted',
        ...(txId === undefined ? {} : { txId }),
        type: 'receipt',
        version: nextProjectedVersion,
        writer,
      });
    }

    if (isSchemaPeer && toPeerLens) {
      const peerDocAfter = translateDocForPeer(
        room,
        documentOf(room.value),
        member.schema
      );
      const peerEchoDelta = peerDocAfter.ok
        ? attempt(() =>
            translateDocumentChangeWithSchemaLens({
              base: beforeValue,
              change: admittedCommit,
              lens: toPeerLens,
            })
          )
        : null;

      if (!peerDocAfter.ok || !peerEchoDelta) {
        if (lensPeer) {
          lensPeer.deliver({ reason: 'schema', type: 'refused' });
          lensPeer.teardown(
            SYNC_CLOSE.refused,
            'Post-commit state is incompatible with peer schema.'
          );
        }

        return done(null);
      }

      const peerEchoJson = peerEchoDelta.toJSON();
      const schemaRewritten = jsonEqual(peerEchoJson, submit.change)
        ? {}
        : { published: peerEchoJson };

      return {
        kind: 'receipt',
        ...(settled.outbox.length > 0 ? { outbox: settled.outbox } : {}),
        receipt: {
          ...schemaRewritten,
          seq,
          status: 'accepted',
          ...(txId === undefined ? {} : { txId }),
          type: 'receipt',
          version,
          writer,
        },
      };
    }

    return {
      kind: 'receipt',
      ...(settled.outbox.length > 0 ? { outbox: settled.outbox } : {}),
      receipt: {
        ...rewritten,
        seq,
        status: 'accepted',
        ...(txId === undefined ? {} : { txId }),
        type: 'receipt',
        version,
        writer,
      },
    };
  };

  const catchUpOf = async (
    room: LoadedRoom,
    version: number | null,
    peerSchema: string = room.schema
  ): Promise<SyncServerMessage | 'schema-refused' | null> => {
    if (version === room.head) return null;
    const isForeignPeer = peerSchema !== room.schema;
    const hasBoundaries = room.schemaBoundaries.length > 0;

    if (
      version !== null &&
      version >= Math.max(room.floor, room.upgradeVersion) &&
      version < room.head &&
      version >= (await storage.reach(room.name, effectiveReadBytes))
    ) {
      const entries = await storage.entries(room.name, version);

      if (!isForeignPeer && !hasBoundaries) {
        const mapped = entries.map(entryOf);
        const candidate: SyncServerMessage = {
          entries: mapped,
          from: version,
          type: 'entries',
        };
        const candidateBytes = utf8ByteLength(JSON.stringify(candidate));

        if (candidateBytes <= resolvedMaxDocumentBytes) {
          return candidate;
        }
      } else {
        const startHist = await historyOf(room, version);

        if (startHist) {
          let canonicalDoc = startHist.baseValue;
          const initialPeer = translateDocForPeer(
            room,
            canonicalDoc,
            peerSchema
          );

          if (!initialPeer.ok) return 'schema-refused';

          let peerDoc = initialPeer.document;
          const peerValidator =
            isForeignPeer && schemaLenses
              ? getSchemaLensGraphValidator(schemaLenses, peerSchema)
              : null;
          const translatedEntries: SyncEntry[] = [];
          let ok = true;

          for (const entry of entries) {
            const eSchema = entrySchemaAt(
              room.schemaBoundaries,
              room.schema,
              entry.version
            );
            const rawChange = attempt(() =>
              DocumentChange.fromJSON(entry.change)
            );

            if (!rawChange) {
              ok = false;
              break;
            }

            if (eSchema === peerSchema) {
              const nextPeer = attempt(() =>
                documentOf(rawChange.apply(peerDoc))
              );

              if (!nextPeer) {
                ok = false;
                break;
              }
              if (eSchema !== room.schema) {
                const toCanonical = resolveLensBetween(eSchema, room.schema);
                const canonicalDelta =
                  toCanonical &&
                  attempt(() =>
                    translateDocumentChangeWithSchemaLens({
                      base: peerDoc,
                      change: rawChange,
                      lens: toCanonical,
                      targetBase: canonicalDoc,
                    })
                  );

                if (!canonicalDelta) {
                  ok = false;
                  break;
                }
                const nextCanonical = attempt(() =>
                  documentOf(canonicalDelta.apply(canonicalDoc))
                );

                if (!nextCanonical) {
                  ok = false;
                  break;
                }
                canonicalDoc = nextCanonical;
              } else {
                canonicalDoc = nextPeer;
              }
              peerDoc = nextPeer;
              translatedEntries.push(entryOf(entry));
              continue;
            }

            const lensToPeer = resolveLensBetween(eSchema, peerSchema);

            if (!lensToPeer) {
              ok = false;
              break;
            }

            let entryBaseDoc = canonicalDoc;

            if (eSchema !== room.schema) {
              const canonicalToEntry = resolveLensBetween(room.schema, eSchema);
              const derived =
                canonicalToEntry &&
                attempt(() =>
                  documentOf(
                    translateDocumentWithSchemaLens(
                      canonicalDoc,
                      canonicalToEntry
                    )
                  )
                );

              if (!derived) {
                ok = false;
                break;
              }
              entryBaseDoc = derived;
            }

            const translatedChange = attempt(() =>
              translateDocumentChangeWithSchemaLens({
                base: entryBaseDoc,
                change: rawChange,
                lens: lensToPeer,
                targetBase: peerDoc,
              })
            );

            if (!translatedChange) {
              ok = false;
              break;
            }
            const nextPeer = attempt(() =>
              documentOf(translatedChange.apply(peerDoc))
            );

            if (
              !nextPeer ||
              (peerValidator && !peerValidator.validateDocument(nextPeer))
            ) {
              ok = false;
              break;
            }

            let canonicalStep: DocumentChange | null = rawChange;

            if (eSchema !== room.schema) {
              const entryToCanonical = resolveLensBetween(eSchema, room.schema);

              canonicalStep =
                entryToCanonical &&
                attempt(() =>
                  translateDocumentChangeWithSchemaLens({
                    base: entryBaseDoc,
                    change: rawChange,
                    lens: entryToCanonical,
                    targetBase: canonicalDoc,
                  })
                );
            }

            const nextCanonical =
              canonicalStep &&
              attempt(() => documentOf(canonicalStep.apply(canonicalDoc)));

            if (!nextCanonical) {
              ok = false;
              break;
            }
            canonicalDoc = nextCanonical;
            peerDoc = nextPeer;
            translatedEntries.push({
              change: translatedChange.toJSON(),
              seq: entry.seq,
              version: entry.version,
              writer: entry.writer,
            });
          }

          if (ok) {
            const candidate: SyncServerMessage = {
              entries: translatedEntries,
              from: version,
              type: 'entries',
            };

            if (
              utf8ByteLength(JSON.stringify(candidate)) <=
              resolvedMaxDocumentBytes
            ) {
              return candidate;
            }
          }
          if (!ok && isForeignPeer) return 'schema-refused';
        }
      }
    }

    const snap = translateDocForPeer(room, documentOf(room.value), peerSchema);

    if (!snap.ok) return 'schema-refused';

    return {
      document: snap.document,
      type: 'snapshot',
      version: room.head,
    };
  };

  const MAX_PROJECTED_RING = 64;

  const makeProjectionToken = () =>
    `ln_${uuidForClock(serverClock).replaceAll('-', '').slice(0, 16)}`;

  const recordPeerLensMapping = (
    peer: Peer,
    projectedVersion: number,
    canonicalVersion: number
  ) => {
    const prevCanonical = peer.projectedToCanonical.get(projectedVersion);

    if (
      prevCanonical !== undefined &&
      prevCanonical !== canonicalVersion &&
      peer.canonicalToProjected.get(prevCanonical) === projectedVersion
    ) {
      peer.canonicalToProjected.delete(prevCanonical);
    }
    peer.projectedToCanonical.delete(projectedVersion);
    peer.projectedToCanonical.set(projectedVersion, canonicalVersion);
    peer.canonicalToProjected.set(canonicalVersion, projectedVersion);
    if (peer.projectedToCanonical.size > MAX_PROJECTED_RING) {
      const oldestKey = peer.projectedToCanonical.keys().next().value;

      if (oldestKey !== undefined) {
        const oldestCanonical = peer.projectedToCanonical.get(oldestKey);

        peer.projectedToCanonical.delete(oldestKey);
        if (
          oldestCanonical !== undefined &&
          peer.canonicalToProjected.get(oldestCanonical) === oldestKey
        ) {
          peer.canonicalToProjected.delete(oldestCanonical);
        }
      }
    }
  };

  const resetPeerLensState = (peer: Peer) => {
    peer.lastCanonicalProjected = null;
    peer.lens = null;
    peer.lensVersion = 0;
    peer.needsRestoredPresenceSeed = false;
    peer.projectionToken = null;
    peer.projectedToCanonical.clear();
    peer.canonicalToProjected.clear();
    peer.lastDeliveredPresence.clear();
    peer.pendingColdLeaves.clear();
  };

  const compiledScopeLensCache = new WeakMap<SyncGrant, EditorLens | null>();

  const getCompiledScopeLens = (grant: SyncGrant): EditorLens | null => {
    if (!grant.scope) return null;
    if (compiledScopeLensCache.has(grant)) {
      return compiledScopeLensCache.get(grant) ?? null;
    }
    const compiled = capabilityScopeToLens(grant.scope, grant.access, {
      sensitivityLattice,
    });

    compiledScopeLensCache.set(grant, compiled);

    return compiled;
  };

  const resolveGrantLens = (
    roomName: string,
    grant: SyncGrant | null
  ):
    | Readonly<{ lens: EditorLens | null; ok: true; usedUserLens: boolean }>
    | Readonly<{ error: unknown; ok: false }> => {
    if (!grant) {
      return { lens: null, ok: true, usedUserLens: false };
    }
    if (!resolveLensOption && !grant.scope) {
      return { lens: null, ok: true, usedUserLens: false };
    }
    let userLens: EditorLens | null = null;

    if (resolveLensOption) {
      try {
        const resolved = resolveLensOption(grant, { room: roomName });

        if (resolved !== null && resolved !== undefined) {
          if (!isEditorLens(resolved)) {
            return {
              error: new TypeError(
                'SyncServerOptions.lens must return an EditorLens created with defineLens()/composeLenses() or null.'
              ),
              ok: false,
            };
          }
          userLens = resolved;
        }
      } catch (error) {
        return { error, ok: false };
      }
    }

    // Named lens capability requires a matching host EditorLens (fail closed).
    if (
      grant.scope?.lens !== undefined &&
      (!userLens || userLens.name !== grant.scope.lens)
    ) {
      return {
        error: new Error(
          `SyncGrant.scope.lens "${grant.scope.lens}" requires a matching EditorLens from SyncServerOptions.lens.`
        ),
        ok: false,
      };
    }

    const scopeLens = getCompiledScopeLens(grant);
    const combined =
      userLens && scopeLens
        ? composeLenses(userLens, scopeLens)
        : (scopeLens ?? userLens);

    return {
      lens: combined,
      ok: true,
      usedUserLens: userLens !== null,
    };
  };

  const shouldApplyProjectReadOverLens = (
    roomName: string,
    grant: SyncGrant
  ): boolean => {
    if (!projectRead || grant.access !== 'read' || !grant.scope) return false;
    const resolved = resolveGrantLens(roomName, grant);

    return resolved.ok && !resolved.usedUserLens && resolved.lens !== null;
  };

  const isReadOnlyProjectedGrant = (
    roomName: string,
    grant: SyncGrant | null
  ): boolean => {
    if (!projectRead || !grant || grant.access !== 'read') return false;
    if (!resolveLensOption && !grant.scope) return true;
    const resolved = resolveGrantLens(roomName, grant);

    return resolved.ok && resolved.lens === null;
  };

  const isProjectedGrant = (
    grant: SyncGrant | null,
    roomName?: string
  ): boolean => {
    if (!grant) return false;
    if ((resolveLensOption || grant.scope) && roomName !== undefined) {
      const resolved = resolveGrantLens(roomName, grant);

      if (!resolved.ok || resolved.lens !== null) return true;
    }

    return Boolean(projectRead && grant.access === 'read');
  };

  const rotateRoomProjectionCache = (room: LoadedRoom) => {
    if (room.projectionCacheVersion === room.head) return;
    if (room.projectionCacheVersion === room.head - 1) {
      room.prevProjectionCache = room.projectionCache;
      room.prevProjectionCacheVersion = room.projectionCacheVersion;
      room.projectionCache = new Map();
    } else {
      room.prevProjectionCache.clear();
      room.prevProjectionCacheVersion = -1;
      room.projectionCache.clear();
    }
    room.projectionCacheVersion = room.head;
  };

  const cacheKeyForGrant = (
    roomName: string,
    grant: SyncGrant,
    prefix: 'lens' | 'read'
  ):
    | Readonly<{ key: string; ok: true }>
    | Readonly<{ error: unknown; ok: false }> => {
    try {
      const raw = projectionKey
        ? projectionKey(grant, { room: roomName })
        : JSON.stringify(grant);
      const scopeSuffix =
        projectionKey && grant.scope !== undefined
          ? `\0scope:${JSON.stringify(grant.scope)}`
          : '';
      const latticeSuffix =
        grant.scope?.clearance !== undefined
          ? `\0lattice:${sensitivityLattice.fingerprint}`
          : '';

      return {
        key: `${prefix}:${raw}${scopeSuffix}${latticeSuffix}`,
        ok: true,
      };
    } catch (error) {
      return { error, ok: false };
    }
  };

  const projectDocument = (
    editor: AnyEditor,
    doc: JsonEditorValue,
    grant: SyncGrant
  ):
    | Readonly<{ document: JsonEditorValue; ok: true }>
    | Readonly<{ error: unknown; ok: false }> => {
    if (!projectRead) {
      return { document: documentOf(doc), ok: true };
    }
    try {
      const projected = projectRead(cloneValue(documentOf(doc)), grant);

      if (typeof projected !== 'object' || projected === null) {
        return {
          error: new TypeError(
            'SyncServerOptions.projectRead must return a document object.'
          ),
          ok: false,
        };
      }
      let canonical = documentOf(projected);

      editor.read.schema.assertDocument(canonical);
      if (grant.scope?.clearance !== undefined) {
        const clearanceGuard = createSensitivityLens({
          clearance: grant.scope.clearance,
          lattice: sensitivityLattice,
        });

        canonical = documentOf(
          projectDocumentWithLens(editor, canonical, clearanceGuard).document
        );
      }

      return { document: canonical, ok: true };
    } catch (error) {
      return { error, ok: false };
    }
  };

  const projectLensForRoom = (
    room: LoadedRoom,
    grant: SyncGrant,
    activeLens: EditorLens
  ):
    | Readonly<{
        document: JsonEditorValue;
        ok: true;
        snapshot: LensProjectionSnapshot;
      }>
    | Readonly<{ error: unknown; ok: false }> => {
    rotateRoomProjectionCache(room);

    const keyResult = cacheKeyForGrant(room.name, grant, 'lens');

    if (!keyResult.ok) return keyResult;

    const cached = room.projectionCache.get(keyResult.key);

    if (cached?.snapshot) {
      return {
        document: cached.document,
        ok: true,
        snapshot: cached.snapshot,
      };
    }

    try {
      const projected = projectDocumentWithLens(
        room.editor,
        room.value,
        activeLens
      );
      let canonical = documentOf(projected.document);

      if (shouldApplyProjectReadOverLens(room.name, grant)) {
        const redacted = projectDocument(room.editor, canonical, grant);

        if (!redacted.ok) return redacted;
        canonical = redacted.document;
        if (grant.scope?.clearance !== undefined) {
          const clearanceGuard = createSensitivityLens({
            clearance: grant.scope.clearance,
            lattice: sensitivityLattice,
          });
          canonical = documentOf(
            projectDocumentWithLens(room.editor, canonical, clearanceGuard)
              .document
          );
        }
      }

      room.projectionCache.set(keyResult.key, {
        document: canonical,
        snapshot: projected.snapshot,
      });

      return {
        document: canonical,
        ok: true,
        snapshot: projected.snapshot,
      };
    } catch (error) {
      return { error, ok: false };
    }
  };

  const projectForRoom = (
    room: LoadedRoom,
    grant: SyncGrant
  ):
    | Readonly<{ document: JsonEditorValue; ok: true }>
    | Readonly<{ error: unknown; ok: false }> => {
    if (!projectRead) {
      return { document: documentOf(room.value), ok: true };
    }
    rotateRoomProjectionCache(room);

    const keyResult = cacheKeyForGrant(room.name, grant, 'read');

    if (!keyResult.ok) return keyResult;

    const cached = room.projectionCache.get(keyResult.key);

    if (cached !== undefined) {
      return { document: cached.document, ok: true };
    }

    const computed = projectDocument(room.editor, room.value, grant);

    if (computed.ok) {
      room.projectionCache.set(keyResult.key, { document: computed.document });
    }

    return computed;
  };

  const maskProjectedPresence = (
    state: SyncPresencePeerState,
    overrideVersion?: number
  ): SyncPresencePeerState => ({
    actor: state.actor,
    peer: state.peer,
    selection: null,
    version: overrideVersion ?? state.version,
  });

  const stripProjectedPresenceFields = (
    state: SyncPresencePeerState
  ): SyncPresencePeerState => {
    if (
      state.pointer === undefined &&
      state.recordSelection === undefined &&
      state.viewport === undefined &&
      state.followPeerId === undefined &&
      state.reservation === undefined
    ) {
      return state;
    }

    return {
      actor: state.actor,
      ...(state.meta === undefined ? {} : { meta: state.meta }),
      peer: state.peer,
      selection: state.selection,
      version: state.version,
    };
  };

  const stripSocketReservation = (
    state: SyncPresencePeerState
  ): SyncPresencePeerState => {
    if (state.reservation === undefined) return state;
    const { reservation: _dropped, ...rest } = state;

    return rest;
  };

  const hasVisiblePresence = (state: SyncPresencePeerState): boolean =>
    state.selection !== null ||
    state.recordSelection !== undefined ||
    state.meta !== undefined ||
    state.pointer !== undefined ||
    state.viewport !== undefined ||
    state.followPeerId !== undefined ||
    state.reservation !== undefined;

  const hasProjectedPresenceFields = (state: SyncPresencePeerState): boolean =>
    state.pointer !== undefined ||
    state.recordSelection !== undefined ||
    state.viewport !== undefined ||
    state.followPeerId !== undefined ||
    state.reservation !== undefined;

  const dropSelectionKeepMetadata = (
    state: SyncPresencePeerState
  ): SyncPresencePeerState => ({
    actor: state.actor,
    ...(state.followPeerId === undefined
      ? {}
      : { followPeerId: state.followPeerId }),
    ...(state.meta === undefined ? {} : { meta: state.meta }),
    peer: state.peer,
    ...(state.pointer === undefined ? {} : { pointer: state.pointer }),
    ...(state.reservation === undefined
      ? {}
      : { reservation: state.reservation }),
    selection: null,
    version: state.version,
    ...(state.viewport === undefined ? {} : { viewport: state.viewport }),
  });

  const presenceForRecipient = (
    state: SyncPresencePeerState,
    recipient: Peer,
    room: LoadedRoom | null | undefined,
    roomName: string,
    readProjected?: boolean,
    expectedColdSchema?: string | null
  ): SyncPresencePeerState => {
    if (recipient.lens !== null && recipient.grant !== null) {
      const targetVersion = recipient.lensVersion;

      if (!room || state.selection === null) {
        return maskProjectedPresence(state, targetVersion);
      }

      const proj = projectLensForRoom(room, recipient.grant, recipient.lens);

      if (!proj.ok) {
        return maskProjectedPresence(state, targetVersion);
      }

      const remapped = mapCanonicalPresenceToLens(
        proj.snapshot,
        state.selection
      );

      if (!remapped) {
        return maskProjectedPresence(state, targetVersion);
      }

      const recipientSchema = recipient.schema || room.schema;

      if (recipientSchema !== room.schema) {
        const peerDocRes = translateDocForPeer(
          room,
          proj.document,
          recipientSchema
        );

        if (
          !peerDocRes.ok ||
          !hasElementIdInDocument(peerDocRes.document, remapped.anchor.id) ||
          !hasElementIdInDocument(peerDocRes.document, remapped.focus.id)
        ) {
          return maskProjectedPresence(state, targetVersion);
        }
      }

      const allowMeta =
        recipient.grant.access !== 'read' && state.meta !== undefined;

      return {
        actor: state.actor,
        ...(allowMeta ? { meta: state.meta } : {}),
        peer: state.peer,
        selection: remapped,
        version: targetVersion,
      };
    }

    if (readProjected ?? isProjectedGrant(recipient.grant, roomName)) {
      return maskProjectedPresence(state);
    }

    if (
      (state.selection !== null || state.recordSelection !== undefined) &&
      recipient.schema
    ) {
      if (room && recipient.schema !== room.schema) {
        if (state.recordSelection !== undefined) {
          if (state.selection === null) {
            return dropSelectionKeepMetadata(state);
          }
          const withoutRecordSelection = (() => {
            const { recordSelection: _dropped, ...rest } = state;

            return rest;
          })();
          const peerDocRes = translateDocForPeer(
            room,
            documentOf(room.value),
            recipient.schema
          );

          if (
            !peerDocRes.ok ||
            !hasElementIdInDocument(
              peerDocRes.document,
              state.selection.anchor.id
            ) ||
            !hasElementIdInDocument(
              peerDocRes.document,
              state.selection.focus.id
            )
          ) {
            return dropSelectionKeepMetadata(withoutRecordSelection);
          }

          return withoutRecordSelection;
        }

        const peerDocRes = translateDocForPeer(
          room,
          documentOf(room.value),
          recipient.schema
        );

        if (
          !peerDocRes.ok ||
          !state.selection ||
          !hasElementIdInDocument(
            peerDocRes.document,
            state.selection.anchor.id
          ) ||
          !hasElementIdInDocument(peerDocRes.document, state.selection.focus.id)
        ) {
          return dropSelectionKeepMetadata(state);
        }
      } else if (
        !room &&
        schemaLenses !== undefined &&
        (expectedColdSchema == null || recipient.schema !== expectedColdSchema)
      ) {
        // While the room is cold and recipient schema differs from the sender
        // or last known room schema, drop selection fail-closed while keeping
        // schema-independent pointer, viewport, followPeerId, reservation, and meta.
        return dropSelectionKeepMetadata(state);
      }
    }

    return state;
  };

  const presenceDedupKey = (state: SyncPresencePeerState): string =>
    JSON.stringify({
      followPeerId: state.followPeerId ?? null,
      meta: state.meta ?? null,
      pointer: state.pointer ?? null,
      recordSelection: state.recordSelection ?? null,
      reservation: state.reservation ?? null,
      selection: state.selection,
      viewport: state.viewport ?? null,
    });

  const deliverPresenceFrameToPeer = (
    recipient: Peer,
    state: SyncPresencePeerState,
    room: LoadedRoom | null,
    roomName: string,
    readProjected?: boolean,
    expectedColdSchema?: string | null
  ) => {
    const isReadProjected =
      recipient.lens === null &&
      (readProjected ?? isProjectedGrant(recipient.grant, roomName));
    const projectedState = presenceForRecipient(
      state,
      recipient,
      room,
      roomName,
      isReadProjected,
      expectedColdSchema
    );
    const encoded = encodePresenceServerFrame({
      ...projectedState,
      type: 'presence',
    });

    if (recipient.lens !== null) {
      // Suppress initial empty presence and repeated identical visible frames
      // (ignoring lensVersion bumps) so hidden cursor/pointer/viewport/follow/reservation
      // updates emit zero frames.
      const key = presenceDedupKey(projectedState);
      const prev = recipient.lastDeliveredPresence.get(state.peer);

      if (prev === undefined && !hasVisiblePresence(projectedState)) {
        return;
      }
      if (prev === key) return;
      recipient.lastDeliveredPresence.set(state.peer, key);
    } else if (isReadProjected) {
      // Deduplicate identical masked frames for projectRead recipients so pointer/viewport
      // movement does not emit redundant frames or reveal activity cadence.
      const key = presenceDedupKey(projectedState);
      const prev = recipient.lastDeliveredPresence.get(state.peer);

      if (prev === key) return;
      recipient.lastDeliveredPresence.set(state.peer, key);
    }

    recipient.sendRaw(encoded);
  };

  const broadcastPresenceLeavePeer = (
    slot: Slot,
    peerId: string,
    expiredState?: SyncPresencePeerState
  ) => {
    const raw = encodePresenceServerFrame({
      peer: peerId,
      type: 'presence_leave',
    });
    const now = nowMs();

    for (const other of [...slot.peers]) {
      if (other.lens !== null) {
        const hadDelivered = other.lastDeliveredPresence.delete(peerId);

        if (!hadDelivered) {
          if (!other.needsRestoredPresenceSeed) continue;
          if (expiredState) {
            if (expiredState.selection === null) continue;
            if (slot.room === null) {
              other.pendingColdLeaves.set(peerId, expiredState);
              continue;
            }
            const projected = presenceForRecipient(
              expiredState,
              other,
              slot.room,
              slot.name,
              false
            );

            if (!hasVisiblePresence(projected)) {
              continue;
            }
          }
        }
      } else {
        other.lastDeliveredPresence.delete(peerId);
      }
      if (live(other, now)) other.sendRaw(raw);
    }
  };

  const broadcastPresenceToAll = (slot: Slot, state: SyncPresencePeerState) => {
    const now = nowMs();
    let fullRaw: string | null = null;
    const expectedColdSchema = slot.lastKnownSchema ?? cachedServerSchema;

    for (const other of [...slot.peers]) {
      if (!live(other, now)) continue;
      const readProjected =
        other.lens === null && isProjectedGrant(other.grant, slot.name);
      const needsSchemaFilter =
        other.schema !== '' &&
        (slot.room !== null
          ? other.schema !== slot.room.schema
          : schemaLenses !== undefined &&
            (expectedColdSchema === null ||
              other.schema !== expectedColdSchema));

      if (other.lens !== null || readProjected || needsSchemaFilter) {
        deliverPresenceFrameToPeer(
          other,
          state,
          slot.room,
          slot.name,
          readProjected,
          expectedColdSchema
        );
      } else {
        fullRaw ??= encodePresenceServerFrame({
          ...state,
          type: 'presence',
        });
        other.sendRaw(fullRaw);
      }
    }
  };

  const normalizeHydratedPresence = (
    slot: Slot,
    presence: SyncPresencePeerState
  ): SyncPresencePeerState =>
    slot.room &&
    presence.selection !== null &&
    presence.version < slot.room.head
      ? { ...presence, selection: null, version: slot.room.head }
      : presence;

  const hydrateSlotLeases = async (
    name: string,
    slot: Slot,
    now: number
  ): Promise<void> => {
    const persisted = await storage.listActorLeases(name, now);
    const activePeers = new Set<string>();

    for (const entry of persisted) {
      activePeers.add(entry.peer);
      const existing = slot.serverPresence.get(entry.peer);
      const normalizedPresence = normalizeHydratedPresence(
        slot,
        entry.presence
      );

      if (existing && existing.generation === entry.generation) {
        existing.expiresAt = entry.expiresAt;
        if (entry.renewedAt > existing.renewedAt) {
          existing.presence = normalizedPresence;
          existing.renewedAt = entry.renewedAt;
        } else if (
          entry.renewedAt === existing.renewedAt &&
          normalizedPresence.version >= existing.presence.version
        ) {
          existing.presence = normalizedPresence;
        }
        armServerLeaseTimer(name, slot, existing, now);
        continue;
      }
      if (existing) existing.timer?.();
      const lease: ServerPresenceLease = {
        actor: entry.actor,
        epoch: entry.epoch,
        expiresAt: entry.expiresAt,
        generation: entry.generation,
        peer: entry.peer,
        presence: normalizedPresence,
        renewedAt: entry.renewedAt,
      };

      slot.serverPresence.set(entry.peer, lease);
      armServerLeaseTimer(name, slot, lease, now);
    }

    for (const [peerId, existing] of [...slot.serverPresence]) {
      if (!activePeers.has(peerId)) {
        existing.timer?.();
        slot.serverPresence.delete(peerId);
        broadcastPresenceLeavePeer(slot, peerId, existing.presence);
      }
    }
    slot.hydratedLeases = true;
  };

  const removeServerPresenceLease = (
    name: string,
    slot: Slot,
    peerId: string,
    notifyPeers: boolean
  ): boolean => {
    const existing = slot.serverPresence.get(peerId);

    if (!existing) {
      return false;
    }
    existing.timer?.();
    slot.serverPresence.delete(peerId);
    if (notifyPeers) {
      broadcastPresenceLeavePeer(slot, peerId, existing.presence);
    }

    return true;
  };

  const pruneRoomActorLeases = async (
    name: string,
    slot: Slot,
    now: number,
    notifyPeers: boolean
  ): Promise<number> => {
    const prunedStoragePeers = await storage.pruneActorLeases(name, now);
    const removedPeers = new Set<string>(prunedStoragePeers);
    const expiredStates = new Map<string, SyncPresencePeerState>();
    let needsRefresh = false;

    for (const [peerId, lease] of [...slot.serverPresence]) {
      if (removedPeers.has(peerId)) {
        lease.timer?.();
        slot.serverPresence.delete(peerId);
        expiredStates.set(peerId, lease.presence);
      } else if (lease.expiresAt <= now) {
        needsRefresh = true;
      }
    }
    if (notifyPeers) {
      for (const peerId of removedPeers) {
        broadcastPresenceLeavePeer(slot, peerId, expiredStates.get(peerId));
      }
    }
    if (needsRefresh) {
      await hydrateSlotLeases(name, slot, now);
    }

    return removedPeers.size;
  };

  const clearServerPresenceLeases = (
    _name: string,
    slot: Slot,
    notifyPeers: boolean
  ) => {
    if (slot.serverPresence.size === 0) {
      return;
    }
    const entries = [...slot.serverPresence.entries()];

    for (const [, lease] of entries) {
      lease.timer?.();
    }
    slot.serverPresence.clear();
    if (notifyPeers) {
      for (const [peerId, lease] of entries) {
        broadcastPresenceLeavePeer(slot, peerId, lease.presence);
      }
    }
  };

  const remapReservationThroughSteps = (
    reservation: SyncLeaseReservation,
    steps: NonNullable<ReturnType<typeof getV4Steps>>,
    beforeDoc: JsonEditorValue
  ): Readonly<{ changed: boolean; next: SyncLeaseReservation | undefined }> => {
    if (!reservation.ranges || reservation.ranges.length === 0) {
      return { changed: false, next: reservation };
    }

    const remappedRanges: SyncLeaseRange[] = [];

    for (const range of reservation.ranges) {
      const { points } = mapV4StreamPoints(
        steps,
        [
          { id: range.blockId, offset: range.start },
          { id: range.blockId, offset: range.end },
        ],
        [SERVER_PRESENCE_POINT_OPTIONS, SERVER_PRESENCE_POINT_OPTIONS],
        beforeDoc
      );
      const [mappedStart, mappedEnd] = points;

      if (
        mappedStart &&
        mappedEnd &&
        mappedStart.id === range.blockId &&
        mappedEnd.id === range.blockId
      ) {
        const start = Math.min(mappedStart.offset, mappedEnd.offset);
        const end = Math.max(mappedStart.offset, mappedEnd.offset);

        remappedRanges.push(
          Object.freeze({ blockId: range.blockId, end, start })
        );
      }
    }

    let next: SyncLeaseReservation | undefined;

    if (
      remappedRanges.length === 0 &&
      (reservation.blocks === undefined || reservation.blocks.length === 0)
    ) {
      next = undefined;
    } else {
      next =
        readLeaseReservation({
          ...(reservation.blocks === undefined
            ? {}
            : { blocks: reservation.blocks }),
          ...(reservation.mode === undefined ? {} : { mode: reservation.mode }),
          ...(remappedRanges.length === 0 ? {} : { ranges: remappedRanges }),
        }) ?? undefined;
    }

    return {
      changed: !sameLeaseReservation(reservation, next),
      next,
    };
  };

  const advanceServerPresenceLeases = (
    name: string,
    slot: Slot,
    epoch: string,
    version: number,
    commit: DocumentChange,
    beforeDoc: JsonEditorValue,
    now: number
  ) => {
    const steps = getV4Steps(commit);

    for (const [peerId, lease] of [...slot.serverPresence]) {
      if (lease.expiresAt <= now) {
        removeServerPresenceLease(name, slot, peerId, true);
        continue;
      }
      if (lease.epoch !== null && lease.epoch !== epoch) {
        removeServerPresenceLease(name, slot, peerId, true);
        continue;
      }
      if (lease.presence.version >= version) continue;

      let nextSelection = lease.presence.selection;
      const prevReservation = lease.presence.reservation;
      let nextReservation = prevReservation;
      let reservationChanged = false;

      if (nextSelection !== null && steps && steps.length > 0) {
        const { points } = mapV4StreamPoints(
          steps,
          [nextSelection.anchor, nextSelection.focus],
          [SERVER_PRESENCE_POINT_OPTIONS, SERVER_PRESENCE_POINT_OPTIONS],
          beforeDoc
        );
        const [anchor, focus] = points;

        nextSelection = anchor && focus ? { anchor, focus } : null;
      }

      if (
        prevReservation?.ranges !== undefined &&
        prevReservation.ranges.length > 0 &&
        steps &&
        steps.length > 0
      ) {
        const remapped = remapReservationThroughSteps(
          prevReservation,
          steps,
          beforeDoc
        );

        nextReservation = remapped.next;
        reservationChanged = remapped.changed;
      }

      lease.epoch = epoch;
      const { reservation: _prevReservation, ...basePresence } = lease.presence;

      lease.presence = {
        ...basePresence,
        ...(nextReservation === undefined
          ? {}
          : { reservation: nextReservation }),
        selection: nextSelection,
        version,
      };
      if (reservationChanged) {
        broadcastPresenceToAll(slot, lease.presence);
      }
    }
  };

  const armServerLeaseTimer = (
    name: string,
    slot: Slot,
    lease: ServerPresenceLease,
    now: number
  ) => {
    if (unloadAfter === 'host') return;
    lease.timer?.();
    const { generation, peer } = lease;
    const delay = Math.max(0, lease.expiresAt - now);

    lease.timer = waitUnref(delay, () => {
      const task = (slot.hookTurns[0] ?? Promise.resolve()).then(async () => {
        const fireNow = nowMs();
        const current = slot.serverPresence.get(peer);

        if (!current || current.generation !== generation) return;
        if (current.expiresAt > fireNow) {
          armServerLeaseTimer(name, slot, current, fireNow);

          return;
        }
        await pruneRoomActorLeases(name, slot, fireNow, true).catch(() => {});
        if (
          slot.pendingTurns === 0 &&
          !slot.room &&
          slot.connections.size === 0 &&
          slot.peers.size === 0 &&
          slot.serverPresence.size === 0
        ) {
          unload(name, slot);
        }
      });

      slot.hookTurns[0] = task.catch(() => {});
    });
  };

  const deliverPresenceState = (
    slot: Slot,
    target: Peer,
    forceEmpty = false
  ) => {
    const now = nowMs();
    const activePeers: SyncPresencePeerState[] = [];
    const targetReadProjected =
      target.lens === null && isProjectedGrant(target.grant, slot.name);

    for (const [peerId, lease] of [...slot.serverPresence]) {
      if (lease.expiresAt <= now) {
        lease.timer?.();
        slot.serverPresence.delete(peerId);
        continue;
      }
      if (
        lease.epoch !== null &&
        slot.room &&
        lease.epoch !== slot.room.epoch
      ) {
        continue;
      }
      const resolvedState: SyncPresencePeerState =
        slot.room &&
        lease.presence.selection === null &&
        lease.presence.version < slot.room.head
          ? { ...lease.presence, version: slot.room.head }
          : lease.presence;

      const projectedLease = presenceForRecipient(
        resolvedState,
        target,
        slot.room,
        slot.name,
        targetReadProjected
      );

      if (target.lens !== null && !hasVisiblePresence(projectedLease)) {
        continue;
      }
      activePeers.push(projectedLease);
      if (target.lens !== null || targetReadProjected) {
        target.lastDeliveredPresence.set(
          peerId,
          presenceDedupKey(projectedLease)
        );
      }
    }

    for (const other of [...slot.peers]) {
      if (other !== target && live(other, now) && other.presence !== null) {
        const projected = presenceForRecipient(
          other.presence,
          target,
          slot.room,
          slot.name,
          targetReadProjected
        );

        if (target.lens !== null && !hasVisiblePresence(projected)) {
          continue;
        }
        activePeers.push(projected);
        if (target.lens !== null || targetReadProjected) {
          target.lastDeliveredPresence.set(
            other.id,
            presenceDedupKey(projected)
          );
        }
      }
    }
    if ((activePeers.length > 0 || forceEmpty) && live(target, now)) {
      // Bound each `presence_state` frame to <= 256 KiB so rooms with many
      // leases/reservations never exceed Cloudflare DO's 1 MiB WebSocket cap.
      // `p:{"peers":[],"type":"presence_state"}` is 38 UTF-8 bytes.
      const firstBatch: SyncPresencePeerState[] = [];
      const overflow: SyncPresencePeerState[] = [];
      let batchBytes = 38;

      for (const peerState of activePeers) {
        const itemBytes = utf8ByteLength(JSON.stringify(peerState)) + 1;

        if (
          firstBatch.length === 0 ||
          batchBytes + itemBytes <= SYNC_MAX_PRESENCE_STATE_FRAME_BYTES
        ) {
          firstBatch.push(peerState);
          batchBytes += itemBytes;
        } else {
          overflow.push(peerState);
        }
      }

      target.sendRaw(
        encodePresenceServerFrame({
          peers: firstBatch,
          type: 'presence_state',
        })
      );
      for (const extra of overflow) {
        if (!live(target, now)) break;
        target.sendRaw(
          encodePresenceServerFrame({
            ...extra,
            type: 'presence',
          })
        );
      }
    }
  };

  const broadcastPresenceState = (
    slot: Slot,
    sender: Peer,
    state: SyncPresencePeerState
  ) => {
    const now = nowMs();
    let fullRaw: string | null = null;
    const expectedColdSchema =
      (sender.schema !== '' ? sender.schema : null) ??
      slot.lastKnownSchema ??
      cachedServerSchema;

    for (const other of [...slot.peers]) {
      if (other === sender || !live(other, now)) continue;
      const readProjected =
        other.lens === null && isProjectedGrant(other.grant, slot.name);
      const needsSchemaFilter =
        other.schema !== '' &&
        (slot.room !== null
          ? other.schema !== slot.room.schema
          : schemaLenses !== undefined &&
            (expectedColdSchema === null ||
              other.schema !== expectedColdSchema));

      if (other.lens !== null || readProjected || needsSchemaFilter) {
        deliverPresenceFrameToPeer(
          other,
          state,
          slot.room,
          slot.name,
          readProjected,
          expectedColdSchema
        );
      } else {
        fullRaw ??= encodePresenceServerFrame({
          ...state,
          type: 'presence',
        });
        other.sendRaw(fullRaw);
      }
    }
  };

  const grantWireFields = (grant: SyncGrant) => ({
    access: grant.access,
    decide: grant.access === 'read' ? false : grant.decide,
    ...(grant.access !== 'read' &&
    grant.delegatedActors &&
    grant.delegatedActors.length > 0
      ? { delegatedActors: grant.delegatedActors }
      : {}),
    ...(grant.expiresAt === undefined ? {} : { expiresAt: grant.expiresAt }),
  });

  const applyGrantTransition = async (
    name: string,
    slot: Slot,
    peer: Peer,
    nextGrant: SyncGrant
  ) => {
    const wasLens = peer.lens !== null;
    const wasReadProjected =
      !wasLens && isReadOnlyProjectedGrant(name, peer.grant);
    const wasProjected = wasLens || wasReadProjected;
    const nextLensResolved = resolveGrantLens(name, nextGrant);

    if (!nextLensResolved.ok) {
      reportError(nextLensResolved.error);
      peer.teardown(SYNC_CLOSE.error, 'Lens resolution failed.');

      return;
    }

    const nextLens = nextLensResolved.lens;
    const willBeLens = nextLens !== null;
    const willBeReadProjected =
      !willBeLens && isReadOnlyProjectedGrant(name, nextGrant);
    const willBeProjected = willBeLens || willBeReadProjected;

    if (!wasProjected && !willBeProjected) {
      peer.grant = nextGrant;
      peer.lastProjected = null;
      resetPeerLensState(peer);
      peer.emitSnapshot();
      peer.deliver({
        ...grantWireFields(nextGrant),
        type: 'grant',
      });

      return;
    }

    let activeRoom: LoadedRoom;

    try {
      if (slot.room) {
        activeRoom = await prepareSlotRoom(name, slot, slot.room);
      } else {
        activeRoom = await reloadSlotFromStorage(name, slot, {
          bringUpPeers: true,
          excludePeer: peer,
          forceHydrateLeases: true,
        });
      }
    } catch (error) {
      if (slot.needsReconcile) {
        await recoverSlotFailClosed(name, slot);
      }
      throw error;
    }

    if (!live(peer, nowMs()) || peer.grant === null) return;
    if (!activeRoom.serving) {
      peer.deliver({ reason: 'schema', type: 'refused' });
      peer.teardown(
        SYNC_CLOSE.error,
        'The room schema is not served by this host.'
      );

      return;
    }

    if (!willBeProjected) {
      // projected (lens or read) -> canonical: deliver full snapshot (in peer's schema) BEFORE grant.
      const peerSchema = peer.schema || activeRoom.schema;
      const peerSnap = translateDocForPeer(
        activeRoom,
        documentOf(activeRoom.value),
        peerSchema
      );

      if (!peerSnap.ok) {
        peer.deliver({ reason: 'schema', type: 'refused' });
        peer.teardown(
          SYNC_CLOSE.refused,
          'Room document is incompatible with peer schema.'
        );

        return;
      }
      peer.clearPending('grant');
      peer.deliver({
        document: peerSnap.document,
        type: 'snapshot',
        version: activeRoom.head,
      });
      if (!live(peer, nowMs())) return;
      peer.grant = nextGrant;
      peer.lastProjected = null;
      resetPeerLensState(peer);
      peer.sentThrough = activeRoom.head;
      peer.emitSnapshot();
      peer.deliver({
        ...grantWireFields(nextGrant),
        type: 'grant',
      });
      if (live(peer, nowMs())) deliverPresenceState(slot, peer);

      return;
    }

    if (willBeLens && nextLens !== null) {
      const projected = projectLensForRoom(activeRoom, nextGrant, nextLens);

      if (!projected.ok) {
        reportError(projected.error);
        peer.teardown(SYNC_CLOSE.error, 'Lens projection failed.');

        return;
      }

      const peerSchema = peer.schema || activeRoom.schema;
      const peerProjected = translateDocForPeer(
        activeRoom,
        projected.document,
        peerSchema
      );

      if (!peerProjected.ok) {
        peer.deliver({ reason: 'schema', type: 'refused' });
        peer.teardown(
          SYNC_CLOSE.refused,
          'Projected lens view is incompatible with peer schema.'
        );

        return;
      }

      const nextToken = makeProjectionToken();
      const nextProjectedVersion = wasLens ? peer.lensVersion + 1 : 0;

      peer.grant = nextGrant;
      peer.lens = nextLens;
      peer.lensVersion = nextProjectedVersion;
      peer.projectionToken = nextToken;
      peer.projectedToCanonical.clear();
      peer.canonicalToProjected.clear();
      peer.lastDeliveredPresence.clear();
      peer.pendingColdLeaves.clear();
      recordPeerLensMapping(peer, nextProjectedVersion, activeRoom.head);
      peer.lastCanonicalProjected = projected.document;
      peer.lastProjected = peerProjected.document;
      peer.sentThrough = activeRoom.head;
      if (peer.presence) {
        const sanitizedSel = mapCanonicalPresenceToLens(
          projected.snapshot,
          peer.presence.selection
        );

        if (sanitizedSel === null) {
          if (hasVisiblePresence(peer.presence)) {
            peer.presence = maskProjectedPresence(peer.presence);
            broadcastPresenceState(slot, peer, peer.presence);
          }
        } else if (hasProjectedPresenceFields(peer.presence)) {
          peer.presence = stripProjectedPresenceFields(peer.presence);
          broadcastPresenceState(slot, peer, peer.presence);
        }
      }
      peer.clearPending('grant');
      peer.emitSnapshot();
      peer.deliver({
        ...grantWireFields(nextGrant),
        projected: true,
        projectionToken: nextToken,
        type: 'grant',
      });
      if (!live(peer, nowMs())) return;
      peer.deliver({
        document: peerProjected.document,
        type: 'snapshot',
        version: nextProjectedVersion,
      });
      if (live(peer, nowMs())) {
        deliverPresenceState(slot, peer, true);
      }

      return;
    }

    // Legacy read-only projectRead transition.
    const projected = projectForRoom(activeRoom, nextGrant);

    if (!projected.ok) {
      reportError(projected.error);
      peer.teardown(SYNC_CLOSE.error, 'Read projection failed.');

      return;
    }

    const peerSchema = peer.schema || activeRoom.schema;
    const translated = translateDocForPeer(
      activeRoom,
      projected.document,
      peerSchema
    );

    if (!translated.ok) {
      peer.deliver({ reason: 'schema', type: 'refused' });
      peer.teardown(
        SYNC_CLOSE.refused,
        'Read projection is incompatible with peer schema.'
      );

      return;
    }

    peer.grant = nextGrant;
    resetPeerLensState(peer);
    peer.lastCanonicalProjected = projected.document;
    peer.lastProjected = translated.document;
    peer.sentThrough = activeRoom.head;
    if (peer.presence && hasVisiblePresence(peer.presence)) {
      peer.presence = maskProjectedPresence(peer.presence);
      broadcastPresenceState(slot, peer, peer.presence);
    }
    peer.clearPending('grant');
    peer.emitSnapshot();
    peer.deliver({
      ...grantWireFields(nextGrant),
      projected: true,
      type: 'grant',
    });
    if (!live(peer, nowMs())) return;
    peer.deliver({
      document: translated.document,
      type: 'snapshot',
      version: activeRoom.head,
    });
    if (!wasReadProjected && live(peer, nowMs())) {
      deliverPresenceState(slot, peer, true);
    }
  };

  const bringUp = async (room: LoadedRoom, slot: Slot, excludePeer?: Peer) => {
    if (!room.serving) return;

    const now = nowMs();
    let prevMissed: SyncServerMessage | null | undefined;
    let sharedHeadEntryPayload: string | null = null;
    let sharedHeadEntryFrom: number | null = null;

    for (const peer of [...slot.peers]) {
      if (peer === excludePeer || peer.rejoining || !live(peer, now)) continue;

      const sentThrough = peer.sentThrough ?? Math.max(room.head - 1, 0);

      if (
        peer.grant !== null &&
        peer.lens === null &&
        (resolveLensOption || peer.grant.scope !== undefined)
      ) {
        const check = resolveGrantLens(room.name, peer.grant);

        if (!check.ok || check.lens !== null) {
          if (!check.ok) reportError(check.error);
          peer.teardown(SYNC_CLOSE.error, 'Lens resolution failed.');
          continue;
        }
      }

      if (peer.grant !== null && peer.lens !== null) {
        if (peer.lastProjected !== null && sentThrough === room.head) continue;

        const projected = projectLensForRoom(room, peer.grant, peer.lens);

        if (!projected.ok) {
          reportError(projected.error);
          peer.teardown(SYNC_CLOSE.error, 'Lens projection failed.');
          continue;
        }
        if (!slot.peers.has(peer) || peer.rejoining || !live(peer, nowMs())) {
          continue;
        }

        const peerSchema = peer.schema || room.schema;
        const peerForeign = peerSchema !== room.schema;
        const peerProjectedRes = translateDocForPeer(
          room,
          projected.document,
          peerSchema
        );

        if (!peerProjectedRes.ok) {
          peer.deliver({ reason: 'schema', type: 'refused' });
          peer.teardown(
            SYNC_CLOSE.refused,
            'Projected lens view is incompatible with peer schema.'
          );
          continue;
        }
        const nextPeerDoc = peerProjectedRes.document;

        // Reconstruct lastCanonicalProjected / lastProjected on DO hibernation restore if missing.
        if (
          peer.lastProjected === null ||
          peer.lastCanonicalProjected === null
        ) {
          const baseHist =
            sentThrough === room.head
              ? { baseValue: room.value }
              : await historyOf(room, sentThrough);

          if (!slot.peers.has(peer) || peer.rejoining || !live(peer, nowMs())) {
            continue;
          }

          if (baseHist) {
            const peerLens = peer.lens;
            const restoredBase = attempt(() =>
              projectDocumentWithLens(room.editor, baseHist.baseValue, peerLens)
            );

            if (restoredBase) {
              const restoredCanonical = documentOf(restoredBase.document);
              const restoredPeer = translateDocForPeer(
                room,
                restoredCanonical,
                peerSchema
              );

              if (restoredPeer.ok) {
                peer.lastCanonicalProjected = restoredCanonical;
                peer.lastProjected = restoredPeer.document;
              }
            }
          }

          // If compacted past floor or unrecoverable, issue a fresh projected snapshot.
          if (
            peer.lastProjected === null ||
            peer.lastCanonicalProjected === null
          ) {
            const nextVer = peer.lensVersion + 1;
            const nextToken = makeProjectionToken();

            peer.lensVersion = nextVer;
            peer.projectionToken = nextToken;
            peer.projectedToCanonical.clear();
            peer.canonicalToProjected.clear();
            recordPeerLensMapping(peer, nextVer, room.head);
            peer.lastCanonicalProjected = projected.document;
            peer.lastProjected = nextPeerDoc;
            peer.sentThrough = room.head;
            peer.emitSnapshot();
            peer.deliver({
              ...grantWireFields(peer.grant),
              projected: true,
              projectionToken: nextToken,
              type: 'grant',
            });
            if (live(peer, nowMs())) {
              peer.deliver({
                document: nextPeerDoc,
                type: 'snapshot',
                version: nextVer,
              });
            }
            continue;
          }
        }

        if (sameDocument(peer.lastProjected, nextPeerDoc)) {
          // Hidden-only canonical commit: zero wire traffic, zero projected version bump,
          // and refresh the current projected version's canonical mapping so compaction
          // never expires an otherwise up-to-date lens peer.
          peer.lastCanonicalProjected = projected.document;
          peer.sentThrough = room.head;
          recordPeerLensMapping(peer, peer.lensVersion, room.head);
          continue;
        }

        const projectedDeltaV2 = projectDocumentChangeFromSnapshots(
          room.editor,
          peer.lastCanonicalProjected,
          projected.document
        );
        const projectedDelta = peerForeign
          ? attempt(() => {
              const toPeer = resolveLensBetween(room.schema, peerSchema);

              if (
                !toPeer ||
                !peer.lastCanonicalProjected ||
                !peer.lastProjected
              ) {
                return null;
              }

              return translateDocumentChangeWithSchemaLens({
                base: peer.lastCanonicalProjected,
                change: projectedDeltaV2,
                lens: toPeer,
                targetBase: peer.lastProjected,
              });
            })
          : projectedDeltaV2;

        if (!projectedDelta) {
          peer.deliver({ reason: 'schema', type: 'refused' });
          peer.teardown(
            SYNC_CLOSE.refused,
            'Projected lens delta is incompatible with peer schema.'
          );
          continue;
        }

        if (projectedDelta.empty) {
          peer.lastCanonicalProjected = projected.document;
          peer.lastProjected = nextPeerDoc;
          peer.sentThrough = room.head;
          recordPeerLensMapping(peer, peer.lensVersion, room.head);
          continue;
        }

        const prevProjectedVersion = peer.lensVersion;
        const nextProjectedVersion = prevProjectedVersion + 1;

        peer.lensVersion = nextProjectedVersion;
        peer.lastCanonicalProjected = projected.document;
        peer.lastProjected = nextPeerDoc;
        peer.sentThrough = room.head;
        recordPeerLensMapping(peer, nextProjectedVersion, room.head);
        peer.emitSnapshot();
        peer.deliver({
          entries: [
            {
              change: projectedDelta.toJSON(),
              seq: nextProjectedVersion,
              version: nextProjectedVersion,
              writer: SYNC_LENS_WRITER,
            },
          ],
          from: prevProjectedVersion,
          type: 'entries',
        });
        continue;
      }

      if (
        peer.grant !== null &&
        isReadOnlyProjectedGrant(room.name, peer.grant)
      ) {
        if (peer.lastProjected !== null && sentThrough === room.head) continue;

        const projected = projectForRoom(room, peer.grant);

        if (!projected.ok) {
          reportError(projected.error);
          peer.teardown(SYNC_CLOSE.error, 'Read projection failed.');
          continue;
        }
        if (!slot.peers.has(peer) || peer.rejoining || !live(peer, nowMs())) {
          continue;
        }

        const peerSchema = peer.schema || room.schema;
        const peerProjected = translateDocForPeer(
          room,
          projected.document,
          peerSchema
        );

        if (!peerProjected.ok) {
          peer.deliver({ reason: 'schema', type: 'refused' });
          peer.teardown(
            SYNC_CLOSE.refused,
            'Read projection is incompatible with peer schema.'
          );
          continue;
        }
        if (
          peer.lastProjected !== null &&
          sameDocument(peer.lastProjected, peerProjected.document)
        ) {
          peer.sentThrough = room.head;
          continue;
        }

        peer.lastProjected = peerProjected.document;
        peer.sentThrough = room.head;
        peer.deliver({
          document: peerProjected.document,
          type: 'snapshot',
          version: room.head,
        });
        continue;
      }

      if (sentThrough === room.head) continue;

      const peerSchema = peer.schema || room.schema;
      const isForeignPeer = peerSchema !== room.schema;
      let missed: SyncServerMessage | 'schema-refused' | null;

      if (!isForeignPeer && sentThrough === room.head - 1) {
        if (room.headEntry) {
          missed = {
            entries: [room.headEntry],
            from: sentThrough,
            type: 'entries',
          };
        } else {
          if (prevMissed === undefined) {
            const c = await catchUpOf(room, sentThrough, room.schema);

            prevMissed = c === 'schema-refused' ? null : c;
          }
          missed = prevMissed;
        }
      } else {
        missed = await catchUpOf(room, sentThrough, peerSchema);
      }

      if (!slot.peers.has(peer) || peer.rejoining || !live(peer, nowMs())) {
        continue;
      }

      if (missed === 'schema-refused') {
        peer.deliver({ reason: 'schema', type: 'refused' });
        peer.teardown(
          SYNC_CLOSE.refused,
          'Room update is incompatible with peer schema.'
        );
        continue;
      }

      peer.sentThrough = room.head;
      if (missed) {
        let preSerialized: string | undefined;

        if (
          !isForeignPeer &&
          missed.type === 'entries' &&
          missed.entries.length === 1 &&
          missed.entries[0] === room.headEntry
        ) {
          if (sharedHeadEntryFrom !== sentThrough) {
            sharedHeadEntryFrom = sentThrough;
            sharedHeadEntryPayload = JSON.stringify(missed);
          }
          preSerialized = sharedHeadEntryPayload ?? undefined;
        }
        peer.deliver(missed, preSerialized);
      }
    }
  };

  const writeTurn = <T>(
    name: string,
    fn: (room: LoadedRoom, slot: Slot) => Promise<T>,
    options?: Readonly<{
      excludePeer?: Peer;
      nestedKind?: 'control' | 'none' | 'write';
    }>
  ) =>
    inRoom(
      name,
      async (room, slot) => {
        await bringUp(room, slot);

        const result = await fn(room, slot);

        if (slot.room) {
          await bringUp(slot.room, slot);
        } else {
          await recoverSlotFailClosed(name, slot, {
            excludePeer: options?.excludePeer,
          });
        }

        return result;
      },
      options
    );

  const welcome = async (
    room: LoadedRoom,
    slot: Slot,
    peer: Peer,
    version: number | null,
    onJoined: (next: Readonly<{ epoch: string; schema: string }>) => void,
    helloDigest?: string,
    peerSchema: string = room.schema
  ): Promise<boolean> => {
    if (!live(peer, nowMs()) || peer.grant === null) return false;

    const resolvedLens = resolveGrantLens(room.name, peer.grant);

    if (!resolvedLens.ok) {
      reportError(resolvedLens.error);
      peer.teardown(SYNC_CLOSE.error, 'Lens resolution failed.');

      return false;
    }

    if (resolvedLens.lens !== null) {
      const activeLens = resolvedLens.lens;
      const projected = projectLensForRoom(room, peer.grant, activeLens);

      if (!projected.ok) {
        reportError(projected.error);
        peer.teardown(SYNC_CLOSE.error, 'Lens projection failed.');

        return false;
      }

      const peerProjected = translateDocForPeer(
        room,
        projected.document,
        peerSchema
      );

      if (!peerProjected.ok) {
        emitRefused({
          actor: peer.grant.actor,
          kind: 'join',
          peer: peer.id,
          reason: 'schema',
          room: room.name,
        });
        peer.deliver({ reason: 'schema', type: 'refused' });

        return false;
      }

      const digestMatches =
        version !== null &&
        helloDigest !== undefined &&
        (await documentDigestOf(peerProjected.document, serverClock)) ===
          helloDigest;

      if (!live(peer, nowMs()) || peer.grant === null) return false;

      const nextProjectedVersion =
        version === null ? 0 : digestMatches ? version : version + 1;
      const nextToken = makeProjectionToken();

      peer.rejoining = false;
      peer.schema = peerSchema;
      slot.peers.add(peer);
      peer.welcomedEpoch = room.epoch;
      peer.lens = activeLens;
      peer.lensVersion = nextProjectedVersion;
      peer.projectionToken = nextToken;
      peer.projectedToCanonical.clear();
      peer.canonicalToProjected.clear();
      peer.lastDeliveredPresence.clear();
      peer.pendingColdLeaves.clear();
      recordPeerLensMapping(peer, nextProjectedVersion, room.head);
      peer.sentThrough = room.head;
      peer.lastCanonicalProjected = projected.document;
      peer.lastProjected = peerProjected.document;
      onJoined({ epoch: room.epoch, schema: peerSchema });
      peer.deliver({
        ...grantWireFields(peer.grant),
        chunkBytes: resolvedChunkBytes,
        epoch: room.epoch,
        maxChangeBytes,
        maxDocumentBytes: resolvedMaxDocumentBytes,
        peer: peer.id,
        projected: true,
        projectionToken: nextToken,
        schema: peerSchema,
        type: 'welcome',
        version: nextProjectedVersion,
      });

      if (!digestMatches && live(peer, nowMs())) {
        peer.deliver({
          document: peerProjected.document,
          type: 'snapshot',
          version: nextProjectedVersion,
        });
      }

      if (live(peer, nowMs())) deliverPresenceState(slot, peer);

      return peer.open;
    }

    resetPeerLensState(peer);

    if (isReadOnlyProjectedGrant(room.name, peer.grant)) {
      const projected = projectForRoom(room, peer.grant);

      if (!projected.ok) {
        reportError(projected.error);
        peer.teardown(SYNC_CLOSE.error, 'Read projection failed.');

        return false;
      }

      const peerProjected = translateDocForPeer(
        room,
        projected.document,
        peerSchema
      );

      if (!peerProjected.ok) {
        emitRefused({
          actor: peer.grant.actor,
          kind: 'join',
          peer: peer.id,
          reason: 'schema',
          room: room.name,
        });
        peer.deliver({ reason: 'schema', type: 'refused' });

        return false;
      }

      const skipSnapshot =
        version === room.head &&
        helloDigest !== undefined &&
        (await documentDigestOf(peerProjected.document, serverClock)) ===
          helloDigest;

      if (!live(peer, nowMs()) || peer.grant === null) return false;

      peer.rejoining = false;
      peer.schema = peerSchema;
      slot.peers.add(peer);
      peer.welcomedEpoch = room.epoch;
      peer.sentThrough = room.head;
      peer.lastProjected = peerProjected.document;
      // Record joined state before delivering welcome so synchronous presence frames are accepted.
      onJoined({ epoch: room.epoch, schema: peerSchema });
      peer.deliver({
        ...grantWireFields(peer.grant),
        chunkBytes: resolvedChunkBytes,
        epoch: room.epoch,
        maxChangeBytes,
        maxDocumentBytes: resolvedMaxDocumentBytes,
        peer: peer.id,
        projected: true,
        schema: peerSchema,
        type: 'welcome',
        version: room.head,
      });

      if (!skipSnapshot && live(peer, nowMs())) {
        peer.deliver({
          document: peerProjected.document,
          type: 'snapshot',
          version: room.head,
        });
      }
      if (live(peer, nowMs())) deliverPresenceState(slot, peer);

      return peer.open;
    }

    let missed = await catchUpOf(room, version, peerSchema);

    if (missed === 'schema-refused') {
      emitRefused({
        actor: peer.grant.actor,
        kind: 'join',
        peer: peer.id,
        reason: 'schema',
        room: room.name,
      });
      peer.deliver({ reason: 'schema', type: 'refused' });

      return false;
    }

    if (helloDigest !== undefined && version !== null) {
      if (missed === null && version === room.head) {
        const peerHead = translateDocForPeer(
          room,
          documentOf(room.value),
          peerSchema
        );

        if (!peerHead.ok) {
          emitRefused({
            actor: peer.grant.actor,
            kind: 'join',
            peer: peer.id,
            reason: 'schema',
            room: room.name,
          });
          peer.deliver({ reason: 'schema', type: 'refused' });

          return false;
        }
        if (
          (await documentDigestOf(peerHead.document, serverClock)) !==
          helloDigest
        ) {
          missed = {
            document: peerHead.document,
            type: 'snapshot',
            version: room.head,
          };
        }
      } else if (missed?.type === 'entries') {
        let baseMatches = false;

        try {
          const baseSnap = await storage.readSnapshot(room.name, version);

          if (baseSnap && baseSnap.room.epoch === room.epoch) {
            const { baseValue } = replayEntries(
              room.name,
              baseSnap.checkpoint,
              baseSnap.entries,
              version,
              room.schemaBoundaries,
              room.schema
            );
            const peerBase = translateDocForPeer(
              room,
              documentOf(baseValue),
              peerSchema
            );

            baseMatches =
              peerBase.ok &&
              (await documentDigestOf(peerBase.document, serverClock)) ===
                helloDigest;
          }
        } catch {
          baseMatches = false;
        }
        if (!baseMatches) {
          const peerHead = translateDocForPeer(
            room,
            documentOf(room.value),
            peerSchema
          );

          if (!peerHead.ok) {
            emitRefused({
              actor: peer.grant.actor,
              kind: 'join',
              peer: peer.id,
              reason: 'schema',
              room: room.name,
            });
            peer.deliver({ reason: 'schema', type: 'refused' });

            return false;
          }
          missed = {
            document: peerHead.document,
            type: 'snapshot',
            version: room.head,
          };
        }
      }
    }

    if (!live(peer, nowMs()) || peer.grant === null) return false;

    peer.rejoining = false;
    peer.schema = peerSchema;
    slot.peers.add(peer);
    peer.welcomedEpoch = room.epoch;
    peer.sentThrough = room.head;
    peer.lastProjected = null;
    // Record joined state before delivering welcome so synchronous presence frames are accepted.
    onJoined({ epoch: room.epoch, schema: peerSchema });
    peer.deliver({
      ...grantWireFields(peer.grant),
      chunkBytes: resolvedChunkBytes,
      epoch: room.epoch,
      maxChangeBytes,
      maxDocumentBytes: resolvedMaxDocumentBytes,
      peer: peer.id,
      schema: peerSchema,
      type: 'welcome',
      version: room.head,
    });

    if (missed && live(peer, nowMs())) peer.deliver(missed);

    if (live(peer, nowMs())) deliverPresenceState(slot, peer);

    return peer.open;
  };

  const connect: SyncConnect = (host, request, restored) => {
    const keptJoined = restored?.kind === 'joined' ? restored : null;
    const keptPending = restored?.kind === 'pending' ? restored : null;
    const restoredGrant = keptJoined
      ? readSyncGrant(keptJoined.grant, undefined, grantReadOptions)
      : null;
    const peerId =
      keptJoined?.peer ?? keptPending?.peer ?? uuidForClock(serverClock);
    const since = keptPending?.since ?? nowMs();
    let joined: Readonly<{ epoch: string; schema: string }> | null =
      keptJoined && restoredGrant
        ? { epoch: keptJoined.epoch, schema: keptJoined.schema }
        : null;
    let refused = keptJoined?.refused ?? 0;
    const refusedSubmits = new Map<
      string,
      Readonly<{ code?: string; reason: SyncSubmitRefusal }>
    >();
    let queue: Promise<unknown> = Promise.resolve();
    const waiting: Array<Readonly<{ bytes: number; data: string }>> = [];
    let waitingBytes = 0;

    const currentSnapshot = (): SyncConnectionSnapshot => {
      if (!peer.open) return { kind: 'closed' };
      if (joined && peer.grant !== null) {
        const lensCursor: SyncProjectedConnectionCursor | undefined =
          peer.lens !== null && peer.projectionToken !== null
            ? {
                projectedVersion: peer.lensVersion,
                projectionToken: peer.projectionToken,
                ring: [...peer.projectedToCanonical.entries()],
                sentCanonicalVersion: peer.sentThrough ?? 0,
              }
            : undefined;

        return {
          epoch: joined.epoch,
          grant: peer.grant,
          ...(peer.installing ? { installing: true as const } : {}),
          kind: 'joined',
          ...(lensCursor !== undefined ? { lensCursor } : {}),
          peer: peer.id,
          presence: peer.presence,
          protocol: SYNC_PROTOCOL,
          refused,
          schema: joined.schema,
        };
      }

      return { kind: 'pending', peer: peer.id, since };
    };

    const emitSnapshot = () => {
      if (!host.onSnapshot) return;
      try {
        host.onSnapshot(currentSnapshot());
      } catch (error) {
        reportError(error);
      }
    };

    const leaveBroadcast = () => {
      const slot = slots.get(request.room);
      const removed = slot?.peers.delete(peer) ?? false;
      const previousPresence = peer.presence;

      peer.presence = null;
      if (removed && previousPresence !== null && slot) {
        broadcastPresenceLeavePeer(slot, peer.id, previousPresence);
      }
    };

    const close = () => {
      const wasOpen = peer.open;

      peer.open = false;
      peer.installing = false;
      joined = null;
      chunkSender.clear();
      chunkReceiver.reset();
      const slot = slots.get(request.room);

      slot?.connections.delete(peer);
      leaveBroadcast();
      if (wasOpen) emitSnapshot();

      if (slot && !slot.room) unload(request.room, slot);
    };

    const teardown = (code?: number, reason?: string) => {
      const wasOpen = peer.open;

      close();
      if (wasOpen) {
        try {
          host.close(code, reason);
        } catch {
          // Ignore teardown throws from already-closed sockets.
        }
      }
    };

    const restoredCursor = keptJoined?.lensCursor;
    const restoredLensResult =
      keptJoined && restoredGrant
        ? resolveGrantLens(request.room, restoredGrant)
        : { lens: null, ok: true as const };
    const restoreSnapshotInvalid =
      keptJoined !== null &&
      (keptJoined.installing === true || keptJoined.protocol !== SYNC_PROTOCOL);
    const restoreLensFailed =
      keptJoined !== null &&
      restoredGrant !== null &&
      (!restoredLensResult.ok ||
        (restoredCursor !== undefined) !== (restoredLensResult.lens !== null));
    const restoreFailed = restoreSnapshotInvalid || restoreLensFailed;
    const restoredLens =
      !restoreFailed && restoredLensResult.ok ? restoredLensResult.lens : null;
    const restoredProjectedToCanonical = new Map<number, number>();
    const restoredCanonicalToProjected = new Map<number, number>();

    if (restoredCursor && restoredLens !== null) {
      for (const [pVer, cVer] of restoredCursor.ring) {
        restoredProjectedToCanonical.set(pVer, cVer);
        restoredCanonicalToProjected.set(cVer, pVer);
      }
    }

    type OutboundMeta = Readonly<{
      kind: SyncServerMessage['type'];
    }>;
    let pendingSnapshotCount = 0;

    const syncInstallingFlag = () => {
      if (!peer.open) return;
      const next = pendingSnapshotCount > 0 || chunkSender.hasInFlight();

      if (peer.installing !== next) {
        peer.installing = next;
        emitSnapshot();
      }
    };

    const chunkReceiver = createWireChunkReceiver({
      budget: chunkBudget,
      maxBytes: effectiveMaxInboundLogicalBytes,
      maxChunkBytes: SYNC_MAX_MESSAGE_BYTES,
      now: nowMs,
    });

    const chunkSender = createWireChunkSender<OutboundMeta>({
      chunkBytes: resolvedChunkBytes,
      creditPool: host.creditPool,
      idPrefix: 's',
      maxQueuedBytes: Math.max(resolvedMaxDocumentBytes * 2, 32 * 1024 * 1024),
      onAbort: (meta) => {
        if (meta?.kind === 'snapshot') {
          pendingSnapshotCount = Math.max(0, pendingSnapshotCount - 1);
        }
        syncInstallingFlag();
      },
      onComplete: (meta) => {
        if (meta?.kind === 'snapshot') {
          pendingSnapshotCount = Math.max(0, pendingSnapshotCount - 1);
        }
        syncInstallingFlag();
      },
      onQueueOverflow: () => {
        teardown(SYNC_CLOSE.slow, 'The peer fell too far behind.');
      },
      onTransferStart: () => {
        syncInstallingFlag();
      },
      sendFrame: (wireFrame) => {
        if (!peer.open) return;
        try {
          host.send(wireFrame);
        } catch {
          close();
        }
      },
    });

    const peer: Peer = {
      abortInFlight: (reason) => {
        chunkSender.abortInFlight(reason);
      },
      canonicalToProjected: restoredCanonicalToProjected,
      clearPending: (reason) => {
        if (reason === 'grant') {
          const droppedSnapshots = chunkSender.dropQueued(
            (meta) => meta?.kind === 'snapshot'
          );

          if (droppedSnapshots > 0) {
            pendingSnapshotCount = Math.max(
              0,
              pendingSnapshotCount - droppedSnapshots
            );
          }
          chunkSender.dropQueued(
            (meta) =>
              meta?.kind === 'entries' ||
              meta?.kind === 'grant' ||
              meta?.kind === 'skeleton-response' ||
              meta?.kind === 'blocks-response'
          );
          chunkSender.abortInFlight(
            reason,
            (meta) =>
              meta?.kind === 'snapshot' ||
              meta?.kind === 'entries' ||
              meta?.kind === 'skeleton-response' ||
              meta?.kind === 'blocks-response'
          );
        } else {
          pendingSnapshotCount = 0;
          chunkSender.reset(reason ?? 'reset');
        }
        syncInstallingFlag();
      },
      deliver: (message, preSerialized) => {
        try {
          if (!peer.open) return;
          const payload = preSerialized ?? JSON.stringify(message);
          const meta: OutboundMeta = { kind: message.type };

          if (message.type === 'refused') {
            if (message.reason !== 'size') {
              pendingSnapshotCount = 0;
              chunkSender.reset(message.reason);
              syncInstallingFlag();
            }
            host.send(payload);

            return;
          }

          if (message.type === 'welcome') {
            chunkSender.enqueue({ meta, payload, unchunked: true });

            return;
          }

          if (message.type === 'snapshot') {
            pendingSnapshotCount += 1;
            chunkSender.coalesceTail(
              (m) => m?.kind === 'snapshot' || m?.kind === 'entries',
              { meta, payload },
              (droppedMeta) => {
                if (droppedMeta?.kind === 'snapshot') {
                  pendingSnapshotCount = Math.max(0, pendingSnapshotCount - 1);
                }
              }
            );
            syncInstallingFlag();

            return;
          }
          chunkSender.enqueue({ meta, payload });
          syncInstallingFlag();
        } catch {
          teardown();
        }
      },
      emitSnapshot,
      grant: restoreFailed ? null : restoredGrant,
      grantRevision: 0,
      id: peerId,
      installing: false,
      lastCanonicalProjected: null,
      lastDeliveredPresence: new Map(),
      lastProjected: null,
      lens: restoredLens,
      lensVersion: restoredCursor?.projectedVersion ?? 0,
      needsRestoredPresenceSeed: Boolean(
        keptJoined && restoredGrant && restoredLens !== null
      ),
      open: restored?.kind !== 'closed' && !restoreFailed,
      pendingColdLeaves: new Map(),
      presence: (() => {
        if (!keptJoined || !restoredGrant || keptJoined.presence === null) {
          return null;
        }
        const sanitizedRaw = readPresencePeerState(keptJoined.presence);

        if (!sanitizedRaw) return null;

        // Socket connections never own server-verified reservations or self-follow.
        const noRes = stripSocketReservation(sanitizedRaw);
        const sanitized =
          noRes.followPeerId === peerId
            ? (() => {
                const { followPeerId: _self, ...rest } = noRes;

                return rest;
              })()
            : noRes;

        if (isReadOnlyProjectedGrant(request.room, restoredGrant)) {
          return maskProjectedPresence(sanitized);
        }

        return restoredLens !== null
          ? stripProjectedPresenceFields(sanitized)
          : sanitized;
      })(),
      projectedToCanonical: restoredProjectedToCanonical,
      projectionToken: restoredCursor?.projectionToken ?? null,
      rejoining: false,
      schema: keptJoined?.schema ?? '',
      sendRaw: (data) => {
        if (!peer.open) return;
        try {
          host.send(data);
        } catch {
          close();
        }
      },
      sentThrough:
        keptJoined && restoredGrant
          ? (restoredCursor?.sentCanonicalVersion ?? null)
          : 0,
      teardown,
      welcomedEpoch: keptJoined && restoredGrant ? keptJoined.epoch : null,
    };

    if (restoreFailed) {
      if (!restoredLensResult.ok) reportError(restoredLensResult.error);
      try {
        host.close(
          SYNC_CLOSE.error,
          restoreSnapshotInvalid
            ? 'Session requires rejoin.'
            : 'Lens resolution failed.'
        );
      } catch {
        // Ignore teardown throws from already-closed sockets.
      }
    }

    if (peer.open) {
      const slot = slotOf(request.room);

      slot.connections.add(peer);
      if (keptJoined && restoredGrant) slot.peers.add(peer);
    }
    if (!restored) emitSnapshot();

    const dropJoined = () => {
      const wasJoined = joined !== null;

      joined = null;
      peer.grant = null;
      peer.lastProjected = null;
      peer.clearPending('drop');
      chunkReceiver.reset();
      leaveBroadcast();
      if (wasJoined) emitSnapshot();
    };

    const authorizeLive = async (token: string) => {
      const granted = await authorize({ room: request.room, token });

      return peer.open
        ? readSyncGrant(granted, nowMs(), grantReadOptions)
        : undefined;
    };

    const hello = async (message: SyncHello) => {
      if (!peer.open) return;

      if (message.protocol !== SYNC_PROTOCOL) {
        dropJoined();
        emitRefused({
          kind: 'join',
          peer: peer.id,
          reason: 'protocol',
          room: request.room,
        });
        peer.deliver({ reason: 'protocol', type: 'refused' });

        return;
      }
      if (message.room !== request.room) {
        dropJoined();
        emitRefused({
          kind: 'join',
          peer: peer.id,
          reason: 'room',
          room: request.room,
        });
        peer.deliver({ reason: 'room', type: 'refused' });

        return;
      }

      // An already-joined hello stays in slot.peers until inside inRoom and reuses the live grant.
      if (joined !== null && peer.grant !== null) {
        if (!live(peer, nowMs())) return;
        if (
          isGrantRevoked &&
          (await isGrantRevoked(peer.grant, { room: request.room }))
        ) {
          const { actor } = peer.grant;

          dropJoined();
          emitRefused({
            actor,
            kind: 'join',
            peer: peer.id,
            reason: 'unauthorized',
            room: request.room,
          });
          peer.deliver({ reason: 'unauthorized', type: 'refused' });
          peer.teardown(SYNC_CLOSE.unauthorized, 'The sync grant was revoked.');

          return;
        }
        peer.rejoining = true;

        try {
          await inRoom(request.room, async (room, slot) => {
            if (!live(peer, nowMs())) return;
            if (!servesSchema(room, message.schema)) {
              const actor = peer.grant?.actor;

              dropJoined();
              emitRefused({
                ...(actor === undefined ? {} : { actor }),
                kind: 'join',
                peer: peer.id,
                reason: 'schema',
                room: request.room,
              });
              peer.deliver({ reason: 'schema', type: 'refused' });
            } else if (message.epoch !== null && message.epoch !== room.epoch) {
              const actor = peer.grant?.actor;

              dropJoined();
              emitRefused({
                ...(actor === undefined ? {} : { actor }),
                epoch: room.epoch,
                kind: 'join',
                peer: peer.id,
                reason: 'epoch',
                room: request.room,
              });
              peer.deliver({
                epoch: room.epoch,
                reason: 'epoch',
                type: 'refused',
              });
            } else {
              const welcomed = await welcome(
                room,
                slot,
                peer,
                message.version,
                (next) => {
                  joined = next;
                },
                message.digest,
                normalizePeerSchema(message.schema)
              );

              if (!welcomed) {
                joined = null;
              } else if (joined && peer.open) {
                emitSnapshot();
              }
            }
          });
        } finally {
          peer.rejoining = false;
        }

        return;
      }

      const token = message.token ?? request.token;

      if (!token || token.length > SYNC_MAX_TOKEN_LENGTH) {
        emitRefused({
          kind: 'join',
          peer: peer.id,
          reason: 'unauthorized',
          room: request.room,
        });
        peer.deliver({ reason: 'unauthorized', type: 'refused' });

        return;
      }

      // Per-peer and per-actor grant revision fence around authorize() with at most one re-authorize.
      for (let authTry = 0; authTry < 2; authTry += 1) {
        const epochBefore = slotOf(request.room).grantEpoch;
        const peerRevBefore = peer.grantRevision;
        const authorized = await authorizeLive(token);

        if (authorized === undefined) return;
        if (authorized === null) {
          emitRefused({
            kind: 'join',
            peer: peer.id,
            reason: 'unauthorized',
            room: request.room,
          });
          peer.deliver({ reason: 'unauthorized', type: 'refused' });

          return;
        }

        let retry = false;

        await inRoom(request.room, async (room, slot) => {
          if (!peer.open) return;
          const actorRev = slot.actorGrantEpoch.get(authorized.actor) ?? 0;

          if (peer.grantRevision !== peerRevBefore || actorRev > epochBefore) {
            if (authTry === 0) {
              retry = true;
            } else {
              emitRefused({
                actor: authorized.actor,
                kind: 'join',
                peer: peer.id,
                reason: 'unauthorized',
                room: request.room,
              });
              peer.deliver({ reason: 'unauthorized', type: 'refused' });
            }

            return;
          }
          if (isGrantExpired(authorized, nowMs())) {
            emitRefused({
              actor: authorized.actor,
              kind: 'join',
              peer: peer.id,
              reason: 'unauthorized',
              room: request.room,
            });
            peer.teardown(SYNC_CLOSE.unauthorized, 'The sync grant expired.');

            return;
          }
          if (!servesSchema(room, message.schema)) {
            emitRefused({
              actor: authorized.actor,
              kind: 'join',
              peer: peer.id,
              reason: 'schema',
              room: request.room,
            });
            peer.deliver({ reason: 'schema', type: 'refused' });
          } else if (message.epoch !== null && message.epoch !== room.epoch) {
            emitRefused({
              actor: authorized.actor,
              epoch: room.epoch,
              kind: 'join',
              peer: peer.id,
              reason: 'epoch',
              room: request.room,
            });
            peer.deliver({
              epoch: room.epoch,
              reason: 'epoch',
              type: 'refused',
            });
          } else {
            peer.grant = authorized;
            const welcomed = await welcome(
              room,
              slot,
              peer,
              message.version,
              (next) => {
                joined = next;
              },
              message.digest,
              normalizePeerSchema(message.schema)
            );

            if (!welcomed) {
              joined = null;
            } else if (joined && peer.open) {
              emitSnapshot();
            }
          }
        });

        if (!retry) return;
      }
    };

    const reauth = async (message: SyncReauth) => {
      if (!live(peer, nowMs()) || !joined || peer.grant === null) return;

      const currentActor = peer.grant.actor;
      const peerRevBefore = peer.grantRevision;
      const nextGrant = await authorizeLive(message.token);

      if (nextGrant === undefined) return;

      const slot = slotOf(request.room);

      await enqueueSlotTurn(
        request.room,
        slot,
        async () => {
          if (!live(peer, nowMs()) || !joined || peer.grant === null) return;
          if (peer.grantRevision !== peerRevBefore) {
            peer.deliver({
              ...grantWireFields(peer.grant),
              ...(peer.lens !== null
                ? {
                    projected: true as const,
                    ...(peer.projectionToken
                      ? { projectionToken: peer.projectionToken }
                      : {}),
                  }
                : isProjectedGrant(peer.grant, request.room)
                  ? { projected: true as const }
                  : {}),
              type: 'grant',
            });

            return;
          }
          if (nextGrant === null || nextGrant.actor !== currentActor) {
            peer.deliver({ reason: 'unauthorized', type: 'refused' });
            teardown(SYNC_CLOSE.unauthorized, 'Reauthorization failed.');

            return;
          }
          if (isGrantExpired(nextGrant, nowMs())) {
            teardown(SYNC_CLOSE.unauthorized, 'The sync grant expired.');

            return;
          }
          await applyGrantTransition(request.room, slot, peer, nextGrant);
        },
        { checkUnload: true, nestedKind: 'none' }
      );
    };

    const submit = async (message: SyncSubmit) => {
      if (!live(peer, nowMs())) return;
      if (refused >= MAX_REFUSED) {
        teardown(SYNC_CLOSE.refused, 'Too many refused submits.');

        return;
      }
      if (!joined || peer.grant === null) {
        peer.deliver(refusal(message, 'hello', 0));

        return;
      }
      if (pendingSnapshotCount > 0) {
        // Drop submits received while a replacement snapshot is still streaming so
        // the client finishes installing the snapshot and rebases/resends cleanly
        // instead of stopping permanently on a spurious 'ahead' refusal.
        return;
      }

      await writeTurn(
        request.room,
        async (initialRoom, slot) => {
          let activeRoom = initialRoom;
          let receipt: SyncReceipt | null = null;
          let countAbuse = true;
          let storageConflicts = 0;
          let hookRetries = 0;

          while (true) {
            if (!live(peer, nowMs())) return;
            if (refused >= MAX_REFUSED) {
              teardown(SYNC_CLOSE.refused, 'Too many refused submits.');

              return;
            }
            if (!joined || peer.grant === null) {
              peer.deliver(refusal(message, 'hello', 0));

              return;
            }

            const refusalKey = `${activeRoom.epoch}\0${message.writer}\0${message.seq}\0${message.digest}`;
            const priorRefusal = refusedSubmits.get(refusalKey);

            if (priorRefusal) {
              peer.deliver(
                refusal(
                  message,
                  priorRefusal.reason,
                  peer.lens !== null
                    ? peer.lensVersion
                    : (slot.room?.head ?? activeRoom.head),
                  priorRefusal.code
                )
              );

              return;
            }

            const startGrant = peer.grant;

            if (
              isGrantRevoked &&
              (await isGrantRevoked(startGrant, { room: request.room }))
            ) {
              emitRefused({
                actor: startGrant.actor,
                epoch: activeRoom.epoch,
                kind: 'submit',
                peer: peer.id,
                reason: 'grant',
                room: request.room,
                seq: message.seq,
                writer: message.writer,
              });
              peer.deliver(
                refusal(
                  message,
                  'grant',
                  peer.lens !== null
                    ? peer.lensVersion
                    : (slot.room?.head ?? activeRoom.head)
                )
              );
              teardown(SYNC_CLOSE.unauthorized, 'The sync grant was revoked.');

              return;
            }
            const member: Member = { ...joined, grant: peer.grant };
            const outcome = await settleIn(
              activeRoom,
              member,
              message,
              'peer',
              () => live(peer, nowMs()),
              () => !sameGrantAuthorization(startGrant, peer.grant),
              false,
              peer
            );

            if (outcome.kind === 'receipt') {
              ({ receipt } = outcome);
              countAbuse = outcome.countAbuse !== false;
              break;
            }

            if (outcome.kind === 'retry-hook') {
              hookRetries += 1;
              if (hookRetries >= 4) {
                receipt = refusal(
                  message,
                  'lost',
                  peer.lens !== null
                    ? peer.lensVersion
                    : (slot.room?.head ?? activeRoom.head)
                );
                countAbuse = false;
                break;
              }
              if (slot.room) {
                activeRoom = await prepareSlotRoom(
                  request.room,
                  slot,
                  slot.room
                );
                await bringUp(activeRoom, slot);
              } else {
                slot.needsReconcile = true;
                activeRoom = await reloadSlotFromStorage(request.room, slot, {
                  bringUpPeers: true,
                  forceHydrateLeases: true,
                });
              }
              if (!live(peer, nowMs()) || !joined || peer.grant === null) {
                return;
              }
              continue;
            }

            slot.room = null;
            storageConflicts += 1;
            if (storageConflicts >= 2) {
              teardown(
                SYNC_CLOSE.error,
                'The sync room encountered concurrent write contention.'
              );

              return;
            }

            slot.needsReconcile = true;
            activeRoom = await reloadSlotFromStorage(request.room, slot, {
              bringUpPeers: true,
              forceHydrateLeases: true,
            });
            if (!live(peer, nowMs()) || !joined || peer.grant === null) return;
          }

          if (!receipt || !live(peer, nowMs())) return;

          if (receipt.status === 'accepted' || receipt.status === 'satisfied') {
            if (refused > 0) {
              refused = 0;
              emitSnapshot();
            }
            if (
              peer.lens === null &&
              receipt.status === 'accepted' &&
              peer.sentThrough === receipt.version - 1
            ) {
              peer.sentThrough = receipt.version;
            }
            peer.deliver(receipt);

            return;
          }

          if (receipt.status === 'refused') {
            if (
              receipt.reason !== 'epoch' &&
              receipt.retryAfterMs === undefined &&
              TERMINAL_PEER_REFUSALS.has(receipt.reason)
            ) {
              const refusalKey = `${activeRoom.epoch}\0${message.writer}\0${message.seq}\0${message.digest}`;

              if (refusedSubmits.size >= MAX_CACHED_PEER_REFUSALS) {
                const oldest = refusedSubmits.keys().next().value;

                if (oldest !== undefined) refusedSubmits.delete(oldest);
              }
              refusedSubmits.set(refusalKey, {
                ...('code' in receipt && receipt.code !== undefined
                  ? { code: receipt.code }
                  : {}),
                reason: receipt.reason,
              });
            }
            const isAbuse = countAbuse && ABUSE_REFUSALS.has(receipt.reason);

            if (isAbuse) {
              refused += 1;
              emitSnapshot();
            }
            emitRefused({
              ...(peer.grant ? { actor: peer.grant.actor } : {}),
              ...('code' in receipt && receipt.code !== undefined
                ? { code: receipt.code }
                : {}),
              ...('epoch' in receipt ? { epoch: receipt.epoch } : {}),
              kind: 'submit',
              peer: peer.id,
              reason: receipt.reason,
              room: request.room,
              seq: receipt.seq,
              writer: receipt.writer,
            });
            peer.deliver(receipt);
            if (isAbuse && refused >= MAX_REFUSED) {
              teardown(SYNC_CLOSE.refused, 'Too many refused submits.');
            }

            return;
          }

          peer.deliver(receipt);
        },
        { excludePeer: peer }
      );
    };

    const resolvePeerAuthorizedView = async () => {
      if (!joined || peer.grant === null) return null;

      return await getAuthorizedProjectedDocument(request.room, {
        grant: peer.grant,
        ...(peer.schema && schemaLenses ? { schema: peer.schema } : {}),
      });
    };

    const handleSkeletonRequest = async (message: SyncSkeletonRequest) => {
      if (!live(peer, nowMs()) || !joined || peer.grant === null) return;
      const grantBefore = peer.grant;
      const grantRevBefore = peer.grantRevision;
      const view = await resolvePeerAuthorizedView();

      if (
        !live(peer, nowMs()) ||
        peer.grant !== grantBefore ||
        peer.grantRevision !== grantRevBefore ||
        peer.grant === null
      ) {
        return;
      }
      if (!view) {
        peer.deliver({
          requestId: message.requestId,
          skeleton: null,
          type: 'skeleton-response',
        });

        return;
      }
      const indexed = buildIndexedDocumentBlocks(view.document, {
        revisionContext: view.revisionContext,
        schema: view.schema,
      });

      peer.deliver({
        requestId: message.requestId,
        skeleton: pageIndexedSkeleton(indexed, {
          limit: message.limit,
          start: message.start,
        }),
        type: 'skeleton-response',
      });
    };

    const handleBlocksRequest = async (message: SyncBlocksRequest) => {
      if (!live(peer, nowMs()) || !joined || peer.grant === null) return;
      const grantBefore = peer.grant;
      const grantRevBefore = peer.grantRevision;
      const view = await resolvePeerAuthorizedView();

      if (
        !live(peer, nowMs()) ||
        peer.grant !== grantBefore ||
        peer.grantRevision !== grantRevBefore ||
        peer.grant === null
      ) {
        return;
      }
      if (!view) {
        peer.deliver({
          batch: null,
          requestId: message.requestId,
          type: 'blocks-response',
        });

        return;
      }
      const indexed = buildIndexedDocumentBlocks(view.document, {
        revisionContext: view.revisionContext,
        schema: view.schema,
      });

      peer.deliver({
        batch: sliceIndexedDocumentBlocks(indexed, message.query),
        requestId: message.requestId,
        type: 'blocks-response',
      });
    };

    const handle = async (message: MalformedSubmit | SyncClientMessage) => {
      if (!live(peer, nowMs())) return;
      if (message.type === 'hello') {
        peer.clearPending('rejoin');
        await hello(message);
      } else if (message.type === 'reauth') {
        await reauth(message);
      } else if (message.type === 'submit') {
        await submit(message);
      } else if (message.type === 'skeleton-request') {
        await handleSkeletonRequest(message);
      } else if (message.type === 'blocks-request') {
        await handleBlocksRequest(message);
      } else {
        refused += 1;
        emitSnapshot();
        emitRefused({
          ...(peer.grant ? { actor: peer.grant.actor } : {}),
          kind: 'submit',
          peer: peer.id,
          reason: 'invalid',
          room: request.room,
          seq: message.seq,
          writer: message.writer,
        });
        peer.deliver(
          refusal(
            message,
            'invalid',
            peer.lens !== null ? peer.lensVersion : (peer.sentThrough ?? 0)
          )
        );
        if (refused >= MAX_REFUSED) {
          teardown(SYNC_CLOSE.refused, 'Too many refused submits.');
        }
      }
    };

    return {
      close,
      receive: (data) => {
        if (!live(peer, nowMs())) return Promise.resolve();
        if (data === SYNC_PING) {
          peer.sendRaw(SYNC_PONG);

          return Promise.resolve();
        }
        if (data.startsWith(SYNC_PRESENCE_PREFIX)) {
          if (!live(peer, nowMs()) || !joined || peer.grant === null) {
            return Promise.resolve();
          }

          const slot = slots.get(request.room);

          if (!slot || !slot.peers.has(peer)) {
            return Promise.resolve();
          }

          const frame = parsePresenceClientFrame(data);

          if (!frame) return Promise.resolve();

          let nextPresence: SyncPresencePeerState;

          if (peer.lens !== null) {
            const activeRoom = slot.room;
            let canonicalSelection: SyncWireSelection | null = null;
            const mappedCanonicalVersion = peer.projectedToCanonical.get(
              frame.version
            );
            const isAtCurrentLensHead =
              frame.version === peer.lensVersion &&
              activeRoom !== null &&
              (mappedCanonicalVersion === undefined ||
                mappedCanonicalVersion === activeRoom.head);
            const canonicalVersion =
              mappedCanonicalVersion ?? activeRoom?.head ?? 0;

            if (activeRoom && frame.selection !== null && isAtCurrentLensHead) {
              const proj = projectLensForRoom(
                activeRoom,
                peer.grant,
                peer.lens
              );

              if (proj.ok) {
                canonicalSelection = mapLensPresenceToCanonical(
                  proj.snapshot,
                  frame.selection
                );
              }
            }

            const allowMeta =
              peer.grant.access !== 'read' &&
              canonicalSelection !== null &&
              frame.meta !== undefined;

            nextPresence = {
              actor: peer.grant.actor,
              ...(allowMeta ? { meta: frame.meta } : {}),
              peer: peer.id,
              selection: canonicalSelection,
              version: canonicalVersion,
            };
          } else {
            const projectedSender = isReadOnlyProjectedGrant(
              request.room,
              peer.grant
            );
            const expectedColdSchema =
              slot.lastKnownSchema ?? cachedServerSchema;
            const schemaTranslatedSender =
              peer.schema !== '' &&
              (slot.room !== null
                ? peer.schema !== slot.room.schema
                : schemaLenses !== undefined &&
                  (expectedColdSchema === null ||
                    peer.schema !== expectedColdSchema));
            const sanitizedFollow =
              !projectedSender &&
              frame.followPeerId !== undefined &&
              frame.followPeerId !== peer.id
                ? frame.followPeerId
                : undefined;

            nextPresence = {
              actor: peer.grant.actor,
              ...(sanitizedFollow === undefined
                ? {}
                : { followPeerId: sanitizedFollow }),
              ...(!projectedSender && frame.meta !== undefined
                ? { meta: frame.meta }
                : {}),
              peer: peer.id,
              ...(!projectedSender && frame.pointer !== undefined
                ? { pointer: frame.pointer }
                : {}),
              ...(!projectedSender &&
              !schemaTranslatedSender &&
              frame.recordSelection !== undefined
                ? { recordSelection: frame.recordSelection }
                : {}),
              selection: projectedSender ? null : frame.selection,
              version: frame.version,
              ...(!projectedSender && frame.viewport !== undefined
                ? { viewport: frame.viewport }
                : {}),
            };
          }

          peer.presence = nextPresence;
          emitSnapshot();
          broadcastPresenceState(slot, peer, nextPresence);

          return Promise.resolve();
        }

        const enqueueLogicalPayload = (
          logicalData: string,
          maxAllowedBytes: number
        ): Promise<void> => {
          const bytes = measureMessage(logicalData, maxAllowedBytes);

          if (bytes === null) {
            emitRefused({
              ...(peer.grant ? { actor: peer.grant.actor } : {}),
              kind: peer.welcomedEpoch === null ? 'join' : 'submit',
              peer: peer.id,
              reason: 'size',
              room: request.room,
            });
            peer.deliver({ reason: 'size', type: 'refused' });

            return Promise.resolve();
          }
          if (
            waiting.length === MAX_WAITING ||
            waitingBytes + bytes > effectiveMaxWaitingBytes ||
            waiting.some((other) => other.data === logicalData)
          ) {
            return Promise.resolve();
          }

          waiting.push({ bytes, data: logicalData });
          waitingBytes += bytes;

          const run = queue.then(async () => {
            waiting.shift();
            waitingBytes -= bytes;

            if (!live(peer, nowMs())) return;
            const message = readClientMessage(logicalData);

            if (!message) return;
            try {
              await handle(message);
            } catch (error) {
              reportError(error);
              teardown(SYNC_CLOSE.error, 'The sync room failed a turn.');
            }
          });

          queue = run.catch(() => {});

          return run;
        };

        // Fast-path c: chunk framing runs outside waiting so MAX_WAITING never drops ACKs or chunks.
        if (isChunkFrame(data)) {
          if (peer.welcomedEpoch === null) {
            emitRefused({
              kind: 'join',
              peer: peer.id,
              reason: 'size',
              room: request.room,
            });
            peer.deliver({ reason: 'size', type: 'refused' });

            return Promise.resolve();
          }
          const parsedChunk = parseChunkFrame(data);

          if (!parsedChunk) return Promise.resolve();
          if (parsedChunk.kind === 'ack') {
            if (
              !chunkSender.onAck(parsedChunk.transferId, parsedChunk.ackedIndex)
            ) {
              peer.sendRaw(encodeChunkAbort(parsedChunk.transferId, 'wake'));
            }

            return Promise.resolve();
          }
          if (parsedChunk.kind === 'abort') {
            if (
              !chunkSender.onPeerAbort(
                parsedChunk.transferId,
                parsedChunk.reason
              )
            ) {
              chunkReceiver.receive(data);
            }

            return Promise.resolve();
          }
          if (
            parsedChunk.kind === 'start' &&
            peer.grant?.access === 'read' &&
            parsedChunk.totalBytes > 64 * 1024
          ) {
            peer.sendRaw(encodeChunkAbort(parsedChunk.transferId, 'size'));
            emitRefused({
              actor: peer.grant.actor,
              kind: 'submit',
              peer: peer.id,
              reason: 'size',
              room: request.room,
            });
            peer.deliver({ reason: 'size', type: 'refused' });

            return Promise.resolve();
          }
          const received = chunkReceiver.receive(data);

          if (received.kind === 'progress') {
            if (received.ackFrame) peer.sendRaw(received.ackFrame);

            return Promise.resolve();
          }
          if (received.kind === 'aborted') {
            if (received.abortFrame) peer.sendRaw(received.abortFrame);
            if (received.reason === 'size') {
              emitRefused({
                ...(peer.grant ? { actor: peer.grant.actor } : {}),
                kind: 'submit',
                peer: peer.id,
                reason: 'size',
                room: request.room,
              });
              peer.deliver({ reason: 'size', type: 'refused' });
            }

            return Promise.resolve();
          }
          if (received.kind === 'complete') {
            peer.sendRaw(received.ackFrame);

            return enqueueLogicalPayload(
              received.payload,
              effectiveMaxInboundLogicalBytes
            );
          }

          return Promise.resolve();
        }

        return enqueueLogicalPayload(
          data,
          peer.welcomedEpoch === null
            ? SYNC_MAX_BEFORE_WELCOME_BYTES
            : SYNC_MAX_MESSAGE_BYTES
        );
      },
    };
  };

  /**
   * Runs `fn` against the room editor at the latest head inside one serialized
   * room turn. Read-only turns return `{ ok: true, receipt: null, value }`
   * without touching storage; committing turns admit their change through the
   * same grant, schema, and broadcast pipeline as a connected peer.
   */
  type ParsedTurnOptions = Readonly<{
    budget?: MutationBudget;
    hopDepth?: number;
    idempotencyKey?: string;
    ifHead: Readonly<{
      epoch: string;
      revision?: number;
      version?: number;
    }> | null;
    lease: Readonly<{ generation: number; leaseId: string }> | null;
    origin?: string;
    respectReservations?: Readonly<{ leaseId?: string }>;
  }>;

  const parseTurnOptions = (
    options?: SyncServerTurnOptions
  ): ParsedTurnOptions => {
    if (options === undefined) {
      return { ifHead: null, lease: null };
    }
    if (!isPlainObject(options)) {
      throw new TypeError('Invalid sync server turn options.');
    }

    const budget =
      options.budget === undefined
        ? undefined
        : validateMutationBudget(options.budget);

    let respectReservations: Readonly<{ leaseId?: string }> | undefined;

    if (options.respectReservations !== undefined) {
      if (typeof options.respectReservations === 'boolean') {
        if (options.respectReservations) {
          respectReservations = Object.freeze({});
        }
      } else if (isPlainObject(options.respectReservations)) {
        for (const key of Object.keys(options.respectReservations)) {
          if (key !== 'leaseId') {
            throw new TypeError(
              `Unknown sync server respectReservations option "${key}".`
            );
          }
        }
        const rawLeaseId = options.respectReservations.leaseId;

        if (rawLeaseId !== undefined) {
          if (
            typeof rawLeaseId !== 'string' ||
            !SERVER_LEASE_ID_PATTERN.test(rawLeaseId)
          ) {
            throw new TypeError(
              'Sync server respectReservations.leaseId must be 1 to 64 characters matching [A-Za-z0-9._-].'
            );
          }
          respectReservations = Object.freeze({ leaseId: rawLeaseId });
        } else {
          respectReservations = Object.freeze({});
        }
      } else {
        throw new TypeError('Invalid sync server respectReservations option.');
      }
    }

    let ifHead: ParsedTurnOptions['ifHead'] = null;

    if (options.ifHead !== undefined) {
      const raw = options.ifHead;

      if (
        !isPlainObject(raw) ||
        typeof raw.epoch !== 'string' ||
        raw.epoch.length === 0 ||
        (raw.version === undefined && raw.revision === undefined)
      ) {
        throw new TypeError(
          'Sync server ifHead must have a non-empty string epoch and version and/or revision.'
        );
      }
      if (
        raw.version !== undefined &&
        (typeof raw.version !== 'number' ||
          !Number.isSafeInteger(raw.version) ||
          raw.version < 0)
      ) {
        throw new TypeError(
          'Sync server ifHead.version must be a non-negative safe integer.'
        );
      }
      if (
        raw.revision !== undefined &&
        (typeof raw.revision !== 'number' ||
          !Number.isSafeInteger(raw.revision) ||
          raw.revision < 0)
      ) {
        throw new TypeError(
          'Sync server ifHead.revision must be a non-negative safe integer.'
        );
      }
      ifHead = {
        epoch: raw.epoch,
        ...(raw.revision === undefined ? {} : { revision: raw.revision }),
        ...(raw.version === undefined ? {} : { version: raw.version }),
      };
    }

    let origin: string | undefined;
    let hopDepth: number | undefined;
    let idempotencyKey: string | undefined;

    if (options.cause !== undefined) {
      const { cause } = options;

      if (
        !isPlainObject(cause) ||
        typeof cause.epoch !== 'string' ||
        cause.epoch.length === 0 ||
        typeof cause.seq !== 'number' ||
        !Number.isSafeInteger(cause.seq) ||
        cause.seq < 1 ||
        !isValidOrigin(cause.origin) ||
        typeof cause.hopDepth !== 'number' ||
        !Number.isSafeInteger(cause.hopDepth) ||
        cause.hopDepth < 0 ||
        cause.hopDepth > TRIGGER_MAX_HOP_DEPTH
      ) {
        throw new TypeError('Invalid sync server turn cause.');
      }
      ({ hopDepth, origin } = cause);
      idempotencyKey = `cause:${cause.epoch}:${cause.seq}`;
    }

    if (options.origin !== undefined) {
      if (!isValidOrigin(options.origin)) {
        throw new TypeError(
          `Invalid sync server turn origin "${String(options.origin)}".`
        );
      }
      if (options.origin === SYNC_FEDERATION_ORIGIN) {
        throw new TypeError(
          `Sync server turn origin "${SYNC_FEDERATION_ORIGIN}" is reserved for applyFederated.`
        );
      }
      ({ origin } = options);
    }

    if (options.hopDepth !== undefined) {
      if (
        typeof options.hopDepth !== 'number' ||
        !Number.isSafeInteger(options.hopDepth) ||
        options.hopDepth < 0 ||
        options.hopDepth > TRIGGER_MAX_HOP_DEPTH
      ) {
        throw new RangeError(
          `Sync server turn hopDepth must be an integer between 0 and ${TRIGGER_MAX_HOP_DEPTH}.`
        );
      }
      ({ hopDepth } = options);
    }

    if (options.idempotencyKey !== undefined) {
      if (!isValidIdempotencyKey(options.idempotencyKey)) {
        throw new TypeError('Invalid sync server turn idempotencyKey.');
      }
      ({ idempotencyKey } = options);
    }

    let lease: ParsedTurnOptions['lease'] = null;

    if (options.lease !== undefined) {
      const rawLease = options.lease;

      if (
        !isPlainObject(rawLease) ||
        typeof rawLease.generation !== 'number' ||
        !Number.isSafeInteger(rawLease.generation) ||
        rawLease.generation < 1
      ) {
        throw new TypeError(
          'Sync server turn lease must specify a positive safe integer generation.'
        );
      }
      const leaseId = rawLease.leaseId ?? 'default';

      if (
        typeof leaseId !== 'string' ||
        !SERVER_LEASE_ID_PATTERN.test(leaseId)
      ) {
        throw new TypeError(
          'Sync server turn lease.leaseId must be 1 to 64 characters matching [A-Za-z0-9._-].'
        );
      }
      lease = { generation: rawLease.generation, leaseId };
    }

    return {
      ...(budget === undefined ? {} : { budget }),
      ...(hopDepth === undefined ? {} : { hopDepth }),
      ...(idempotencyKey === undefined ? {} : { idempotencyKey }),
      ifHead,
      lease,
      ...(origin === undefined ? {} : { origin }),
      ...(respectReservations === undefined ? {} : { respectReservations }),
    };
  };

  const toDuplicateTurnResult = <T>(
    epoch: string,
    stored: StoredReceipt,
    revision: number,
    outbox: readonly OutboxIntent[],
    includeCanonical: boolean
  ): SyncServerRunResult<T> => ({
    duplicate: true,
    epoch,
    ok: true,
    ...(includeCanonical && outbox.length > 0 ? { outbox } : {}),
    receipt: {
      ...(includeCanonical && stored.published !== undefined
        ? { published: stored.published }
        : {}),
      seq: stored.key.seq,
      status: 'duplicate',
      ...(stored.txId === undefined ? {} : { txId: stored.txId }),
      type: 'receipt',
      version: stored.version,
      writer: stored.key.writer,
    },
    ...(includeCanonical ? { revision } : {}),
    version: stored.version,
  });

  function run<T>(
    name: string,
    grant: SyncGrant,
    fn: (view: SyncServerEditorView<TEditor>) => T,
    options?: Omit<SyncServerTurnOptions, 'cause' | 'idempotencyKey'> &
      Readonly<{ cause?: undefined; idempotencyKey?: undefined }>
  ): Promise<Exclude<SyncServerRunResult<T>, { duplicate: true }>>;
  function run<T>(
    name: string,
    grant: SyncGrant,
    fn: (view: SyncServerEditorView<TEditor>) => T,
    options?: SyncServerTurnOptions
  ): Promise<SyncServerRunResult<T>>;
  function run<T>(
    name: string,
    grant: SyncGrant,
    fn: (view: SyncServerEditorView<TEditor>) => T,
    options?: SyncServerTurnOptions
  ): Promise<SyncServerRunResult<T>> {
    let parsed: ParsedTurnOptions;

    try {
      parsed = parseTurnOptions(options);
    } catch (error) {
      return Promise.reject(
        error instanceof Error ? error : new Error(String(error))
      );
    }

    const {
      budget: turnBudget,
      hopDepth: optionHopDepth,
      idempotencyKey,
      ifHead,
      lease,
      origin: optionOrigin,
      respectReservations: turnRespectReservations,
    } = parsed;

    return writeTurn(
      name,
      async (initialRoom, slot): Promise<SyncServerRunResult<T>> => {
        let room = initialRoom;
        const checkedGrant = readSyncGrant(grant, nowMs(), grantReadOptions);
        let includeCanonical = true;
        const failRun = (
          receipt: SyncReceipt,
          revision?: number
        ): SyncServerRunResult<T> => {
          if (receipt.status === 'refused') {
            emitRefused({
              ...(checkedGrant ? { actor: checkedGrant.actor } : {}),
              ...('code' in receipt && receipt.code !== undefined
                ? { code: receipt.code }
                : {}),
              ...('epoch' in receipt ? { epoch: receipt.epoch } : {}),
              kind: 'run',
              reason: receipt.reason,
              room: name,
              seq: receipt.seq,
              writer: receipt.writer,
            });
          }

          const effectiveEpoch =
            'epoch' in receipt && receipt.epoch !== undefined
              ? receipt.epoch
              : room.epoch;

          return {
            epoch: effectiveEpoch,
            ok: false,
            receipt,
            ...(includeCanonical
              ? {
                  revision: revision === undefined ? room.revision : revision,
                }
              : {}),
          };
        };

        if (!checkedGrant) {
          return failRun(
            refusal({ seq: 0, writer: SERVER_WRITER }, 'grant', room.head)
          );
        }

        const writer = `server:${checkedGrant.actor}`;
        const nextSeq = async () =>
          (await storage.lastSeq(room.name, writer)) + 1;

        const runLensResolved = resolveGrantLens(name, checkedGrant);

        if (!runLensResolved.ok) {
          includeCanonical = false;
          reportError(runLensResolved.error);

          return failRun(
            refusal({ seq: await nextSeq(), writer }, 'grant', room.head)
          );
        }

        const runLens = runLensResolved.lens;

        includeCanonical = runLens === null;

        // Refresh cached room if storage moved on another replica (including revision-only updates).
        if (ifHead || idempotencyKey || lease) {
          const peeked = await storage.peek(room.name);

          if (
            peeked !== null &&
            (peeked.epoch !== room.epoch ||
              peeked.head !== room.head ||
              peeked.revision !== room.revision)
          ) {
            slot.room = null;
            if (ifHead && peeked.epoch !== ifHead.epoch) {
              return failRun(
                {
                  epoch: peeked.epoch,
                  reason: 'epoch',
                  seq: await nextSeq(),
                  status: 'refused',
                  type: 'receipt',
                  version: peeked.head,
                  writer,
                },
                peeked.revision
              );
            }
            slot.needsReconcile = true;
            room = await reloadSlotFromStorage(name, slot, {
              bringUpPeers: false,
              forceHydrateLeases: true,
            });
          }
        }

        if (ifHead && room.epoch !== ifHead.epoch) {
          return failRun({
            epoch: room.epoch,
            reason: 'epoch',
            seq: await nextSeq(),
            status: 'refused',
            type: 'receipt',
            version: room.head,
            writer,
          });
        }

        // Check durable turn idempotency BEFORE lease and head/revision fences so retries
        // of an already-committed turn return duplicate even after revision advances.
        if (idempotencyKey !== undefined) {
          const priorTurn = await storage.turnReceipt(
            room.name,
            room.epoch,
            checkedGrant.actor,
            idempotencyKey
          );

          if (priorTurn) {
            return toDuplicateTurnResult<T>(
              room.epoch,
              priorTurn.receipt,
              priorTurn.revision,
              priorTurn.outbox,
              runLens === null
            );
          }
        }

        let expectedLease: ExpectedActorLease | undefined;

        if (lease) {
          const now = nowMs();
          const leasePeer = serverPresencePeerIdOf(
            checkedGrant.actor,
            lease.leaseId
          );
          const activeLeases = await storage.listActorLeases(room.name, now);
          const active = activeLeases.find((item) => item.peer === leasePeer);

          if (
            !active ||
            active.generation !== lease.generation ||
            active.expiresAt <= now ||
            (active.epoch !== null && active.epoch !== room.epoch)
          ) {
            return failRun(
              refusal({ seq: await nextSeq(), writer }, 'lease', room.head)
            );
          }
          expectedLease = {
            generation: lease.generation,
            now,
            peer: leasePeer,
          };
        }

        if (
          ifHead &&
          ((ifHead.version !== undefined && room.head !== ifHead.version) ||
            (ifHead.revision !== undefined &&
              room.revision !== ifHead.revision))
        ) {
          return failRun(
            refusal({ seq: await nextSeq(), writer }, 'room-head', room.head)
          );
        }

        if (!room.serving) {
          return failRun(
            refusal({ seq: await nextSeq(), writer }, 'schema', room.head)
          );
        }

        if (runLens === null && projectRead && checkedGrant.access === 'read') {
          return failRun(
            refusal({ seq: await nextSeq(), writer }, 'grant', room.head)
          );
        }

        const editor = room.editor as TEditor;
        const hasAuthored = readAuthoredView(editor) !== undefined;

        if (checkedGrant.access === 'suggest' && !hasAuthored) {
          return failRun(
            refusal({ seq: await nextSeq(), writer }, 'grant', room.head)
          );
        }

        const view = createAuthoredEditorView(editor, {
          authorId: checkedGrant.actor,
          ...(hasAuthored
            ? {
                authored: {
                  intent:
                    checkedGrant.access === 'suggest' ? 'propose' : 'edit',
                },
                ...(checkedGrant.access === 'suggest' && !checkedGrant.decide
                  ? { writePolicy: 'propose-only' as const }
                  : {}),
              }
            : {}),
          ...(runLens !== null ? { lens: runLens } : {}),
        }) as SyncServerEditorView<TEditor>;
        let changes: DocumentChange | undefined;
        let annotatedOrigin: CommitOrigin | undefined;
        const stop = editor.subscribeCommit((commit) => {
          const stamped = commit.annotations[commitOrigin.key] as
            | CommitOrigin
            | undefined;

          if (stamped && annotatedOrigin === undefined) {
            annotatedOrigin = stamped;
          }
          if (commit.changes.empty) return;
          changes = changes ? changes.compose(commit.changes) : commit.changes;
        });
        const stopScope = registerSyncWriterScope(editor, (actor) =>
          actor === checkedGrant.actor ? writer : null
        );
        const stopMint = registerSyncActorElementMint(editor, (actor) =>
          actor === checkedGrant.actor ? actorMintOf(room, actor) : null
        );

        let value: T;

        try {
          value = fn(view);
        } catch (error) {
          renewEditor(room);
          throw error;
        } finally {
          stopMint();
          stopScope();
          stop();
        }

        const resolvedOrigin =
          optionOrigin ??
          (annotatedOrigin && isValidOrigin(annotatedOrigin.origin)
            ? annotatedOrigin.origin
            : 'server');
        const resolvedHopDepth =
          optionHopDepth ??
          (annotatedOrigin &&
          Number.isSafeInteger(annotatedOrigin.hopDepth) &&
          annotatedOrigin.hopDepth >= 0
            ? Math.min(annotatedOrigin.hopDepth, TRIGGER_MAX_HOP_DEPTH)
            : 0);
        const resolvedRespectReservations =
          turnRespectReservations === undefined
            ? undefined
            : (() => {
                const excludeLeaseId =
                  turnRespectReservations.leaseId ?? lease?.leaseId;

                return excludeLeaseId === undefined
                  ? {}
                  : {
                      excludePeer: serverPresencePeerIdOf(
                        checkedGrant.actor,
                        excludeLeaseId
                      ),
                    };
              })();
        const turnMeta: SettleTurnMeta = {
          ...(turnBudget === undefined ? {} : { budget: turnBudget }),
          ...(expectedLease === undefined ? {} : { expectedLease }),
          hopDepth: resolvedHopDepth,
          origin: resolvedOrigin,
          ...(resolvedRespectReservations === undefined
            ? {}
            : { respectReservations: resolvedRespectReservations }),
          ...(idempotencyKey === undefined
            ? {}
            : {
                turnIdempotencyKey: {
                  actor: checkedGrant.actor,
                  key: idempotencyKey,
                },
              }),
        };

        if (!changes || changes.empty) {
          if (idempotencyKey === undefined) {
            return {
              epoch: room.epoch,
              ok: true,
              receipt: null,
              ...(runLens === null ? { revision: room.revision } : {}),
              value,
              version: room.head,
            };
          }
          if (checkedGrant.access === 'read') {
            return failRun(
              refusal({ seq: await nextSeq(), writer }, 'grant', room.head)
            );
          }

          // Keyed zero-change turn settles a durable `satisfied` receipt so retries return `duplicate: true`.
          const emptySubmit = {
            base: room.head,
            change: DocumentChange.empty.toJSON(),
            ...(ifHead
              ? { exactHead: true as const, expectedEpoch: ifHead.epoch }
              : {}),
            seq: await nextSeq(),
            writer,
          };
          const emptyOutcome = await settleIn(
            room,
            { epoch: room.epoch, grant: checkedGrant, schema: room.schema },
            {
              ...emptySubmit,
              digest: await digestOf(emptySubmit, serverClock),
              type: 'submit',
            },
            'server',
            () => !isGrantExpired(checkedGrant, nowMs()),
            undefined,
            false,
            undefined,
            runLens,
            turnMeta
          );

          if (emptyOutcome.kind === 'duplicate-turn') {
            if (emptyOutcome.revision > room.revision) {
              slot.room = null;
            }

            return toDuplicateTurnResult<T>(
              room.epoch,
              emptyOutcome.receipt,
              emptyOutcome.revision,
              emptyOutcome.outbox,
              runLens === null
            );
          }
          if (emptyOutcome.kind === 'conflict') {
            slot.room = null;
            if (
              emptyOutcome.actual &&
              emptyOutcome.actual.epoch !== (ifHead?.epoch ?? room.epoch)
            ) {
              return failRun(
                {
                  epoch: emptyOutcome.actual.epoch,
                  reason: 'epoch',
                  seq: emptySubmit.seq,
                  status: 'refused',
                  type: 'receipt',
                  version: emptyOutcome.actual.head,
                  writer,
                },
                emptyOutcome.actual.revision
              );
            }

            return failRun(
              refusal(
                { seq: emptySubmit.seq, writer },
                ifHead ? 'room-head' : 'lost',
                emptyOutcome.actual?.head ?? room.head
              ),
              emptyOutcome.actual?.revision
            );
          }
          if (emptyOutcome.kind === 'retry-hook') {
            return failRun(
              refusal({ seq: emptySubmit.seq, writer }, 'room-head', room.head)
            );
          }
          if (
            !emptyOutcome.receipt ||
            emptyOutcome.receipt.status === 'refused'
          ) {
            return failRun(
              emptyOutcome.receipt ??
                refusal({ seq: emptySubmit.seq, writer }, 'grant', room.head)
            );
          }

          return {
            epoch: room.epoch,
            ok: true,
            receipt: emptyOutcome.receipt,
            ...(runLens === null ? { revision: room.revision } : {}),
            value,
            version: room.head,
          };
        }

        rollbackRoomEditor(room, changes);

        if (checkedGrant.access === 'read') {
          return failRun(
            refusal({ seq: await nextSeq(), writer }, 'grant', room.head)
          );
        }

        const baseHead = room.head;
        const changeJson = changes.toJSON();
        let hookRetries = 0;

        while (true) {
          const submit = {
            base: baseHead,
            change: changeJson,
            ...(ifHead
              ? { exactHead: true as const, expectedEpoch: ifHead.epoch }
              : {}),
            seq: await nextSeq(),
            writer,
          };
          const outcome = await settleIn(
            room,
            { epoch: room.epoch, grant: checkedGrant, schema: room.schema },
            {
              ...submit,
              digest: await digestOf(submit, serverClock),
              type: 'submit',
            },
            'server',
            () => !isGrantExpired(checkedGrant, nowMs()),
            undefined,
            hookRetries > 0,
            undefined,
            runLens,
            turnMeta
          );

          if (outcome.kind === 'duplicate-turn') {
            if (outcome.revision > room.revision) {
              slot.room = null;
            }

            return toDuplicateTurnResult<T>(
              room.epoch,
              outcome.receipt,
              outcome.revision,
              outcome.outbox,
              runLens === null
            );
          }

          if (outcome.kind === 'retry-hook') {
            const nextRoom = slot.room
              ? await prepareSlotRoom(name, slot, slot.room)
              : await (() => {
                  slot.needsReconcile = true;

                  return reloadSlotFromStorage(name, slot, {
                    bringUpPeers: false,
                    forceHydrateLeases: true,
                  });
                })();

            if (nextRoom.epoch !== (ifHead?.epoch ?? room.epoch)) {
              return failRun(
                {
                  epoch: nextRoom.epoch,
                  reason: 'epoch',
                  seq: submit.seq,
                  status: 'refused',
                  type: 'receipt',
                  version: nextRoom.head,
                  writer,
                },
                nextRoom.revision
              );
            }
            if (ifHead) {
              return failRun(
                refusal(
                  { seq: submit.seq, writer },
                  'room-head',
                  nextRoom.head
                ),
                nextRoom.revision
              );
            }
            hookRetries += 1;
            if (hookRetries >= 4) {
              return failRun(
                refusal({ seq: submit.seq, writer }, 'lost', nextRoom.head),
                nextRoom.revision
              );
            }
            room = nextRoom;
            continue;
          }

          if (outcome.kind === 'conflict') {
            slot.room = null;
            if (
              outcome.actual &&
              outcome.actual.epoch !== (ifHead?.epoch ?? room.epoch)
            ) {
              return failRun(
                {
                  epoch: outcome.actual.epoch,
                  reason: 'epoch',
                  seq: submit.seq,
                  status: 'refused',
                  type: 'receipt',
                  version: outcome.actual.head,
                  writer,
                },
                outcome.actual.revision
              );
            }

            return failRun(
              refusal(
                { seq: submit.seq, writer },
                ifHead ? 'room-head' : 'lost',
                outcome.actual?.head ?? room.head
              ),
              outcome.actual?.revision
            );
          }

          const { receipt } = outcome;

          if (!receipt || receipt.status === 'refused') {
            return failRun(
              receipt ??
                refusal({ seq: submit.seq, writer }, 'grant', room.head)
            );
          }

          return {
            epoch: room.epoch,
            ok: true,
            ...(runLens === null && outcome.outbox && outcome.outbox.length > 0
              ? { outbox: outcome.outbox }
              : {}),
            receipt,
            ...(runLens === null ? { revision: room.revision } : {}),
            value,
            version: room.head,
          };
        }
      },
      { nestedKind: 'write' }
    );
  }

  /**
   * Runs `fn` on the room editor at the head, then admits its change as a
   * batch of its own, so a server edit passes the same checks a tab's does.
   */
  const update = (
    name: string,
    grant: SyncGrant,
    fn: (
      tx: SyncServerUpdateTransaction<TEditor>,
      view: SyncServerEditorView<TEditor>
    ) => void,
    options?: SyncServerTurnOptions
  ): Promise<SyncReceipt | null> =>
    run(
      name,
      grant,
      (view) => {
        (view as AnyEditor).update((tx) => {
          fn(tx as SyncServerUpdateTransaction<TEditor>, view);
        });
      },
      options
    ).then((outcome) => outcome.receipt);

  const resetEpochInTurn = async (
    name: string,
    slot: Slot,
    options?: Readonly<{ at?: number; expected?: SyncStorageExpected }>
  ): Promise<StoredRoom> => {
    try {
      const editor = createRoomEditor();
      const { authored: roomAuthored, hasAuthored } = resolveRoomAuthored(
        editor,
        authored
      );
      const schema = await schemaFingerprintOf(editor);
      const schemaIdentity = editor.read.schema.identity();
      const document = valueOf(editor);
      const resetResult = await withUncertainStorageWrite(slot, () =>
        storage.reset(
          name,
          {
            checkpoint: { at: options?.at ?? nowMs(), document, version: 0 },
            owners: () =>
              seedOwnersOf(
                roomAuthored.claimsIn(document),
                roomAuthored.decidedIn(document)
              ),
            rules: SYNC_RULES,
            schema,
            schemaIdentity,
            scopes: () => seedScopesOf(document),
          },
          options?.expected
        )
      );

      if (!resetResult.ok) {
        if (resetResult.reason === 'legal-hold') {
          throw new Error(
            `Room ${name} reset blocked by active WORM legal hold(s): [${resetResult.blockingHoldIds.join(', ')}].`
          );
        }
        throw new Error(`Room ${name} reset failed unexpectedly.`);
      }

      const stored = resetResult.room;
      const room: LoadedRoom = {
        actorMints: new Map(),
        authored: roomAuthored,
        checkpointed: stored.floor,
        editor,
        epoch: stored.epoch,
        estimatedDocBytes: null,
        floor: stored.floor,
        gridSpec: gridSchemaSpecOf(getCompiledEditorSchema(editor)),
        hasAuthored,
        head: stored.head,
        headEntry: null,
        isSetValued: setValuedIn(editor),
        logged: 0,
        name,
        pendingRollback: null,
        prevProjectionCache: new Map(),
        prevProjectionCacheVersion: -1,
        projectionCache: new Map(),
        projectionCacheVersion: -1,
        revision: stored.revision,
        rules: stored.rules,
        schema,
        schemaBoundaries: [],
        schemaIdentity: stored.schemaIdentity,
        serving: false,
        upgradeVersion: stored.upgradeVersion,
        value: document,
      };

      serveFromHead(room);
      slot.room = room;
      clearServerPresenceLeases(name, slot, false);
      refuseOtherEpochs(room, slot);

      return stored;
    } catch (error) {
      const shouldRecover = slot.needsReconcile;

      slot.room = null;
      if (shouldRecover) {
        await recoverSlotFailClosed(name, slot);
      }
      throw error;
    }
  };

  /**
   * Atomically resets a room's stored epoch and history to the current
   * schema's initial document, refusing any peers still attached to the prior
   * epoch so they reconnect cleanly.
   */
  const resetEpoch = (name: string): Promise<StoredRoom> => {
    const slot = slotOf(name);

    return enqueueSlotTurn(name, slot, () => resetEpochInTurn(name, slot), {
      checkUnload: true,
      nestedKind: 'write',
    });
  };

  /**
   * Returns a frozen snapshot of live joined peers and their grants in `name`.
   */
  const listPeers = (name: string): readonly SyncConnectedPeer[] => {
    const slot = slots.get(name);

    if (!slot || slot.peers.size === 0) return Object.freeze([]);

    const now = nowMs();
    const result: SyncConnectedPeer[] = [];

    for (const peer of slot.peers) {
      if (
        !peer.open ||
        peer.grant === null ||
        isGrantExpired(peer.grant, now)
      ) {
        continue;
      }
      result.push(
        Object.freeze({
          grant: freezeGrantForPredicate(peer.grant),
          peer: peer.id,
        })
      );
    }

    return Object.freeze(result);
  };

  /**
   * Refuses and closes every connected peer in `name` matching `match` (or all
   * connected peers when `match` is omitted) inside the room's serialized turn
   * queue.
   */
  const disconnect = (
    name: string,
    match?: SyncBroadcastMatch
  ): Promise<void> => {
    if (
      match !== undefined &&
      typeof match !== 'function' &&
      !isPlainObject(match)
    ) {
      return Promise.reject(new TypeError('Invalid sync disconnect matcher.'));
    }

    const slot = slotOf(name);

    return enqueueSlotTurn(
      name,
      slot,
      () => {
        slot.grantEpoch += 1;
        if (match === undefined) {
          for (const peer of [...slot.connections]) {
            peer.grantRevision += 1;
            peer.deliver({ reason: 'unauthorized', type: 'refused' });
            peer.teardown(
              SYNC_CLOSE.unauthorized,
              'The sync session was disconnected.'
            );
          }

          return;
        }
        if (typeof match === 'function') {
          for (const peer of slot.connections) {
            if (peer.grant === null) {
              peer.grantRevision += 1;
            }
          }
          for (const peer of [...slot.peers]) {
            const now = nowMs();

            if (!peer.open || peer.grant === null || !live(peer, now)) {
              continue;
            }

            let matched = false;

            try {
              const verdict: unknown = match(
                freezeGrantForPredicate(peer.grant),
                peer.id
              );

              matched = verdict === true;
            } catch (error: unknown) {
              reportError(error);
              continue;
            }
            if (!matched || !slot.connections.has(peer) || !peer.open) {
              continue;
            }
            peer.grantRevision += 1;
            peer.deliver({ reason: 'unauthorized', type: 'refused' });
            peer.teardown(
              SYNC_CLOSE.unauthorized,
              'The sync session was disconnected.'
            );
          }

          return;
        }
        if (match.actor !== undefined) {
          slot.actorGrantEpoch.set(match.actor, slot.grantEpoch);
        }
        if (match.peer !== undefined && match.actor === undefined) {
          for (const peer of slot.connections) {
            if (peer.grant === null && peer.id === match.peer) {
              peer.grantRevision += 1;
            }
          }
        }
        for (const peer of [...slot.connections]) {
          if (!matchesPeer(peer, match)) continue;
          peer.grantRevision += 1;
          peer.deliver({ reason: 'unauthorized', type: 'refused' });
          peer.teardown(
            SYNC_CLOSE.unauthorized,
            'The sync session was disconnected.'
          );
        }
      },
      { checkUnload: true, nestedKind: 'control' }
    );
  };

  /**
   * Updates the live grant of every connected peer in `name` matching `match`
   * inside the room's serialized turn queue and sends an updated `grant` frame.
   */
  const updateGrant = async (
    name: string,
    match: SyncPeerMatch,
    grant: SyncGrant
  ): Promise<void> => {
    const checked = readSyncGrant(grant, nowMs(), grantReadOptions);

    if (!checked) {
      throw new TypeError('Invalid or expired sync grant.');
    }

    const slot = slotOf(name);

    return enqueueSlotTurn(
      name,
      slot,
      async () => {
        const now = nowMs();

        if (isGrantExpired(checked, now)) {
          throw new TypeError('Invalid or expired sync grant.');
        }

        const matched: Peer[] = [];

        for (const peer of [...slot.connections]) {
          if (!matchesPeer(peer, match)) continue;
          if (!live(peer, now) || peer.grant === null) continue;
          if (peer.grant.actor !== checked.actor) {
            throw new TypeError(
              'Cannot change the actor of a connected sync peer.'
            );
          }
          matched.push(peer);
        }

        slot.grantEpoch += 1;
        if (match.actor !== undefined) {
          slot.actorGrantEpoch.set(match.actor, slot.grantEpoch);
        }
        if (match.peer !== undefined && match.actor === undefined) {
          for (const peer of slot.connections) {
            if (peer.grant === null && peer.id === match.peer) {
              peer.grantRevision += 1;
            }
          }
        }
        for (const peer of matched) {
          peer.grantRevision += 1;
          await applyGrantTransition(name, slot, peer, checked);
        }
      },
      { checkUnload: true, nestedKind: 'control' }
    );
  };

  /**
   * Turn-free read of a room snapshot (at head or a historical version).
   * Fails closed when `projectRead` is configured unless `grant` or `raw: true`
   * is supplied.
   */
  const getDocument = async (
    name: string,
    options?: SyncGetDocumentOptions
  ): Promise<SyncDocumentSnapshot | null> => {
    const raw = options?.raw === true;
    const grantInput = options?.grant;

    if (raw && grantInput !== undefined) {
      throw new TypeError(
        'SyncServer.getDocument cannot specify both grant and raw: true.'
      );
    }
    if (
      (resolveLensOption || projectRead) &&
      !raw &&
      grantInput === undefined
    ) {
      throw new Error(
        'SyncServer.getDocument requires grant or raw: true when lens or projectRead is configured.'
      );
    }

    let checkedGrant: SyncGrant | null = null;

    if (grantInput !== undefined) {
      checkedGrant = readSyncGrant(grantInput, nowMs(), grantReadOptions);
      if (!checkedGrant) {
        throw new TypeError('Invalid or expired sync grant.');
      }
      if (
        isGrantRevoked &&
        (await isGrantRevoked(checkedGrant, { room: name }))
      ) {
        throw new Error('Sync grant has been revoked.');
      }
    }

    const requestedVersion = options?.version;

    if (
      requestedVersion !== undefined &&
      (!Number.isSafeInteger(requestedVersion) || requestedVersion < 0)
    ) {
      throw new RangeError(
        'SyncServer.getDocument version must be a non-negative safe whole number.'
      );
    }

    const slot = slots.get(name);
    let doc: JsonEditorValue;
    let epoch: string;
    let headRevision: number | undefined;
    let schema: string;
    let version: number;
    let validationEditor: AnyEditor | null = null;
    let useCachedRoom = false;

    if (requestedVersion === undefined && slot?.room && slot.room.serving) {
      const peeked = await storage.peek(name);

      if (
        peeked &&
        peeked.epoch === slot.room.epoch &&
        peeked.schema === slot.room.schema &&
        peeked.revision === slot.room.revision
      ) {
        useCachedRoom = true;
      }
    }

    const docLensResolved = checkedGrant
      ? resolveGrantLens(name, checkedGrant)
      : { lens: null, ok: true as const };

    if (!docLensResolved.ok) {
      throw docLensResolved.error;
    }

    const activeDocLens = docLensResolved.lens;
    const shouldProjectRead =
      activeDocLens === null &&
      Boolean(projectRead && checkedGrant && checkedGrant.access === 'read');
    const shouldProject = activeDocLens !== null || shouldProjectRead;

    if (useCachedRoom && slot?.room) {
      if (slot.room.pendingRollback) {
        flushPendingRollback(slot.room);
      }
      doc = documentOf(slot.room.value);
      ({ epoch, head: version, revision: headRevision, schema } = slot.room);
      validationEditor = slot.room.editor;
    } else {
      const snapshot = await storage.readSnapshot(name, requestedVersion);

      if (!snapshot) return null;

      const targetVersion = requestedVersion ?? snapshot.room.head;
      const { baseValue } = replayEntries(
        name,
        snapshot.checkpoint,
        snapshot.entries,
        targetVersion,
        snapshot.room.schemaBoundaries ?? [],
        snapshot.room.schema
      );

      doc = documentOf(baseValue);
      ({ epoch, schema } = snapshot.room);
      if (requestedVersion === undefined) {
        headRevision = snapshot.room.revision;
      }
      version = targetVersion;

      if (schemaLenses && (options?.schema === undefined || shouldProject)) {
        const serverSchema = await getServerSchema();

        if (schema !== serverSchema) {
          const toServerLens = schemaLenses.resolve(schema, serverSchema);

          if (!toServerLens) return null;
          try {
            doc = documentOf(
              translateDocumentWithSchemaLens(doc, toServerLens)
            );
          } catch {
            return null;
          }
          const validator = getSchemaLensGraphValidator(
            schemaLenses,
            serverSchema
          );

          if (validator && !validator.validateDocument(doc)) {
            return null;
          }
          schema = serverSchema;
        }
      }
    }

    let finalDoc = doc;
    let returnedVersion = version;

    if (activeDocLens !== null) {
      const editor = validationEditor ?? createRoomEditor();
      const projected = projectDocumentWithLens(editor, doc, activeDocLens);

      finalDoc = documentOf(projected.document);
      if (
        checkedGrant &&
        !docLensResolved.usedUserLens &&
        projectRead &&
        checkedGrant.access === 'read'
      ) {
        const redacted = projectDocument(editor, finalDoc, checkedGrant);

        if (!redacted.ok) {
          throw redacted.error;
        }
        finalDoc = redacted.document;
      }
      returnedVersion = 0;
    } else if (shouldProjectRead && checkedGrant) {
      const editor = validationEditor ?? createRoomEditor();
      const projected = projectDocument(editor, doc, checkedGrant);

      if (!projected.ok) {
        throw projected.error;
      }
      finalDoc = projected.document;
    } else {
      finalDoc = cloneValue(finalDoc);
    }

    let returnedSchema = schema;

    if (options?.schema !== undefined) {
      if (!schemaLenses) {
        throw new SchemaLensError(
          'no-path',
          'SyncServer.getDocument({ schema }) requires SyncServerOptions.schemaLenses.'
        );
      }
      const targetVersionInfo = schemaLenses.version(options.schema);

      if (!targetVersionInfo) {
        throw new SchemaLensError(
          'missing-version',
          'Requested schema version is not registered in SyncServerOptions.schemaLenses.'
        );
      }
      if (targetVersionInfo.schema !== schema) {
        const lens = schemaLenses.resolve(schema, targetVersionInfo.schema);

        if (!lens) {
          throw new SchemaLensError(
            'no-path',
            `No schema lens path from ${schema} to ${targetVersionInfo.schema}.`
          );
        }
        finalDoc = documentOf(translateDocumentWithSchemaLens(finalDoc, lens));
        const validator = getSchemaLensGraphValidator(
          schemaLenses,
          targetVersionInfo.schema
        );

        if (validator && !validator.validateDocument(finalDoc)) {
          throw new SchemaLensError(
            'invalid-target',
            `Translated document does not conform to requested schema "${targetVersionInfo.id}".`
          );
        }
        returnedSchema = targetVersionInfo.schema;
      }
    }

    const digest = await documentDigestOf(finalDoc, serverClock);

    return Object.freeze({
      digest,
      document: finalDoc,
      epoch,
      ...(shouldProject ? { projected: true as const } : {}),
      ...(!shouldProject && headRevision !== undefined
        ? { revision: headRevision }
        : {}),
      schema: returnedSchema,
      version: returnedVersion,
    });
  };

  const getAuthorizedProjectedDocument = async (
    name: string,
    options?: SyncGetDocumentOptions
  ): Promise<Readonly<{
    document: JsonEditorValue;
    revisionContext: string;
    schema: string;
  }> | null> => {
    const snap = await getDocument(name, options);

    if (!snap) return null;
    const grantKey =
      options && 'grant' in options && options.grant !== undefined
        ? `${
            projectionKey
              ? projectionKey(options.grant, { room: name })
              : options.grant.actor
          }${
            options.grant.scope !== undefined
              ? `\0scope:${JSON.stringify(options.grant.scope)}`
              : ''
          }`
        : 'canonical';

    return {
      document: snap.document,
      revisionContext: `${name}\0${snap.epoch}\0${snap.projected ? 'proj' : 'canon'}\0${grantKey}\0${snap.schema}`,
      schema: snap.schema,
    };
  };

  const getSkeleton: SyncServer<TEditor>['getSkeleton'] = async (
    name,
    options
  ) => {
    const view = await getAuthorizedProjectedDocument(name, options);

    if (!view) return null;
    const indexed = buildIndexedDocumentBlocks(view.document, {
      heightHints: options?.heightHints,
      revisionContext: view.revisionContext,
      schema: view.schema,
    });

    return pageIndexedSkeleton(indexed, {
      limit: options?.limit,
      start: options?.start,
    });
  };

  const getBlocks: SyncServer<TEditor>['getBlocks'] = async (
    name,
    query,
    options
  ) => {
    const view = await getAuthorizedProjectedDocument(name, options);

    if (!view) return null;
    const indexed = buildIndexedDocumentBlocks(view.document, {
      revisionContext: view.revisionContext,
      schema: view.schema,
    });

    return sliceIndexedDocumentBlocks(indexed, query);
  };

  /**
   * Pushes one ephemeral JSON event to live joined peers on this server
   * instance inside the room's serialized turn queue without writing storage.
   */
  const broadcast = async (
    name: string,
    event: SyncRoomEvent,
    match?: SyncBroadcastMatch
  ): Promise<void> => {
    const parsed = readRoomEventFrame(event, SYNC_MAX_EVENT_BYTES);

    if (!parsed) {
      throw new TypeError('Invalid sync room event.');
    }
    if (
      match !== undefined &&
      typeof match !== 'function' &&
      !isPlainObject(match)
    ) {
      throw new TypeError('Invalid sync broadcast matcher.');
    }

    const slot = slots.get(name);

    if (!slot || slot.peers.size === 0) return;

    return enqueueSlotTurn(
      name,
      slot,
      async () => {
        if (slot.peers.size === 0) return;

        let epoch = slot.room?.epoch ?? null;

        if (epoch === null) {
          const stored = await storage.peek(name);

          if (!stored) return;
          ({ epoch } = stored);
          refuseOtherEpochsForEpoch(epoch, slot);
        }

        for (const peer of [...slot.peers]) {
          const now = nowMs();

          if (peer.grant === null || peer.rejoining || !live(peer, now)) {
            continue;
          }
          if (peer.welcomedEpoch !== epoch) continue;
          // Fail closed under lens or projectRead: projected peers only receive room
          // events when the caller supplies an explicit predicate inspecting grant.
          if (
            (peer.lens !== null || isProjectedGrant(peer.grant, name)) &&
            typeof match !== 'function'
          ) {
            continue;
          }

          if (match !== undefined) {
            if (typeof match === 'function') {
              let allowed = false;

              try {
                const verdict: unknown = match(
                  freezeGrantForPredicate(peer.grant),
                  peer.id
                );

                if (
                  (typeof verdict === 'object' ||
                    typeof verdict === 'function') &&
                  verdict !== null &&
                  typeof (verdict as { then?: unknown }).then === 'function'
                ) {
                  void Promise.resolve(verdict).catch(reportError);
                  allowed = false;
                } else {
                  allowed = verdict === true;
                }
              } catch (error: unknown) {
                reportError(error);
                continue;
              }
              if (!allowed) continue;
              if (
                !slot.peers.has(peer) ||
                peer.grant === null ||
                peer.rejoining ||
                !live(peer, nowMs())
              ) {
                continue;
              }
            } else if (!matchesPeer(peer, match)) {
              continue;
            }
          }

          peer.sendRaw(parsed.frame);
        }
      },
      { checkUnload: true, nestedKind: 'control' }
    );
  };

  /**
   * Acquires, renews, or clears (`presence: null`) a durable TTL-leased
   * headless actor presence slot in `SyncStorage` and broadcasts live presence.
   */
  const setPresence = async (
    name: string,
    grant: SyncGrant,
    presence: SyncServerPresenceInput | null,
    options?: SyncServerPresenceOptions
  ): Promise<SyncActorLeaseResult> => {
    const initialNow = nowMs();
    const checkedGrant = readSyncGrant(grant, initialNow, grantReadOptions);

    if (!checkedGrant) {
      throw new TypeError('Invalid or expired sync grant.');
    }

    let leaseId = 'default';
    let expectedGeneration: number | undefined;

    if (options !== undefined) {
      if (!isPlainObject(options)) {
        throw new TypeError('Invalid sync server presence options.');
      }
      if (options.leaseId !== undefined) {
        if (
          typeof options.leaseId !== 'string' ||
          !SERVER_LEASE_ID_PATTERN.test(options.leaseId)
        ) {
          throw new TypeError(
            'SyncServer.setPresence leaseId must be 1 to 64 characters matching [A-Za-z0-9._-].'
          );
        }
        ({ leaseId } = options);
      }
      if (options.expectedGeneration !== undefined) {
        if (
          typeof options.expectedGeneration !== 'number' ||
          !Number.isSafeInteger(options.expectedGeneration) ||
          options.expectedGeneration < 0
        ) {
          throw new RangeError(
            'SyncServer.setPresence expectedGeneration must be a non-negative safe integer.'
          );
        }
        ({ expectedGeneration } = options);
      }
    }

    let parsedSelection: SyncWireSelection | null = null;
    let parsedMeta: SyncPresenceMeta | undefined;
    let parsedPointer: SyncPresencePointer | undefined;
    let parsedViewport: SyncPresenceViewport | undefined;
    let parsedFollowPeerId: string | undefined;
    let parsedReservation: SyncLeaseReservation | undefined;
    let ttlMs = DEFAULT_SERVER_PRESENCE_TTL_MS;
    let requestedVersion: number | undefined;
    let requestedEpoch: string | undefined;

    if (presence !== null) {
      if (!isPlainObject(presence)) {
        throw new TypeError('Invalid sync server presence payload.');
      }
      if (
        presence.selection !== undefined &&
        presence.selection !== null &&
        !isWireSelection(presence.selection)
      ) {
        throw new TypeError('Invalid sync server presence selection.');
      }
      parsedSelection = cloneWireSelection(presence.selection ?? null);

      if (presence.pointer !== undefined) {
        const checkedPointer = readPresencePointer(presence.pointer);

        if (!checkedPointer) {
          throw new TypeError('Invalid sync server presence pointer.');
        }
        parsedPointer = checkedPointer;
      }

      if (presence.viewport !== undefined) {
        const checkedViewport = readPresenceViewport(presence.viewport);

        if (!checkedViewport) {
          throw new TypeError('Invalid sync server presence viewport.');
        }
        parsedViewport = checkedViewport;
      }

      if (presence.followPeerId !== undefined) {
        const checkedFollow = readPresenceFollowPeerId(presence.followPeerId);

        if (!checkedFollow) {
          throw new TypeError('Invalid sync server presence followPeerId.');
        }
        parsedFollowPeerId = checkedFollow;
      }

      if (presence.reservation !== undefined) {
        const checkedReservation = readLeaseReservation(presence.reservation);

        if (!checkedReservation) {
          throw new TypeError('Invalid sync server presence reservation.');
        }
        parsedReservation = checkedReservation;
      }

      if (presence.meta !== undefined) {
        const checkedMeta = readPresenceMeta(presence.meta);

        if (!checkedMeta) {
          throw new TypeError('Invalid or oversized sync presence metadata.');
        }
        parsedMeta = checkedMeta;
      }

      if (presence.ttlMs !== undefined) {
        if (
          typeof presence.ttlMs !== 'number' ||
          !Number.isSafeInteger(presence.ttlMs) ||
          presence.ttlMs < MIN_SERVER_PRESENCE_TTL_MS ||
          presence.ttlMs > MAX_SERVER_PRESENCE_TTL_MS
        ) {
          throw new RangeError(
            `SyncServer.setPresence ttlMs must be an integer between ${MIN_SERVER_PRESENCE_TTL_MS} and ${MAX_SERVER_PRESENCE_TTL_MS}.`
          );
        }
        ({ ttlMs } = presence);
      }

      if (presence.version !== undefined) {
        if (
          typeof presence.version !== 'number' ||
          !Number.isSafeInteger(presence.version) ||
          presence.version < 0
        ) {
          throw new RangeError(
            'SyncServer.setPresence version must be a non-negative safe integer.'
          );
        }
        requestedVersion = presence.version;
      }

      if (presence.epoch !== undefined) {
        if (typeof presence.epoch !== 'string' || presence.epoch.length === 0) {
          throw new TypeError(
            'SyncServer.setPresence epoch must be a non-empty string.'
          );
        }
        requestedEpoch = presence.epoch;
      }
    }

    const peerId = serverPresencePeerIdOf(checkedGrant.actor, leaseId);

    if (parsedFollowPeerId !== undefined && parsedFollowPeerId === peerId) {
      throw new RangeError(
        'SyncServer.setPresence followPeerId cannot equal own lease peer ID.'
      );
    }

    const slot = slotOf(name);

    return enqueueSlotTurn(
      name,
      slot,
      async (): Promise<SyncActorLeaseResult> => {
        const now = nowMs();

        if (presence === null) {
          const removed = await storage.removeActorLease(
            name,
            peerId,
            expectedGeneration
          );

          if (!removed.ok) {
            return {
              actualGeneration: removed.actualGeneration,
              ok: false,
              reason: 'generation',
            };
          }
          const hadCached = removeServerPresenceLease(name, slot, peerId, true);

          if (removed.removed && !hadCached) {
            broadcastPresenceLeavePeer(slot, peerId);
          }

          return { lease: null, ok: true };
        }

        if (isGrantExpired(checkedGrant, now)) {
          throw new TypeError('Invalid or expired sync grant.');
        }

        const expiresAt = Math.min(
          now + ttlMs,
          checkedGrant.expiresAt ?? Number.POSITIVE_INFINITY
        );

        if (expiresAt <= now) {
          throw new TypeError('Invalid or expired sync grant.');
        }

        if (requestedEpoch !== undefined) {
          const peekedRoom = slot.room ? null : await storage.peek(name);
          const loadedEpoch = slot.room?.epoch ?? peekedRoom?.epoch ?? null;

          if (loadedEpoch !== null && requestedEpoch !== loadedEpoch) {
            const currentCached = slot.serverPresence.get(peerId);

            return {
              actualGeneration:
                currentCached && currentCached.expiresAt > now
                  ? currentCached.generation
                  : null,
              ok: false,
              reason: 'epoch',
            };
          }
        }

        const lensResolved = resolveGrantLens(name, checkedGrant);

        if (!lensResolved.ok) {
          throw lensResolved.error;
        }

        const activeLens = lensResolved.lens;
        let effectiveSelection: SyncWireSelection | null = null;
        let effectiveMeta: SyncPresenceMeta | undefined;
        let effectivePointer: SyncPresencePointer | undefined;
        let effectiveViewport: SyncPresenceViewport | undefined;
        let effectiveFollowPeerId: string | undefined;
        let effectiveReservation: SyncLeaseReservation | undefined;
        let expectedLeaseEpoch: string | undefined = requestedEpoch;
        let expectedLeaseRevision: number | undefined;
        let activeLensSnapshot: LensProjectionSnapshot | null = null;
        let callerLensReservation: SyncLeaseReservation | undefined;
        let effectiveVersion: number;

        const currentGeneration = (): number | null => {
          const cached = slot.serverPresence.get(peerId);

          return cached && cached.expiresAt > now ? cached.generation : null;
        };

        if (parsedReservation !== undefined && checkedGrant.access === 'read') {
          return {
            actualGeneration: currentGeneration(),
            ok: false,
            reason: 'grant',
          };
        }

        if (activeLens !== null) {
          if (parsedReservation !== undefined) {
            const internalLens = getInternalEditorLens(activeLens);

            if (
              internalLens.readOnly ||
              internalLens.stages.some(
                (stage) => stage.blocks?.readOnly === true
              )
            ) {
              return {
                actualGeneration: currentGeneration(),
                ok: false,
                reason: 'grant',
              };
            }
          }

          if (parsedSelection !== null || parsedReservation !== undefined) {
            const peeked = await storage.peek(name);

            if (!slot.room) {
              if (!peeked) {
                if (parsedSelection !== null) {
                  throw new TypeError(
                    'SyncServer.setPresence cannot map a projected lens selection on an absent room.'
                  );
                }

                return {
                  actualGeneration: currentGeneration(),
                  ok: false,
                  reason: 'grant',
                };
              }
              try {
                await reloadSlotFromStorage(name, slot, {
                  bringUpPeers: true,
                  forceHydrateLeases: true,
                });
              } catch (error) {
                if (slot.needsReconcile) {
                  await recoverSlotFailClosed(name, slot);
                }
                throw error;
              }
            } else if (
              peeked &&
              (peeked.epoch !== slot.room.epoch ||
                peeked.head !== slot.room.head ||
                peeked.revision !== slot.room.revision)
            ) {
              slot.needsReconcile = true;
              try {
                await reloadSlotFromStorage(name, slot, {
                  bringUpPeers: true,
                  forceHydrateLeases: true,
                });
              } catch (error) {
                if (slot.needsReconcile) {
                  await recoverSlotFailClosed(name, slot);
                }
                throw error;
              }
            }
            if (!slot.room) {
              throw new Error(`Room ${name} failed to load.`);
            }
            if (
              requestedEpoch !== undefined &&
              requestedEpoch !== slot.room.epoch
            ) {
              return {
                actualGeneration: currentGeneration(),
                ok: false,
                reason: 'epoch',
              };
            }
            if (
              parsedSelection !== null &&
              requestedVersion !== undefined &&
              requestedVersion !== slot.room.head
            ) {
              throw new RangeError(
                'SyncServer.setPresence projected selection version does not match current room head.'
              );
            }
            const proj = projectLensForRoom(
              slot.room,
              checkedGrant,
              activeLens
            );

            if (!proj.ok) {
              throw proj.error;
            }
            activeLensSnapshot = proj.snapshot;
            if (parsedSelection !== null) {
              effectiveSelection = mapLensPresenceToCanonical(
                proj.snapshot,
                parsedSelection
              );
            }
            if (parsedReservation !== undefined) {
              if (parsedReservation.blocks) {
                for (const blockId of parsedReservation.blocks) {
                  if (
                    !verifyLensWritableBlock(
                      slot.room.editor,
                      activeLens,
                      proj.snapshot,
                      blockId
                    )
                  ) {
                    return {
                      actualGeneration: currentGeneration(),
                      ok: false,
                      reason: 'grant',
                    };
                  }
                }
              }

              let mappedRanges: readonly SyncLeaseRange[] | undefined;

              if (parsedReservation.ranges) {
                const nextRanges: SyncLeaseRange[] = [];

                for (const range of parsedReservation.ranges) {
                  const verified = verifyLensWritableBlock(
                    slot.room.editor,
                    activeLens,
                    proj.snapshot,
                    range.blockId
                  );

                  if (!verified) {
                    return {
                      actualGeneration: currentGeneration(),
                      ok: false,
                      reason: 'grant',
                    };
                  }
                  const mapped = mapLensReservationRangeToCanonical(
                    proj.snapshot,
                    verified.root,
                    range
                  );

                  if (!mapped) {
                    return {
                      actualGeneration: currentGeneration(),
                      ok: false,
                      reason: 'grant',
                    };
                  }
                  nextRanges.push(mapped);
                }
                mappedRanges = nextRanges;
              }

              effectiveReservation =
                readLeaseReservation({
                  ...(parsedReservation.blocks === undefined
                    ? {}
                    : { blocks: parsedReservation.blocks }),
                  ...(parsedReservation.mode === undefined
                    ? {}
                    : { mode: parsedReservation.mode }),
                  ...(mappedRanges === undefined
                    ? {}
                    : { ranges: mappedRanges }),
                }) ?? undefined;
              if (!effectiveReservation) {
                return {
                  actualGeneration: currentGeneration(),
                  ok: false,
                  reason: 'grant',
                };
              }
              callerLensReservation = parsedReservation;
              // Fence lens reservation authorization atomically against concurrent
              // room resets or edits in storage.putActorLease.
              expectedLeaseEpoch = slot.room.epoch;
              expectedLeaseRevision = slot.room.revision;
            }
            effectiveVersion = slot.room.head;
          } else {
            effectiveSelection = null;
            effectiveVersion = requestedVersion ?? slot.room?.head ?? 0;
          }
          effectiveMeta =
            checkedGrant.access !== 'read' &&
            (effectiveSelection !== null || effectiveReservation !== undefined)
              ? parsedMeta
              : undefined;
          effectivePointer = undefined;
          effectiveViewport = undefined;
          effectiveFollowPeerId = undefined;
        } else if (projectRead && checkedGrant.access === 'read') {
          effectiveSelection = null;
          effectiveMeta = undefined;
          effectivePointer = undefined;
          effectiveViewport = undefined;
          effectiveFollowPeerId = undefined;
          effectiveReservation = undefined;
          effectiveVersion = requestedVersion ?? slot.room?.head ?? 0;
        } else {
          effectiveSelection = parsedSelection;
          effectiveMeta = parsedMeta;
          effectivePointer = parsedPointer;
          effectiveViewport = parsedViewport;
          effectiveFollowPeerId = parsedFollowPeerId;
          effectiveReservation = parsedReservation;
          if (effectiveSelection !== null) {
            const resolvedVersion = requestedVersion ?? slot.room?.head ?? null;

            if (resolvedVersion === null) {
              throw new TypeError(
                'SyncServer.setPresence requires version when selection is non-null on an unloaded room.'
              );
            }
            effectiveVersion = resolvedVersion;
          } else {
            effectiveVersion = requestedVersion ?? slot.room?.head ?? 0;
          }
        }

        const nextPresence: SyncPresencePeerState = {
          actor: checkedGrant.actor,
          ...(effectiveFollowPeerId === undefined
            ? {}
            : { followPeerId: effectiveFollowPeerId }),
          ...(effectiveMeta === undefined ? {} : { meta: effectiveMeta }),
          peer: peerId,
          ...(effectivePointer === undefined
            ? {}
            : { pointer: effectivePointer }),
          ...(effectiveReservation === undefined
            ? {}
            : { reservation: effectiveReservation }),
          selection: effectiveSelection,
          version: effectiveVersion,
          ...(effectiveViewport === undefined
            ? {}
            : { viewport: effectiveViewport }),
        };
        const storedEpoch = requestedEpoch ?? slot.room?.epoch ?? null;
        const putResult = await storage.putActorLease(name, {
          actor: checkedGrant.actor,
          epoch: storedEpoch,
          ...(expectedLeaseEpoch === undefined
            ? {}
            : { expectedEpoch: expectedLeaseEpoch }),
          ...(expectedGeneration === undefined ? {} : { expectedGeneration }),
          ...(expectedLeaseRevision === undefined
            ? {}
            : { expectedRevision: expectedLeaseRevision }),
          expiresAt,
          leaseId,
          maxLeases: maxActorLeases,
          now,
          peer: peerId,
          presence: nextPresence,
          ...(effectiveReservation === undefined
            ? {}
            : { reservation: effectiveReservation }),
          ttlMs,
        });

        if (!putResult.ok) {
          if (putResult.reason === 'limit') {
            throw new RangeError(
              `SyncServer.setPresence supports at most ${maxActorLeases} active leases per room.`
            );
          }
          if (putResult.reason === 'conflict') {
            const lensSnap = activeLensSnapshot;
            const conflicts: readonly SyncLeaseConflict[] =
              lensSnap === null
                ? putResult.conflicts
                : Object.freeze(
                    putResult.conflicts.map((conflict) => {
                      if (!conflict.ranges || conflict.ranges.length === 0) {
                        return conflict;
                      }
                      const blockSet = conflict.blocks
                        ? new Set(conflict.blocks)
                        : new Set<string>();
                      const lensRanges: SyncLeaseRange[] = [];

                      for (const range of conflict.ranges) {
                        const projected = mapCanonicalReservationRangeToLens(
                          lensSnap,
                          range
                        );

                        if (projected.maskedOnly) {
                          blockSet.add(range.blockId);
                        } else {
                          lensRanges.push(...projected.ranges);
                        }
                      }

                      const blocks =
                        blockSet.size > 0
                          ? Object.freeze([...blockSet].sort())
                          : undefined;

                      return Object.freeze({
                        actor: conflict.actor,
                        ...(blocks === undefined ? {} : { blocks }),
                        expiresAt: conflict.expiresAt,
                        leaseId: conflict.leaseId,
                        peer: conflict.peer,
                        ...(lensRanges.length > 0
                          ? { ranges: Object.freeze(lensRanges) }
                          : {}),
                      });
                    })
                  );

            return {
              actualGeneration: putResult.actualGeneration,
              conflicts,
              ok: false,
              reason: 'conflict',
            };
          }
          if (putResult.reason === 'epoch') {
            return {
              actualGeneration: putResult.actualGeneration,
              ok: false,
              reason: 'epoch',
            };
          }

          return {
            actualGeneration: putResult.actualGeneration,
            ok: false,
            reason: 'generation',
          };
        }

        const existing = slot.serverPresence.get(peerId);

        if (existing) existing.timer?.();

        const nextLease: ServerPresenceLease = {
          actor: putResult.lease.actor,
          epoch: putResult.lease.epoch,
          expiresAt: putResult.lease.expiresAt,
          generation: putResult.lease.generation,
          peer: putResult.lease.peer,
          presence: putResult.lease.presence,
          renewedAt: putResult.lease.renewedAt,
        };

        slot.serverPresence.set(peerId, nextLease);
        armServerLeaseTimer(name, slot, nextLease, now);
        void hostHooks?.onLeaseDeadline?.(name, nextLease.expiresAt);
        broadcastPresenceToAll(slot, nextLease.presence);

        if (
          activeLensSnapshot !== null &&
          callerLensReservation !== undefined
        ) {
          return {
            lease: Object.freeze({
              ...putResult.lease,
              presence: Object.freeze({
                ...putResult.lease.presence,
                reservation: callerLensReservation,
              }),
              reservation: callerLensReservation,
            }),
            ok: true,
          };
        }

        return { lease: putResult.lease, ok: true };
      },
      { checkUnload: true, nestedKind: 'control' }
    );
  };

  const listActorLeases = (name: string): Promise<readonly SyncActorLease[]> =>
    storage.listActorLeases(name, nowMs());

  const listOutbox = (
    name: string,
    options?: SyncOutboxListOptions
  ): Promise<readonly OutboxIntent[]> =>
    storage.listOutbox(name, {
      ...options,
      now: options?.now ?? nowMs(),
    });

  const claimOutbox = async (
    name: string,
    options: SyncOutboxClaimOptions
  ): Promise<readonly ClaimedOutboxIntent[]> => {
    const sink = getAttachedTelemetrySink(server);
    const startMs = sink ? sink.now() : 0;
    let statusByte: 0 | 1 = 0;
    let claimedCount = 0;

    try {
      const claimed = await storage.claimOutbox(name, {
        ...options,
        now: options.now ?? nowMs(),
      });

      claimedCount = claimed.length;
      if (sink && claimedCount > 0) {
        sink.countWorkByIndex(
          TELEMETRY_WORK_COUNTER_INDEX.outboxIntentsClaimed,
          claimedCount
        );
      }

      if (claimed.length > 0) {
        await hostHooks?.onOutboxDeadline?.(name, claimed[0].claimExpiresAt);
      }

      return claimed;
    } catch (error) {
      statusByte = 1;
      throw error;
    } finally {
      if (sink) {
        sink.recordSpanFast(
          TelemetryOp.OutboxClaim,
          startMs,
          sink.now(),
          statusByte,
          claimedCount,
          0,
          0
        );
      }
    }
  };

  const ackOutbox = async (
    name: string,
    options: SyncOutboxAckOptions
  ): Promise<SyncOutboxAckResult> => {
    const sink = getAttachedTelemetrySink(server);
    const startMs = sink ? sink.now() : 0;
    let statusByte: 0 | 1 = 0;

    try {
      return await storage.ackOutbox(name, {
        ...options,
        now: options.now ?? nowMs(),
      });
    } catch (error) {
      statusByte = 1;
      throw error;
    } finally {
      if (sink) {
        sink.recordSpanFast(
          TelemetryOp.OutboxAck,
          startMs,
          sink.now(),
          statusByte,
          1,
          0,
          0
        );
      }
    }
  };

  const nackOutbox = async (
    name: string,
    options: SyncOutboxNackOptions
  ): Promise<SyncOutboxNackResult> => {
    const sink = getAttachedTelemetrySink(server);
    const startMs = sink ? sink.now() : 0;
    let statusByte: 0 | 1 = 0;

    try {
      const result = await storage.nackOutbox(name, {
        ...options,
        now: options.now ?? nowMs(),
      });

      if (result.nextAttemptAt !== null) {
        await hostHooks?.onOutboxDeadline?.(name, result.nextAttemptAt);
      }

      return result;
    } catch (error) {
      statusByte = 1;
      throw error;
    } finally {
      if (sink) {
        sink.recordSpanFast(
          TelemetryOp.OutboxNack,
          startMs,
          sink.now(),
          statusByte,
          1,
          0,
          0
        );
      }
    }
  };

  const replayDeadLetter = async (
    name: string,
    options?: SyncOutboxReplayOptions
  ): Promise<SyncOutboxReplayResult> => {
    const result = await storage.replayDeadLetter(name, {
      ...options,
      now: options?.now ?? nowMs(),
    });

    if (result.replayed.length > 0) {
      await hostHooks?.onOutboxPending?.(name);
    }

    return result;
  };

  const discardDeadLetter = (
    name: string,
    options?: SyncOutboxDiscardOptions
  ): Promise<SyncOutboxDiscardResult> =>
    storage.discardDeadLetter(name, {
      ...options,
      now: options?.now ?? nowMs(),
    });

  const nextOutboxDeadline = (
    name: string,
    now?: number
  ): Promise<number | null> => storage.nextOutboxDeadline(name, now ?? nowMs());

  const listOutboxRooms = (limit?: number): Promise<readonly string[]> =>
    storage.listOutboxRooms(nowMs(), limit);

  const getProjectionCursor = (
    name: string,
    consumer: string
  ): Promise<SyncProjectionCursor | null> =>
    storage.getProjectionCursor(name, consumer);

  const commitProjectionCursor = (
    name: string,
    consumer: string,
    cursorUpdate: SyncProjectionCursorCommit
  ): Promise<SyncProjectionCursorCommitResult> =>
    storage.commitProjectionCursor(name, consumer, cursorUpdate);

  const readProjectionDelta = async (
    name: string,
    consumer: string,
    options?: Readonly<{ limit?: number }>
  ): Promise<SyncProjectionDelta | null> => {
    const read = await storage.readProjectionDelta(name, consumer, options);

    if (!read) return null;
    if (read.kind !== 'snapshot') return read;

    const { baseValue } = replayEntries(
      name,
      read.checkpoint,
      read.entries,
      read.version
    );

    return {
      cursor: read.cursor,
      document: documentOf(baseValue),
      epoch: read.epoch,
      floor: read.floor,
      kind: 'snapshot',
      room: read.room,
      ...(read.schema === undefined ? {} : { schema: read.schema }),
      version: read.version,
    };
  };

  hostHooks?.registerPruner?.((name, now) => {
    const slot = slotOf(name);

    return enqueueSlotTurn(
      name,
      slot,
      async () => {
        await pruneRoomActorLeases(name, slot, now, true);
      },
      { checkUnload: true, nestedKind: 'control', touchIdle: false }
    );
  });

  const applyHoldRecord = async (
    name: string,
    record: LegalHoldExtensionRecord | LegalHoldRecord | LegalHoldReleaseRecord,
    _options?: Readonly<{ now?: number }>
  ): Promise<ComplianceLedger> => {
    const { appendComplianceEntry, listComplianceEntries } = storage;

    if (!appendComplianceEntry || !listComplianceEntries) {
      throw new Error(
        'SyncStorage does not support WORM compliance ledger operations (appendComplianceEntry/listComplianceEntries).'
      );
    }
    const slot = slotOf(name);

    return enqueueSlotTurn(
      name,
      slot,
      async () => {
        const appended = await appendComplianceEntry(name, record, {
          ...(configuredHoldTrustRoots
            ? { trustRoots: configuredHoldTrustRoots }
            : {}),
        });

        if (!appended.ok) {
          throw new Error(
            `WORM legal hold rejected for room "${name}": ${appended.message}`
          );
        }
        const entries = await listComplianceEntries(name);

        return buildComplianceLedger(name, entries);
      },
      { checkUnload: false, nestedKind: 'write' }
    );
  };

  const listComplianceLedger = async (
    name: string,
    options?: Readonly<{ signer?: SigningInput }>
  ): Promise<ComplianceLedger> => {
    const entries = storage.listComplianceEntries
      ? await storage.listComplianceEntries(name)
      : [];

    return buildComplianceLedger(name, entries, options?.signer);
  };

  const cryptoShred = async (
    name: string,
    options: SyncServerCryptoShredOptions
  ): Promise<ErasureCertificate> => {
    if (options.allowPlaintextPurge !== true) {
      throw new Error(
        `SyncServer room "${name}" stores plaintext checkpoints without shreddable DEKs; pass allowPlaintextPurge: true for storage-purge or use E2EE BlindRelay cryptographic erasure.`
      );
    }
    const { appendComplianceEntry, listComplianceEntries } = storage;

    if (!appendComplianceEntry || !listComplianceEntries) {
      throw new Error(
        'SyncStorage does not support WORM compliance ledger operations.'
      );
    }
    const slot = slotOf(name);

    return enqueueSlotTurn(
      name,
      slot,
      async () => {
        const now = options.now ?? nowMs();
        const [entriesBefore, priorRoom] = await Promise.all([
          listComplianceEntries(name),
          storage.peek(name),
        ]);
        const effectiveNow = entriesBefore.reduce(
          (max, entry) => Math.max(max, complianceEntryTimestamp(entry)),
          now
        );
        const holdStates = [...materializeHoldStates(entriesBefore).values()];
        const holdTarget = {
          docId: name,
          ...(priorRoom ? { epochId: priorRoom.epoch } : {}),
          room: name,
        };
        const currentClockHoldCheck = evaluateActiveLegalHolds(
          holdStates,
          holdTarget,
          { highWaterAt: now, now }
        );
        const highWaterHoldCheck = evaluateActiveLegalHolds(
          holdStates,
          holdTarget,
          { highWaterAt: effectiveNow, now: effectiveNow }
        );
        const blockingHoldIds = [
          ...new Set([
            ...currentClockHoldCheck.blockingHoldIds,
            ...highWaterHoldCheck.blockingHoldIds,
          ]),
        ].sort();

        if (blockingHoldIds.length > 0) {
          throw new Error(
            `Cannot erase room "${name}" while active WORM legal hold(s) [${blockingHoldIds.join(', ')}] are in effect.`
          );
        }
        const [ledgerBefore, destroyedDigest] = await Promise.all([
          buildComplianceLedger(name, entriesBefore),
          computeDestroyedKeyDigest({
            epoch: priorRoom?.epoch ?? null,
            head: priorRoom?.head ?? 0,
            method: 'storage-purge',
            room: name,
          }),
        ]);
        const cert = await issueErasureCertificate({
          basis: options.basis ?? 'gdpr-art-17',
          destroyedKeyDigests: [destroyedDigest],
          erasedAt: effectiveNow,
          ledgerHeadHash: ledgerBefore.headHash,
          method: 'storage-purge',
          ...(options.reason !== undefined ? { reason: options.reason } : {}),
          replicaScope: 'local-replica',
          ...(priorRoom ? { shreddedEpochIds: [priorRoom.epoch] } : {}),
          signer: options.signer,
          target: {
            docId: name,
            ...(priorRoom ? { epochIds: [priorRoom.epoch] } : {}),
            room: name,
            scope: 'room',
          },
        });

        await resetEpochInTurn(name, slot, {
          at: effectiveNow,
          ...(priorRoom
            ? {
                expected: {
                  epoch: priorRoom.epoch,
                  head: priorRoom.head,
                  revision: priorRoom.revision,
                },
              }
            : {}),
        });

        const appended = await appendComplianceEntry(name, cert);

        if (!appended.ok) {
          throw new Error(
            `Failed to record erasure certificate for room "${name}": ${appended.message}`
          );
        }

        return cert;
      },
      { checkUnload: true, nestedKind: 'write' }
    );
  };

  const exportEDiscoveryManifest = async (
    name: string,
    options: SyncServerEDiscoveryOptions
  ): Promise<EDiscoveryManifest> => {
    const entries = storage.listComplianceEntries
      ? await storage.listComplianceEntries(name)
      : [];
    const complianceLedger = await buildComplianceLedger(
      name,
      entries,
      options.signer
    );
    let canonicalDocumentDigest: string | undefined;
    let roomVersion: number | undefined;

    if (options.includeDocument !== false) {
      const snap = await storage.readSnapshot(name);

      if (snap) {
        const { baseValue } = replayEntries(
          name,
          snap.checkpoint,
          snap.entries,
          snap.room.head
        );

        canonicalDocumentDigest = await documentDigestOf(documentOf(baseValue));
        roomVersion = snap.room.head;
      }
    }

    return createEDiscoveryManifest({
      ...(options.caseRef !== undefined ? { caseRef: options.caseRef } : {}),
      complianceLedger,
      documents: [
        {
          ...(options.auditChainHeadHash !== undefined
            ? { auditHeadHash: options.auditChainHeadHash }
            : {}),
          ...(canonicalDocumentDigest !== undefined
            ? { canonicalDocumentDigest }
            : {}),
          docId: name,
          ...(roomVersion !== undefined ? { roomVersion } : {}),
        },
      ],
      ...(options.now !== undefined ? { exportedAt: options.now } : {}),
      matterId: options.matterId ?? name,
      signer: options.signer,
    });
  };

  const applyFederated = (
    name: string,
    input: SyncServerApplyFederatedInput
  ): Promise<SyncServerApplyFederatedResult> => {
    const slot = slotOf(name);

    return enqueueSlotTurn(
      name,
      slot,
      async (): Promise<SyncServerApplyFederatedResult> => {
        const room = slot.room
          ? await prepareSlotRoom(name, slot, slot.room)
          : await reloadSlotFromStorage(name, slot, {
              bringUpPeers: false,
              forceHydrateLeases: true,
            });

        if (
          room.epoch !== input.expected.epoch ||
          room.head !== input.expected.version
        ) {
          return Object.freeze({
            epoch: room.epoch,
            status: 'stale' as const,
            version: room.head,
          });
        }

        const priorTurn = await storage.turnReceipt(
          room.name,
          room.epoch,
          SYNC_FEDERATION_ORIGIN,
          input.idempotencyKey
        );

        if (priorTurn) {
          return Object.freeze({
            epoch: room.epoch,
            status: 'duplicate' as const,
            version: room.head,
          });
        }

        const targetDoc = cloneValue(documentOf(input.document));
        const roomEditor: AnyEditor = room.editor;

        roomEditor.read.schema.assertDocument(targetDoc);

        const currentDoc = documentOf(room.value);

        if (sameDocument(currentDoc, targetDoc)) {
          return Object.freeze({
            epoch: room.epoch,
            status: 'noop' as const,
            version: room.head,
          });
        }

        const isSetValued = schemaSetValuedResolver(
          getCompiledEditorSchema(getEditorRuntimeOwner(room.editor))
        );
        const change = documentChangeBetween(
          currentDoc,
          withValueRecords({ ...targetDoc }, getValueRecords(targetDoc)),
          {
            isSetValued,
            preserveElementIds: true,
          }
        );
        const published = change.toJSON();
        const bytes = utf8ByteLength(JSON.stringify(published));
        const writer = `federation:${input.regionId}`;
        const version = room.head + 1;
        const seq = version;
        const at = nowMs();
        const digest = sha256HexSync(
          canonicalJsonString({
            change: published,
            epoch: room.epoch,
            idempotencyKey: input.idempotencyKey,
            version,
            writer,
          })
        );
        const owners = seedOwnersOf(
          room.authored.claimsIn(targetDoc),
          room.authored.decidedIn(targetDoc)
        );
        const targetIds = collectAllValueElementIds(targetDoc);
        const currentIds = collectAllValueElementIds(currentDoc);
        const restoredIds: string[] = [];

        for (const id of targetIds) {
          if (!currentIds.has(id)) restoredIds.push(id);
        }

        const settleResult = await withUncertainStorageWrite(slot, () =>
          storage.settle(room.name, {
            checkpoint: { document: targetDoc },
            entry: {
              at,
              bytes,
              change: published,
              hopDepth: 0,
              origin: SYNC_FEDERATION_ORIGIN,
              principal: SYNC_FEDERATION_ORIGIN,
              seq,
              version,
              writer,
            },
            expected: {
              epoch: room.epoch,
              head: room.head,
              revision: room.revision,
            },
            mark: { actor: SYNC_FEDERATION_ORIGIN, writer },
            owners,
            receipt: {
              digest,
              key: { epoch: room.epoch, seq, writer },
              status: 'accepted',
              version,
            },
            ...(restoredIds.length > 0 ? { restoredIds } : {}),
            ...(input.scopes && input.scopes.length > 0
              ? { scopes: input.scopes }
              : {}),
            turnIdempotencyKey: {
              actor: SYNC_FEDERATION_ORIGIN,
              key: input.idempotencyKey,
            },
          })
        );

        if (!settleResult.ok) {
          if (settleResult.reason === 'duplicate') {
            return Object.freeze({
              epoch: room.epoch,
              status: 'duplicate' as const,
              version: room.head,
            });
          }
          slot.room = null;
          const actual =
            settleResult.reason === 'conflict' ? settleResult.actual : null;

          return Object.freeze({
            epoch: actual?.epoch ?? room.epoch,
            status: 'stale' as const,
            version: actual?.head ?? room.head,
          });
        }

        room.floor = settleResult.floor;
        room.revision = settleResult.revision;
        room.head = version;
        room.headEntry = { change: published, seq, version, writer };
        room.value = targetDoc;
        room.checkpointed = version;
        room.logged = 0;
        renewEditor(room);

        emitSettled({
          actor: SYNC_FEDERATION_ORIGIN,
          at,
          change: published,
          epoch: room.epoch,
          hopDepth: 0,
          origin: SYNC_FEDERATION_ORIGIN,
          principal: SYNC_FEDERATION_ORIGIN,
          revision: room.revision,
          room: room.name,
          seq,
          source: 'server',
          status: 'accepted',
          version,
          writer,
        });

        await bringUp(room, slot);

        return Object.freeze({
          epoch: room.epoch,
          revision: room.revision,
          status: 'applied' as const,
          version: room.head,
        });
      },
      { nestedKind: 'write' }
    );
  };

  const applyFederatedErasure = async (
    name: string,
    certificate: ErasureCertificate,
    erasureOptions?: SyncServerApplyFederatedErasureOptions
  ): Promise<SyncServerApplyFederatedErasureResult> => {
    if (!storage.appendComplianceEntry || !storage.listComplianceEntries) {
      return Object.freeze({
        reason:
          'SyncStorage does not support WORM compliance ledger operations.',
        status: 'invalid' as const,
      });
    }
    const verified = await verifyErasureCertificate(certificate, {
      ...(erasureOptions?.erasureTrustRoots !== undefined
        ? { trustRoots: erasureOptions.erasureTrustRoots }
        : {}),
    });

    if (!verified.ok) {
      return Object.freeze({
        reason: verified.reason,
        status: 'invalid' as const,
      });
    }
    const entriesBefore = await storage.listComplianceEntries(name);

    if (
      entriesBefore.some(
        (entry) =>
          entry.kind === 'erasure-certificate' &&
          entry.certificateId === certificate.certificateId
      )
    ) {
      return Object.freeze({ status: 'already-applied' as const });
    }
    const now = erasureOptions?.now ?? nowMs();
    const holdCheck = evaluateActiveLegalHolds(
      materializeHoldStates(entriesBefore).values(),
      { docId: name, room: name },
      { highWaterAt: now, now }
    );

    if (holdCheck.held) {
      const blockingHoldIds = Object.freeze([...holdCheck.blockingHoldIds]);
      const conflict: SpoliationConflict = Object.freeze({
        certificateId: certificate.certificateId,
        holdId: blockingHoldIds[0] ?? 'unknown',
        kind: 'wall-clock-spoliation' as const,
        reason: `Inbound erasure certificate "${certificate.certificateId}" blocked by active WORM legal hold(s) [${blockingHoldIds.join(', ')}].`,
      });

      return Object.freeze({
        blockingHoldIds,
        conflict,
        status: 'spoliation-conflict' as const,
      });
    }

    await resetEpoch(name);

    const appended = await storage.appendComplianceEntry(name, certificate);

    if (!appended.ok) {
      return Object.freeze({
        reason: appended.message,
        status: 'invalid' as const,
      });
    }

    return Object.freeze({ status: 'applied' as const });
  };

  const server: SyncServer<TEditor> = {
    ackOutbox,
    applyFederated,
    applyFederatedErasure,
    applyHoldRecord,
    broadcast,
    claimOutbox,
    commitProjectionCursor,
    connect,
    cryptoShred,
    discardDeadLetter,
    disconnect,
    exportEDiscoveryManifest,
    getBlocks,
    getDocument,
    getSkeleton,
    getProjectionCursor,
    listActorLeases,
    listComplianceLedger,
    listOutbox,
    listOutboxRooms,
    listPeers,
    nackOutbox,
    nextOutboxDeadline,
    readProjectionDelta,
    replayDeadLetter,
    resetEpoch,
    run,
    setPresence,
    update,
    updateGrant,
  };

  registerTelemetryHost(server);

  return server;
};
