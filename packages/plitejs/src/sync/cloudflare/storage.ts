import { randomUuid } from '../../internal/random-uuid';
import {
  bindOwnersStep,
  bindScopesStep,
  createSqlSyncStorage,
  readRoomStep,
} from '../server/sql-storage';
import {
  decodeComplianceRows,
  entryOf,
  receiptOf,
  resolveStorageLimits,
  runSync,
  type SqlDialect,
  type SqlRow,
  toInt,
  validateComplianceAppendEntry,
} from '../server/sql-storage-codecs';
import {
  type Checkpoint,
  complianceEntryTimestamp,
  OUTBOX_DEFAULT_MAX_ATTEMPTS,
  type StoredRoom,
  type SyncComplianceAppendResult,
  type SyncStorage,
  type SyncStorageInit,
  type SyncStorageLimits,
} from '../server/storage';
import type { RoomStorage, SqlValue } from './platform';

// An entry's `bytes` comes before its `change`, so reading `bytes` reads no
// change's overflow pages.
const TABLES = `
CREATE TABLE IF NOT EXISTS room (id INTEGER PRIMARY KEY CHECK (id = 0), epoch TEXT NOT NULL, schema TEXT NOT NULL, floor INTEGER NOT NULL, schema_identity TEXT, schema_boundaries TEXT, wire_contract TEXT, rules INTEGER NOT NULL DEFAULT 0, upgrade_version INTEGER NOT NULL DEFAULT 0, revision INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS entries (version INTEGER PRIMARY KEY, at INTEGER NOT NULL, writer TEXT NOT NULL, seq INTEGER NOT NULL, bytes INTEGER NOT NULL, change TEXT NOT NULL, principal TEXT, entry_meta TEXT, origin TEXT, hop_depth INTEGER, split_right_bias_at TEXT);
CREATE TABLE IF NOT EXISTS entry_parts (version INTEGER NOT NULL, part INTEGER NOT NULL, bytes BLOB NOT NULL, PRIMARY KEY (version, part));
CREATE TABLE IF NOT EXISTS checkpoints (version INTEGER PRIMARY KEY, at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS checkpoint_parts (version INTEGER NOT NULL, part INTEGER NOT NULL, bytes BLOB NOT NULL, PRIMARY KEY (version, part));
CREATE TABLE IF NOT EXISTS marks (writer TEXT PRIMARY KEY, actor TEXT NOT NULL) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS receipts (epoch TEXT NOT NULL, writer TEXT NOT NULL, seq INTEGER NOT NULL, digest TEXT NOT NULL, status TEXT NOT NULL, version INTEGER NOT NULL, published TEXT, tx_id TEXT, PRIMARY KEY (epoch, writer, seq)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS receipt_parts (epoch TEXT NOT NULL, writer TEXT NOT NULL, seq INTEGER NOT NULL, part INTEGER NOT NULL, bytes BLOB NOT NULL, PRIMARY KEY (epoch, writer, seq, part));
CREATE TABLE IF NOT EXISTS owners (change TEXT PRIMARY KEY, author TEXT) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS scopes (scope TEXT PRIMARY KEY, writer TEXT, max_counter INTEGER NOT NULL) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS deleted_ids (id TEXT PRIMARY KEY, kind TEXT NOT NULL, node_hash TEXT, target_id TEXT, deleted_by TEXT NOT NULL, version INTEGER NOT NULL, bytes INTEGER NOT NULL) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS deleted_ids_version_id ON deleted_ids (version, id);
CREATE TABLE IF NOT EXISTS room_counters (id INTEGER PRIMARY KEY CHECK (id = 0), outbox_seq INTEGER NOT NULL DEFAULT 0, lease_generation INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS outbox (seq INTEGER PRIMARY KEY, epoch TEXT NOT NULL, version INTEGER NOT NULL, revision INTEGER NOT NULL, at INTEGER NOT NULL, topic TEXT NOT NULL, idempotency_key TEXT NOT NULL, origin TEXT NOT NULL, hop_depth INTEGER NOT NULL, actor TEXT NOT NULL, principal TEXT NOT NULL, trigger_id TEXT, tx_id TEXT, payload TEXT NOT NULL, bytes INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, max_attempts INTEGER NOT NULL DEFAULT ${OUTBOX_DEFAULT_MAX_ATTEMPTS}, consumer TEXT, claim_token TEXT, claim_expires_at INTEGER, next_attempt_at INTEGER, dead_lettered_at INTEGER, dead_letter_generation INTEGER NOT NULL DEFAULT 0, last_error TEXT, replayed_count INTEGER NOT NULL DEFAULT 0, acked_at INTEGER);
CREATE TABLE IF NOT EXISTS outbox_keys (epoch TEXT NOT NULL, idempotency_key TEXT NOT NULL, seq INTEGER NOT NULL, PRIMARY KEY (epoch, idempotency_key)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS projection_cursors (consumer TEXT PRIMARY KEY, epoch TEXT NOT NULL, version INTEGER NOT NULL, meta TEXT, schema TEXT, updated_at INTEGER NOT NULL) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS actor_leases (peer TEXT PRIMARY KEY, actor TEXT NOT NULL, lease_id TEXT NOT NULL, epoch TEXT, generation INTEGER NOT NULL, acquired_at INTEGER NOT NULL, renewed_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, ttl_ms INTEGER NOT NULL, presence TEXT NOT NULL, reservation TEXT) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS actor_leases_expires ON actor_leases (expires_at);
CREATE TABLE IF NOT EXISTS turn_receipts (epoch TEXT NOT NULL, actor TEXT NOT NULL, idempotency_key TEXT NOT NULL, writer TEXT NOT NULL, seq INTEGER NOT NULL, revision INTEGER NOT NULL, outbox_seqs TEXT NOT NULL, PRIMARY KEY (epoch, actor, idempotency_key)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS compliance_ledger (sequence INTEGER PRIMARY KEY, kind TEXT NOT NULL, recorded_at INTEGER NOT NULL, payload TEXT NOT NULL);
`;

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

const decodeParts = (partRows: readonly SqlRow[]): string => {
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

const asStorageCall = <T>(read: () => T) =>
  new Promise<T>((resolve) => {
    resolve(read());
  });

export type SqliteOutboxPendingSnapshot = Readonly<{
  claimable: number;
  oldestDueAt: number | null;
}>;

/** Checks whether the DO SQLite tables have pending actor leases or live outbox work on wake. */
export const hasSqliteWakeWork = (storage: RoomStorage): boolean => {
  try {
    const tables = new Set(
      storage.sql
        .exec(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('actor_leases', 'outbox')"
        )
        .toArray()
        .flatMap((row) => (typeof row.name === 'string' ? [row.name] : []))
    );

    if (
      tables.has('actor_leases') &&
      storage.sql.exec('SELECT 1 FROM actor_leases LIMIT 1').toArray().length >
        0
    ) {
      return true;
    }
    if (
      tables.has('outbox') &&
      storage.sql
        .exec(
          'SELECT 1 FROM outbox WHERE acked_at IS NULL AND dead_lettered_at IS NULL LIMIT 1'
        )
        .toArray().length > 0
    ) {
      return true;
    }
  } catch {
    return true;
  }

  return false;
};

/** Counts currently claimable outbox rows (excluding exhausted leases awaiting quarantine). */
export const readSqliteOutboxPending = (
  storage: RoomStorage,
  now: number
): SqliteOutboxPendingSnapshot | null => {
  try {
    const [row] = storage.sql
      .exec(
        'SELECT COUNT(*) AS claimable, MIN(CASE WHEN claim_expires_at IS NOT NULL THEN claim_expires_at WHEN next_attempt_at IS NOT NULL THEN next_attempt_at ELSE at END) AS oldest_due FROM outbox WHERE acked_at IS NULL AND dead_lettered_at IS NULL AND attempts < max_attempts AND ((claim_expires_at IS NOT NULL AND claim_expires_at <= ?) OR (claim_expires_at IS NULL AND (next_attempt_at IS NULL OR next_attempt_at <= ?)))',
        now,
        now
      )
      .toArray();

    return {
      claimable: typeof row?.claimable === 'number' ? row.claimable : 0,
      oldestDueAt: typeof row?.oldest_due === 'number' ? row.oldest_due : null,
    };
  } catch {
    return null;
  }
};

/** Storage for the one room a Durable Object holds, in its SQLite database. */
export const sqliteStorage = (
  room: string,
  storage: RoomStorage,
  limits: SyncStorageLimits = {}
): SyncStorage => {
  const { sql } = storage;
  const rows = (query: string, ...bindings: SqlValue[]): SqlRow[] =>
    sql.exec(query, ...bindings).toArray();

  let complianceAppendTail: Promise<unknown> = Promise.resolve();
  const enqueueComplianceAppend = <T>(fn: () => Promise<T>): Promise<T> => {
    const next = complianceAppendTail.then(fn, fn);

    complianceAppendTail = next.then(
      () => undefined,
      () => undefined
    );

    return next;
  };

  const ensureColumn = (table: string, column: string, definition: string) => {
    if (!rows(`PRAGMA table_info(${table})`).some((r) => r.name === column)) {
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

  sql.exec(TABLES);
  ensureColumn('room', 'schema_identity', 'TEXT');
  ensureColumn('room', 'schema_boundaries', 'TEXT');
  ensureColumn('room', 'wire_contract', 'TEXT');
  ensureColumn('room', 'rules', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn('room', 'upgrade_version', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn('room', 'revision', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn('projection_cursors', 'schema', 'TEXT');
  ensureColumn('entries', 'principal', 'TEXT');
  ensureColumn('entries', 'entry_meta', 'TEXT');
  ensureColumn('entries', 'origin', 'TEXT');
  ensureColumn('entries', 'hop_depth', 'INTEGER');
  ensureColumn('entries', 'split_right_bias_at', 'TEXT');
  ensureColumn('receipts', 'tx_id', 'TEXT');
  ensureColumn('actor_leases', 'reservation', 'TEXT');
  ensureColumn(
    'outbox',
    'max_attempts',
    `INTEGER NOT NULL DEFAULT ${OUTBOX_DEFAULT_MAX_ATTEMPTS}`
  );
  ensureColumn('outbox', 'next_attempt_at', 'INTEGER');
  ensureColumn('outbox', 'dead_lettered_at', 'INTEGER');
  ensureColumn(
    'outbox',
    'dead_letter_generation',
    'INTEGER NOT NULL DEFAULT 0'
  );
  ensureColumn('outbox', 'last_error', 'TEXT');
  ensureColumn('outbox', 'replayed_count', 'INTEGER NOT NULL DEFAULT 0');
  sql.exec(
    'CREATE INDEX IF NOT EXISTS outbox_live_claim_idx ON outbox (next_attempt_at, claim_expires_at, seq) WHERE acked_at IS NULL AND dead_lettered_at IS NULL'
  );
  sql.exec(
    'CREATE INDEX IF NOT EXISTS outbox_dead_letter_idx ON outbox (dead_lettered_at, seq) WHERE dead_lettered_at IS NOT NULL'
  );
  ensureCounters();

  const initRoomRow = (create: SyncStorageInit): StoredRoom => {
    sql.exec(
      'INSERT INTO room (id, epoch, schema, floor, schema_identity, wire_contract, rules, upgrade_version, revision) VALUES (0, ?, ?, ?, ?, ?, ?, ?, 0)',
      randomUuid(),
      create.schema,
      create.checkpoint.version,
      JSON.stringify(create.schemaIdentity),
      create.wireContract ? JSON.stringify(create.wireContract) : null,
      create.rules,
      create.checkpoint.version
    );
    writeCheckpoint(create.checkpoint);
    runSync(bindOwnersStep(dialect, room, create.owners()));
    runSync(bindScopesStep(dialect, room, create.scopes?.() ?? []));

    return runSync(readRoomStep(dialect, room)) as StoredRoom;
  };

  const dialect: SqlDialect = {
    byteCollation: '',
    compactExtra: (_name, epoch, floor) => {
      sql.exec('DELETE FROM entry_parts WHERE version <= ?', floor);
      sql.exec('DELETE FROM checkpoint_parts WHERE version < ?', floor);
      sql.exec(
        'DELETE FROM receipt_parts WHERE epoch = ? AND (writer, seq) IN (SELECT writer, seq FROM receipts WHERE epoch = ? AND version <= ?)',
        epoch,
        epoch,
        floor
      );
    },
    exec: (query, params = []) => {
      sql.exec(query, ...(params as SqlValue[]));
    },
    greatest: (a, b) => `MAX(${a}, ${b})`,
    initRoomRow: (_name, create) => initRoomRow(create),
    insertEntry: (_name, entry) => {
      const serialized = JSON.stringify(entry.change);
      const chunked =
        serialized.length * 3 > PART_BYTES &&
        textEncoder.encode(serialized).byteLength > PART_BYTES;

      sql.exec(
        'INSERT INTO entries (version, at, writer, seq, bytes, change, principal, entry_meta, origin, hop_depth, split_right_bias_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        entry.version,
        entry.at,
        entry.writer,
        entry.seq,
        entry.bytes,
        chunked ? CHUNKED_SENTINEL : serialized,
        entry.principal ?? null,
        entry.entryMeta === undefined ? null : JSON.stringify(entry.entryMeta),
        entry.origin ?? null,
        entry.hopDepth ?? null,
        entry.splitRightBiasAt === undefined
          ? null
          : JSON.stringify(entry.splitRightBiasAt)
      );
      if (chunked) {
        const parts = encodeToParts(serialized);

        sql.exec('DELETE FROM entry_parts WHERE version = ?', entry.version);
        for (let i = 0; i < parts.length; i += 1) {
          sql.exec(
            'INSERT INTO entry_parts (version, part, bytes) VALUES (?, ?, ?)',
            entry.version,
            i,
            parts[i]
          );
        }
      }
    },
    insertReceipt: (_name, receipt) => {
      const serialized = receipt.published
        ? JSON.stringify(receipt.published)
        : null;
      const chunked =
        serialized !== null &&
        serialized.length * 3 > PART_BYTES &&
        textEncoder.encode(serialized).byteLength > PART_BYTES;

      sql.exec(
        'INSERT INTO receipts (epoch, writer, seq, digest, status, version, published, tx_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        receipt.key.epoch,
        receipt.key.writer,
        receipt.key.seq,
        receipt.digest,
        receipt.status,
        receipt.version,
        chunked ? CHUNKED_SENTINEL : serialized,
        receipt.txId ?? null
      );
      if (chunked && serialized !== null) {
        const parts = encodeToParts(serialized);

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
    },
    maxInBatch: 80,
    multiRoom: false,
    nextCounter: (_name, kind) => {
      ensureCounters();
      sql.exec(`UPDATE room_counters SET ${kind} = ${kind} + 1 WHERE id = 0`);

      return toInt(
        rows(`SELECT ${kind} FROM room_counters WHERE id = 0`)[0]?.[kind],
        kind
      );
    },
    param: () => '?',
    query: (query, params = []) => rows(query, ...(params as SqlValue[])),
    readCheckpoint: (_name, version) => {
      const [row] = rows(
        'SELECT version, at FROM checkpoints WHERE version <= ? ORDER BY version DESC LIMIT 1',
        version
      );

      if (!row) return null;

      return {
        at: toInt(row.at, 'at'),
        document: JSON.parse(
          decodeParts(
            rows(
              'SELECT bytes FROM checkpoint_parts WHERE version = ? ORDER BY part',
              row.version as SqlValue
            )
          )
        ),
        version: toInt(row.version, 'version'),
      };
    },
    readEntryRow: (row) => {
      const rawChange =
        row.change === CHUNKED_SENTINEL
          ? decodeParts(
              rows(
                'SELECT bytes FROM entry_parts WHERE version = ? ORDER BY part',
                row.version as SqlValue
              )
            )
          : row.change;

      return entryOf({ ...row, change: rawChange });
    },
    readReceiptRow: (row) => {
      const rawPublished =
        row.published === CHUNKED_SENTINEL
          ? decodeParts(
              rows(
                'SELECT bytes FROM receipt_parts WHERE epoch = ? AND writer = ? AND seq = ? ORDER BY part',
                row.epoch as SqlValue,
                row.writer as SqlValue,
                row.seq as SqlValue
              )
            )
          : row.published;

      return receiptOf({ ...row, published: rawPublished });
    },
    resetRoomRow: (_name, create) => {
      for (const table of [
        'room',
        'entries',
        'entry_parts',
        'checkpoints',
        'checkpoint_parts',
        'marks',
        'receipts',
        'receipt_parts',
        'owners',
        'scopes',
        'deleted_ids',
        'turn_receipts',
        'actor_leases',
      ]) {
        sql.exec(`DELETE FROM ${table}`);
      }

      return initRoomRow(create);
    },
    rowLock: () => '',
    singleRoomName: room,
    table: (name) => name,
    writeCheckpoint: (_name, checkpoint) => writeCheckpoint(checkpoint),
  };

  const readComplianceSync = () =>
    decodeComplianceRows(
      rows(
        'SELECT payload, recorded_at FROM compliance_ledger ORDER BY sequence ASC'
      )
    );

  return createSqlSyncStorage({
    appendComplianceEntry: async (name, input, options) => {
      own(name);

      return enqueueComplianceAppend(
        async (): Promise<SyncComplianceAppendResult> => {
          for (let attempt = 0; attempt < 4; attempt += 1) {
            const snapshot = readComplianceSync();
            const rejected = await validateComplianceAppendEntry(
              snapshot.entries,
              input,
              options
            );

            if (rejected) return rejected;

            const committed = storage.transactionSync(
              (): SyncComplianceAppendResult | null => {
                const latest = readComplianceSync();

                if (latest.entries.length !== snapshot.entries.length) {
                  return null;
                }
                const effectiveAt = Math.max(
                  latest.persistedHighWater,
                  complianceEntryTimestamp(input)
                );
                const sequence = latest.entries.length + 1;

                sql.exec(
                  'INSERT INTO compliance_ledger (sequence, kind, recorded_at, payload) VALUES (?, ?, ?, ?)',
                  sequence,
                  input.kind,
                  effectiveAt,
                  JSON.stringify(input)
                );

                return Object.freeze({ entry: input, ok: true, sequence });
              }
            );

            if (committed) return committed;
          }

          return Object.freeze({
            message:
              'Concurrent compliance ledger modification prevented atomic WORM validation.',
            ok: false,
            reason: 'worm-violation' as const,
          });
        }
      );
    },
    limits: resolveStorageLimits(limits),
    runRead: (name, step) =>
      asStorageCall(() => {
        if (name !== null) own(name);

        return runSync(step(dialect));
      }),
    runWrite: (name, step) =>
      asStorageCall(() => {
        own(name);

        return storage.transactionSync(() => runSync(step(dialect)));
      }),
  });
};
