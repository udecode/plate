import { cloneValue } from '../../core/clone';
import { readEditorSchemaIdentity } from '../../core/schema-compiler/canonical';
import { upgradeLegacyV5WireContract } from '../../core/sync-wire-legacy-v5';
import type { SyncWireContract } from '../../core/sync-wire-schema';
import { validateSyncWireContractShape } from '../../core/sync-wire-superset';
import type { EditorSchemaIdentity } from '../../interfaces/schema';
import { computeComplianceHighWater } from '../wire/compliance-ledger';
import { verifyErasureCertificate } from '../wire/crypto-shred';
import type { DidKey } from '../wire/did-key';
import type {
  SyncLeaseReservation,
  SyncPresencePeerState,
} from '../wire/presence';
import {
  type Checkpoint,
  type ClaimedOutboxIntent,
  type ComplianceLedgerEntry,
  composeLeasePresence,
  DELETED_IDS_MAX_BYTES,
  DELETED_IDS_MAX_ROWS,
  type DeletedIdRecord,
  materializeHoldStates,
  OUTBOX_DEAD_LETTER_MAX_BYTES,
  OUTBOX_DEAD_LETTER_MAX_ROWS,
  OUTBOX_DEFAULT_MAX_ATTEMPTS,
  OUTBOX_MAX_BYTES,
  OUTBOX_MAX_ROWS,
  type OutboxIntent,
  type ScopeRecord,
  type StoredEntry,
  type StoredReceipt,
  type StoredRoom,
  type SyncActorLease,
  type SyncComplianceAppendResult,
  type SyncProjectionCursor,
  type SyncStorageExpected,
  type SyncStorageInit,
  type SyncStorageLimits,
  validateHoldTransition,
} from './storage';
import type { PreparedOutboxIntent } from './storage-helpers';

export type MaybePromise<T> = T | Promise<T>;

export type SqlRow = Readonly<Record<string, unknown>>;

export type SqlRoomLock = 'share' | 'update' | undefined;

export type SyncSqlTable =
  | 'actor_leases'
  | 'checkpoints'
  | 'compliance_ledger'
  | 'deleted_ids'
  | 'entries'
  | 'marks'
  | 'outbox'
  | 'outbox_keys'
  | 'owners'
  | 'projection_cursors'
  | 'receipts'
  | 'room'
  | 'scopes'
  | 'turn_receipts';

/** Minimal dialect contract separating Cloudflare DO SQLite from PostgreSQL. */
export type SqlDialect = Readonly<{
  byteCollation: string;
  compactExtra?: (
    name: string,
    epoch: string,
    floor: number
  ) => MaybePromise<void>;
  exec: (sql: string, params?: readonly unknown[]) => MaybePromise<void>;
  greatest: (a: string, b: string) => string;
  initRoomRow: (
    name: string,
    create: SyncStorageInit
  ) => MaybePromise<StoredRoom>;
  insertEntry: (
    name: string,
    entry: StoredEntry & Readonly<{ bytes: number }>
  ) => MaybePromise<void>;
  insertReceipt: (name: string, receipt: StoredReceipt) => MaybePromise<void>;
  maxInBatch: number;
  multiRoom: boolean;
  nextCounter: (
    name: string,
    kind: 'lease_generation' | 'outbox_seq'
  ) => MaybePromise<number>;
  param: (index: number) => string;
  query: (
    sql: string,
    params?: readonly unknown[]
  ) => MaybePromise<readonly SqlRow[]>;
  readCheckpoint: (
    name: string,
    version: number
  ) => MaybePromise<Checkpoint | null>;
  readEntryRow: (row: SqlRow) => MaybePromise<StoredEntry>;
  readReceiptRow: (row: SqlRow) => MaybePromise<StoredReceipt>;
  resetRoomRow: (
    name: string,
    create: SyncStorageInit,
    existing: StoredRoom | null
  ) => MaybePromise<StoredRoom>;
  rowLock: (lock: SqlRoomLock) => string;
  singleRoomName?: string;
  table: (name: SyncSqlTable) => string;
  writeCheckpoint: (name: string, checkpoint: Checkpoint) => MaybePromise<void>;
}>;

type SqlEffect<TResult = unknown> = Readonly<{
  run: () => MaybePromise<TResult>;
}>;

export type SqlStep<T> = Generator<SqlEffect, T, unknown>;

export function* call<T>(fn: () => MaybePromise<T>): SqlStep<T> {
  return (yield { run: fn }) as T;
}

export const runSync = <T>(step: SqlStep<T>): T => {
  let next = step.next();

  while (!next.done) {
    let value: unknown;

    try {
      value = next.value.run();
    } catch (error) {
      next = step.throw(error);
      continue;
    }
    if (value instanceof Promise) {
      throw new Error(
        'Unexpected async operation inside synchronous SQL transaction.'
      );
    }
    next = step.next(value);
  }

  return next.value;
};

export const runAsync = async <T>(step: SqlStep<T>): Promise<T> => {
  let next = step.next();

  while (!next.done) {
    let value: unknown;

    try {
      value = await next.value.run();
    } catch (error) {
      next = step.throw(error);
      continue;
    }
    next = step.next(value);
  }

  return next.value;
};

export const chunkList = <T>(items: readonly T[], size: number): T[][] => {
  const chunks: T[][] = [];

  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }

  return chunks;
};

/**
 * Strictly left-to-right SQL parameter builder supporting both positional `?`
 * (SQLite) and indexed `$N` (PostgreSQL). Callers MUST invoke `add`/`roomAnd`/
 * `roomWhere`/`roomCol` in the exact order placeholders appear in the SQL text.
 */
export const makeQ = (d: SqlDialect) => {
  const params: unknown[] = [];
  const add = (value: unknown): string => {
    params.push(value);

    return d.param(params.length);
  };
  const addAll = (values: readonly unknown[]): string =>
    values.map((v) => add(v)).join(', ');

  return {
    add,
    addAll,
    conflictRoom: d.multiRoom ? 'room, ' : '',
    params,
    roomAnd: (room: string) => (d.multiRoom ? `room = ${add(room)} AND ` : ''),
    roomCol: (room: string) =>
      d.multiRoom
        ? { cols: 'room, ', vals: `${add(room)}, ` }
        : { cols: '', vals: '' },
    roomWhere: (room: string) =>
      d.multiRoom ? ` WHERE room = ${add(room)}` : '',
  };
};

export function* qQuery(
  d: SqlDialect,
  sql: string,
  params: readonly unknown[]
): SqlStep<readonly SqlRow[]> {
  return yield* call(() => d.query(sql, params));
}

export function* qExec(
  d: SqlDialect,
  sql: string,
  params: readonly unknown[]
): SqlStep<void> {
  yield* call(() => d.exec(sql, params));
}

export type ResolvedStorageLimits = Readonly<{
  maxDeadLetterBytes: number;
  maxDeadLetterRows: number;
  maxDeletedIdBytes: number;
  maxDeletedIdRows: number;
  maxOutboxBytes: number;
  maxOutboxRows: number;
}>;

export const resolveStorageLimits = (
  limits: SyncStorageLimits = {}
): ResolvedStorageLimits => ({
  maxDeadLetterBytes: limits.maxDeadLetterBytes ?? OUTBOX_DEAD_LETTER_MAX_BYTES,
  maxDeadLetterRows: limits.maxDeadLetterRows ?? OUTBOX_DEAD_LETTER_MAX_ROWS,
  maxDeletedIdBytes: limits.maxDeletedIdBytes ?? DELETED_IDS_MAX_BYTES,
  maxDeletedIdRows: limits.maxDeletedIdRows ?? DELETED_IDS_MAX_ROWS,
  maxOutboxBytes: limits.maxOutboxBytes ?? OUTBOX_MAX_BYTES,
  maxOutboxRows: limits.maxOutboxRows ?? OUTBOX_MAX_ROWS,
});

const INT_STRING_PATTERN = /^-?\d+$/;

export const toInt = (value: unknown, label: string): number => {
  if (typeof value === 'number' && Number.isSafeInteger(value)) return value;
  if (typeof value === 'bigint') {
    const num = Number(value);

    if (Number.isSafeInteger(num)) return num;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();

    if (trimmed.length > 0 && INT_STRING_PATTERN.test(trimmed)) {
      const num = Number(trimmed);

      if (Number.isSafeInteger(num)) return num;
    }
  }
  throw new TypeError(`Invalid integer for ${label}: ${String(value)}`);
};

export const toNullableInt = (value: unknown, label: string): number | null =>
  value === null || value === undefined ? null : toInt(value, label);

export const toStr = (value: unknown, label: string): string => {
  if (typeof value === 'string') return value;
  throw new TypeError(`Invalid string for ${label}: ${String(value)}`);
};

export const toNullableStr = (value: unknown, label: string): string | null =>
  value === null || value === undefined ? null : toStr(value, label);

export const parseJson = <T>(value: unknown, label: string): T =>
  JSON.parse(toStr(value, label)) as T;

export const entryOf = (row: SqlRow): StoredEntry => {
  const entryMeta = toNullableStr(row.entry_meta, 'entry_meta');
  const hopDepth = toNullableInt(row.hop_depth, 'hop_depth');
  const origin = toNullableStr(row.origin, 'origin');
  const principal = toNullableStr(row.principal, 'principal');
  const splitRightBiasAt = toNullableStr(
    row.split_right_bias_at,
    'split_right_bias_at'
  );

  return {
    at: toInt(row.at, 'at'),
    change: parseJson<StoredEntry['change']>(row.change, 'change'),
    ...(entryMeta === null
      ? {}
      : {
          entryMeta: parseJson<StoredEntry['entryMeta']>(
            entryMeta,
            'entry_meta'
          ),
        }),
    ...(hopDepth === null ? {} : { hopDepth }),
    ...(origin === null ? {} : { origin }),
    ...(principal === null ? {} : { principal }),
    seq: toInt(row.seq, 'seq'),
    ...(splitRightBiasAt === null
      ? {}
      : {
          splitRightBiasAt: parseJson<StoredEntry['splitRightBiasAt']>(
            splitRightBiasAt,
            'split_right_bias_at'
          ),
        }),
    version: toInt(row.version, 'version'),
    writer: toStr(row.writer, 'writer'),
  };
};

export const receiptOf = (row: SqlRow): StoredReceipt => {
  const published = toNullableStr(row.published, 'published');
  const txId = toNullableStr(row.tx_id, 'tx_id');

  return {
    digest: toStr(row.digest, 'digest'),
    key: {
      epoch: toStr(row.epoch, 'epoch'),
      seq: toInt(row.seq, 'seq'),
      writer: toStr(row.writer, 'writer'),
    },
    ...(published === null
      ? {}
      : {
          published: parseJson<NonNullable<StoredReceipt['published']>>(
            published,
            'published'
          ),
        }),
    status: toStr(row.status, 'status') as StoredReceipt['status'],
    ...(txId === null ? {} : { txId }),
    version: toInt(row.version, 'version'),
  };
};

export const deletedIdOf = (row: SqlRow): DeletedIdRecord => ({
  deletedBy: toStr(row.deleted_by, 'deleted_by'),
  id: toStr(row.id, 'id'),
  kind: toStr(row.kind, 'kind') as DeletedIdRecord['kind'],
  nodeHash: toNullableStr(row.node_hash, 'node_hash'),
  targetId: toNullableStr(row.target_id, 'target_id'),
  version: toInt(row.version, 'version'),
});

export const scopeOf = (row: SqlRow): ScopeRecord => ({
  maxCounter: toInt(row.max_counter, 'max_counter'),
  scope: toStr(row.scope, 'scope'),
  writer: toNullableStr(row.writer, 'writer'),
});

export const outboxOf = (room: string, row: SqlRow): OutboxIntent => {
  const trigger = toNullableStr(row.trigger_id, 'trigger_id');
  const txId = toNullableStr(row.tx_id, 'tx_id');

  return {
    ackedAt: toNullableInt(row.acked_at, 'acked_at'),
    actor: toStr(row.actor, 'actor'),
    at: toInt(row.at, 'at'),
    attemptCount: toInt(row.attempts, 'attempts'),
    claimExpiresAt: toNullableInt(row.claim_expires_at, 'claim_expires_at'),
    deadLetteredAt: toNullableInt(row.dead_lettered_at, 'dead_lettered_at'),
    deadLetterGeneration:
      toNullableInt(row.dead_letter_generation, 'dead_letter_generation') ?? 0,
    epoch: toStr(row.epoch, 'epoch'),
    hopDepth: toInt(row.hop_depth, 'hop_depth'),
    idempotencyKey: toStr(row.idempotency_key, 'idempotency_key'),
    lastError: toNullableStr(row.last_error, 'last_error'),
    maxAttempts:
      toNullableInt(row.max_attempts, 'max_attempts') ??
      OUTBOX_DEFAULT_MAX_ATTEMPTS,
    nextAttemptAt: toNullableInt(row.next_attempt_at, 'next_attempt_at'),
    origin: toStr(row.origin, 'origin'),
    payload: parseJson<OutboxIntent['payload']>(row.payload, 'payload'),
    principal: toStr(row.principal, 'principal'),
    replayedCount: toNullableInt(row.replayed_count, 'replayed_count') ?? 0,
    revision: toInt(row.revision, 'revision'),
    room,
    seq: toInt(row.seq, 'seq'),
    topic: toStr(row.topic, 'topic'),
    ...(trigger === null ? {} : { trigger }),
    ...(txId === null ? {} : { txId }),
    version: toInt(row.version, 'version'),
  };
};

export const claimedOutboxOf = (
  room: string,
  row: SqlRow
): ClaimedOutboxIntent => ({
  ...outboxOf(room, row),
  claimExpiresAt: toInt(row.claim_expires_at, 'claim_expires_at'),
  claimToken: toStr(row.claim_token, 'claim_token'),
  consumer: toStr(row.consumer, 'consumer'),
});

export const cursorOf = (room: string, row: SqlRow): SyncProjectionCursor => {
  const meta = toNullableStr(row.meta, 'meta');
  const schema = toNullableStr(row.schema, 'schema');

  return {
    consumer: toStr(row.consumer, 'consumer'),
    epoch: toStr(row.epoch, 'epoch'),
    ...(meta === null
      ? {}
      : { meta: parseJson<Readonly<Record<string, unknown>>>(meta, 'meta') }),
    room,
    ...(schema === null ? {} : { schema }),
    updatedAt: toInt(row.updated_at, 'updated_at'),
    version: toInt(row.version, 'version'),
  };
};

export const leaseOf = (row: SqlRow): SyncActorLease => {
  const rawReservation = toNullableStr(row.reservation, 'reservation');
  const reservation =
    rawReservation === null
      ? undefined
      : parseJson<SyncLeaseReservation>(rawReservation, 'reservation');
  const presence = composeLeasePresence(
    parseJson<SyncPresencePeerState>(row.presence, 'presence'),
    reservation
  );

  return {
    acquiredAt: toInt(row.acquired_at, 'acquired_at'),
    actor: toStr(row.actor, 'actor'),
    epoch: toNullableStr(row.epoch, 'epoch'),
    expiresAt: toInt(row.expires_at, 'expires_at'),
    generation: toInt(row.generation, 'generation'),
    leaseId: toStr(row.lease_id, 'lease_id'),
    peer: toStr(row.peer, 'peer'),
    presence,
    renewedAt: toInt(row.renewed_at, 'renewed_at'),
    ...(reservation === undefined ? {} : { reservation }),
    ttlMs: toInt(row.ttl_ms, 'ttl_ms'),
  };
};

export const roomFromRow = (row: SqlRow, head: number | null): StoredRoom => {
  const floor = toInt(row.floor, 'floor');
  const rawIdentity = row.schema_identity;
  const decodedSchemaIdentity: Readonly<{
    schemaIdentity: EditorSchemaIdentity | null;
    schemaIdentityState?: 'corrupt';
  }> = (() => {
    if (rawIdentity === null || rawIdentity === undefined) {
      return { schemaIdentity: null };
    }
    if (typeof rawIdentity !== 'string') {
      return { schemaIdentity: null, schemaIdentityState: 'corrupt' };
    }
    try {
      const parsed: unknown = JSON.parse(rawIdentity);
      const valid = readEditorSchemaIdentity(parsed);

      if (valid !== undefined) return { schemaIdentity: valid };

      return { schemaIdentity: null, schemaIdentityState: 'corrupt' };
    } catch {
      return { schemaIdentity: null, schemaIdentityState: 'corrupt' };
    }
  })();
  const rawBoundaries = toNullableStr(
    row.schema_boundaries,
    'schema_boundaries'
  );
  const hasLegacySchemaBoundaries = (() => {
    if (rawBoundaries === null) return false;
    try {
      const parsed = JSON.parse(rawBoundaries);

      return Array.isArray(parsed) && parsed.length > 0;
    } catch {
      return true;
    }
  })();
  const schema = toStr(row.schema, 'schema');
  const rawWireContract = toNullableStr(row.wire_contract, 'wire_contract');
  const decodedWireContract: Readonly<{
    wireContract?: SyncWireContract;
    wireContractState?: 'legacy-v5' | 'unrecognized';
  }> = (() => {
    if (rawWireContract === null) return {};
    try {
      const parsed: unknown = JSON.parse(rawWireContract);
      const current = validateSyncWireContractShape(parsed);

      if (current !== null) return { wireContract: current };
      const legacy = upgradeLegacyV5WireContract(parsed, schema);

      if (legacy !== null) {
        return { wireContract: legacy, wireContractState: 'legacy-v5' };
      }

      return { wireContractState: 'unrecognized' };
    } catch {
      return { wireContractState: 'unrecognized' };
    }
  })();

  return {
    epoch: toStr(row.epoch, 'epoch'),
    floor,
    ...(hasLegacySchemaBoundaries ? { hasLegacySchemaBoundaries: true } : {}),
    head: head ?? floor,
    revision: toNullableInt(row.revision, 'revision') ?? 0,
    rules: toNullableInt(row.rules, 'rules') ?? 0,
    schema,
    ...decodedSchemaIdentity,
    upgradeVersion: toNullableInt(row.upgrade_version, 'upgrade_version') ?? 0,
    ...decodedWireContract,
  };
};

export const matchesExpected = (
  current: StoredRoom | null,
  expected: SyncStorageExpected
): current is StoredRoom =>
  current !== null &&
  current.epoch === expected.epoch &&
  current.head === expected.head &&
  current.revision === expected.revision;

export const buildCommittedOutboxIntent = (
  room: string,
  seq: number,
  revision: number,
  item: PreparedOutboxIntent
): OutboxIntent => ({
  ackedAt: null,
  actor: item.intent.actor,
  at: item.intent.at,
  attemptCount: 0,
  claimExpiresAt: null,
  deadLetteredAt: null,
  deadLetterGeneration: 0,
  epoch: item.intent.epoch,
  hopDepth: item.intent.hopDepth,
  idempotencyKey: item.intent.idempotencyKey,
  lastError: null,
  maxAttempts: item.maxAttempts,
  nextAttemptAt: null,
  origin: item.intent.origin,
  payload: cloneValue(item.payload),
  principal: item.intent.principal,
  replayedCount: 0,
  revision,
  room,
  seq,
  topic: item.intent.topic,
  ...(item.intent.trigger === undefined
    ? {}
    : { trigger: item.intent.trigger }),
  ...(item.intent.txId === undefined ? {} : { txId: item.intent.txId }),
  version: item.intent.version,
});

export type StoredComplianceState = Readonly<{
  entries: readonly ComplianceLedgerEntry[];
  persistedHighWater: number;
}>;

export const decodeComplianceRows = (
  rows: readonly SqlRow[]
): StoredComplianceState => {
  const entries: ComplianceLedgerEntry[] = [];
  let persistedHighWater = 0;

  for (const row of rows) {
    entries.push(parseJson<ComplianceLedgerEntry>(row.payload, 'payload'));
    const recordedAt = toNullableInt(row.recorded_at, 'recorded_at') ?? 0;

    if (recordedAt > persistedHighWater) {
      persistedHighWater = recordedAt;
    }
  }

  return {
    entries,
    persistedHighWater: Math.max(
      persistedHighWater,
      computeComplianceHighWater(entries)
    ),
  };
};

export const validateComplianceAppendEntry = async (
  existing: readonly ComplianceLedgerEntry[],
  input: ComplianceLedgerEntry,
  options?: Readonly<{ trustRoots?: readonly DidKey[] }>
): Promise<Extract<SyncComplianceAppendResult, { ok: false }> | null> => {
  if (input.kind === 'erasure-certificate') {
    const checked = await verifyErasureCertificate(input, {
      ...(options?.trustRoots ? { trustRoots: options.trustRoots } : {}),
    });

    if (!checked.ok) {
      return Object.freeze({
        message: checked.reason,
        ok: false,
        reason: 'worm-violation' as const,
      });
    }

    return null;
  }

  const holds = materializeHoldStates(existing);
  const checked = await validateHoldTransition(holds.get(input.holdId), input, {
    ...(options?.trustRoots ? { trustRoots: options.trustRoots } : {}),
  });

  if (!checked.ok) {
    return Object.freeze({
      message: checked.reason,
      ok: false,
      reason: 'worm-violation' as const,
    });
  }

  return null;
};
