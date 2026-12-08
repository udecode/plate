import {
  OUTBOX_DEFAULT_MAX_ATTEMPTS,
  OUTBOX_MAX_ATTEMPTS,
} from '../../core/trigger';

export { OUTBOX_DEFAULT_MAX_ATTEMPTS, OUTBOX_MAX_ATTEMPTS };

/** Lifecycle status of an outbox intent evaluated deterministically at `now`. */
export type OutboxIntentStatus =
  | 'acked'
  | 'dead-letter'
  | 'pending'
  | 'processing'
  | 'retry-wait';

/** Deterministic exponential backoff policy for `nackOutbox` retries. */
export type OutboxBackoffPolicy = Readonly<{
  baseMs?: number;
  factor?: number;
  maxMs?: number;
}>;

/** Immutable outbox intent envelope committed atomically with a room settlement. */
export type OutboxIntent = Readonly<{
  ackedAt: number | null;
  actor: string;
  at: number;
  attemptCount: number;
  claimExpiresAt: number | null;
  deadLetteredAt: number | null;
  deadLetterGeneration: number;
  epoch: string;
  hopDepth: number;
  idempotencyKey: string;
  lastError: string | null;
  maxAttempts: number;
  nextAttemptAt: number | null;
  origin: string;
  payload: unknown;
  principal: string;
  replayedCount: number;
  revision: number;
  room: string;
  seq: number;
  topic: string;
  trigger?: string;
  txId?: string;
  version: number;
}>;

/** Claimed outbox intent holding an active visibility lease and fencing `claimToken`. */
export type ClaimedOutboxIntent = OutboxIntent &
  Readonly<{
    claimExpiresAt: number;
    claimToken: string;
    consumer: string;
  }>;

/** Storage input for an outbox intent committed inside `SyncStorage.settle`. */
export type OutboxIntentInput = Readonly<{
  actor: string;
  at: number;
  epoch: string;
  hopDepth: number;
  idempotencyKey: string;
  maxAttempts?: number;
  origin: string;
  payload: unknown;
  principal: string;
  topic: string;
  trigger?: string;
  txId?: string;
  version: number;
}>;

/** Options for claiming pending outbox intents with a visibility lease. */
export type SyncOutboxClaimOptions = Readonly<{
  consumer: string;
  leaseMs?: number;
  limit?: number;
  now?: number;
  topics?: readonly string[];
}>;

/** Options for acknowledging previously claimed outbox intents. */
export type SyncOutboxAckOptions = Readonly<{
  claimToken: string;
  consumer: string;
  now?: number;
  seqs: readonly number[];
}>;

/** Per-sequence outcome of an `ackOutbox` call. */
export type SyncOutboxAckResult = Readonly<{
  acked: readonly number[];
  rejected: readonly number[];
}>;

/** Discriminated per-intent failure disposition for `nackOutbox`. */
export type SyncOutboxNackItem =
  | Readonly<{
      /** When `false` (e.g. HTTP 429 rate-limit release), restores the claimed attempt without burning retry budget. */
      countAttempt?: boolean;
      error?: string;
      kind: 'retry';
      retryAfterMs?: number;
      seq: number;
    }>
  | Readonly<{
      error?: string;
      kind: 'dead-letter';
      seq: number;
    }>;

/** Options for negatively acknowledging claimed outbox intents with deterministic backoff or dead-letter quarantine. */
export type SyncOutboxNackOptions = Readonly<{
  backoff?: OutboxBackoffPolicy;
  claimToken: string;
  consumer: string;
  items: readonly SyncOutboxNackItem[];
  now?: number;
}>;

/** Discriminated per-sequence outcome of a `nackOutbox` call. */
export type SyncOutboxNackEntry =
  | Readonly<{
      attemptCount: number;
      maxAttempts: number;
      nextAttemptAt: number;
      outcome: 'retried';
      seq: number;
    }>
  | Readonly<{
      attemptCount: number;
      deadLetterGeneration: number;
      maxAttempts: number;
      outcome: 'dead-lettered';
      seq: number;
    }>
  | Readonly<{
      outcome: 'rejected';
      seq: number;
    }>;

/** Outcome of a `nackOutbox` call. */
export type SyncOutboxNackResult = Readonly<{
  entries: readonly SyncOutboxNackEntry[];
  /** Earliest `nextAttemptAt` scheduled by this batch, or `null` when none entered retry-wait. */
  nextAttemptAt: number | null;
}>;

/** Generation-fenced dead-letter target for `replayDeadLetter` and `discardDeadLetter`. */
export type SyncOutboxDeadLetterItem = Readonly<{
  deadLetterGeneration?: number;
  seq: number;
}>;

/** Options for replaying quarantined dead-letter intents back to `'pending'`. */
export type SyncOutboxReplayOptions = Readonly<{
  epoch?: string;
  items?: readonly SyncOutboxDeadLetterItem[];
  limit?: number;
  maxAttempts?: number;
  now?: number;
  topics?: readonly string[];
}>;

/** Per-sequence outcome of a `replayDeadLetter` call. */
export type SyncOutboxReplayResult = Readonly<{
  rejected: readonly number[];
  replayed: readonly number[];
}>;

/** Options for permanently discarding quarantined dead-letter intents while preserving dedup keys. */
export type SyncOutboxDiscardOptions = Readonly<{
  epoch?: string;
  items?: readonly SyncOutboxDeadLetterItem[];
  limit?: number;
  now?: number;
  topics?: readonly string[];
}>;

/** Per-sequence outcome of a `discardDeadLetter` call. */
export type SyncOutboxDiscardResult = Readonly<{
  discarded: readonly number[];
  rejected: readonly number[];
}>;

/** Options for read-only inspection of room outbox intents. */
export type SyncOutboxListOptions = Readonly<{
  afterSeq?: number;
  epoch?: string;
  limit?: number;
  now?: number;
  statuses?: readonly OutboxIntentStatus[];
  topics?: readonly string[];
}>;

export const OUTBOX_MAX_ROWS = 10_000;
export const OUTBOX_MAX_BYTES = 16 * 1024 * 1024;
/** Default maximum number of quarantined dead-letter outbox rows retained per room. */
export const OUTBOX_DEAD_LETTER_MAX_ROWS = 10_000;
/** Default maximum serialized byte size of quarantined dead-letter outbox rows retained per room. */
export const OUTBOX_DEAD_LETTER_MAX_BYTES = 16 * 1024 * 1024;
export const OUTBOX_DEFAULT_LEASE_MS = 30_000;
export const OUTBOX_MIN_LEASE_MS = 1000;
export const OUTBOX_MAX_LEASE_MS = 600_000;
/** Default initial retry delay in milliseconds for `computeOutboxBackoffMs`. */
export const OUTBOX_DEFAULT_BACKOFF_BASE_MS = 1000;
/** Default exponential multiplier per retry attempt for `computeOutboxBackoffMs`. */
export const OUTBOX_DEFAULT_BACKOFF_FACTOR = 2;
/** Default upper bound in milliseconds for `computeOutboxBackoffMs` retry delays. */
export const OUTBOX_DEFAULT_BACKOFF_MAX_MS = 300_000;
/** Hard upper bound in milliseconds accepted for any outbox retry delay or backoff cap. */
export const OUTBOX_MAX_BACKOFF_MS = 86_400_000;
/** Maximum UTF-8 byte length retained for an outbox `lastError` diagnostic message. */
export const OUTBOX_MAX_ERROR_BYTES = 1024;
export const OUTBOX_DEFAULT_LIMIT = 100;
export const OUTBOX_MAX_LIMIT = 500;

/**
 * Pure deterministic capped exponential backoff delay in integer milliseconds
 * for `attemptCount >= 1` (`Math.min(maxMs, Math.round(baseMs * factor ** (attemptCount - 1)))`).
 */
export const computeOutboxBackoffMs = (
  attemptCount: number,
  policy?: OutboxBackoffPolicy
): number => {
  if (
    typeof attemptCount !== 'number' ||
    !Number.isSafeInteger(attemptCount) ||
    attemptCount < 1
  ) {
    throw new RangeError(
      'Outbox backoff attemptCount must be a positive integer.'
    );
  }

  const baseMs = policy?.baseMs ?? OUTBOX_DEFAULT_BACKOFF_BASE_MS;
  const factor = policy?.factor ?? OUTBOX_DEFAULT_BACKOFF_FACTOR;
  const maxMs = policy?.maxMs ?? OUTBOX_DEFAULT_BACKOFF_MAX_MS;

  if (
    typeof baseMs !== 'number' ||
    !Number.isSafeInteger(baseMs) ||
    baseMs < 1 ||
    baseMs > OUTBOX_MAX_BACKOFF_MS
  ) {
    throw new RangeError(
      `Outbox backoff baseMs must be an integer between 1 and ${OUTBOX_MAX_BACKOFF_MS}.`
    );
  }
  if (
    typeof maxMs !== 'number' ||
    !Number.isSafeInteger(maxMs) ||
    maxMs < 1 ||
    maxMs > OUTBOX_MAX_BACKOFF_MS
  ) {
    throw new RangeError(
      `Outbox backoff maxMs must be an integer between 1 and ${OUTBOX_MAX_BACKOFF_MS}.`
    );
  }
  if (maxMs < baseMs) {
    throw new RangeError('Outbox backoff maxMs cannot be smaller than baseMs.');
  }
  if (
    typeof factor !== 'number' ||
    !Number.isFinite(factor) ||
    factor < 1 ||
    factor > 16
  ) {
    throw new RangeError(
      'Outbox backoff factor must be a finite number between 1 and 16.'
    );
  }

  let delay = baseMs;

  for (let step = 1; step < attemptCount; step += 1) {
    if (delay >= maxMs) return maxMs;
    delay *= factor;
  }

  return Math.min(maxMs, Math.round(delay));
};

/**
 * Pure deterministic status derivation for an outbox intent at virtual or wall
 * timestamp `now`. Classifies expired leases that have exhausted `maxAttempts`
 * as `'dead-letter'` even prior to lazy quarantine writes.
 */
export const outboxIntentStatus = (
  intent: Pick<
    OutboxIntent,
    | 'ackedAt'
    | 'attemptCount'
    | 'claimExpiresAt'
    | 'deadLetteredAt'
    | 'maxAttempts'
    | 'nextAttemptAt'
  >,
  now: number
): OutboxIntentStatus => {
  if (intent.ackedAt !== null) return 'acked';
  if (intent.deadLetteredAt !== null) return 'dead-letter';
  if (intent.claimExpiresAt !== null) {
    if (intent.claimExpiresAt > now) return 'processing';
    if (intent.attemptCount >= intent.maxAttempts) return 'dead-letter';

    return 'pending';
  }
  if (intent.nextAttemptAt !== null && intent.nextAttemptAt > now) {
    return 'retry-wait';
  }

  return 'pending';
};
