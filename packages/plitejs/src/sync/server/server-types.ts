import type {
  DocumentChange,
  DocumentChangeJson,
} from '../../core/change/document-change';
import type { DocumentSetPropertyResolver } from '../../core/change/root-change';
import type { JsonEditorValue } from '../../core/change/tokens';
import type { GridSchemaSpec } from '../../core/change/v4/grid';
import type { LensProjectionSnapshot } from '../../core/lens-runtime';
import type { MutationBudget } from '../../core/mutation-budget';
import type { ElementIdMint } from '../../core/reserved-element-id';
import type { SensitivityLattice } from '../../core/sensitivity';
import type {
  EditorTriggerContext,
  OutboxIntentDraft,
  TriggerDefinition,
} from '../../core/trigger';
import type {
  AnyEditor,
  Editor,
  EditorCommitChanged,
  EditorUpdateTransaction,
  EditorView,
  Value,
} from '../../interfaces/editor';
import type { EditorLens } from '../../interfaces/lens';
import type {
  EditorSchemaIdentity,
  NamedEditorSchemaIdentity,
} from '../../interfaces/schema';
import type { SchemaLensGraph } from '../../interfaces/schema-lens';
import type { WireCreditPool } from '../wire/chunking';
import type { ErasureBasis, ErasureCertificate } from '../wire/crypto-shred';
import type { DidKey, SigningInput } from '../wire/did-key';
import type {
  ComplianceLedger,
  EDiscoveryManifest,
  SpoliationConflict,
} from '../wire/ediscovery';
import type {
  LegalHoldExtensionRecord,
  LegalHoldRecord,
  LegalHoldReleaseRecord,
} from '../wire/legal-hold';
import type {
  SyncLeaseConflict,
  SyncLeaseReservation,
  SyncPresenceMeta,
  SyncPresencePeerState,
  SyncPresencePointer,
  SyncPresenceViewport,
  SyncWireSelection,
} from '../wire/presence';
import type {
  SyncDocumentSnapshot,
  SyncEntry,
  SyncReceipt,
  SyncRoomEvent,
  SyncServerMessage,
  SyncSubmitRefusal,
} from '../wire/protocol';
import type {
  DocumentBlockBatch,
  DocumentBlockQuery,
  DocumentSkeleton,
} from '../wire/skeleton';
import type { SyncClock } from '../wire/transport';
import type { SyncAuthored, SyncGrant, SyncJudgeView, SyncStep } from './grant';
import type {
  ChangeOwner,
  ClaimedOutboxIntent,
  OutboxIntent,
  ScopeRecord,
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
  SyncStorage,
} from './storage';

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

export type SyncServerUpdateTransaction<TEditor extends AnyEditor> =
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
  /**
   * Explicitly permits an inbound erasure certificate without configured `erasureTrustRoots`.
   * Fail-closed by default.
   */
  allowUntrustedErasure?: boolean;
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

export type Peer = {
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

export type LoadedRoom = {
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

export type ServerPresenceLease = {
  actor: string;
  epoch: string | null;
  expiresAt: number;
  generation: number;
  peer: string;
  presence: SyncPresencePeerState;
  renewedAt: number;
  timer?: () => void;
};

export type Slot = {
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

export type Member = Readonly<{
  epoch: string;
  grant: SyncGrant;
  schema: string;
}>;

declare const coveredByGrant: unique symbol;

export type CoveredStep = SyncStep &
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

export type Admission =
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

export type RoomHistoryResult = Readonly<{
  baseValue: JsonEditorValue;
  gap: ReadonlyArray<Readonly<{ change: DocumentChange; writer: string }>>;
  nativeBaseSchema?: string;
  nativeBaseValue?: JsonEditorValue;
}>;

export type TranslateDocResult =
  | Readonly<{ document: JsonEditorValue; ok: true }>
  | Readonly<{ ok: false }>;

export type ResolveGrantLensResult =
  | Readonly<{ lens: EditorLens | null; ok: true; usedUserLens: boolean }>
  | Readonly<{ error: unknown; ok: false }>;

export type ProjectLensForRoomResult =
  | Readonly<{
      document: JsonEditorValue;
      ok: true;
      snapshot: LensProjectionSnapshot;
    }>
  | Readonly<{ error: unknown; ok: false }>;
