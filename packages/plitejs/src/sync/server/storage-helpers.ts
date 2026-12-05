import {
  isValidIdempotencyKey,
  isValidOrigin,
  isValidOutboxTopic,
  normalizeOutboxPayload,
  OUTBOX_MAX_INTENTS_PER_COMMIT,
  TRIGGER_MAX_HOP_DEPTH,
} from '../../core/trigger';
import {
  OUTBOX_DEFAULT_LEASE_MS,
  OUTBOX_DEFAULT_LIMIT,
  OUTBOX_MAX_LEASE_MS,
  OUTBOX_MAX_LIMIT,
  OUTBOX_MIN_LEASE_MS,
  type OutboxIntentInput,
  outboxIntentBytes,
  PROJECTION_DEFAULT_LIMIT,
  PROJECTION_MAX_LIMIT,
  type SyncOutboxAckOptions,
  type SyncOutboxClaimOptions,
  type SyncOutboxListOptions,
} from './storage';

const CONSUMER_PATTERN = /^[A-Za-z0-9._:/-]{1,128}$/;

export const assertValidConsumer = (consumer: unknown): string => {
  if (typeof consumer !== 'string' || !CONSUMER_PATTERN.test(consumer)) {
    throw new TypeError(
      'Consumer identifier must be 1 to 128 characters matching [A-Za-z0-9._:/-].'
    );
  }

  return consumer;
};

export const normalizeTopicsFilter = (
  topics: readonly string[] | undefined
): readonly string[] | null => {
  if (topics === undefined) return null;
  if (!Array.isArray(topics)) {
    throw new TypeError(
      'Outbox topics filter must be an array of topic strings.'
    );
  }
  const seen = new Set<string>();
  const out: string[] = [];

  for (const topic of topics) {
    if (!isValidOutboxTopic(topic)) {
      throw new TypeError(`Invalid outbox topic filter "${String(topic)}".`);
    }
    if (!seen.has(topic)) {
      seen.add(topic);
      out.push(topic);
    }
  }

  return out;
};

export const normalizeOutboxClaim = (options: SyncOutboxClaimOptions) => {
  const consumer = assertValidConsumer(options.consumer);
  const leaseMs = options.leaseMs ?? OUTBOX_DEFAULT_LEASE_MS;

  if (
    typeof leaseMs !== 'number' ||
    !Number.isSafeInteger(leaseMs) ||
    leaseMs < OUTBOX_MIN_LEASE_MS ||
    leaseMs > OUTBOX_MAX_LEASE_MS
  ) {
    throw new RangeError(
      `Outbox claim leaseMs must be an integer between ${OUTBOX_MIN_LEASE_MS} and ${OUTBOX_MAX_LEASE_MS}.`
    );
  }

  const limit = options.limit ?? OUTBOX_DEFAULT_LIMIT;

  if (
    typeof limit !== 'number' ||
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > OUTBOX_MAX_LIMIT
  ) {
    throw new RangeError(
      `Outbox claim limit must be an integer between 1 and ${OUTBOX_MAX_LIMIT}.`
    );
  }

  const now = options.now ?? Date.now();

  if (typeof now !== 'number' || !Number.isSafeInteger(now) || now < 0) {
    throw new RangeError('Outbox claim now must be a non-negative integer.');
  }

  const topics = normalizeTopicsFilter(options.topics);

  return { consumer, leaseMs, limit, now, topics };
};

export const normalizeOutboxAck = (options: SyncOutboxAckOptions) => {
  const consumer = assertValidConsumer(options.consumer);

  if (
    typeof options.claimToken !== 'string' ||
    options.claimToken.length === 0 ||
    options.claimToken.length > 128
  ) {
    throw new TypeError('Outbox ack requires a non-empty claimToken.');
  }
  if (!Array.isArray(options.seqs)) {
    throw new TypeError(
      'Outbox ack seqs must be an array of positive integers.'
    );
  }

  const seqs: number[] = [];
  const seen = new Set<number>();

  for (const seq of options.seqs) {
    if (typeof seq !== 'number' || !Number.isSafeInteger(seq) || seq < 1) {
      throw new RangeError(`Invalid outbox sequence number "${String(seq)}".`);
    }
    if (!seen.has(seq)) {
      seen.add(seq);
      seqs.push(seq);
    }
  }

  const now = options.now ?? Date.now();

  if (typeof now !== 'number' || !Number.isSafeInteger(now) || now < 0) {
    throw new RangeError('Outbox ack now must be a non-negative integer.');
  }

  return { claimToken: options.claimToken, consumer, now, seqs };
};

export const normalizeOutboxList = (options?: SyncOutboxListOptions) => {
  const afterSeq = options?.afterSeq ?? 0;

  if (
    typeof afterSeq !== 'number' ||
    !Number.isSafeInteger(afterSeq) ||
    afterSeq < 0
  ) {
    throw new RangeError(
      'Outbox list afterSeq must be a non-negative integer.'
    );
  }

  const limit = options?.limit ?? OUTBOX_DEFAULT_LIMIT;

  if (
    typeof limit !== 'number' ||
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > OUTBOX_MAX_LIMIT
  ) {
    throw new RangeError(
      `Outbox list limit must be an integer between 1 and ${OUTBOX_MAX_LIMIT}.`
    );
  }

  const topics = normalizeTopicsFilter(options?.topics);

  return {
    afterSeq,
    includeAcked: options?.includeAcked === true,
    limit,
    topics,
  };
};

export const normalizeProjectionLimit = (limit?: number): number => {
  const resolved = limit ?? PROJECTION_DEFAULT_LIMIT;

  if (
    typeof resolved !== 'number' ||
    !Number.isSafeInteger(resolved) ||
    resolved < 1 ||
    resolved > PROJECTION_MAX_LIMIT
  ) {
    throw new RangeError(
      `Projection read limit must be an integer between 1 and ${PROJECTION_MAX_LIMIT}.`
    );
  }

  return resolved;
};

export type PreparedOutboxIntent = Readonly<{
  bytes: number;
  intent: OutboxIntentInput;
  json: string;
  payload: unknown;
}>;

/**
 * Validates and normalizes all outbox inputs before any storage write occurs,
 * deduplicating duplicate `idempotencyKey` entries within the same batch
 * (first-wins).
 */
export const prepareOutboxIntents = (
  outbox: readonly OutboxIntentInput[] | undefined
): readonly PreparedOutboxIntent[] => {
  if (!outbox || outbox.length === 0) return [];
  if (outbox.length > OUTBOX_MAX_INTENTS_PER_COMMIT) {
    throw new RangeError(
      `Commit exceeded ${OUTBOX_MAX_INTENTS_PER_COMMIT} outbox intents.`
    );
  }

  const prepared: PreparedOutboxIntent[] = [];
  const batchKeys = new Set<string>();

  for (const intent of outbox) {
    if (!isValidOutboxTopic(intent.topic)) {
      throw new TypeError(
        `Invalid outbox intent topic "${String(intent.topic)}".`
      );
    }
    if (!isValidIdempotencyKey(intent.idempotencyKey)) {
      throw new TypeError('Invalid outbox intent idempotencyKey.');
    }
    if (!isValidOrigin(intent.origin)) {
      throw new TypeError(
        `Invalid outbox intent origin "${String(intent.origin)}".`
      );
    }
    if (
      !Number.isSafeInteger(intent.hopDepth) ||
      intent.hopDepth < 0 ||
      intent.hopDepth > TRIGGER_MAX_HOP_DEPTH
    ) {
      throw new RangeError('Invalid outbox intent hopDepth.');
    }

    const normalized = normalizeOutboxPayload(intent.payload);

    if (batchKeys.has(intent.idempotencyKey)) continue;
    batchKeys.add(intent.idempotencyKey);

    prepared.push({
      bytes: outboxIntentBytes(intent, normalized.bytes),
      intent,
      json: normalized.json,
      payload: normalized.value,
    });
  }

  return prepared;
};

export const cloneJsonRecord = (
  meta: Readonly<Record<string, unknown>> | undefined
): Readonly<Record<string, unknown>> | undefined => {
  if (meta === undefined) return undefined;
  const normalized = normalizeOutboxPayload(meta);

  if (
    typeof normalized.value !== 'object' ||
    normalized.value === null ||
    Array.isArray(normalized.value)
  ) {
    throw new TypeError('Projection cursor meta must be a plain JSON object.');
  }

  return normalized.value as Readonly<Record<string, unknown>>;
};
