import {
  isValidIdempotencyKey,
  isValidOrigin,
  isValidOutboxTopic,
  normalizeOutboxPayload,
  OUTBOX_MAX_INTENTS_PER_COMMIT,
  TRIGGER_MAX_HOP_DEPTH,
} from '../../core/trigger';
import {
  computeOutboxBackoffMs,
  OUTBOX_DEFAULT_LEASE_MS,
  OUTBOX_DEFAULT_LIMIT,
  OUTBOX_DEFAULT_MAX_ATTEMPTS,
  OUTBOX_MAX_ATTEMPTS,
  OUTBOX_MAX_BACKOFF_MS,
  OUTBOX_MAX_ERROR_BYTES,
  OUTBOX_MAX_LEASE_MS,
  OUTBOX_MAX_LIMIT,
  OUTBOX_MIN_LEASE_MS,
  type OutboxBackoffPolicy,
  type OutboxIntentInput,
  type OutboxIntentStatus,
  outboxIntentBytes,
  PROJECTION_DEFAULT_LIMIT,
  PROJECTION_MAX_LIMIT,
  type SyncOutboxAckOptions,
  type SyncOutboxClaimOptions,
  type SyncOutboxDeadLetterItem,
  type SyncOutboxDiscardOptions,
  type SyncOutboxListOptions,
  type SyncOutboxNackItem,
  type SyncOutboxNackOptions,
  type SyncOutboxReplayOptions,
} from './storage';

const CONSUMER_PATTERN = /^[A-Za-z0-9._:/-]{1,128}$/;
const VALID_OUTBOX_STATUSES: ReadonlySet<string> = new Set<OutboxIntentStatus>([
  'acked',
  'dead-letter',
  'pending',
  'processing',
  'retry-wait',
]);
const DEFAULT_LIST_STATUSES: readonly OutboxIntentStatus[] = Object.freeze([
  'pending',
  'processing',
  'retry-wait',
  'dead-letter',
]);
const utf8Encoder = new TextEncoder();

export const utf8ByteLength = (value: string): number =>
  utf8Encoder.encode(value).length;

/** Truncates a UTF-16 string to at most `maxBytes` UTF-8 bytes without splitting surrogate pairs. */
const truncateUtf8Bytes = (
  value: string,
  maxBytes: number = OUTBOX_MAX_ERROR_BYTES
): string => {
  if (utf8Encoder.encode(value).length <= maxBytes) return value;

  let bytes = 0;
  let end = 0;

  while (end < value.length) {
    const codePoint = value.codePointAt(end);

    if (codePoint === undefined) break;
    const step = codePoint > 0xff_ff ? 2 : 1;
    const cpBytes =
      codePoint <= 0x7f
        ? 1
        : codePoint <= 0x7_ff
          ? 2
          : codePoint <= 0xff_ff
            ? 3
            : 4;

    if (bytes + cpBytes > maxBytes) break;
    bytes += cpBytes;
    end += step;
  }

  return value.slice(0, end);
};

const normalizeOutboxError = (error: string | undefined): string | null => {
  if (error === undefined) return null;
  if (typeof error !== 'string') {
    throw new TypeError('Outbox error must be a string.');
  }

  const sanitized = error.replaceAll('\u0000', '');

  return sanitized.length === 0 ? '' : truncateUtf8Bytes(sanitized);
};

export const assertValidTimestamp = (value: unknown, label: string): number => {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${label} must be a non-negative integer.`);
  }

  return value;
};

const assertValidMaxAttempts = (
  value: unknown,
  label = 'Outbox maxAttempts'
): number => {
  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    value < 1 ||
    value > OUTBOX_MAX_ATTEMPTS
  ) {
    throw new RangeError(
      `${label} must be an integer between 1 and ${OUTBOX_MAX_ATTEMPTS}.`
    );
  }

  return value;
};

export const assertValidConsumer = (consumer: unknown): string => {
  if (typeof consumer !== 'string' || !CONSUMER_PATTERN.test(consumer)) {
    throw new TypeError(
      'Consumer identifier must be 1 to 128 characters matching [A-Za-z0-9._:/-].'
    );
  }

  return consumer;
};

const normalizeTopicsFilter = (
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

export const normalizeOutboxClaim = (
  options: SyncOutboxClaimOptions,
  defaultNow: number = Date.now()
) => {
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

  const now = assertValidTimestamp(
    options.now ?? defaultNow,
    'Outbox claim now'
  );
  const topics = normalizeTopicsFilter(options.topics);

  return { consumer, leaseMs, limit, now, topics };
};

export const normalizeOutboxAck = (
  options: SyncOutboxAckOptions,
  defaultNow: number = Date.now()
) => {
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

  const now = assertValidTimestamp(options.now ?? defaultNow, 'Outbox ack now');

  return { claimToken: options.claimToken, consumer, now, seqs };
};

export type NormalizedOutboxNackItem =
  | Readonly<{
      countAttempt: boolean;
      error: string | null;
      kind: 'retry';
      retryAfterMs?: number;
      seq: number;
    }>
  | Readonly<{
      error: string | null;
      kind: 'dead-letter';
      seq: number;
    }>;

export const normalizeOutboxNack = (
  options: SyncOutboxNackOptions,
  defaultNow: number = Date.now()
): Readonly<{
  backoff: OutboxBackoffPolicy | undefined;
  claimToken: string;
  consumer: string;
  items: readonly NormalizedOutboxNackItem[];
  now: number;
}> => {
  const consumer = assertValidConsumer(options.consumer);

  if (
    typeof options.claimToken !== 'string' ||
    options.claimToken.length === 0 ||
    options.claimToken.length > 128
  ) {
    throw new TypeError('Outbox nack requires a non-empty claimToken.');
  }
  if (!Array.isArray(options.items)) {
    throw new TypeError('Outbox nack items must be an array.');
  }
  if (options.items.length > OUTBOX_MAX_LIMIT) {
    throw new RangeError(
      `Outbox nack items cannot exceed ${OUTBOX_MAX_LIMIT} entries.`
    );
  }

  if (options.backoff !== undefined) {
    computeOutboxBackoffMs(1, options.backoff);
  }

  const now = assertValidTimestamp(
    options.now ?? defaultNow,
    'Outbox nack now'
  );
  const seen = new Set<number>();
  const items: NormalizedOutboxNackItem[] = [];

  for (const raw of options.items as readonly SyncOutboxNackItem[]) {
    if (typeof raw !== 'object' || raw === null) {
      throw new TypeError('Outbox nack item must be an object.');
    }
    if (
      typeof raw.seq !== 'number' ||
      !Number.isSafeInteger(raw.seq) ||
      raw.seq < 1
    ) {
      throw new RangeError(
        `Invalid outbox sequence number "${String(raw.seq)}".`
      );
    }
    if (seen.has(raw.seq)) {
      throw new RangeError(
        `Duplicate outbox sequence number ${raw.seq} in nackOutbox items.`
      );
    }
    seen.add(raw.seq);

    const error = normalizeOutboxError(raw.error);

    if (raw.kind === 'dead-letter') {
      items.push({ error, kind: 'dead-letter', seq: raw.seq });
    } else if (raw.kind === 'retry') {
      if (
        raw.retryAfterMs !== undefined &&
        (typeof raw.retryAfterMs !== 'number' ||
          !Number.isSafeInteger(raw.retryAfterMs) ||
          raw.retryAfterMs < 0 ||
          raw.retryAfterMs > OUTBOX_MAX_BACKOFF_MS)
      ) {
        throw new RangeError(
          `Outbox nack retryAfterMs must be an integer between 0 and ${OUTBOX_MAX_BACKOFF_MS}.`
        );
      }
      if (
        raw.countAttempt !== undefined &&
        typeof raw.countAttempt !== 'boolean'
      ) {
        throw new TypeError('Outbox nack countAttempt must be a boolean.');
      }
      items.push({
        countAttempt: raw.countAttempt !== false,
        error,
        kind: 'retry',
        ...(raw.retryAfterMs === undefined
          ? {}
          : { retryAfterMs: raw.retryAfterMs }),
        seq: raw.seq,
      });
    } else {
      throw new TypeError(
        `Invalid outbox nack item kind "${String((raw as { kind?: unknown }).kind)}".`
      );
    }
  }

  return {
    backoff: options.backoff,
    claimToken: options.claimToken,
    consumer,
    items,
    now,
  };
};

const normalizeDeadLetterItems = (
  items: readonly SyncOutboxDeadLetterItem[] | undefined
): ReadonlyArray<
  Readonly<{ deadLetterGeneration?: number; seq: number }>
> | null => {
  if (items === undefined) return null;
  if (!Array.isArray(items)) {
    throw new TypeError('Outbox dead-letter items must be an array.');
  }
  if (items.length > OUTBOX_MAX_LIMIT) {
    throw new RangeError(
      `Outbox dead-letter items cannot exceed ${OUTBOX_MAX_LIMIT} entries.`
    );
  }

  const seen = new Set<number>();
  const out: Array<Readonly<{ deadLetterGeneration?: number; seq: number }>> =
    [];

  for (const item of items) {
    if (typeof item !== 'object' || item === null) {
      throw new TypeError('Outbox dead-letter item must be an object.');
    }
    if (
      typeof item.seq !== 'number' ||
      !Number.isSafeInteger(item.seq) ||
      item.seq < 1
    ) {
      throw new RangeError(
        `Invalid outbox sequence number "${String(item.seq)}".`
      );
    }
    if (seen.has(item.seq)) {
      throw new RangeError(
        `Duplicate outbox sequence number ${item.seq} in dead-letter items.`
      );
    }
    seen.add(item.seq);

    if (
      item.deadLetterGeneration !== undefined &&
      (typeof item.deadLetterGeneration !== 'number' ||
        !Number.isSafeInteger(item.deadLetterGeneration) ||
        item.deadLetterGeneration < 1)
    ) {
      throw new RangeError(
        'Outbox deadLetterGeneration must be a positive integer.'
      );
    }

    out.push({
      ...(item.deadLetterGeneration === undefined
        ? {}
        : { deadLetterGeneration: item.deadLetterGeneration }),
      seq: item.seq,
    });
  }

  return out;
};

const normalizeEpochFilter = (epoch: string | undefined): string | null => {
  if (epoch === undefined) return null;
  if (typeof epoch !== 'string' || epoch.length === 0 || epoch.length > 128) {
    throw new TypeError('Outbox epoch filter must be a non-empty string.');
  }

  return epoch;
};

export const normalizeOutboxReplay = (
  options: SyncOutboxReplayOptions | undefined,
  defaultNow: number = Date.now()
) => {
  const items = normalizeDeadLetterItems(options?.items);
  const limit =
    options?.limit ??
    (items !== null ? OUTBOX_MAX_LIMIT : OUTBOX_DEFAULT_LIMIT);

  if (
    typeof limit !== 'number' ||
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > OUTBOX_MAX_LIMIT
  ) {
    throw new RangeError(
      `Outbox replay limit must be an integer between 1 and ${OUTBOX_MAX_LIMIT}.`
    );
  }

  const maxAttempts =
    options?.maxAttempts === undefined
      ? undefined
      : assertValidMaxAttempts(
          options.maxAttempts,
          'Outbox replay maxAttempts'
        );
  const now = assertValidTimestamp(
    options?.now ?? defaultNow,
    'Outbox replay now'
  );
  const topics = normalizeTopicsFilter(options?.topics);
  const epoch = normalizeEpochFilter(options?.epoch);

  return { epoch, items, limit, maxAttempts, now, topics };
};

export const normalizeOutboxDiscard = (
  options: SyncOutboxDiscardOptions | undefined,
  defaultNow: number = Date.now()
) => {
  const items = normalizeDeadLetterItems(options?.items);
  const limit =
    options?.limit ??
    (items !== null ? OUTBOX_MAX_LIMIT : OUTBOX_DEFAULT_LIMIT);

  if (
    typeof limit !== 'number' ||
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > OUTBOX_MAX_LIMIT
  ) {
    throw new RangeError(
      `Outbox discard limit must be an integer between 1 and ${OUTBOX_MAX_LIMIT}.`
    );
  }

  const now = assertValidTimestamp(
    options?.now ?? defaultNow,
    'Outbox discard now'
  );
  const topics = normalizeTopicsFilter(options?.topics);
  const epoch = normalizeEpochFilter(options?.epoch);

  return { epoch, items, limit, now, topics };
};

export const normalizeOutboxList = (
  options: SyncOutboxListOptions | undefined,
  defaultNow: number = Date.now()
) => {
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

  const now = assertValidTimestamp(
    options?.now ?? defaultNow,
    'Outbox list now'
  );
  const topics = normalizeTopicsFilter(options?.topics);
  const epoch = normalizeEpochFilter(options?.epoch);

  let statuses: readonly OutboxIntentStatus[];

  if (options?.statuses === undefined) {
    statuses = DEFAULT_LIST_STATUSES;
  } else {
    if (!Array.isArray(options.statuses)) {
      throw new TypeError(
        'Outbox list statuses must be an array of status strings.'
      );
    }
    const seen = new Set<OutboxIntentStatus>();
    const out: OutboxIntentStatus[] = [];

    for (const status of options.statuses) {
      if (typeof status !== 'string' || !VALID_OUTBOX_STATUSES.has(status)) {
        throw new TypeError(
          `Invalid outbox status filter "${String(status)}".`
        );
      }
      if (!seen.has(status as OutboxIntentStatus)) {
        seen.add(status as OutboxIntentStatus);
        out.push(status as OutboxIntentStatus);
      }
    }
    statuses = out;
  }

  return {
    afterSeq,
    epoch,
    limit,
    now,
    statuses,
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
  maxAttempts: number;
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

    const maxAttempts =
      intent.maxAttempts === undefined
        ? OUTBOX_DEFAULT_MAX_ATTEMPTS
        : assertValidMaxAttempts(intent.maxAttempts);

    const normalized = normalizeOutboxPayload(intent.payload);

    if (batchKeys.has(intent.idempotencyKey)) continue;
    batchKeys.add(intent.idempotencyKey);

    prepared.push({
      bytes: outboxIntentBytes(intent, normalized.bytes),
      intent,
      json: normalized.json,
      maxAttempts,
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
