import { randomUuid } from '../../internal/random-uuid';
import {
  call,
  chunkList,
  claimedOutboxOf,
  makeQ,
  outboxOf,
  parseJson,
  qExec,
  qQuery,
  type ResolvedStorageLimits,
  type SqlDialect,
  type SqlRow,
  type SqlStep,
  toInt,
  toNullableInt,
  toNullableStr,
  toStr,
} from './sql-storage-codecs';
import {
  type ClaimedOutboxIntent,
  OUTBOX_DEFAULT_MAX_ATTEMPTS,
  type OutboxIntent,
  type StoredTurnReceipt,
  type SyncOutboxAckOptions,
  type SyncOutboxAckResult,
  type SyncOutboxClaimOptions,
  type SyncOutboxDiscardOptions,
  type SyncOutboxDiscardResult,
  type SyncOutboxListOptions,
  type SyncOutboxNackEntry,
  type SyncOutboxNackOptions,
  type SyncOutboxNackResult,
  type SyncOutboxReplayOptions,
  type SyncOutboxReplayResult,
} from './storage';
import {
  assertValidTimestamp,
  normalizeOutboxAck,
  normalizeOutboxClaim,
  normalizeOutboxDiscard,
  normalizeOutboxList,
  normalizeOutboxNack,
  normalizeOutboxReplay,
  utf8ByteLength,
} from './storage-helpers';
import {
  decideOutboxNackItem,
  decideOutboxReplayRow,
  matchesOutboxDeadLetterRow,
} from './storage-policy';

function* deleteOutboxBySeqs(
  d: SqlDialect,
  name: string,
  seqs: readonly number[]
): SqlStep<void> {
  for (const batch of chunkList(seqs, d.maxInBatch)) {
    const q = makeQ(d);

    yield* qExec(
      d,
      `DELETE FROM ${d.table('outbox')} WHERE ${q.roomAnd(name)}seq IN (${q.addAll(batch)})`,
      q.params
    );
  }
}

function* readOutboxRow(
  d: SqlDialect,
  name: string,
  seq: number
): SqlStep<SqlRow | null> {
  const q = makeQ(d);
  const rows = yield* qQuery(
    d,
    `SELECT * FROM ${d.table('outbox')} WHERE ${q.roomAnd(name)}seq = ${q.add(seq)}`,
    q.params
  );

  return rows[0] ?? null;
}

export function* pruneAckedOutboxStep(
  d: SqlDialect,
  name: string,
  limits: ResolvedStorageLimits
): SqlStep<void> {
  const tq = makeQ(d);
  const [totals] = yield* qQuery(
    d,
    `SELECT COUNT(*) AS count, COALESCE(SUM(bytes), 0) AS total_bytes FROM ${d.table('outbox')} WHERE ${tq.roomAnd(name)}dead_lettered_at IS NULL`,
    tq.params
  );
  let remainingRows = toInt(totals?.count ?? 0, 'count');
  let remainingBytes = toInt(totals?.total_bytes ?? 0, 'total_bytes');

  if (
    remainingRows <= limits.maxOutboxRows &&
    remainingBytes <= limits.maxOutboxBytes
  ) {
    return;
  }

  const lq = makeQ(d);
  const ordered = yield* qQuery(
    d,
    `SELECT seq, bytes FROM ${d.table('outbox')} WHERE ${lq.roomAnd(name)}acked_at IS NOT NULL AND dead_lettered_at IS NULL ORDER BY seq ASC`,
    lq.params
  );
  const evicted: number[] = [];

  for (const row of ordered) {
    if (
      remainingRows <= limits.maxOutboxRows &&
      remainingBytes <= limits.maxOutboxBytes
    ) {
      break;
    }
    evicted.push(toInt(row.seq, 'seq'));
    remainingRows -= 1;
    remainingBytes -= toInt(row.bytes, 'bytes');
  }

  if (evicted.length > 0) {
    yield* deleteOutboxBySeqs(d, name, evicted);
  }
}

function* pruneDeadLetterOutboxStep(
  d: SqlDialect,
  name: string,
  limits: ResolvedStorageLimits
): SqlStep<void> {
  const tq = makeQ(d);
  const [totals] = yield* qQuery(
    d,
    `SELECT COUNT(*) AS count, COALESCE(SUM(bytes), 0) AS total_bytes FROM ${d.table('outbox')} WHERE ${tq.roomAnd(name)}dead_lettered_at IS NOT NULL`,
    tq.params
  );
  let remainingRows = toInt(totals?.count ?? 0, 'count');
  let remainingBytes = toInt(totals?.total_bytes ?? 0, 'total_bytes');

  if (
    remainingRows <= limits.maxDeadLetterRows &&
    remainingBytes <= limits.maxDeadLetterBytes
  ) {
    return;
  }

  const lq = makeQ(d);
  const ordered = yield* qQuery(
    d,
    `SELECT seq, bytes FROM ${d.table('outbox')} WHERE ${lq.roomAnd(name)}dead_lettered_at IS NOT NULL ORDER BY dead_lettered_at ASC, seq ASC`,
    lq.params
  );
  const evicted: number[] = [];

  for (const row of ordered) {
    if (
      remainingRows <= limits.maxDeadLetterRows &&
      remainingBytes <= limits.maxDeadLetterBytes
    ) {
      break;
    }
    evicted.push(toInt(row.seq, 'seq'));
    remainingRows -= 1;
    remainingBytes -= toInt(row.bytes, 'bytes');
  }

  if (evicted.length > 0) {
    yield* deleteOutboxBySeqs(d, name, evicted);
  }
}

export function* quarantineExpiredOutboxStep(
  d: SqlDialect,
  name: string,
  now: number,
  limits: ResolvedStorageLimits
): SqlStep<void> {
  const q = makeQ(d);
  const expired = yield* qQuery(
    d,
    `SELECT seq, bytes, last_error, dead_letter_generation FROM ${d.table('outbox')} WHERE ${q.roomAnd(name)}acked_at IS NULL AND dead_lettered_at IS NULL AND claim_expires_at IS NOT NULL AND claim_expires_at <= ${q.add(now)} AND attempts >= max_attempts ORDER BY seq ASC`,
    q.params
  );

  if (expired.length === 0) return;

  for (const row of expired) {
    const seq = toInt(row.seq, 'seq');
    const prevError = toNullableStr(row.last_error, 'last_error');
    const nextError = prevError ?? 'claim-lease-expired';
    const bytesDelta = prevError === null ? utf8ByteLength(nextError) : 0;
    const nextBytes = Math.max(0, toInt(row.bytes, 'bytes') + bytesDelta);
    const nextGen =
      (toNullableInt(row.dead_letter_generation, 'dead_letter_generation') ??
        0) + 1;
    const uq = makeQ(d);

    yield* qExec(
      d,
      `UPDATE ${d.table('outbox')} SET dead_lettered_at = ${uq.add(now)}, dead_letter_generation = ${uq.add(nextGen)}, claim_token = NULL, claim_expires_at = NULL, next_attempt_at = NULL, last_error = ${uq.add(nextError)}, bytes = ${uq.add(nextBytes)} WHERE ${uq.roomAnd(name)}seq = ${uq.add(seq)}`,
      uq.params
    );
  }

  yield* pruneDeadLetterOutboxStep(d, name, limits);
}

export function* readTurnReceiptStep(
  d: SqlDialect,
  name: string,
  epoch: string,
  actor: string,
  idempotencyKey: string
): SqlStep<StoredTurnReceipt | null> {
  const q = makeQ(d);
  const [turnRow] = yield* qQuery(
    d,
    `SELECT writer, seq, revision, outbox_seqs FROM ${d.table('turn_receipts')} WHERE ${q.roomAnd(name)}epoch = ${q.add(epoch)} AND actor = ${q.add(actor)} AND idempotency_key = ${q.add(idempotencyKey)}`,
    q.params
  );

  if (!turnRow) return null;

  const writer = toStr(turnRow.writer, 'writer');
  const seq = toInt(turnRow.seq, 'seq');
  const rq = makeQ(d);
  const [receiptRow] = yield* qQuery(
    d,
    `SELECT * FROM ${d.table('receipts')} WHERE ${rq.roomAnd(name)}epoch = ${rq.add(epoch)} AND writer = ${rq.add(writer)} AND seq = ${rq.add(seq)}`,
    rq.params
  );

  if (!receiptRow) return null;

  const receipt = yield* call(() => d.readReceiptRow(receiptRow));
  const seqs = parseJson<number[]>(turnRow.outbox_seqs, 'outbox_seqs');
  const bySeq = new Map<number, OutboxIntent>();

  for (const batch of chunkList(seqs, d.maxInBatch)) {
    const oq = makeQ(d);
    const rows = yield* qQuery(
      d,
      `SELECT * FROM ${d.table('outbox')} WHERE ${oq.roomAnd(name)}seq IN (${oq.addAll(batch)})`,
      oq.params
    );

    for (const row of rows) {
      const intent = outboxOf(name, row);

      bySeq.set(intent.seq, intent);
    }
  }

  return {
    outbox: seqs.flatMap((s) => {
      const intent = bySeq.get(s);

      return intent ? [intent] : [];
    }),
    receipt,
    revision: toInt(turnRow.revision, 'revision'),
  };
}

export function* ackOutboxStep(
  d: SqlDialect,
  name: string,
  options: SyncOutboxAckOptions,
  limits: ResolvedStorageLimits
): SqlStep<SyncOutboxAckResult> {
  const { claimToken, consumer, now, seqs } = normalizeOutboxAck(options);

  if (seqs.length === 0) return { acked: [], rejected: [] };

  const acked: number[] = [];
  const rejected: number[] = [];

  for (const seq of seqs) {
    const row = yield* readOutboxRow(d, name, seq);

    if (
      row &&
      toNullableInt(row.acked_at, 'acked_at') === null &&
      toNullableInt(row.dead_lettered_at, 'dead_lettered_at') === null &&
      toNullableStr(row.consumer, 'consumer') === consumer &&
      toNullableStr(row.claim_token, 'claim_token') === claimToken &&
      (toNullableInt(row.claim_expires_at, 'claim_expires_at') ?? -1) > now
    ) {
      const uq = makeQ(d);

      yield* qExec(
        d,
        `UPDATE ${d.table('outbox')} SET acked_at = ${uq.add(now)}, claim_token = NULL, claim_expires_at = NULL, next_attempt_at = NULL WHERE ${uq.roomAnd(name)}seq = ${uq.add(seq)}`,
        uq.params
      );
      acked.push(seq);
    } else {
      rejected.push(seq);
    }
  }

  if (acked.length > 0) {
    yield* pruneAckedOutboxStep(d, name, limits);
  }

  return { acked, rejected };
}

export function* claimOutboxStep(
  d: SqlDialect,
  name: string,
  options: SyncOutboxClaimOptions,
  limits: ResolvedStorageLimits
): SqlStep<readonly ClaimedOutboxIntent[]> {
  const { consumer, leaseMs, limit, now, topics } =
    normalizeOutboxClaim(options);

  yield* quarantineExpiredOutboxStep(d, name, now, limits);

  if (topics !== null && topics.length === 0) return [];

  const q = makeQ(d);
  const base = `${q.roomAnd(name)}acked_at IS NULL AND dead_lettered_at IS NULL AND (claim_expires_at IS NULL OR claim_expires_at <= ${q.add(now)}) AND (next_attempt_at IS NULL OR next_attempt_at <= ${q.add(now)}) AND attempts < max_attempts`;
  const filterInJs = topics !== null && topics.length > d.maxInBatch;
  let selected: readonly SqlRow[];

  if (!filterInJs) {
    const topicClause =
      topics !== null ? ` AND topic IN (${q.addAll(topics)})` : '';

    selected = yield* qQuery(
      d,
      `SELECT * FROM ${d.table('outbox')} WHERE ${base}${topicClause} ORDER BY seq ASC LIMIT ${q.add(limit)}`,
      q.params
    );
  } else {
    const topicSet = new Set(topics);
    const allRows = yield* qQuery(
      d,
      `SELECT * FROM ${d.table('outbox')} WHERE ${base} ORDER BY seq ASC`,
      q.params
    );
    const filtered: SqlRow[] = [];

    for (const row of allRows) {
      if (!topicSet.has(toStr(row.topic, 'topic'))) continue;
      filtered.push(row);
      if (filtered.length >= limit) break;
    }
    selected = filtered;
  }

  if (selected.length === 0) return [];

  const claimToken = randomUuid();
  const claimExpiresAt = now + leaseMs;
  const claimed: ClaimedOutboxIntent[] = [];

  for (const row of selected) {
    const seq = toInt(row.seq, 'seq');
    const nextAttempts = toInt(row.attempts, 'attempts') + 1;
    const uq = makeQ(d);

    yield* qExec(
      d,
      `UPDATE ${d.table('outbox')} SET consumer = ${uq.add(consumer)}, claim_token = ${uq.add(claimToken)}, claim_expires_at = ${uq.add(claimExpiresAt)}, next_attempt_at = NULL, attempts = ${uq.add(nextAttempts)} WHERE ${uq.roomAnd(name)}seq = ${uq.add(seq)}`,
      uq.params
    );
    claimed.push(
      claimedOutboxOf(name, {
        ...row,
        attempts: nextAttempts,
        claim_expires_at: claimExpiresAt,
        claim_token: claimToken,
        consumer,
        next_attempt_at: null,
      })
    );
  }

  return claimed;
}

export function* nackOutboxStep(
  d: SqlDialect,
  name: string,
  options: SyncOutboxNackOptions,
  limits: ResolvedStorageLimits
): SqlStep<SyncOutboxNackResult> {
  const { backoff, claimToken, consumer, items, now } =
    normalizeOutboxNack(options);

  if (items.length === 0) return { entries: [], nextAttemptAt: null };

  const entries: SyncOutboxNackEntry[] = [];
  let minNextAttemptAt: number | null = null;
  let deadLetteredAny = false;

  for (const item of items) {
    const row = yield* readOutboxRow(d, name, item.seq);
    const decision = decideOutboxNackItem(
      row
        ? {
            ackedAt: toNullableInt(row.acked_at, 'acked_at'),
            attempts: toInt(row.attempts, 'attempts'),
            bytes: toInt(row.bytes, 'bytes'),
            claimExpiresAt: toNullableInt(
              row.claim_expires_at,
              'claim_expires_at'
            ),
            claimToken: toNullableStr(row.claim_token, 'claim_token'),
            consumer: toNullableStr(row.consumer, 'consumer'),
            deadLetterGeneration:
              toNullableInt(
                row.dead_letter_generation,
                'dead_letter_generation'
              ) ?? 0,
            deadLetteredAt: toNullableInt(
              row.dead_lettered_at,
              'dead_lettered_at'
            ),
            lastError: toNullableStr(row.last_error, 'last_error'),
            maxAttempts:
              toNullableInt(row.max_attempts, 'max_attempts') ??
              OUTBOX_DEFAULT_MAX_ATTEMPTS,
            seq: item.seq,
          }
        : null,
      item,
      consumer,
      claimToken,
      now,
      backoff
    );

    if (decision.outcome === 'rejected') {
      entries.push(decision.entry);
      continue;
    }

    const uq = makeQ(d);

    if (decision.outcome === 'dead-lettered') {
      yield* qExec(
        d,
        `UPDATE ${d.table('outbox')} SET attempts = ${uq.add(decision.attempts)}, dead_lettered_at = ${uq.add(now)}, dead_letter_generation = ${uq.add(decision.deadLetterGeneration)}, claim_token = NULL, claim_expires_at = NULL, next_attempt_at = NULL, last_error = ${uq.add(decision.lastError)}, bytes = ${uq.add(decision.nextBytes)} WHERE ${uq.roomAnd(name)}seq = ${uq.add(item.seq)}`,
        uq.params
      );
      deadLetteredAny = true;
      entries.push(decision.entry);
      continue;
    }

    yield* qExec(
      d,
      `UPDATE ${d.table('outbox')} SET attempts = ${uq.add(decision.attempts)}, claim_token = NULL, claim_expires_at = NULL, next_attempt_at = ${uq.add(decision.nextAttemptAt)}, last_error = ${uq.add(decision.lastError)}, bytes = ${uq.add(decision.nextBytes)} WHERE ${uq.roomAnd(name)}seq = ${uq.add(item.seq)}`,
      uq.params
    );
    if (
      minNextAttemptAt === null ||
      decision.nextAttemptAt < minNextAttemptAt
    ) {
      minNextAttemptAt = decision.nextAttemptAt;
    }
    entries.push(decision.entry);
  }

  if (deadLetteredAny) {
    yield* pruneDeadLetterOutboxStep(d, name, limits);
  }

  return { entries, nextAttemptAt: minNextAttemptAt };
}

function* selectDeadLetterRows(
  d: SqlDialect,
  name: string,
  epoch: string | null,
  topics: readonly string[] | null,
  limit: number
): SqlStep<readonly SqlRow[]> {
  const q = makeQ(d);
  let clause = `${q.roomAnd(name)}dead_lettered_at IS NOT NULL`;

  if (epoch !== null) clause += ` AND epoch = ${q.add(epoch)}`;
  const filterInJs = topics !== null && topics.length > d.maxInBatch;

  if (!filterInJs) {
    if (topics !== null) clause += ` AND topic IN (${q.addAll(topics)})`;

    return yield* qQuery(
      d,
      `SELECT seq, max_attempts, replayed_count, last_error, bytes FROM ${d.table('outbox')} WHERE ${clause} ORDER BY seq ASC LIMIT ${q.add(limit)}`,
      q.params
    );
  }

  const topicSet = new Set(topics);
  const allRows = yield* qQuery(
    d,
    `SELECT seq, topic, max_attempts, replayed_count, last_error, bytes FROM ${d.table('outbox')} WHERE ${clause} ORDER BY seq ASC`,
    q.params
  );
  const selected: SqlRow[] = [];

  for (const row of allRows) {
    if (!topicSet.has(toStr(row.topic, 'topic'))) continue;
    selected.push(row);
    if (selected.length >= limit) break;
  }

  return selected;
}

export function* discardDeadLetterStep(
  d: SqlDialect,
  name: string,
  options: SyncOutboxDiscardOptions | undefined,
  limits: ResolvedStorageLimits
): SqlStep<SyncOutboxDiscardResult> {
  const { epoch, items, limit, now, topics } = normalizeOutboxDiscard(options);

  yield* quarantineExpiredOutboxStep(d, name, now, limits);

  if (topics !== null && topics.length === 0) {
    return {
      discarded: [],
      rejected: items ? items.map((item) => item.seq) : [],
    };
  }

  const topicSet = topics ? new Set(topics) : null;
  const discarded: number[] = [];
  const rejected: number[] = [];

  if (items !== null) {
    for (const item of items) {
      const row = yield* readOutboxRow(d, name, item.seq);

      if (
        discarded.length < limit &&
        matchesOutboxDeadLetterRow(
          row
            ? {
                deadLetterGeneration:
                  toNullableInt(
                    row.dead_letter_generation,
                    'dead_letter_generation'
                  ) ?? 0,
                deadLetteredAt: toNullableInt(
                  row.dead_lettered_at,
                  'dead_lettered_at'
                ),
                epoch: toStr(row.epoch, 'epoch'),
                topic: toStr(row.topic, 'topic'),
              }
            : null,
          { deadLetterGeneration: item.deadLetterGeneration, epoch, topicSet }
        )
      ) {
        discarded.push(item.seq);
      } else {
        rejected.push(item.seq);
      }
    }
  } else {
    const selected = yield* selectDeadLetterRows(d, name, epoch, topics, limit);

    for (const row of selected) {
      discarded.push(toInt(row.seq, 'seq'));
    }
  }

  if (discarded.length > 0) {
    yield* deleteOutboxBySeqs(d, name, discarded);
  }

  return { discarded, rejected };
}

export function* replayDeadLetterStep(
  d: SqlDialect,
  name: string,
  options: SyncOutboxReplayOptions | undefined,
  limits: ResolvedStorageLimits
): SqlStep<SyncOutboxReplayResult> {
  const { epoch, items, limit, maxAttempts, now, topics } =
    normalizeOutboxReplay(options);

  yield* quarantineExpiredOutboxStep(d, name, now, limits);

  if (topics !== null && topics.length === 0) {
    return {
      rejected: items ? items.map((item) => item.seq) : [],
      replayed: [],
    };
  }

  const topicSet = topics ? new Set(topics) : null;
  const replayed: number[] = [];
  const rejected: number[] = [];
  const tq = makeQ(d);
  const [liveTotals] = yield* qQuery(
    d,
    `SELECT COUNT(*) AS count, COALESCE(SUM(bytes), 0) AS total_bytes FROM ${d.table('outbox')} WHERE ${tq.roomAnd(name)}acked_at IS NULL AND dead_lettered_at IS NULL`,
    tq.params
  );
  let liveRows = toInt(liveTotals?.count ?? 0, 'count');
  let liveBytes = toInt(liveTotals?.total_bytes ?? 0, 'total_bytes');

  function* tryReviveRow(row: SqlRow): SqlStep<boolean> {
    const seq = toInt(row.seq, 'seq');
    const decision = decideOutboxReplayRow(
      {
        bytes: toInt(row.bytes, 'bytes'),
        lastError: toNullableStr(row.last_error, 'last_error'),
        maxAttempts: toNullableInt(row.max_attempts, 'max_attempts'),
        replayedCount: toNullableInt(row.replayed_count, 'replayed_count'),
      },
      {
        liveBytes,
        liveRows,
        maxAttemptsOverride: maxAttempts,
        maxOutboxBytes: limits.maxOutboxBytes,
        maxOutboxRows: limits.maxOutboxRows,
      }
    );

    if (!decision.ok) return false;

    const uq = makeQ(d);

    yield* qExec(
      d,
      `UPDATE ${d.table('outbox')} SET dead_lettered_at = NULL, next_attempt_at = NULL, claim_token = NULL, claim_expires_at = NULL, consumer = NULL, attempts = 0, max_attempts = ${uq.add(decision.nextMaxAttempts)}, replayed_count = ${uq.add(decision.nextReplayedCount)}, last_error = NULL, bytes = ${uq.add(decision.nextBytes)} WHERE ${uq.roomAnd(name)}seq = ${uq.add(seq)}`,
      uq.params
    );
    liveRows += 1;
    liveBytes += decision.nextBytes;
    replayed.push(seq);

    return true;
  }

  if (items !== null) {
    for (const item of items) {
      const row = yield* readOutboxRow(d, name, item.seq);

      if (
        replayed.length < limit &&
        row &&
        matchesOutboxDeadLetterRow(
          {
            deadLetterGeneration:
              toNullableInt(
                row.dead_letter_generation,
                'dead_letter_generation'
              ) ?? 0,
            deadLetteredAt: toNullableInt(
              row.dead_lettered_at,
              'dead_lettered_at'
            ),
            epoch: toStr(row.epoch, 'epoch'),
            topic: toStr(row.topic, 'topic'),
          },
          { deadLetterGeneration: item.deadLetterGeneration, epoch, topicSet }
        ) &&
        (yield* tryReviveRow(row))
      ) {
        continue;
      }
      rejected.push(item.seq);
    }
  } else {
    const selected = yield* selectDeadLetterRows(d, name, epoch, topics, limit);

    for (const row of selected) {
      if (!(yield* tryReviveRow(row))) break;
    }
  }

  return { rejected, replayed };
}

export function* listOutboxStep(
  d: SqlDialect,
  name: string,
  options: SyncOutboxListOptions | undefined,
  limits: ResolvedStorageLimits
): SqlStep<readonly OutboxIntent[]> {
  const { afterSeq, epoch, limit, now, statuses, topics } =
    normalizeOutboxList(options);

  yield* quarantineExpiredOutboxStep(d, name, now, limits);

  if (topics !== null && topics.length === 0) return [];
  if (statuses.length === 0) return [];

  const q = makeQ(d);
  let clause = `${q.roomAnd(name)}seq > ${q.add(afterSeq)}`;

  if (epoch !== null) clause += ` AND epoch = ${q.add(epoch)}`;
  const filterInJs = topics !== null && topics.length > d.maxInBatch;

  if (topics !== null && !filterInJs) {
    clause += ` AND topic IN (${q.addAll(topics)})`;
  }

  const statusSet = new Set(statuses);
  const statusClauses: string[] = [];

  if (statusSet.has('acked')) {
    statusClauses.push('acked_at IS NOT NULL');
  }
  if (statusSet.has('dead-letter')) {
    statusClauses.push('(acked_at IS NULL AND dead_lettered_at IS NOT NULL)');
  }
  if (statusSet.has('processing')) {
    statusClauses.push(
      `(acked_at IS NULL AND dead_lettered_at IS NULL AND claim_expires_at IS NOT NULL AND claim_expires_at > ${q.add(now)})`
    );
  }
  if (statusSet.has('retry-wait')) {
    statusClauses.push(
      `(acked_at IS NULL AND dead_lettered_at IS NULL AND claim_expires_at IS NULL AND next_attempt_at IS NOT NULL AND next_attempt_at > ${q.add(now)})`
    );
  }
  if (statusSet.has('pending')) {
    statusClauses.push(
      `(acked_at IS NULL AND dead_lettered_at IS NULL AND ((claim_expires_at IS NOT NULL AND claim_expires_at <= ${q.add(now)}) OR (claim_expires_at IS NULL AND (next_attempt_at IS NULL OR next_attempt_at <= ${q.add(now)}))))`
    );
  }

  clause += ` AND (${statusClauses.join(' OR ')})`;

  if (!filterInJs) {
    const rows = yield* qQuery(
      d,
      `SELECT * FROM ${d.table('outbox')} WHERE ${clause} ORDER BY seq ASC LIMIT ${q.add(limit)}`,
      q.params
    );

    return rows.map((row) => outboxOf(name, row));
  }

  const topicSet = new Set(topics);
  const rows = yield* qQuery(
    d,
    `SELECT * FROM ${d.table('outbox')} WHERE ${clause} ORDER BY seq ASC`,
    q.params
  );
  const matched: OutboxIntent[] = [];

  for (const row of rows) {
    if (!topicSet.has(toStr(row.topic, 'topic'))) continue;
    matched.push(outboxOf(name, row));
    if (matched.length >= limit) break;
  }

  return matched;
}

export function* nextOutboxDeadlineStep(
  d: SqlDialect,
  name: string,
  now: number
): SqlStep<number | null> {
  const validNow = assertValidTimestamp(now, 'Outbox deadline now');
  const q = makeQ(d);
  const dueRows = yield* qQuery(
    d,
    `SELECT seq FROM ${d.table('outbox')} WHERE ${q.roomAnd(name)}acked_at IS NULL AND dead_lettered_at IS NULL AND ((claim_expires_at IS NOT NULL AND claim_expires_at <= ${q.add(validNow)}) OR (claim_expires_at IS NULL AND (next_attempt_at IS NULL OR next_attempt_at <= ${q.add(validNow)}))) LIMIT 1`,
    q.params
  );

  if (dueRows.length > 0) return validNow;

  const fq = makeQ(d);
  const n1 = fq.add(validNow);
  const n2 = fq.add(validNow);
  const [futureRow] = yield* qQuery(
    d,
    `SELECT MIN(CASE WHEN claim_expires_at IS NOT NULL AND claim_expires_at > ${n1} THEN claim_expires_at END) AS min_claim, MIN(CASE WHEN claim_expires_at IS NULL AND next_attempt_at IS NOT NULL AND next_attempt_at > ${n2} THEN next_attempt_at END) AS min_retry FROM ${d.table('outbox')} WHERE ${fq.roomAnd(name)}acked_at IS NULL AND dead_lettered_at IS NULL`,
    fq.params
  );
  const minClaim = toNullableInt(futureRow?.min_claim, 'min_claim');
  const minRetry = toNullableInt(futureRow?.min_retry, 'min_retry');

  if (minClaim === null) return minRetry;
  if (minRetry === null) return minClaim;

  return Math.min(minClaim, minRetry);
}

export function* listOutboxRoomsStep(
  d: SqlDialect,
  now: number,
  limit: number
): SqlStep<readonly string[]> {
  const validNow = assertValidTimestamp(now, 'Outbox rooms now');

  normalizeOutboxList({ limit }, validNow);

  const q = makeQ(d);
  const due = `acked_at IS NULL AND dead_lettered_at IS NULL AND ((claim_expires_at IS NOT NULL AND claim_expires_at <= ${q.add(validNow)}) OR (claim_expires_at IS NULL AND (next_attempt_at IS NULL OR next_attempt_at <= ${q.add(validNow)})))`;

  if (!d.multiRoom) {
    const rows = yield* qQuery(
      d,
      `SELECT seq FROM ${d.table('outbox')} WHERE ${due} ORDER BY seq ASC LIMIT 1`,
      q.params
    );

    return rows.length > 0 && d.singleRoomName !== undefined
      ? [d.singleRoomName]
      : [];
  }

  const rows = yield* qQuery(
    d,
    `SELECT room FROM ${d.table('outbox')} WHERE ${due} GROUP BY room ORDER BY MIN(seq) ASC, room${d.byteCollation} ASC LIMIT ${q.add(limit)}`,
    q.params
  );

  return rows.map((row) => toStr(row.room, 'room'));
}
