import { cloneValue } from '../../core/clone';
import {
  computeComplianceHighWater,
  evaluateDualClockLegalHolds,
} from '../wire/compliance-ledger';
import {
  type ComplianceLedgerEntry,
  collectLeaseReservationConflicts,
  complianceEntryTimestamp,
  composeLeasePresence,
  computeOutboxBackoffMs,
  OUTBOX_DEFAULT_MAX_ATTEMPTS,
  type OutboxBackoffPolicy,
  type OutboxIntentInput,
  stripPresenceReservation,
  type StoredRoom,
  type SyncActorLease,
  type SyncActorLeasePutInput,
  type SyncActorLeasePutResult,
  type SyncOutboxNackEntry,
  type SyncProjectionCursor,
  type SyncProjectionCursorCommit,
  type SyncProjectionCursorCommitResult,
  type SyncSchemaBoundary,
} from './storage';
import { utf8ByteLength } from './storage-helpers';

/** Row snapshot passed into `decideOutboxNackItem`. */
export type OutboxNackRowSnapshot = Readonly<{
  ackedAt: number | null;
  attempts: number;
  bytes: number;
  claimExpiresAt: number | null;
  claimToken: string | null;
  consumer: string | null;
  deadLetterGeneration: number;
  deadLetteredAt: number | null;
  lastError: string | null;
  maxAttempts: number;
  seq: number;
}>;

/** Normalized item from `normalizeOutboxNack`. */
export type OutboxNackNormalizedItem =
  | Readonly<{ error: string | null; kind: 'dead-letter'; seq: number }>
  | Readonly<{
      countAttempt: boolean;
      error: string | null;
      kind: 'retry';
      retryAfterMs?: number;
      seq: number;
    }>;

/** Pure transition computed by `decideOutboxNackItem`. */
export type OutboxNackDecision =
  | Readonly<{ entry: SyncOutboxNackEntry; outcome: 'rejected' }>
  | Readonly<{
      attempts: number;
      deadLetterGeneration: number;
      entry: SyncOutboxNackEntry;
      lastError: string | null;
      nextBytes: number;
      outcome: 'dead-lettered';
    }>
  | Readonly<{
      attempts: number;
      entry: SyncOutboxNackEntry;
      lastError: string | null;
      nextAttemptAt: number;
      nextBytes: number;
      outcome: 'retried';
    }>;

/** Extracts every epoch ID referenced by an optional `ComplianceLedgerEntry` erasure certificate. */
export const extractComplianceTargetEpochIds = (
  entry: ComplianceLedgerEntry | undefined
): readonly string[] => {
  if (!entry || entry.kind !== 'erasure-certificate') return [];

  return [
    ...new Set([...entry.shreddedEpochIds, ...(entry.target.epochIds ?? [])]),
  ];
};

/** Evaluates active WORM legal holds for `room` without mutating any state. */
export const evaluateComplianceHoldsForRoom = (
  entries: readonly ComplianceLedgerEntry[],
  room: string,
  epochId: string | undefined,
  at: number,
  persistedHighWater = 0,
  extraEpochIds?: readonly string[]
): Readonly<{ blockingHoldIds: readonly string[]; held: boolean }> => {
  const epochIds: string[] = [];

  if (epochId !== undefined) epochIds.push(epochId);
  if (extraEpochIds) {
    for (const id of extraEpochIds) epochIds.push(id);
  }
  const result = evaluateDualClockLegalHolds(
    entries,
    {
      docId: room,
      ...(epochIds.length > 0 ? { epochIds } : {}),
      room,
    },
    {
      now: at,
      persistedHighWater,
    }
  );

  return {
    blockingHoldIds: result.blockingHoldIds,
    held: result.held,
  };
};

/** Computes whether a compliance entry should be atomically appended during `reset`. */
export const decideResetComplianceAppend = (
  existingEntries: readonly ComplianceLedgerEntry[],
  entry: ComplianceLedgerEntry | undefined,
  persistedHighWater = 0
): Readonly<{
  recordedAt: number;
  sequence: number;
}> | null => {
  if (!entry) return null;
  const alreadyPresent =
    entry.kind === 'erasure-certificate' &&
    existingEntries.some(
      (e) =>
        e.kind === 'erasure-certificate' &&
        e.certificateId === entry.certificateId
    );

  if (alreadyPresent) return null;
  const highWater = computeComplianceHighWater(
    existingEntries,
    persistedHighWater
  );

  return {
    recordedAt: Math.max(highWater, complianceEntryTimestamp(entry)),
    sequence: existingEntries.length + 1,
  };
};

/** Deterministic timestamp used to evaluate expired exhausted outbox rows during `settle`. */
export const computeSettleQuarantineNow = (
  entryAt: number | undefined,
  intents: ReadonlyArray<Readonly<{ intent: OutboxIntentInput }>>
): number => {
  let settleNow = entryAt ?? 0;

  for (const item of intents) {
    if (item.intent.at > settleNow) settleNow = item.intent.at;
  }

  return settleNow;
};

/** Returns true when an unacked row's claim has expired at `now` and its attempt budget is exhausted. */
export const isOutboxRowQuarantinable = (
  row: Readonly<{
    ackedAt: number | null;
    attempts: number;
    claimExpiresAt: number | null;
    deadLetteredAt: number | null;
    maxAttempts: number;
  }>,
  now: number
): boolean =>
  now > 0 &&
  row.ackedAt === null &&
  row.deadLetteredAt === null &&
  row.claimExpiresAt !== null &&
  row.claimExpiresAt <= now &&
  row.attempts >= row.maxAttempts;

/** Checks whether adding `toInsert` would exceed unacked outbox row or byte limits. */
export const exceedsOutboxCapacity = (
  liveUnackedRows: number,
  liveUnackedBytes: number,
  toInsert: ReadonlyArray<Readonly<{ bytes: number }>>,
  maxOutboxRows: number,
  maxOutboxBytes: number
): boolean => {
  let addedBytes = 0;

  for (const item of toInsert) addedBytes += item.bytes;

  return (
    liveUnackedRows + toInsert.length > maxOutboxRows ||
    liveUnackedBytes + addedBytes > maxOutboxBytes
  );
};

/** Pure state transition for one item inside `SyncStorage.nackOutbox`. */
export const decideOutboxNackItem = (
  row: OutboxNackRowSnapshot | null,
  item: OutboxNackNormalizedItem,
  consumer: string,
  claimToken: string,
  now: number,
  backoff?: OutboxBackoffPolicy
): OutboxNackDecision => {
  if (
    !row ||
    row.ackedAt !== null ||
    row.deadLetteredAt !== null ||
    row.consumer !== consumer ||
    row.claimToken !== claimToken ||
    row.claimExpiresAt === null ||
    row.claimExpiresAt <= now
  ) {
    return {
      entry: { outcome: 'rejected', seq: item.seq },
      outcome: 'rejected',
    };
  }

  const prevErrBytes = row.lastError ? utf8ByteLength(row.lastError) : 0;
  const nextErrBytes = item.error ? utf8ByteLength(item.error) : 0;
  const nextBytes = Math.max(0, row.bytes + (nextErrBytes - prevErrBytes));
  const maxAttempts = row.maxAttempts ?? OUTBOX_DEFAULT_MAX_ATTEMPTS;

  if (item.kind === 'dead-letter') {
    const nextGen = row.deadLetterGeneration + 1;

    return {
      attempts: row.attempts,
      deadLetterGeneration: nextGen,
      entry: {
        attemptCount: row.attempts,
        deadLetterGeneration: nextGen,
        maxAttempts,
        outcome: 'dead-lettered',
        seq: row.seq,
      },
      lastError: item.error,
      nextBytes,
      outcome: 'dead-lettered',
    };
  }

  const effectiveAttempts = item.countAttempt
    ? row.attempts
    : Math.max(0, row.attempts - 1);

  if (item.countAttempt && effectiveAttempts >= maxAttempts) {
    const nextGen = row.deadLetterGeneration + 1;

    return {
      attempts: effectiveAttempts,
      deadLetterGeneration: nextGen,
      entry: {
        attemptCount: effectiveAttempts,
        deadLetterGeneration: nextGen,
        maxAttempts,
        outcome: 'dead-lettered',
        seq: row.seq,
      },
      lastError: item.error,
      nextBytes,
      outcome: 'dead-lettered',
    };
  }

  const delayMs =
    item.retryAfterMs ??
    computeOutboxBackoffMs(Math.max(1, effectiveAttempts), backoff);
  const nextAttemptAt = now + delayMs;

  return {
    attempts: effectiveAttempts,
    entry: {
      attemptCount: effectiveAttempts,
      maxAttempts,
      nextAttemptAt,
      outcome: 'retried',
      seq: row.seq,
    },
    lastError: item.error,
    nextAttemptAt,
    nextBytes,
    outcome: 'retried',
  };
};

/** Pure validation and transition plan for `SyncStorage.putActorLease`. */
export const decideActorLeasePut = (
  activeLeases: readonly SyncActorLease[],
  currentRoom: Pick<StoredRoom, 'epoch' | 'revision'> | null,
  input: SyncActorLeasePutInput
):
  | Readonly<{ ok: false; result: SyncActorLeasePutResult }>
  | Readonly<{
      acquiredAt: number;
      existing: SyncActorLease | null;
      isRenewal: boolean;
      ok: true;
      storedPresence: ReturnType<typeof stripPresenceReservation>;
      storedReservation: SyncActorLease['reservation'];
      ttlMs: number;
    }> => {
  const existing =
    activeLeases.find((lease) => lease.peer === input.peer) ?? null;

  if (
    input.expectedEpoch !== undefined ||
    input.expectedRevision !== undefined
  ) {
    if (input.expectedRevision !== undefined) {
      if (
        !currentRoom ||
        currentRoom.epoch !== input.expectedEpoch ||
        currentRoom.revision !== input.expectedRevision
      ) {
        return {
          ok: false,
          result: {
            actualGeneration: existing?.generation ?? null,
            ok: false,
            reason: 'epoch',
          },
        };
      }
    } else if (currentRoom && currentRoom.epoch !== input.expectedEpoch) {
      return {
        ok: false,
        result: {
          actualGeneration: existing?.generation ?? null,
          ok: false,
          reason: 'epoch',
        },
      };
    }
  }

  if (input.expectedGeneration !== undefined) {
    if (input.expectedGeneration === 0) {
      if (existing !== null) {
        return {
          ok: false,
          result: {
            actualGeneration: existing.generation,
            ok: false,
            reason: 'generation',
          },
        };
      }
    } else if (
      existing === null ||
      existing.generation !== input.expectedGeneration
    ) {
      return {
        ok: false,
        result: {
          actualGeneration: existing?.generation ?? null,
          ok: false,
          reason: 'generation',
        },
      };
    }
  }

  if (input.reservation !== undefined) {
    const conflicts = collectLeaseReservationConflicts(activeLeases, {
      epoch: input.epoch,
      now: input.now,
      peer: input.peer,
      reservation: input.reservation,
    });

    if (conflicts.length > 0) {
      return {
        ok: false,
        result: {
          actualGeneration: existing?.generation ?? null,
          conflicts,
          ok: false,
          reason: 'conflict',
        },
      };
    }
  }

  if (!existing && activeLeases.length >= input.maxLeases) {
    return {
      ok: false,
      result: { actualGeneration: null, ok: false, reason: 'limit' },
    };
  }

  const isRenewal = existing !== null && input.expectedGeneration !== undefined;

  return {
    acquiredAt: isRenewal ? existing.acquiredAt : input.now,
    existing,
    isRenewal,
    ok: true,
    storedPresence: stripPresenceReservation(input.presence),
    storedReservation:
      input.reservation === undefined
        ? undefined
        : cloneValue(input.reservation),
    ttlMs: Math.max(0, input.expiresAt - input.now),
  };
};

/** Constructs the public `SyncActorLease` returned after committing a lease put. */
export const buildCommittedActorLease = (
  input: SyncActorLeasePutInput,
  plan: Readonly<{
    acquiredAt: number;
    storedPresence: ReturnType<typeof stripPresenceReservation>;
    storedReservation: SyncActorLease['reservation'];
    ttlMs: number;
  }>,
  generation: number
): SyncActorLease => ({
  acquiredAt: plan.acquiredAt,
  actor: input.actor,
  epoch: input.epoch,
  expiresAt: input.expiresAt,
  generation,
  leaseId: input.leaseId,
  peer: input.peer,
  presence: composeLeasePresence(
    cloneValue(plan.storedPresence),
    plan.storedReservation
  ),
  renewedAt: input.now,
  ...(plan.storedReservation === undefined
    ? {}
    : { reservation: plan.storedReservation }),
  ttlMs: plan.ttlMs,
});

/** Pure CAS validation for `SyncStorage.commitProjectionCursor`. */
export const decideProjectionCursorCommit = (
  room: Pick<StoredRoom, 'epoch' | 'head' | 'schema'> | null,
  existing: SyncProjectionCursor | null,
  update: SyncProjectionCursorCommit
):
  | Readonly<{ nextSchema: string | undefined; ok: true }>
  | Readonly<{ ok: false; result: SyncProjectionCursorCommitResult }> => {
  if (!room || room.epoch !== update.epoch) {
    return {
      ok: false,
      result: { actual: existing, ok: false, reason: 'epoch' },
    };
  }
  if (
    !Number.isSafeInteger(update.version) ||
    update.version < 0 ||
    update.version > room.head
  ) {
    return {
      ok: false,
      result: { actual: existing, ok: false, reason: 'ahead' },
    };
  }
  if (
    update.expectedEpoch !== undefined &&
    (existing?.epoch ?? null) !== update.expectedEpoch
  ) {
    return {
      ok: false,
      result: { actual: existing, ok: false, reason: 'stale' },
    };
  }
  if (
    update.expectedVersion !== undefined &&
    (existing?.version ?? null) !== update.expectedVersion
  ) {
    return {
      ok: false,
      result: { actual: existing, ok: false, reason: 'stale' },
    };
  }
  if (
    update.expectedSchema !== undefined &&
    room.schema !== update.expectedSchema
  ) {
    return {
      ok: false,
      result: { actual: existing, ok: false, reason: 'stale' },
    };
  }
  const nextSchema = update.schema ?? update.expectedSchema;

  if (
    existing &&
    existing.epoch === update.epoch &&
    (existing.schema === undefined ||
      existing.schema === (nextSchema ?? room.schema)) &&
    update.version < existing.version
  ) {
    return {
      ok: false,
      result: { actual: existing, ok: false, reason: 'regressed' },
    };
  }

  return { nextSchema, ok: true };
};

/** Row snapshot used by `matchesOutboxDeadLetterRow` and `decideOutboxReplayRow`. */
export type OutboxDeadLetterRowSnapshot = Readonly<{
  bytes?: number;
  deadLetterGeneration: number;
  deadLetteredAt: number | null;
  epoch: string;
  lastError?: string | null;
  maxAttempts?: number | null;
  replayedCount?: number | null;
  seq: number;
  topic: string;
}>;

/** Shared filter predicate for `SyncStorage.discardDeadLetter` and `replayDeadLetter`. */
export const matchesOutboxDeadLetterRow = (
  row: Pick<
    OutboxDeadLetterRowSnapshot,
    'deadLetterGeneration' | 'deadLetteredAt' | 'epoch' | 'topic'
  > | null,
  filter: Readonly<{
    deadLetterGeneration?: number;
    epoch: string | null;
    topicSet: ReadonlySet<string> | null;
  }>
): boolean =>
  row !== null &&
  row.deadLetteredAt !== null &&
  (filter.deadLetterGeneration === undefined ||
    row.deadLetterGeneration === filter.deadLetterGeneration) &&
  (filter.epoch === null || row.epoch === filter.epoch) &&
  (filter.topicSet === null || filter.topicSet.has(row.topic));

/** Pure capacity and transition plan for reviving one dead-lettered outbox row. */
export const decideOutboxReplayRow = (
  row: Readonly<{
    bytes: number;
    lastError: string | null;
    maxAttempts: number | null;
    replayedCount: number | null;
  }>,
  limits: Readonly<{
    liveBytes: number;
    liveRows: number;
    maxAttemptsOverride: number | undefined;
    maxOutboxBytes: number;
    maxOutboxRows: number;
  }>
):
  | Readonly<{ ok: false }>
  | Readonly<{
      nextBytes: number;
      nextMaxAttempts: number;
      nextReplayedCount: number;
      ok: true;
    }> => {
  const prevErrBytes = row.lastError ? utf8ByteLength(row.lastError) : 0;
  const nextBytes = Math.max(0, row.bytes - prevErrBytes);

  if (
    limits.liveRows + 1 > limits.maxOutboxRows ||
    limits.liveBytes + nextBytes > limits.maxOutboxBytes
  ) {
    return { ok: false };
  }

  return {
    nextBytes,
    nextMaxAttempts:
      limits.maxAttemptsOverride ??
      row.maxAttempts ??
      OUTBOX_DEFAULT_MAX_ATTEMPTS,
    nextReplayedCount: (row.replayedCount ?? 0) + 1,
    ok: true,
  };
};

/** Returns true when a projection cursor must fall back to a snapshot due to a schema transition. */
export const hasCrossedSchemaBoundary = (
  cursor: SyncProjectionCursor | null,
  headerSchema: string,
  schemaBoundaries: readonly SyncSchemaBoundary[]
): boolean =>
  cursor !== null &&
  (cursor.schema === undefined
    ? schemaBoundaries.some((boundary) => boundary.version >= cursor.version)
    : cursor.schema !== headerSchema ||
      schemaBoundaries.some((boundary) => boundary.version > cursor.version));
