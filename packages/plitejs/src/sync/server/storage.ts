import type { DocumentChangeJson } from '../../core/change/document-change';
import type { JsonEditorValue } from '../../core/change/tokens';
import type { SyncWireContract } from '../../core/sync-wire-schema';
import type { EditorSchemaIdentity } from '../../interfaces/schema';
import type { ErasureCertificate } from '../wire/crypto-shred';
import type { DidKey } from '../wire/did-key';
import {
  type ComplianceLedgerEntry,
  complianceEntryTimestamp,
  materializeHoldStates,
} from '../wire/ediscovery';
import { validateHoldTransition } from '../wire/legal-hold-eval';
import {
  doLeaseReservationsConflict,
  reservationConflictsWithBlocks,
  type SyncLeaseConflict,
  type SyncLeaseReservation,
  type SyncPresencePeerState,
} from '../wire/presence';
import type { SyncEntry } from '../wire/protocol';
import type {
  ClaimedOutboxIntent,
  OutboxIntent,
  OutboxIntentInput,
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
} from './outbox-types';

export * from './outbox-types';

export {
  complianceEntryTimestamp,
  materializeHoldStates,
  validateHoldTransition,
  type ComplianceLedgerEntry,
};

export {
  readLeaseReservation,
  type SyncLeaseConflict,
  type SyncLeaseReservation,
  type SyncPresencePeerState,
} from '../wire/presence';

/** Strips `reservation` from `presence` so durable storage persists it once in the `reservation` column. */
export const stripPresenceReservation = (
  presence: SyncPresencePeerState
): SyncPresencePeerState => {
  if (presence.reservation === undefined) return presence;
  const { reservation: _dropped, ...rest } = presence;

  return rest;
};

/** Composes a stored `reservation` onto a lease's `presence` snapshot. */
export const composeLeasePresence = (
  presence: SyncPresencePeerState,
  reservation: SyncLeaseReservation | undefined
): SyncPresencePeerState =>
  reservation === undefined
    ? stripPresenceReservation(presence)
    : { ...stripPresenceReservation(presence), reservation };

/** Computes sorted intersection-only conflicts against active leases in compatible epochs. */
export const collectLeaseReservationConflicts = (
  activeLeases: readonly SyncActorLease[],
  input: Readonly<{
    epoch: string | null;
    now: number;
    peer: string;
    reservation: SyncLeaseReservation;
  }>
): readonly SyncLeaseConflict[] => {
  const conflicts: SyncLeaseConflict[] = [];

  for (const other of activeLeases) {
    if (other.peer === input.peer || other.expiresAt <= input.now) continue;
    if (
      input.epoch !== null &&
      other.epoch !== null &&
      other.epoch !== input.epoch
    ) {
      continue;
    }
    const overlap = doLeaseReservationsConflict(
      other.reservation,
      input.reservation
    );

    if (!overlap) continue;
    conflicts.push(
      Object.freeze({
        actor: other.actor,
        ...(overlap.blocks === undefined ? {} : { blocks: overlap.blocks }),
        expiresAt: other.expiresAt,
        leaseId: other.leaseId,
        peer: other.peer,
        ...(overlap.ranges === undefined ? {} : { ranges: overlap.ranges }),
      })
    );
  }

  conflicts.sort((left, right) =>
    left.peer < right.peer ? -1 : left.peer > right.peer ? 1 : 0
  );

  return Object.freeze(conflicts);
};

/** Checks whether any active exclusive lease of another peer conflicts with `blocks`. */
export const hasConflictingReservationForBlocks = (
  activeLeases: readonly SyncActorLease[],
  check: Readonly<{
    blocks: readonly string[];
    epoch: string;
    excludePeer?: string;
    now: number;
  }>
): boolean => {
  if (check.blocks.length === 0) return false;

  const blockSet = new Set(check.blocks);

  for (const lease of activeLeases) {
    if (lease.expiresAt <= check.now) continue;
    if (check.excludePeer !== undefined && lease.peer === check.excludePeer) {
      continue;
    }
    if (lease.epoch !== null && lease.epoch !== check.epoch) continue;
    if (reservationConflictsWithBlocks(lease.reservation, blockSet)) {
      return true;
    }
  }

  return false;
};

/** Logged sync entry persisted with its server commit timestamp `at` and optional provenance. */
export type StoredEntry = SyncEntry &
  Readonly<{
    at: number;
    entryMeta?: Readonly<Record<string, unknown>>;
    hopDepth?: number;
    origin?: string;
    principal?: string;
  }>;

/** The room's document after the entry at `version`, written at `at`. */
export type Checkpoint = Readonly<{
  at: number;
  document: JsonEditorValue;
  version: number;
}>;

/** Metadata for one stored checkpoint without loading its document payload. */
export type CheckpointMeta = Readonly<{
  at: number;
  version: number;
}>;

/** Composite idempotency key identifying one submitted batch in a room epoch. */
export type ReceiptKey = Readonly<{
  epoch: string;
  seq: number;
  writer: string;
}>;

/** Persisted settlement receipt returned on duplicate or retried submits. */
export type StoredReceipt = Readonly<{
  digest: string;
  key: ReceiptKey;
  /** The change the room appended, when its bytes differ from the batch. */
  published?: DocumentChangeJson;
  status: 'accepted' | 'satisfied';
  txId?: string;
  version: number;
}>;

/** Binds a writer to the actor whose batch it first settled. */
export type WriterMark = Readonly<{ actor: string; writer: string }>;

/** Immutable binding from an authored change ID to the author who first claimed it. */
export type ChangeOwner = Readonly<{ author: string | null; change: string }>;

/**
 * Durable allocation scope watermark. Once `writer` is bound (or `null` for an
 * initial-load scope), it never changes; `maxCounter` advances monotonically
 * and is never compacted.
 */
export type ScopeRecord = Readonly<{
  maxCounter: number;
  scope: string;
  writer: string | null;
}>;

/**
 * Durable record of a deleted or joined-away element ID, used to authorize
 * undo/take-back restores. Compacted at `version <= floor` and bounded by
 * `DELETED_IDS_MAX_ROWS` and `DELETED_IDS_MAX_BYTES`.
 */
export type DeletedIdRecord = Readonly<{
  deletedBy: string;
  id: string;
  kind: 'joined' | 'removed';
  nodeHash: string | null;
  targetId: string | null;
  version: number;
}>;

/** Durable per-consumer document projection watermark stored in `SyncStorage`. */
export type SyncProjectionCursor = Readonly<{
  consumer: string;
  epoch: string;
  meta?: Readonly<Record<string, unknown>>;
  room: string;
  schema?: string;
  updatedAt: number;
  version: number;
}>;

/** Atomic storage read for a projection consumer (snapshot carries checkpoint + tail entries). */
export type StoredProjectionRead =
  | Readonly<{
      cursor: SyncProjectionCursor;
      epoch: string;
      kind: 'up-to-date';
      room: string;
      schema?: string;
      version: number;
    }>
  | Readonly<{
      cursor: SyncProjectionCursor;
      entries: readonly StoredEntry[];
      epoch: string;
      fromVersion: number;
      hasMore: boolean;
      kind: 'delta';
      room: string;
      schema?: string;
      toVersion: number;
    }>
  | Readonly<{
      checkpoint: Checkpoint;
      cursor: SyncProjectionCursor | null;
      entries: readonly StoredEntry[];
      epoch: string;
      floor: number;
      kind: 'snapshot';
      room: string;
      schema?: string;
      version: number;
    }>;

/** Atomic incremental read-model feed or snapshot fallback for a projection consumer. */
export type SyncProjectionDelta =
  | Readonly<{
      cursor: SyncProjectionCursor;
      epoch: string;
      kind: 'up-to-date';
      room: string;
      schema?: string;
      version: number;
    }>
  | Readonly<{
      cursor: SyncProjectionCursor;
      entries: readonly StoredEntry[];
      epoch: string;
      fromVersion: number;
      hasMore: boolean;
      kind: 'delta';
      room: string;
      schema?: string;
      toVersion: number;
    }>
  | Readonly<{
      cursor: SyncProjectionCursor | null;
      document: JsonEditorValue;
      epoch: string;
      floor: number;
      kind: 'snapshot';
      room: string;
      schema?: string;
      version: number;
    }>;

/** CAS-fenced monotonic update for a durable projection cursor. */
export type SyncProjectionCursorCommit = Readonly<{
  epoch: string;
  expectedEpoch?: string;
  expectedSchema?: string;
  expectedVersion?: number;
  meta?: Readonly<Record<string, unknown>>;
  schema?: string;
  version: number;
}>;

/** Outcome of advancing a durable projection cursor. */
export type SyncProjectionCursorCommitResult =
  | Readonly<{ cursor: SyncProjectionCursor; ok: true }>
  | Readonly<{
      actual: SyncProjectionCursor | null;
      ok: false;
      reason: 'ahead' | 'epoch' | 'regressed' | 'stale';
    }>;

/** Durable TTL-leased headless actor presence record with monotonic fencing generation. */
export type SyncActorLease = Readonly<{
  acquiredAt: number;
  actor: string;
  epoch: string | null;
  expiresAt: number;
  generation: number;
  leaseId: string;
  peer: string;
  presence: SyncPresencePeerState;
  renewedAt: number;
  reservation?: SyncLeaseReservation;
  ttlMs: number;
}>;

/** Storage input for acquiring, renewing, or taking over a durable actor lease. */
export type SyncActorLeasePutInput = Readonly<{
  actor: string;
  epoch: string | null;
  /** Optional room epoch verified atomically under storage lock. */
  expectedEpoch?: string;
  expectedGeneration?: number;
  /** Optional room revision verified atomically under storage lock (requires `expectedEpoch`). */
  expectedRevision?: number;
  expiresAt: number;
  leaseId: string;
  maxLeases: number;
  now: number;
  peer: string;
  presence: SyncPresencePeerState;
  /** Optional soft block/range reservation persisted in the dedicated reservation column. */
  reservation?: SyncLeaseReservation;
  ttlMs: number;
}>;

/** Outcome of `SyncStorage.putActorLease`. */
export type SyncActorLeasePutResult =
  | Readonly<{ lease: SyncActorLease; ok: true }>
  | Readonly<{
      actualGeneration: number | null;
      conflicts: readonly SyncLeaseConflict[];
      ok: false;
      reason: 'conflict';
    }>
  | Readonly<{
      actualGeneration: number | null;
      ok: false;
      reason: 'epoch' | 'generation' | 'limit';
    }>;

/** Outcome of `SyncStorage.removeActorLease`. */
export type SyncActorLeaseRemoveResult =
  | Readonly<{ ok: true; removed: boolean }>
  | Readonly<{
      actualGeneration: number | null;
      ok: false;
      reason: 'generation';
    }>;

/** Lease ownership fence verified atomically inside `SyncStorage.settle`. */
export type ExpectedActorLease = Readonly<{
  generation: number;
  now: number;
  peer: string;
}>;

/** Durable turn receipt returned when an idempotency key hits a prior settlement. */
export type StoredTurnReceipt = Readonly<{
  outbox: readonly OutboxIntent[];
  receipt: StoredReceipt;
  revision: number;
}>;

/** Optional row and byte caps for retained deleted-ID and outbox records in sync storage. */
export type SyncStorageLimits = Readonly<{
  maxDeadLetterBytes?: number;
  maxDeadLetterRows?: number;
  maxDeletedIdBytes?: number;
  maxDeletedIdRows?: number;
  maxOutboxBytes?: number;
  maxOutboxRows?: number;
}>;

export const DELETED_IDS_MAX_ROWS = 64_000;
export const DELETED_IDS_MAX_BYTES = 4 * 1024 * 1024;
export const PROJECTION_DEFAULT_LIMIT = 256;
export const PROJECTION_MAX_LIMIT = 1000;

const utf8Encoder = new TextEncoder();

export const deletedIdRecordBytes = (record: DeletedIdRecord): number =>
  utf8Encoder.encode(record.id).length +
  record.kind.length +
  (record.nodeHash ? utf8Encoder.encode(record.nodeHash).length : 0) +
  (record.targetId ? utf8Encoder.encode(record.targetId).length : 0) +
  utf8Encoder.encode(record.deletedBy).length +
  64;

export const outboxIntentBytes = (
  intent: Pick<
    OutboxIntentInput,
    | 'actor'
    | 'epoch'
    | 'idempotencyKey'
    | 'origin'
    | 'principal'
    | 'topic'
    | 'trigger'
    | 'txId'
  >,
  payloadBytes: number
): number =>
  payloadBytes +
  utf8Encoder.encode(intent.topic).length +
  utf8Encoder.encode(intent.idempotencyKey).length +
  utf8Encoder.encode(intent.origin).length +
  utf8Encoder.encode(intent.actor).length +
  utf8Encoder.encode(intent.principal).length +
  utf8Encoder.encode(intent.epoch).length +
  (intent.trigger ? utf8Encoder.encode(intent.trigger).length : 0) +
  (intent.txId ? utf8Encoder.encode(intent.txId).length : 0) +
  96;

/** Expected durable room state for compare-and-swap mutations. */
export type SyncStorageExpected = Readonly<{
  epoch: string;
  head: number;
  revision: number;
}>;

/** Returned when a CAS-fenced storage mutation observed a newer or missing room state. */
export type SyncStorageConflict = Readonly<{
  actual: StoredRoom | null;
  ok: false;
  reason?: 'conflict';
}>;

/** Optional opt-in soft reservation conflict check verified atomically inside `SyncStorage.settle`. */
export type ExpectedReservationCheck = Readonly<{
  blocks: readonly string[];
  excludePeer?: string;
  now: number;
}>;

/** Outcome of an atomic `SyncStorage.settle` transaction. */
export type SyncSettleResult =
  | Readonly<{
      compactionSkipped?: 'legal-hold';
      floor: number;
      ok: true;
      outbox: readonly OutboxIntent[];
      revision: number;
    }>
  | Readonly<{ actual: StoredRoom | null; ok: false; reason: 'conflict' }>
  | Readonly<{
      actualGeneration: number | null;
      ok: false;
      reason: 'lease';
    }>
  | Readonly<{ ok: false; reason: 'reservation' }>
  | Readonly<{
      ok: false;
      outbox: readonly OutboxIntent[];
      reason: 'duplicate';
      receipt: StoredReceipt;
      revision: number;
    }>
  | Readonly<{ ok: false; reason: 'outbox-limit' }>;

/** Outcome of an atomic `SyncStorage.updateSchema` or `SyncStorage.reset` transaction. */
export type SyncRoomUpdateResult =
  | Readonly<{ alreadyApplied?: true; ok: true; room: StoredRoom }>
  | Readonly<{
      blockingHoldIds: readonly string[];
      ok: false;
      reason: 'legal-hold';
    }>
  | SyncStorageConflict;

/** Result of atomically appending a compliance ledger entry in `SyncStorage`. */
export type SyncComplianceAppendResult =
  | Readonly<{ entry: ComplianceLedgerEntry; ok: true; sequence: number }>
  | Readonly<{ message: string; ok: false; reason: 'worm-violation' }>;

/** In-place schema promotion payload committed under CAS. */
export type SyncSchemaUpdate = Readonly<{
  expected: SyncStorageExpected;
  expectedSchema: string;
  rules: number;
  schema: string;
  schemaIdentity: EditorSchemaIdentity;
  upgradeVersion: number;
  wireContract?: SyncWireContract | null;
}>;

/** Initial room payload written when creating a room that storage has not seen before. */
export type SyncStorageInit = Readonly<{
  checkpoint: Checkpoint;
  /** Optional `ErasureCertificate` committed atomically with `reset` (idempotent by `certificateId`). */
  complianceEntry?: ErasureCertificate;
  /** Optional caller clock evaluated alongside the monotonic ledger high-water inside `reset`. */
  holdEvalAt?: number;
  owners: () => readonly ChangeOwner[];
  rules: number;
  schema: string;
  schemaIdentity: EditorSchemaIdentity;
  scopes?: () => readonly ScopeRecord[];
  wireContract?: SyncWireContract | null;
}>;

/** Generation-fenced remapped soft reservation written atomically inside `settle`. */
export type RemappedLeaseReservation = Readonly<{
  generation: number;
  peer: string;
  reservation: SyncLeaseReservation | null;
}>;

/** Atomic batch settlement payload committed in one storage transaction. */
export type Settlement = Readonly<{
  expected: SyncStorageExpected;
  expectedLease?: ExpectedActorLease;
  mark: WriterMark;
  outbox?: readonly OutboxIntentInput[];
  remappedReservations?: readonly RemappedLeaseReservation[];
  reservationCheck?: ExpectedReservationCheck;
  turnIdempotencyKey?: Readonly<{ actor: string; key: string }>;
}> &
  (
    | Readonly<{
        /**
         * The document after `entry`, saved as the checkpoint at its version
         * and time. When `compactThrough` is set, storage advances `floor` to
         * the newest checkpoint at or below `compactThrough`, drops entries and
         * deleted IDs at or below the new floor, and clears `receipts.published`
         * at or below the new floor while keeping every receipt key, mark,
         * change owner, allocation scope, outbox intent, and projection cursor.
         */
        checkpoint?: Readonly<{
          compactThrough?: number;
          document: JsonEditorValue;
        }>;
        deletedIds?: readonly DeletedIdRecord[];
        entry: StoredEntry & Readonly<{ bytes: number }>;
        owners: readonly ChangeOwner[];
        receipt: StoredReceipt & Readonly<{ status: 'accepted' }>;
        restoredIds?: readonly string[];
        scopes?: readonly ScopeRecord[];
      }>
    | Readonly<{
        checkpoint?: undefined;
        deletedIds?: undefined;
        entry?: undefined;
        owners?: undefined;
        receipt: StoredReceipt & Readonly<{ status: 'satisfied' }>;
        restoredIds?: undefined;
        scopes?: undefined;
      }>
  );

/** Durable metadata header for a stored sync room. */
export type StoredRoom = Readonly<{
  epoch: string;
  /** Entries after `floor` are kept; compaction dropped the rest. */
  floor: number;
  head: number;
  /** Monotonic durable mutation counter incremented on every settle and schema update. */
  revision: number;
  rules: number;
  schema: string;
  /** True when a legacy stored row still holds pre-cutover schema boundaries (fail closed). */
  hasLegacySchemaBoundaries?: boolean;
  schemaIdentity: EditorSchemaIdentity | null;
  /** Set when a non-null persisted `schema_identity` row failed validation (fail closed). */
  schemaIdentityState?: 'corrupt';
  /** Version fence below which pre-upgrade bases are rejected as expired. */
  upgradeVersion: number;
  /** Persisted live-sync wire contract for directional same-version wake promotion. */
  wireContract?: SyncWireContract | null;
  /**
   * Non-current wire contract state persisted in storage:
   * - `'legacy-v5'`: verified pre-compaction v5 wire contract normalized into `wireContract`.
   * - `'unrecognized'`: non-null persisted `wire_contract` that failed validation (fail closed).
   */
  wireContractState?: 'legacy-v5' | 'unrecognized';
}>;

/** Consistent room header, checkpoint, bounded contiguous log, and logged bytes read in one transaction. */
export type StoredSnapshot = Readonly<{
  checkpoint: Checkpoint;
  entries: readonly StoredEntry[];
  logged: number;
  room: StoredRoom;
}>;

/**
 * A room's durable state. `settle`, `updateSchema`, and `reset` are atomic
 * compare-and-swap transactions fenced by `{ epoch, head, revision }`, and
 * `readSnapshot` / `readProjectionDelta` read consistent state in one
 * transaction. Storage never overwrites a stored writer mark, receipt, change
 * owner, or scope writer; outbox rows, outbox sequence/dedup state, projection
 * cursors, and the monotonic lease generation counter survive `reset`.
 */
export type SyncStorage = Readonly<{
  /** Acknowledges claimed outbox rows matching `{ consumer, claimToken }` with an unexpired claim. */
  ackOutbox: (
    room: string,
    options: SyncOutboxAckOptions
  ) => Promise<SyncOutboxAckResult>;
  /** Atomically validates and appends a WORM legal hold or erasure entry to `room`'s compliance ledger. */
  appendComplianceEntry?: (
    room: string,
    input: ComplianceLedgerEntry,
    options?: Readonly<{ trustRoots?: readonly DidKey[] }>
  ) => Promise<SyncComplianceAppendResult>;
  /** The newest checkpoint at or below `version`. */
  checkpoint: (room: string, version: number) => Promise<Checkpoint | null>;
  /**
   * Metadata (`{ at, version }`) of the newest checkpoint at or below `version`
   * and of every later checkpoint, oldest first. It reads no document.
   */
  checkpoints: (
    room: string,
    version: number
  ) => Promise<readonly CheckpointMeta[]>;
  /** Atomically claims pending, unacked, expired-or-unclaimed outbox rows with a visibility lease. */
  claimOutbox: (
    room: string,
    options: SyncOutboxClaimOptions
  ) => Promise<readonly ClaimedOutboxIntent[]>;
  /** Monotonically advances a durable projection cursor under CAS. */
  commitProjectionCursor: (
    room: string,
    consumer: string,
    update: SyncProjectionCursorCommit
  ) => Promise<SyncProjectionCursorCommitResult>;
  /** Stored deleted-ID records for `ids` that are still retained. */
  deletedIds: (
    room: string,
    ids: readonly string[]
  ) => Promise<readonly DeletedIdRecord[]>;
  /** Permanently deletes quarantined dead-letter intents while preserving dedup keys. */
  discardDeadLetter: (
    room: string,
    options?: SyncOutboxDiscardOptions
  ) => Promise<SyncOutboxDiscardResult>;
  /**
   * The entries after `version` (and at or below `throughVersion` when given),
   * oldest first.
   */
  entries: (
    room: string,
    version: number,
    throughVersion?: number
  ) => Promise<readonly StoredEntry[]>;
  /** Reads a durable projection cursor without creating a room. */
  getProjectionCursor: (
    room: string,
    consumer: string
  ) => Promise<SyncProjectionCursor | null>;
  /**
   * The highest settled `seq` for `writer` in the room's current epoch, or 0
   * when none is stored.
   */
  lastSeq: (room: string, writer: string) => Promise<number>;
  /** Lists non-expired durable headless actor leases for `room` without creating a room. */
  listActorLeases: (
    room: string,
    now?: number
  ) => Promise<readonly SyncActorLease[]>;
  /** Lists persisted WORM compliance ledger entries for `room` in sequence order. */
  listComplianceEntries?: (
    room: string
  ) => Promise<readonly ComplianceLedgerEntry[]>;
  /** Lists outbox intents for `room` (never exposing live claim tokens) without creating a room. */
  listOutbox: (
    room: string,
    options?: SyncOutboxListOptions
  ) => Promise<readonly OutboxIntent[]>;
  /** Lists distinct room names that have at least one claimable outbox intent. */
  listOutboxRooms: (now?: number, limit?: number) => Promise<readonly string[]>;
  /**
   * The stored room. A room storage has never held is created with a new
   * epoch, `schema`, `schemaIdentity`, `rules`, `revision = 0`, `upgradeVersion`,
   * its first checkpoint, the owners `owners` returns and the scopes `scopes`
   * returns; a stored room ignores `create` and never calls `owners` or `scopes`.
   */
  load: (room: string, create: SyncStorageInit) => Promise<StoredRoom>;
  /**
   * The sum of the `bytes` stored with the entries after `version`. It reads
   * every one of them, so a room asks it only from its newest checkpoint,
   * whose later entries the room's checkpoint rule keeps under its read bound.
   */
  logged: (room: string, version: number) => Promise<number>;
  mark: (room: string, writer: string) => Promise<WriterMark | null>;
  /** Negatively acknowledges claimed outbox intents, scheduling retry backoff or dead-letter quarantine. */
  nackOutbox: (
    room: string,
    options: SyncOutboxNackOptions
  ) => Promise<SyncOutboxNackResult>;
  /** Earliest `expiresAt` among active actor leases for `room`, or `null` when none exist. */
  nextLeaseDeadline: (room: string) => Promise<number | null>;
  /**
   * Earliest wake timestamp for live outbox work in `room`: `now` when any
   * intent is claimable or an expired exhausted lease needs quarantine, else
   * the minimum future `nextAttemptAt` / `claimExpiresAt`, else `null`.
   */
  nextOutboxDeadline: (room: string, now?: number) => Promise<number | null>;
  owners: (
    room: string,
    changes: readonly string[]
  ) => Promise<readonly ChangeOwner[]>;
  /** Reads the stored room header without creating a room if absent. */
  peek: (room: string) => Promise<StoredRoom | null>;
  /** Deletes expired actor leases (`expiresAt <= now`) for `room` and returns the pruned peer IDs. */
  pruneActorLeases: (room: string, now: number) => Promise<readonly string[]>;
  /** Acquires, renews, or takes over a durable actor lease with room-level monotonic generation. */
  putActorLease: (
    room: string,
    input: SyncActorLeasePutInput
  ) => Promise<SyncActorLeasePutResult>;
  /**
   * The oldest version at or above the floor whose later entries hold at most
   * `limit` bytes, or the floor when every entry fits. It reads the entries'
   * `bytes` newest first and stops once their sum passes `limit`, so
   * `logged(version) <= limit` holds exactly when `version >= reach(limit)`.
   */
  reach: (room: string, limit: number) => Promise<number>;
  /**
   * Atomically reads a projection consumer's cursor together with either
   * `up-to-date`, incremental `delta` entries, or a `snapshot` fallback when
   * no cursor exists, `epoch` changed, or `cursor.version < floor`. Returns
   * `null` if the room does not exist.
   */
  readProjectionDelta: (
    room: string,
    consumer: string,
    options?: Readonly<{ limit?: number }>
  ) => Promise<StoredProjectionRead | null>;
  /**
   * Atomically reads the room header, the newest checkpoint at or below
   * `version ?? room.head`, all entries in `(checkpoint.version, target]`, and
   * the byte count after that checkpoint. Returns `null` if the room does not
   * exist or `version` falls outside `[floor, head]`.
   */
  readSnapshot: (
    room: string,
    version?: number
  ) => Promise<StoredSnapshot | null>;
  receipt: (room: string, key: ReceiptKey) => Promise<StoredReceipt | null>;
  /** Removes a durable actor lease, optionally fenced by `expectedGeneration`. */
  removeActorLease: (
    room: string,
    peer: string,
    expectedGeneration?: number
  ) => Promise<SyncActorLeaseRemoveResult>;
  /** Replays quarantined dead-letter intents back to `'pending'` with fresh attempt budgets. */
  replayDeadLetter: (
    room: string,
    options?: SyncOutboxReplayOptions
  ) => Promise<SyncOutboxReplayResult>;
  /**
   * Atomically wipes the room's document/oplog state and initializes a fresh
   * epoch with `create`. Outbox rows, outbox counters/dedup keys, projection
   * cursors, and the monotonic lease generation counter survive `reset`; active
   * actor leases for the room are cleared. When `expected` is given, fails with
   * a conflict unless the stored room matches `{ epoch, head, revision }`.
   */
  reset: (
    room: string,
    create: SyncStorageInit,
    expected?: SyncStorageExpected
  ) => Promise<SyncRoomUpdateResult>;
  /** Stored allocation scopes for `scopes`. */
  scopes: (
    room: string,
    scopes: readonly string[]
  ) => Promise<readonly ScopeRecord[]>;
  /**
   * Atomically verifies turn idempotency, `expectedLease`, `expected` CAS state,
   * immutable mark/receipt bindings, and outbox payload/capacity rules before
   * mutating anything, commits the settlement and outbox intents, advances
   * `revision`, and returns the new `floor`, `revision`, and committed `outbox`
   * intents or a discriminated refusal.
   */
  settle: (room: string, settlement: Settlement) => Promise<SyncSettleResult>;
  /** Looks up a durable turn idempotency receipt for `(room, epoch, actor, idempotencyKey)`. */
  turnReceipt: (
    room: string,
    epoch: string,
    actor: string,
    idempotencyKey: string
  ) => Promise<StoredTurnReceipt | null>;
  /**
   * Atomically updates a room's schema metadata in place under CAS, advancing
   * `revision` without wiping history or changing `epoch`.
   */
  updateSchema: (
    room: string,
    update: SyncSchemaUpdate
  ) => Promise<SyncRoomUpdateResult>;
}>;
