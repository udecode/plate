import { cloneValue } from '../../core/clone';
import type { EditorSchemaIdentity } from '../../interfaces/schema';
import {
  type ChangeOwner,
  type Checkpoint,
  type ClaimedOutboxIntent,
  collectLeaseReservationConflicts,
  composeLeasePresence,
  DELETED_IDS_MAX_BYTES,
  DELETED_IDS_MAX_ROWS,
  type DeletedIdRecord,
  deletedIdRecordBytes,
  hasConflictingReservationForBlocks,
  OUTBOX_MAX_BYTES,
  OUTBOX_MAX_ROWS,
  type OutboxIntent,
  readLeaseReservation,
  type ScopeRecord,
  type StoredEntry,
  type StoredProjectionRead,
  type StoredReceipt,
  type StoredRoom,
  type StoredTurnReceipt,
  stripPresenceReservation,
  type SyncActorLease,
  type SyncActorLeasePutResult,
  type SyncActorLeaseRemoveResult,
  type SyncOutboxAckResult,
  type SyncProjectionCursor,
  type SyncProjectionCursorCommitResult,
  type SyncRoomUpdateResult,
  type SyncSchemaBoundary,
  type SyncSettleResult,
  type SyncStorage,
  type SyncStorageExpected,
  type SyncStorageInit,
  type SyncStorageLimits,
} from '../server/storage';
import {
  assertValidConsumer,
  cloneJsonRecord,
  normalizeOutboxAck,
  normalizeOutboxClaim,
  normalizeOutboxList,
  normalizeProjectionLimit,
  prepareOutboxIntents,
} from '../server/storage-helpers';
import type {
  SyncLeaseReservation,
  SyncPresencePeerState,
} from '../wire/presence';
import type { RoomStorage, SqlValue } from './platform';

// An entry's `bytes` comes before its `change`, so reading `bytes` reads no
// change's overflow pages.
const TABLES = `
CREATE TABLE IF NOT EXISTS room (id INTEGER PRIMARY KEY CHECK (id = 0), epoch TEXT NOT NULL, schema TEXT NOT NULL, floor INTEGER NOT NULL, schema_identity TEXT, schema_boundaries TEXT, rules INTEGER NOT NULL DEFAULT 0, upgrade_version INTEGER NOT NULL DEFAULT 0, revision INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS entries (version INTEGER PRIMARY KEY, at INTEGER NOT NULL, writer TEXT NOT NULL, seq INTEGER NOT NULL, bytes INTEGER NOT NULL, change TEXT NOT NULL, principal TEXT, entry_meta TEXT, origin TEXT, hop_depth INTEGER);
CREATE TABLE IF NOT EXISTS entry_parts (version INTEGER NOT NULL, part INTEGER NOT NULL, bytes BLOB NOT NULL, PRIMARY KEY (version, part));
CREATE TABLE IF NOT EXISTS checkpoints (version INTEGER PRIMARY KEY, at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS checkpoint_parts (version INTEGER NOT NULL, part INTEGER NOT NULL, bytes BLOB NOT NULL, PRIMARY KEY (version, part));
CREATE TABLE IF NOT EXISTS marks (writer TEXT PRIMARY KEY, actor TEXT NOT NULL) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS receipts (epoch TEXT NOT NULL, writer TEXT NOT NULL, seq INTEGER NOT NULL, digest TEXT NOT NULL, status TEXT NOT NULL, version INTEGER NOT NULL, published TEXT, PRIMARY KEY (epoch, writer, seq)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS receipt_parts (epoch TEXT NOT NULL, writer TEXT NOT NULL, seq INTEGER NOT NULL, part INTEGER NOT NULL, bytes BLOB NOT NULL, PRIMARY KEY (epoch, writer, seq, part));
CREATE TABLE IF NOT EXISTS owners (change TEXT PRIMARY KEY, author TEXT) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS scopes (scope TEXT PRIMARY KEY, writer TEXT, max_counter INTEGER NOT NULL) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS deleted_ids (id TEXT PRIMARY KEY, kind TEXT NOT NULL, node_hash TEXT, target_id TEXT, deleted_by TEXT NOT NULL, version INTEGER NOT NULL, bytes INTEGER NOT NULL) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS deleted_ids_version_id ON deleted_ids (version, id);
CREATE TABLE IF NOT EXISTS room_counters (id INTEGER PRIMARY KEY CHECK (id = 0), outbox_seq INTEGER NOT NULL DEFAULT 0, lease_generation INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS outbox (seq INTEGER PRIMARY KEY, epoch TEXT NOT NULL, version INTEGER NOT NULL, revision INTEGER NOT NULL, at INTEGER NOT NULL, topic TEXT NOT NULL, idempotency_key TEXT NOT NULL, origin TEXT NOT NULL, hop_depth INTEGER NOT NULL, actor TEXT NOT NULL, principal TEXT NOT NULL, trigger_id TEXT, tx_id TEXT, payload TEXT NOT NULL, bytes INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, consumer TEXT, claim_token TEXT, claim_expires_at INTEGER, acked_at INTEGER);
CREATE INDEX IF NOT EXISTS outbox_claim_idx ON outbox (acked_at, claim_expires_at, seq);
CREATE TABLE IF NOT EXISTS outbox_keys (epoch TEXT NOT NULL, idempotency_key TEXT NOT NULL, seq INTEGER NOT NULL, PRIMARY KEY (epoch, idempotency_key)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS projection_cursors (consumer TEXT PRIMARY KEY, epoch TEXT NOT NULL, version INTEGER NOT NULL, meta TEXT, schema TEXT, updated_at INTEGER NOT NULL) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS actor_leases (peer TEXT PRIMARY KEY, actor TEXT NOT NULL, lease_id TEXT NOT NULL, epoch TEXT, generation INTEGER NOT NULL, acquired_at INTEGER NOT NULL, renewed_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, ttl_ms INTEGER NOT NULL, presence TEXT NOT NULL, reservation TEXT) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS actor_leases_expires ON actor_leases (expires_at);
CREATE TABLE IF NOT EXISTS turn_receipts (epoch TEXT NOT NULL, actor TEXT NOT NULL, idempotency_key TEXT NOT NULL, writer TEXT NOT NULL, seq INTEGER NOT NULL, revision INTEGER NOT NULL, outbox_seqs TEXT NOT NULL, PRIMARY KEY (epoch, actor, idempotency_key)) WITHOUT ROWID;
`;

/** A SQLite row holds at most 8 MB, so a document takes as many rows as it needs. */
const PART_BYTES = 2 * 1024 * 1024;
const CHUNKED_SENTINEL = '__chunked_parts__';
const textEncoder = new TextEncoder();

const encodeToParts = (text: string): ArrayBuffer[] => {
  const bytes = textEncoder.encode(text);
  const parts: ArrayBuffer[] = [];

  for (let start = 0; start < bytes.length; start += PART_BYTES) {
    parts.push(bytes.slice(start, start + PART_BYTES).buffer);
  }

  return parts;
};

const decodeParts = (partRows: readonly Row[]): string => {
  const decoder = new TextDecoder();
  const chunks: string[] = [];

  for (const part of partRows) {
    chunks.push(
      decoder.decode(new Uint8Array(part.bytes as ArrayBuffer), {
        stream: true,
      })
    );
  }
  const tail = decoder.decode();

  if (tail.length > 0) chunks.push(tail);

  return chunks.join('');
};

type Row = Record<string, SqlValue>;

const asStorageCall = <T>(read: () => T) =>
  new Promise<T>((resolve) => {
    resolve(read());
  });

const entryOf = (row: Row): StoredEntry => ({
  at: row.at as number,
  change: JSON.parse(row.change as string),
  ...(row.entry_meta === null || row.entry_meta === undefined
    ? {}
    : { entryMeta: JSON.parse(row.entry_meta as string) }),
  ...(row.hop_depth === null || row.hop_depth === undefined
    ? {}
    : { hopDepth: row.hop_depth as number }),
  ...(row.origin === null || row.origin === undefined
    ? {}
    : { origin: row.origin as string }),
  ...(row.principal === null || row.principal === undefined
    ? {}
    : { principal: row.principal as string }),
  seq: row.seq as number,
  version: row.version as number,
  writer: row.writer as string,
});

const receiptOf = (row: Row): StoredReceipt => ({
  digest: row.digest as string,
  key: {
    epoch: row.epoch as string,
    seq: row.seq as number,
    writer: row.writer as string,
  },
  ...(row.published === null
    ? {}
    : { published: JSON.parse(row.published as string) }),
  status: row.status as StoredReceipt['status'],
  version: row.version as number,
});

const deletedIdOf = (row: Row): DeletedIdRecord => ({
  deletedBy: row.deleted_by as string,
  id: row.id as string,
  kind: row.kind as DeletedIdRecord['kind'],
  nodeHash: row.node_hash as string | null,
  targetId: row.target_id as string | null,
  version: row.version as number,
});

const scopeOf = (row: Row): ScopeRecord => ({
  maxCounter: row.max_counter as number,
  scope: row.scope as string,
  writer: row.writer as string | null,
});

const outboxOf = (room: string, row: Row): OutboxIntent => ({
  ackedAt: (row.acked_at as number | null) ?? null,
  actor: row.actor as string,
  at: row.at as number,
  attempts: row.attempts as number,
  epoch: row.epoch as string,
  hopDepth: row.hop_depth as number,
  idempotencyKey: row.idempotency_key as string,
  origin: row.origin as string,
  payload: JSON.parse(row.payload as string),
  principal: row.principal as string,
  revision: row.revision as number,
  room,
  seq: row.seq as number,
  topic: row.topic as string,
  ...(row.trigger_id === null || row.trigger_id === undefined
    ? {}
    : { trigger: row.trigger_id as string }),
  ...(row.tx_id === null || row.tx_id === undefined
    ? {}
    : { txId: row.tx_id as string }),
  version: row.version as number,
});

const claimedOutboxOf = (room: string, row: Row): ClaimedOutboxIntent => ({
  ...outboxOf(room, row),
  claimExpiresAt: row.claim_expires_at as number,
  claimToken: row.claim_token as string,
  consumer: row.consumer as string,
});

const cursorOf = (room: string, row: Row): SyncProjectionCursor => ({
  consumer: row.consumer as string,
  epoch: row.epoch as string,
  ...(row.meta === null || row.meta === undefined
    ? {}
    : {
        meta: JSON.parse(row.meta as string) as Readonly<
          Record<string, unknown>
        >,
      }),
  room,
  ...(row.schema === null || row.schema === undefined
    ? {}
    : { schema: row.schema as string }),
  updatedAt: row.updated_at as number,
  version: row.version as number,
});

const leaseOf = (row: Row): SyncActorLease => {
  const reservation =
    row.reservation === null || row.reservation === undefined
      ? undefined
      : (JSON.parse(row.reservation as string) as SyncLeaseReservation);
  const presence = composeLeasePresence(
    JSON.parse(row.presence as string) as SyncPresencePeerState,
    reservation
  );

  return {
    acquiredAt: row.acquired_at as number,
    actor: row.actor as string,
    epoch: (row.epoch as string | null) ?? null,
    expiresAt: row.expires_at as number,
    generation: row.generation as number,
    leaseId: row.lease_id as string,
    peer: row.peer as string,
    presence,
    renewedAt: row.renewed_at as number,
    ...(reservation === undefined ? {} : { reservation }),
    ttlMs: row.ttl_ms as number,
  };
};

const matchesExpected = (
  current: StoredRoom | null,
  expected: SyncStorageExpected
): current is StoredRoom =>
  current !== null &&
  current.epoch === expected.epoch &&
  current.head === expected.head &&
  current.revision === expected.revision;

/** Storage for the one room a Durable Object holds, in its SQLite database. */
export const sqliteStorage = (
  room: string,
  storage: RoomStorage,
  limits: SyncStorageLimits = {}
): SyncStorage => {
  const maxDeletedIdRows = limits.maxDeletedIdRows ?? DELETED_IDS_MAX_ROWS;
  const maxDeletedIdBytes = limits.maxDeletedIdBytes ?? DELETED_IDS_MAX_BYTES;
  const maxOutboxRows = limits.maxOutboxRows ?? OUTBOX_MAX_ROWS;
  const maxOutboxBytes = limits.maxOutboxBytes ?? OUTBOX_MAX_BYTES;
  const { sql } = storage;
  const rows = (query: string, ...bindings: SqlValue[]) =>
    sql.exec(query, ...bindings).toArray();
  const ensureColumn = (table: string, column: string, definition: string) => {
    const columns = rows(`PRAGMA table_info(${table})`);

    if (!columns.some((row) => row.name === column)) {
      sql.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    }
  };
  const own = (name: string) => {
    if (name !== room) {
      throw new Error(`This object holds room ${room}, not room ${name}.`);
    }
  };
  const ensureCounters = () => {
    sql.exec(
      'INSERT OR IGNORE INTO room_counters (id, outbox_seq, lease_generation) VALUES (0, 0, 0)'
    );
  };
  const nextLeaseGeneration = (): number => {
    ensureCounters();
    sql.exec(
      'UPDATE room_counters SET lease_generation = lease_generation + 1 WHERE id = 0'
    );

    return rows('SELECT lease_generation FROM room_counters WHERE id = 0')[0]
      .lease_generation as number;
  };
  const nextOutboxSeq = (): number => {
    ensureCounters();
    sql.exec(
      'UPDATE room_counters SET outbox_seq = outbox_seq + 1 WHERE id = 0'
    );

    return rows('SELECT outbox_seq FROM room_counters WHERE id = 0')[0]
      .outbox_seq as number;
  };
  const pruneAckedOutbox = () => {
    const [{ count, total }] = rows(
      'SELECT COUNT(*) AS count, COALESCE(SUM(bytes), 0) AS total FROM outbox'
    );
    let remainingRows = count as number;
    let remainingBytes = total as number;

    if (remainingRows <= maxOutboxRows && remainingBytes <= maxOutboxBytes) {
      return;
    }

    const evicted: number[] = [];

    for (const row of sql.exec(
      'SELECT seq, bytes FROM outbox WHERE acked_at IS NOT NULL ORDER BY seq ASC'
    )) {
      if (remainingRows <= maxOutboxRows && remainingBytes <= maxOutboxBytes) {
        break;
      }
      evicted.push(row.seq as number);
      remainingRows -= 1;
      remainingBytes -= row.bytes as number;
    }
    for (const seq of evicted) {
      sql.exec('DELETE FROM outbox WHERE seq = ?', seq);
    }
  };
  const readOutboxBySeqs = (
    seqs: readonly number[]
  ): readonly OutboxIntent[] => {
    if (seqs.length === 0) return [];

    return seqs.flatMap((seq) => {
      const [row] = rows('SELECT * FROM outbox WHERE seq = ?', seq);

      return row ? [outboxOf(room, row)] : [];
    });
  };
  const readTurnReceiptSync = (
    epoch: string,
    actor: string,
    idempotencyKey: string
  ): StoredTurnReceipt | null => {
    const [turnRow] = rows(
      'SELECT writer, seq, revision, outbox_seqs FROM turn_receipts WHERE epoch = ? AND actor = ? AND idempotency_key = ?',
      epoch,
      actor,
      idempotencyKey
    );

    if (!turnRow) return null;

    const [receiptRow] = rows(
      'SELECT * FROM receipts WHERE epoch = ? AND writer = ? AND seq = ?',
      epoch,
      turnRow.writer,
      turnRow.seq
    );

    if (!receiptRow) return null;

    const seqs = JSON.parse(turnRow.outbox_seqs as string) as number[];

    return {
      outbox: readOutboxBySeqs(seqs),
      receipt: readReceiptRow(receiptRow),
      revision: turnRow.revision as number,
    };
  };
  const bindOwners = (owners: readonly ChangeOwner[]) => {
    for (const { author, change } of owners) {
      sql.exec(
        'INSERT INTO owners (change, author) VALUES (?, ?) ON CONFLICT DO NOTHING',
        change,
        author
      );
    }
  };
  const bindScopes = (scopes: readonly ScopeRecord[]) => {
    for (const { maxCounter, scope, writer } of scopes) {
      sql.exec(
        'INSERT INTO scopes (scope, writer, max_counter) VALUES (?, ?, ?) ON CONFLICT(scope) DO UPDATE SET max_counter = MAX(scopes.max_counter, excluded.max_counter)',
        scope,
        writer,
        maxCounter
      );
    }
  };
  const applyDeletedIds = (
    deletedIds: readonly DeletedIdRecord[],
    restoredIds: readonly string[]
  ) => {
    for (const id of restoredIds) {
      sql.exec('DELETE FROM deleted_ids WHERE id = ?', id);
    }
    for (const record of deletedIds) {
      sql.exec(
        'INSERT OR REPLACE INTO deleted_ids (id, kind, node_hash, target_id, deleted_by, version, bytes) VALUES (?, ?, ?, ?, ?, ?, ?)',
        record.id,
        record.kind,
        record.nodeHash,
        record.targetId,
        record.deletedBy,
        record.version,
        deletedIdRecordBytes(record)
      );
    }

    const [{ count, total }] = rows(
      'SELECT COUNT(*) AS count, COALESCE(SUM(bytes), 0) AS total FROM deleted_ids'
    );
    let remainingRows = count as number;
    let remainingBytes = total as number;

    if (
      remainingRows <= maxDeletedIdRows &&
      remainingBytes <= maxDeletedIdBytes
    ) {
      return;
    }

    const evicted: string[] = [];

    for (const row of sql.exec(
      'SELECT id, bytes FROM deleted_ids ORDER BY version ASC, id ASC'
    )) {
      if (
        remainingRows <= maxDeletedIdRows &&
        remainingBytes <= maxDeletedIdBytes
      ) {
        break;
      }
      evicted.push(row.id as string);
      remainingRows -= 1;
      remainingBytes -= row.bytes as number;
    }

    for (const id of evicted) {
      sql.exec('DELETE FROM deleted_ids WHERE id = ?', id);
    }
  };
  const readEntryRow = (row: Row): StoredEntry => {
    const rawChange =
      row.change === CHUNKED_SENTINEL
        ? decodeParts(
            rows(
              'SELECT bytes FROM entry_parts WHERE version = ? ORDER BY part',
              row.version
            )
          )
        : (row.change as string);

    return entryOf({ ...row, change: rawChange });
  };
  const readReceiptRow = (row: Row): StoredReceipt => {
    const rawPublished =
      row.published === CHUNKED_SENTINEL
        ? decodeParts(
            rows(
              'SELECT bytes FROM receipt_parts WHERE epoch = ? AND writer = ? AND seq = ? ORDER BY part',
              row.epoch,
              row.writer,
              row.seq
            )
          )
        : row.published;

    return receiptOf({ ...row, published: rawPublished });
  };
  const writeCheckpoint = ({ at, document, version }: Checkpoint) => {
    const parts = encodeToParts(JSON.stringify(document));

    sql.exec(
      'INSERT OR REPLACE INTO checkpoints (version, at) VALUES (?, ?)',
      version,
      at
    );
    sql.exec('DELETE FROM checkpoint_parts WHERE version = ?', version);
    for (let i = 0; i < parts.length; i += 1) {
      sql.exec(
        'INSERT INTO checkpoint_parts (version, part, bytes) VALUES (?, ?, ?)',
        version,
        i,
        parts[i]
      );
    }
  };
  const initRoom = ({
    checkpoint,
    owners,
    rules,
    schema,
    schemaIdentity,
    scopes,
  }: SyncStorageInit) => {
    sql.exec(
      'INSERT INTO room (id, epoch, schema, floor, schema_identity, rules, upgrade_version, revision) VALUES (0, ?, ?, ?, ?, ?, ?, 0)',
      crypto.randomUUID(),
      schema,
      checkpoint.version,
      JSON.stringify(schemaIdentity),
      rules,
      checkpoint.version
    );
    writeCheckpoint(checkpoint);
    bindOwners(owners());
    bindScopes(scopes?.() ?? []);
  };
  const floorOf = () => rows('SELECT floor FROM room')[0].floor as number;
  const compactThrough = (through: number, epoch: string) => {
    const [{ version }] = rows(
      'SELECT MAX(version) AS version FROM checkpoints WHERE version <= ?',
      through
    );
    const current = floorOf();
    const floor = Math.max(current, (version as number | null) ?? 0);

    if (floor === current) return;

    sql.exec('UPDATE room SET floor = ?', floor);
    const [bRow] = rows('SELECT schema_boundaries FROM room');
    if (bRow && typeof bRow.schema_boundaries === 'string') {
      const parsed = JSON.parse(bRow.schema_boundaries) as SyncSchemaBoundary[];
      const retained = parsed.filter((b) => b.version >= floor);

      sql.exec(
        'UPDATE room SET schema_boundaries = ?',
        retained.length > 0 ? JSON.stringify(retained) : null
      );
    }
    sql.exec('DELETE FROM entries WHERE version <= ?', floor);
    sql.exec('DELETE FROM entry_parts WHERE version <= ?', floor);
    sql.exec('DELETE FROM checkpoints WHERE version < ?', floor);
    sql.exec('DELETE FROM checkpoint_parts WHERE version < ?', floor);
    sql.exec('DELETE FROM deleted_ids WHERE version <= ?', floor);
    sql.exec(
      'DELETE FROM receipt_parts WHERE epoch = ? AND (writer, seq) IN (SELECT writer, seq FROM receipts WHERE epoch = ? AND version <= ?)',
      epoch,
      epoch,
      floor
    );
    sql.exec(
      'UPDATE receipts SET published = NULL WHERE epoch = ? AND version <= ?',
      epoch,
      floor
    );
  };
  const checkpointOf = (row: Row): Checkpoint => ({
    at: row.at as number,
    document: JSON.parse(
      decodeParts(
        rows(
          'SELECT bytes FROM checkpoint_parts WHERE version = ? ORDER BY part',
          row.version
        )
      )
    ),
    version: row.version as number,
  });
  const stored = (): StoredRoom | null => {
    const [row] = rows(
      'SELECT epoch, schema, floor, schema_identity, schema_boundaries, rules, upgrade_version, revision FROM room'
    );

    if (!row) return null;

    const [{ head }] = rows('SELECT MAX(version) AS head FROM entries');
    const parsedBoundaries =
      row.schema_boundaries === null || row.schema_boundaries === undefined
        ? undefined
        : (JSON.parse(row.schema_boundaries as string) as SyncSchemaBoundary[]);

    return {
      epoch: row.epoch as string,
      floor: row.floor as number,
      head: (head as number | null) ?? (row.floor as number),
      revision: (row.revision as number | null) ?? 0,
      rules: (row.rules as number | null) ?? 0,
      schema: row.schema as string,
      ...(parsedBoundaries && parsedBoundaries.length > 0
        ? { schemaBoundaries: parsedBoundaries }
        : {}),
      schemaIdentity:
        row.schema_identity === null || row.schema_identity === undefined
          ? null
          : (JSON.parse(row.schema_identity as string) as EditorSchemaIdentity),
      upgradeVersion: (row.upgrade_version as number | null) ?? 0,
    };
  };

  sql.exec(TABLES);
  ensureColumn('room', 'schema_identity', 'TEXT');
  ensureColumn('room', 'schema_boundaries', 'TEXT');
  ensureColumn('room', 'rules', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn('room', 'upgrade_version', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn('room', 'revision', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn('projection_cursors', 'schema', 'TEXT');
  ensureColumn('entries', 'principal', 'TEXT');
  ensureColumn('entries', 'entry_meta', 'TEXT');
  ensureColumn('entries', 'origin', 'TEXT');
  ensureColumn('entries', 'hop_depth', 'INTEGER');
  ensureColumn('actor_leases', 'reservation', 'TEXT');
  ensureCounters();

  return {
    ackOutbox: (name, options) =>
      asStorageCall((): SyncOutboxAckResult => {
        own(name);
        const { claimToken, consumer, now, seqs } = normalizeOutboxAck(options);

        if (seqs.length === 0) return { acked: [], rejected: [] };

        return storage.transactionSync((): SyncOutboxAckResult => {
          const acked: number[] = [];
          const rejected: number[] = [];

          for (const seq of seqs) {
            const [row] = rows(
              'SELECT acked_at, consumer, claim_token, claim_expires_at FROM outbox WHERE seq = ?',
              seq
            );

            if (
              row &&
              row.acked_at === null &&
              row.consumer === consumer &&
              row.claim_token === claimToken &&
              typeof row.claim_expires_at === 'number' &&
              row.claim_expires_at > now
            ) {
              sql.exec(
                'UPDATE outbox SET acked_at = ?, claim_token = NULL, claim_expires_at = NULL WHERE seq = ?',
                now,
                seq
              );
              acked.push(seq);
            } else {
              rejected.push(seq);
            }
          }
          if (acked.length > 0) {
            pruneAckedOutbox();
          }

          return { acked, rejected };
        });
      }),
    checkpoint: (name, version) =>
      asStorageCall(() => {
        own(name);

        const [row] = rows(
          'SELECT version, at FROM checkpoints WHERE version <= ? ORDER BY version DESC LIMIT 1',
          version
        );

        return row ? checkpointOf(row) : null;
      }),
    checkpoints: (name, version) =>
      asStorageCall(() => {
        own(name);

        return rows(
          'SELECT version, at FROM checkpoints WHERE version >= (SELECT COALESCE(MAX(version), ?) FROM checkpoints WHERE version <= ?) ORDER BY version',
          version,
          version
        ).map((row) => ({
          at: row.at as number,
          version: row.version as number,
        }));
      }),
    claimOutbox: (name, options) =>
      asStorageCall((): readonly ClaimedOutboxIntent[] => {
        own(name);
        const { consumer, leaseMs, limit, now, topics } =
          normalizeOutboxClaim(options);

        if (topics !== null && topics.length === 0) return [];

        return storage.transactionSync((): readonly ClaimedOutboxIntent[] => {
          const bindings: SqlValue[] = [now];
          let topicClause = '';

          if (topics !== null) {
            topicClause = ` AND topic IN (${topics.map(() => '?').join(', ')})`;
            bindings.push(...topics);
          }
          bindings.push(limit);

          const selected = rows(
            `SELECT * FROM outbox WHERE acked_at IS NULL AND (claim_expires_at IS NULL OR claim_expires_at <= ?)${topicClause} ORDER BY seq ASC LIMIT ?`,
            ...bindings
          );

          if (selected.length === 0) return [];

          const claimToken = crypto.randomUUID();
          const claimExpiresAt = now + leaseMs;
          const claimed: ClaimedOutboxIntent[] = [];

          for (const row of selected) {
            const nextAttempts = (row.attempts as number) + 1;

            sql.exec(
              'UPDATE outbox SET consumer = ?, claim_token = ?, claim_expires_at = ?, attempts = ? WHERE seq = ?',
              consumer,
              claimToken,
              claimExpiresAt,
              nextAttempts,
              row.seq
            );
            claimed.push(
              claimedOutboxOf(room, {
                ...row,
                attempts: nextAttempts,
                claim_expires_at: claimExpiresAt,
                claim_token: claimToken,
                consumer,
              })
            );
          }

          return claimed;
        });
      }),
    commitProjectionCursor: (name, consumer, update) =>
      asStorageCall((): SyncProjectionCursorCommitResult => {
        own(name);
        const validConsumer = assertValidConsumer(consumer);
        const clonedMeta = cloneJsonRecord(update.meta);

        return storage.transactionSync((): SyncProjectionCursorCommitResult => {
          const current = stored();
          const [existingRow] = rows(
            'SELECT consumer, epoch, version, meta, schema, updated_at FROM projection_cursors WHERE consumer = ?',
            validConsumer
          );
          const existing = existingRow ? cursorOf(room, existingRow) : null;

          if (!current || current.epoch !== update.epoch) {
            return { actual: existing, ok: false, reason: 'epoch' };
          }
          if (
            !Number.isSafeInteger(update.version) ||
            update.version < 0 ||
            update.version > current.head
          ) {
            return { actual: existing, ok: false, reason: 'ahead' };
          }
          if (
            update.expectedEpoch !== undefined &&
            (existing?.epoch ?? null) !== update.expectedEpoch
          ) {
            return { actual: existing, ok: false, reason: 'stale' };
          }
          if (
            update.expectedVersion !== undefined &&
            (existing?.version ?? null) !== update.expectedVersion
          ) {
            return { actual: existing, ok: false, reason: 'stale' };
          }
          if (
            update.expectedSchema !== undefined &&
            current.schema !== update.expectedSchema
          ) {
            return { actual: existing, ok: false, reason: 'stale' };
          }
          const nextSchema = update.schema ?? update.expectedSchema;

          if (
            existing &&
            existing.epoch === update.epoch &&
            (existing.schema === undefined ||
              existing.schema === (nextSchema ?? current.schema)) &&
            update.version < existing.version
          ) {
            return { actual: existing, ok: false, reason: 'regressed' };
          }

          const updatedAt = Date.now();

          sql.exec(
            'INSERT OR REPLACE INTO projection_cursors (consumer, epoch, version, meta, schema, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
            validConsumer,
            update.epoch,
            update.version,
            clonedMeta === undefined ? null : JSON.stringify(clonedMeta),
            nextSchema ?? null,
            updatedAt
          );

          return {
            cursor: {
              consumer: validConsumer,
              epoch: update.epoch,
              ...(clonedMeta === undefined ? {} : { meta: clonedMeta }),
              room,
              ...(nextSchema === undefined ? {} : { schema: nextSchema }),
              updatedAt,
              version: update.version,
            },
            ok: true,
          };
        });
      }),
    deletedIds: (name, ids) =>
      asStorageCall(() => {
        own(name);

        return ids.flatMap((id) => {
          const [row] = rows(
            'SELECT id, kind, node_hash, target_id, deleted_by, version FROM deleted_ids WHERE id = ?',
            id
          );

          return row ? [deletedIdOf(row)] : [];
        });
      }),
    entries: (name, version, throughVersion) =>
      asStorageCall(() => {
        own(name);

        return (
          throughVersion === undefined
            ? rows(
                'SELECT version, at, writer, seq, change, principal, entry_meta, origin, hop_depth FROM entries WHERE version > ? ORDER BY version',
                version
              )
            : rows(
                'SELECT version, at, writer, seq, change, principal, entry_meta, origin, hop_depth FROM entries WHERE version > ? AND version <= ? ORDER BY version',
                version,
                throughVersion
              )
        ).map(readEntryRow);
      }),
    getProjectionCursor: (name, consumer) =>
      asStorageCall(() => {
        own(name);
        const validConsumer = assertValidConsumer(consumer);
        const [row] = rows(
          'SELECT consumer, epoch, version, meta, schema, updated_at FROM projection_cursors WHERE consumer = ?',
          validConsumer
        );

        return row ? cursorOf(room, row) : null;
      }),
    lastSeq: (name, writer) =>
      asStorageCall(() => {
        own(name);

        const [roomRow] = rows('SELECT epoch FROM room');

        if (!roomRow) return 0;

        const [{ seq }] = rows(
          'SELECT COALESCE(MAX(seq), 0) AS seq FROM receipts WHERE epoch = ? AND writer = ?',
          roomRow.epoch,
          writer
        );

        return seq as number;
      }),
    listActorLeases: (name, now = Date.now()) =>
      asStorageCall(() => {
        own(name);

        return rows(
          'SELECT peer, actor, lease_id, epoch, generation, acquired_at, renewed_at, expires_at, ttl_ms, presence, reservation FROM actor_leases WHERE expires_at > ? ORDER BY peer ASC',
          now
        ).map(leaseOf);
      }),
    listOutbox: (name, options) =>
      asStorageCall(() => {
        own(name);
        const { afterSeq, includeAcked, limit, topics } =
          normalizeOutboxList(options);

        if (topics !== null && topics.length === 0) return [];

        const bindings: SqlValue[] = [afterSeq];
        let clause = 'seq > ?';

        if (!includeAcked) {
          clause += ' AND acked_at IS NULL';
        }
        if (topics !== null) {
          clause += ` AND topic IN (${topics.map(() => '?').join(', ')})`;
          bindings.push(...topics);
        }
        bindings.push(limit);

        return rows(
          `SELECT * FROM outbox WHERE ${clause} ORDER BY seq ASC LIMIT ?`,
          ...bindings
        ).map((row) => outboxOf(room, row));
      }),
    listOutboxRooms: (now = Date.now(), limit = 100) =>
      asStorageCall(() => {
        normalizeOutboxList({ limit });
        const [row] = rows(
          'SELECT seq FROM outbox WHERE acked_at IS NULL AND (claim_expires_at IS NULL OR claim_expires_at <= ?) ORDER BY seq ASC LIMIT 1',
          now
        );

        return row ? [room] : [];
      }),
    load: (name, create) =>
      asStorageCall(() => {
        own(name);

        const existing = stored();

        if (existing) return existing;

        storage.transactionSync(() => {
          if (stored()) return;
          initRoom(create);
        });

        return stored() as StoredRoom;
      }),
    logged: (name, version) =>
      asStorageCall(() => {
        own(name);

        return rows(
          'SELECT COALESCE(SUM(bytes), 0) AS bytes FROM entries WHERE version > ?',
          version
        )[0].bytes as number;
      }),
    mark: (name, writer) =>
      asStorageCall(() => {
        own(name);

        const [row] = rows(
          'SELECT writer, actor FROM marks WHERE writer = ?',
          writer
        );

        return row
          ? { actor: row.actor as string, writer: row.writer as string }
          : null;
      }),
    nextLeaseDeadline: (name) =>
      asStorageCall(() => {
        own(name);
        const [row] = rows(
          'SELECT MIN(expires_at) AS next_deadline FROM actor_leases'
        );

        return typeof row?.next_deadline === 'number'
          ? row.next_deadline
          : null;
      }),
    owners: (name, changes) =>
      asStorageCall(() => {
        own(name);

        return changes.flatMap((change) => {
          const [row] = rows(
            'SELECT author FROM owners WHERE change = ?',
            change
          );

          return row ? [{ author: row.author as string | null, change }] : [];
        });
      }),
    peek: (name) =>
      asStorageCall(() => {
        own(name);

        return stored();
      }),
    pruneActorLeases: (name, now) =>
      asStorageCall(() => {
        own(name);

        const expired = rows(
          'SELECT peer FROM actor_leases WHERE expires_at <= ? ORDER BY peer ASC',
          now
        ).map((row) => row.peer as string);

        if (expired.length === 0) return [];

        return storage.transactionSync(() => {
          const currentExpired = rows(
            'SELECT peer FROM actor_leases WHERE expires_at <= ? ORDER BY peer ASC',
            now
          ).map((row) => row.peer as string);

          if (currentExpired.length > 0) {
            sql.exec('DELETE FROM actor_leases WHERE expires_at <= ?', now);
          }

          return currentExpired;
        });
      }),
    putActorLease: (name, input) =>
      asStorageCall((): SyncActorLeasePutResult => {
        own(name);

        return storage.transactionSync((): SyncActorLeasePutResult => {
          const activeRows = rows(
            'SELECT peer, actor, lease_id, epoch, generation, acquired_at, renewed_at, expires_at, ttl_ms, presence, reservation FROM actor_leases WHERE expires_at > ? ORDER BY peer ASC',
            input.now
          );
          const activeLeases = activeRows.map(leaseOf);
          const existing =
            activeLeases.find((lease) => lease.peer === input.peer) ?? null;

          if (
            input.expectedEpoch !== undefined ||
            input.expectedRevision !== undefined
          ) {
            const currentRoom = stored();

            if (input.expectedRevision !== undefined) {
              if (
                !currentRoom ||
                currentRoom.epoch !== input.expectedEpoch ||
                currentRoom.revision !== input.expectedRevision
              ) {
                return {
                  actualGeneration: existing?.generation ?? null,
                  ok: false,
                  reason: 'epoch',
                };
              }
            } else if (
              currentRoom &&
              currentRoom.epoch !== input.expectedEpoch
            ) {
              return {
                actualGeneration: existing?.generation ?? null,
                ok: false,
                reason: 'epoch',
              };
            }
          }

          if (input.expectedGeneration !== undefined) {
            if (input.expectedGeneration === 0) {
              if (existing !== null) {
                return {
                  actualGeneration: existing.generation,
                  ok: false,
                  reason: 'generation',
                };
              }
            } else if (
              existing === null ||
              existing.generation !== input.expectedGeneration
            ) {
              return {
                actualGeneration: existing?.generation ?? null,
                ok: false,
                reason: 'generation',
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
                actualGeneration: existing?.generation ?? null,
                conflicts,
                ok: false,
                reason: 'conflict',
              };
            }
          }

          if (!existing && activeLeases.length >= input.maxLeases) {
            return { actualGeneration: null, ok: false, reason: 'limit' };
          }

          sql.exec('DELETE FROM actor_leases WHERE expires_at <= ?', input.now);

          const isRenewal =
            existing !== null && input.expectedGeneration !== undefined;
          const generation = isRenewal
            ? existing.generation
            : nextLeaseGeneration();
          const acquiredAt = isRenewal ? existing.acquiredAt : input.now;
          const ttlMs = Math.max(0, input.expiresAt - input.now);
          const storedPresence = stripPresenceReservation(input.presence);
          const storedReservation =
            input.reservation === undefined
              ? undefined
              : cloneValue(input.reservation);

          sql.exec(
            'INSERT OR REPLACE INTO actor_leases (peer, actor, lease_id, epoch, generation, acquired_at, renewed_at, expires_at, ttl_ms, presence, reservation) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
            input.peer,
            input.actor,
            input.leaseId,
            input.epoch,
            generation,
            acquiredAt,
            input.now,
            input.expiresAt,
            ttlMs,
            JSON.stringify(storedPresence),
            storedReservation === undefined
              ? null
              : JSON.stringify(storedReservation)
          );

          return {
            lease: {
              acquiredAt,
              actor: input.actor,
              epoch: input.epoch,
              expiresAt: input.expiresAt,
              generation,
              leaseId: input.leaseId,
              peer: input.peer,
              presence: composeLeasePresence(
                cloneValue(storedPresence),
                storedReservation
              ),
              renewedAt: input.now,
              ...(storedReservation === undefined
                ? {}
                : { reservation: storedReservation }),
              ttlMs,
            },
            ok: true,
          };
        });
      }),
    reach: (name, limit) =>
      asStorageCall(() => {
        own(name);

        let total = 0;

        for (const row of sql.exec(
          'SELECT version, bytes FROM entries ORDER BY version DESC'
        )) {
          total += row.bytes as number;
          if (total > limit) return row.version as number;
        }

        return floorOf();
      }),
    readProjectionDelta: (name, consumer, options) =>
      asStorageCall((): StoredProjectionRead | null => {
        own(name);
        const validConsumer = assertValidConsumer(consumer);
        const limit = normalizeProjectionLimit(options?.limit);

        return storage.transactionSync((): StoredProjectionRead | null => {
          const current = stored();

          if (!current) return null;

          const [cursorRow] = rows(
            'SELECT consumer, epoch, version, meta, schema, updated_at FROM projection_cursors WHERE consumer = ?',
            validConsumer
          );
          const cursor = cursorRow ? cursorOf(room, cursorRow) : null;
          const crossedSchemaBoundary =
            cursor !== null &&
            (cursor.schema === undefined
              ? (current.schemaBoundaries?.some(
                  (boundary) => boundary.version >= cursor.version
                ) ?? false)
              : cursor.schema !== current.schema ||
                (current.schemaBoundaries?.some(
                  (boundary) => boundary.version > cursor.version
                ) ??
                  false));

          if (
            !cursor ||
            cursor.epoch !== current.epoch ||
            cursor.version < current.floor ||
            crossedSchemaBoundary
          ) {
            const [cpRow] = rows(
              'SELECT version, at FROM checkpoints WHERE version <= ? ORDER BY version DESC LIMIT 1',
              current.head
            );

            if (!cpRow) return null;

            const checkpoint = checkpointOf(cpRow);
            const tail = rows(
              'SELECT version, at, writer, seq, change, principal, entry_meta, origin, hop_depth FROM entries WHERE version > ? AND version <= ? ORDER BY version',
              checkpoint.version,
              current.head
            ).map(readEntryRow);

            return {
              checkpoint,
              cursor,
              entries: tail,
              epoch: current.epoch,
              floor: current.floor,
              kind: 'snapshot',
              room,
              schema: current.schema,
              version: current.head,
            };
          }

          if (cursor.version >= current.head) {
            return {
              cursor,
              epoch: current.epoch,
              kind: 'up-to-date',
              room,
              schema: current.schema,
              version: current.head,
            };
          }

          const entryRows = rows(
            'SELECT version, at, writer, seq, change, principal, entry_meta, origin, hop_depth FROM entries WHERE version > ? AND version <= ? ORDER BY version ASC LIMIT ?',
            cursor.version,
            current.head,
            limit + 1
          );
          const hasMore = entryRows.length > limit;
          const page = (hasMore ? entryRows.slice(0, limit) : entryRows).map(
            readEntryRow
          );
          const toVersion = page.at(-1)?.version ?? cursor.version;

          return {
            cursor,
            entries: page,
            epoch: current.epoch,
            fromVersion: cursor.version,
            hasMore,
            kind: 'delta',
            room,
            schema: current.schema,
            toVersion,
          };
        });
      }),
    readSnapshot: (name, version) =>
      asStorageCall(() => {
        own(name);

        const current = stored();

        if (!current) return null;

        const target = version ?? current.head;

        if (
          !Number.isSafeInteger(target) ||
          target < current.floor ||
          target > current.head
        ) {
          return null;
        }

        const [checkpointRow] = rows(
          'SELECT version, at FROM checkpoints WHERE version <= ? ORDER BY version DESC LIMIT 1',
          target
        );

        if (!checkpointRow) return null;

        const checkpoint = checkpointOf(checkpointRow);
        const entryRows = rows(
          'SELECT version, at, writer, seq, bytes, change, principal, entry_meta, origin, hop_depth FROM entries WHERE version > ? AND version <= ? ORDER BY version',
          checkpoint.version,
          target
        );
        let logged = 0;

        for (const row of entryRows) {
          logged += row.bytes as number;
        }

        return {
          checkpoint,
          entries: entryRows.map(readEntryRow),
          logged,
          room: current,
        };
      }),
    receipt: (name, { epoch, seq, writer }) =>
      asStorageCall(() => {
        own(name);

        const [row] = rows(
          'SELECT * FROM receipts WHERE epoch = ? AND writer = ? AND seq = ?',
          epoch,
          writer,
          seq
        );

        return row ? readReceiptRow(row) : null;
      }),
    removeActorLease: (name, peer, expectedGeneration) =>
      asStorageCall((): SyncActorLeaseRemoveResult => {
        own(name);

        return storage.transactionSync((): SyncActorLeaseRemoveResult => {
          const [existingRow] = rows(
            'SELECT generation FROM actor_leases WHERE peer = ?',
            peer
          );
          const existingGen =
            existingRow === undefined
              ? null
              : (existingRow.generation as number);

          if (
            expectedGeneration !== undefined &&
            existingGen !== expectedGeneration
          ) {
            return {
              actualGeneration: existingGen,
              ok: false,
              reason: 'generation',
            };
          }
          if (existingGen === null) {
            return { ok: true, removed: false };
          }
          sql.exec('DELETE FROM actor_leases WHERE peer = ?', peer);

          return { ok: true, removed: true };
        });
      }),
    reset: (name, create, expected) =>
      asStorageCall((): SyncRoomUpdateResult => {
        own(name);

        return storage.transactionSync((): SyncRoomUpdateResult => {
          if (expected) {
            const current = stored();

            if (!matchesExpected(current, expected)) {
              return { actual: current, ok: false };
            }
          }

          sql.exec('DELETE FROM room');
          sql.exec('DELETE FROM entries');
          sql.exec('DELETE FROM entry_parts');
          sql.exec('DELETE FROM checkpoints');
          sql.exec('DELETE FROM checkpoint_parts');
          sql.exec('DELETE FROM marks');
          sql.exec('DELETE FROM receipts');
          sql.exec('DELETE FROM receipt_parts');
          sql.exec('DELETE FROM owners');
          sql.exec('DELETE FROM scopes');
          sql.exec('DELETE FROM deleted_ids');
          sql.exec('DELETE FROM turn_receipts');
          sql.exec('DELETE FROM actor_leases');
          // Preserve room_counters (outbox_seq, lease_generation), outbox, outbox_keys,
          // and projection_cursors across epoch resets.
          initRoom(create);

          return { ok: true, room: stored() as StoredRoom };
        });
      }),
    scopes: (name, scopeNames) =>
      asStorageCall(() => {
        own(name);

        return scopeNames.flatMap((scope) => {
          const [row] = rows(
            'SELECT scope, writer, max_counter FROM scopes WHERE scope = ?',
            scope
          );

          return row ? [scopeOf(row)] : [];
        });
      }),
    settle: (
      name,
      {
        checkpoint,
        deletedIds,
        entry,
        expected,
        expectedLease,
        mark,
        outbox,
        owners,
        receipt,
        remappedReservations,
        reservationCheck,
        restoredIds,
        scopes,
        turnIdempotencyKey,
      }
    ) =>
      asStorageCall((): SyncSettleResult => {
        own(name);
        const preparedOutbox = prepareOutboxIntents(outbox);

        return storage.transactionSync((): SyncSettleResult => {
          const current = stored();

          if (!current || current.epoch !== expected.epoch) {
            return { actual: current, ok: false, reason: 'conflict' };
          }

          if (turnIdempotencyKey) {
            const existingTurn = readTurnReceiptSync(
              current.epoch,
              turnIdempotencyKey.actor,
              turnIdempotencyKey.key
            );

            if (existingTurn) {
              return {
                ok: false,
                outbox: existingTurn.outbox,
                reason: 'duplicate',
                receipt: existingTurn.receipt,
                revision: existingTurn.revision,
              };
            }
          }

          if (expectedLease) {
            const [leaseRow] = rows(
              'SELECT generation, expires_at FROM actor_leases WHERE peer = ?',
              expectedLease.peer
            );
            const checkNow = expectedLease.now;
            const activeGen =
              leaseRow && (leaseRow.expires_at as number) > checkNow
                ? (leaseRow.generation as number)
                : null;

            if (activeGen !== expectedLease.generation) {
              return {
                actualGeneration: activeGen,
                ok: false,
                reason: 'lease',
              };
            }
          }

          if (!matchesExpected(current, expected)) {
            return { actual: current, ok: false, reason: 'conflict' };
          }
          if (reservationCheck && reservationCheck.blocks.length > 0) {
            const reservedRows = rows(
              'SELECT peer, actor, lease_id, epoch, generation, acquired_at, renewed_at, expires_at, ttl_ms, presence, reservation FROM actor_leases WHERE expires_at > ? AND reservation IS NOT NULL',
              reservationCheck.now
            );

            if (
              hasConflictingReservationForBlocks(reservedRows.map(leaseOf), {
                blocks: reservationCheck.blocks,
                epoch: expected.epoch,
                ...(reservationCheck.excludePeer === undefined
                  ? {}
                  : { excludePeer: reservationCheck.excludePeer }),
                now: reservationCheck.now,
              })
            ) {
              return { ok: false, reason: 'reservation' };
            }
          }
          if (entry && entry.version !== current.head + 1) {
            return { actual: current, ok: false, reason: 'conflict' };
          }

          const [existingMark] = rows(
            'SELECT actor FROM marks WHERE writer = ?',
            mark.writer
          );

          if (existingMark && existingMark.actor !== mark.actor) {
            return { actual: current, ok: false, reason: 'conflict' };
          }

          const [existingReceipt] = rows(
            'SELECT digest FROM receipts WHERE epoch = ? AND writer = ? AND seq = ?',
            receipt.key.epoch,
            receipt.key.writer,
            receipt.key.seq
          );

          if (existingReceipt) {
            return { actual: current, ok: false, reason: 'conflict' };
          }

          // Pre-check outbox dedup and unacked capacity before any write.
          const toInsert = preparedOutbox.filter((item) => {
            const [existingKey] = rows(
              'SELECT seq FROM outbox_keys WHERE epoch = ? AND idempotency_key = ?',
              item.intent.epoch,
              item.intent.idempotencyKey
            );

            return !existingKey;
          });

          if (toInsert.length > 0) {
            const [{ count, total }] = rows(
              'SELECT COUNT(*) AS count, COALESCE(SUM(bytes), 0) AS total FROM outbox WHERE acked_at IS NULL'
            );
            let addedBytes = 0;

            for (const item of toInsert) addedBytes += item.bytes;

            if (
              (count as number) + toInsert.length > maxOutboxRows ||
              (total as number) + addedBytes > maxOutboxBytes
            ) {
              return { ok: false, reason: 'outbox-limit' };
            }
          }

          if (entry) {
            const serializedChange = JSON.stringify(entry.change);
            const chunkEntry =
              serializedChange.length * 3 > PART_BYTES &&
              textEncoder.encode(serializedChange).byteLength > PART_BYTES;

            sql.exec(
              'INSERT INTO entries (version, at, writer, seq, bytes, change, principal, entry_meta, origin, hop_depth) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
              entry.version,
              entry.at,
              entry.writer,
              entry.seq,
              entry.bytes,
              chunkEntry ? CHUNKED_SENTINEL : serializedChange,
              entry.principal ?? null,
              entry.entryMeta === undefined
                ? null
                : JSON.stringify(entry.entryMeta),
              entry.origin ?? null,
              entry.hopDepth ?? null
            );
            if (chunkEntry) {
              const parts = encodeToParts(serializedChange);

              sql.exec(
                'DELETE FROM entry_parts WHERE version = ?',
                entry.version
              );
              for (let i = 0; i < parts.length; i += 1) {
                sql.exec(
                  'INSERT INTO entry_parts (version, part, bytes) VALUES (?, ?, ?)',
                  entry.version,
                  i,
                  parts[i]
                );
              }
            }
          }
          bindOwners(owners ?? []);
          bindScopes(scopes ?? []);
          if ((deletedIds?.length ?? 0) > 0 || (restoredIds?.length ?? 0) > 0) {
            applyDeletedIds(deletedIds ?? [], restoredIds ?? []);
          }
          if (!existingMark) {
            sql.exec(
              'INSERT INTO marks (writer, actor) VALUES (?, ?)',
              mark.writer,
              mark.actor
            );
          }
          const serializedPublished = receipt.published
            ? JSON.stringify(receipt.published)
            : null;
          const chunkReceipt =
            serializedPublished !== null &&
            serializedPublished.length * 3 > PART_BYTES &&
            textEncoder.encode(serializedPublished).byteLength > PART_BYTES;

          sql.exec(
            'INSERT INTO receipts (epoch, writer, seq, digest, status, version, published) VALUES (?, ?, ?, ?, ?, ?, ?)',
            receipt.key.epoch,
            receipt.key.writer,
            receipt.key.seq,
            receipt.digest,
            receipt.status,
            receipt.version,
            chunkReceipt ? CHUNKED_SENTINEL : serializedPublished
          );
          if (chunkReceipt && serializedPublished !== null) {
            const parts = encodeToParts(serializedPublished);

            sql.exec(
              'DELETE FROM receipt_parts WHERE epoch = ? AND writer = ? AND seq = ?',
              receipt.key.epoch,
              receipt.key.writer,
              receipt.key.seq
            );
            for (let i = 0; i < parts.length; i += 1) {
              sql.exec(
                'INSERT INTO receipt_parts (epoch, writer, seq, part, bytes) VALUES (?, ?, ?, ?, ?)',
                receipt.key.epoch,
                receipt.key.writer,
                receipt.key.seq,
                i,
                parts[i]
              );
            }
          }
          if (entry && checkpoint) {
            writeCheckpoint({
              at: entry.at,
              document: checkpoint.document,
              version: entry.version,
            });
            if (checkpoint.compactThrough !== undefined) {
              compactThrough(checkpoint.compactThrough, current.epoch);
            }
          }

          const nextRevision = current.revision + 1;

          sql.exec('UPDATE room SET revision = ?', nextRevision);

          const committedOutbox: OutboxIntent[] = [];
          const insertedSeqs: number[] = [];

          for (const item of toInsert) {
            const seq = nextOutboxSeq();

            sql.exec(
              'INSERT INTO outbox (seq, epoch, version, revision, at, topic, idempotency_key, origin, hop_depth, actor, principal, trigger_id, tx_id, payload, bytes, attempts) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)',
              seq,
              item.intent.epoch,
              item.intent.version,
              nextRevision,
              item.intent.at,
              item.intent.topic,
              item.intent.idempotencyKey,
              item.intent.origin,
              item.intent.hopDepth,
              item.intent.actor,
              item.intent.principal,
              item.intent.trigger ?? null,
              item.intent.txId ?? null,
              item.json,
              item.bytes
            );
            sql.exec(
              'INSERT INTO outbox_keys (epoch, idempotency_key, seq) VALUES (?, ?, ?)',
              item.intent.epoch,
              item.intent.idempotencyKey,
              seq
            );
            insertedSeqs.push(seq);
            committedOutbox.push({
              ackedAt: null,
              actor: item.intent.actor,
              at: item.intent.at,
              attempts: 0,
              epoch: item.intent.epoch,
              hopDepth: item.intent.hopDepth,
              idempotencyKey: item.intent.idempotencyKey,
              origin: item.intent.origin,
              payload: cloneValue(item.payload),
              principal: item.intent.principal,
              revision: nextRevision,
              room,
              seq,
              topic: item.intent.topic,
              ...(item.intent.trigger === undefined
                ? {}
                : { trigger: item.intent.trigger }),
              ...(item.intent.txId === undefined
                ? {}
                : { txId: item.intent.txId }),
              version: item.intent.version,
            });
          }

          if (toInsert.length > 0) {
            pruneAckedOutbox();
          }

          if (turnIdempotencyKey) {
            sql.exec(
              'INSERT INTO turn_receipts (epoch, actor, idempotency_key, writer, seq, revision, outbox_seqs) VALUES (?, ?, ?, ?, ?, ?, ?)',
              current.epoch,
              turnIdempotencyKey.actor,
              turnIdempotencyKey.key,
              receipt.key.writer,
              receipt.key.seq,
              nextRevision,
              JSON.stringify(insertedSeqs)
            );
          }

          if (remappedReservations && remappedReservations.length > 0) {
            for (const remap of remappedReservations) {
              const encoded =
                remap.reservation === null
                  ? null
                  : JSON.stringify(
                      readLeaseReservation(remap.reservation) ?? null
                    );

              sql.exec(
                'UPDATE actor_leases SET reservation = ? WHERE peer = ? AND generation = ?',
                encoded === 'null' ? null : encoded,
                remap.peer,
                remap.generation
              );
            }
          }

          return {
            floor: floorOf(),
            ok: true,
            outbox: committedOutbox,
            revision: nextRevision,
          };
        });
      }),
    turnReceipt: (name, epoch, actor, idempotencyKey) =>
      asStorageCall(() => {
        own(name);

        return readTurnReceiptSync(epoch, actor, idempotencyKey);
      }),
    updateSchema: (
      name,
      {
        boundary,
        expected,
        expectedSchema,
        rules,
        schema,
        schemaIdentity,
        upgradeVersion,
      }
    ) =>
      asStorageCall((): SyncRoomUpdateResult => {
        own(name);

        return storage.transactionSync((): SyncRoomUpdateResult => {
          const current = stored();

          if (
            !matchesExpected(current, expected) ||
            current.schema !== expectedSchema
          ) {
            return { actual: current, ok: false };
          }

          const nextBoundaries = current.schemaBoundaries
            ? [...current.schemaBoundaries]
            : [];

          if (boundary) {
            if (
              boundary.version !== current.head ||
              boundary.checkpoint.version !== current.head ||
              (rules === current.rules &&
                boundary.fromSchema !== expectedSchema)
            ) {
              return { actual: current, ok: false };
            }
            writeCheckpoint(boundary.checkpoint);
            if (boundary.owners) bindOwners(boundary.owners);
            if (boundary.scopes) bindScopes(boundary.scopes);
            if (boundary.version >= current.floor) {
              nextBoundaries.push({
                fromSchema: boundary.fromSchema,
                toSchema: schema,
                version: boundary.version,
              });
            }
          }

          const nextUpgrade = Math.max(current.upgradeVersion, upgradeVersion);
          const nextRevision = current.revision + 1;

          sql.exec(
            'UPDATE room SET schema = ?, schema_identity = ?, schema_boundaries = ?, rules = ?, upgrade_version = ?, revision = ?',
            schema,
            JSON.stringify(schemaIdentity),
            nextBoundaries.length > 0 ? JSON.stringify(nextBoundaries) : null,
            rules,
            nextUpgrade,
            nextRevision
          );

          return { ok: true, room: stored() as StoredRoom };
        });
      }),
  };
};
