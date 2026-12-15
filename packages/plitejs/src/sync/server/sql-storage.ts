import type { DidKey } from '../wire/did-key';
import {
  buildCommittedOutboxIntent,
  call,
  chunkList,
  cursorOf,
  decodeComplianceRows,
  deletedIdOf,
  leaseOf,
  makeQ,
  matchesExpected,
  qExec,
  qQuery,
  type ResolvedStorageLimits,
  roomFromRow,
  scopeOf,
  type SqlDialect,
  type SqlRoomLock,
  type SqlStep,
  type StoredComplianceState,
  toInt,
  toNullableInt,
  toNullableStr,
  toStr,
} from './sql-storage-codecs';
import {
  ackOutboxStep,
  claimOutboxStep,
  discardDeadLetterStep,
  listOutboxRoomsStep,
  listOutboxStep,
  nackOutboxStep,
  nextOutboxDeadlineStep,
  pruneAckedOutboxStep,
  quarantineExpiredOutboxStep,
  readTurnReceiptStep,
  replayDeadLetterStep,
} from './sql-storage-outbox';
import {
  type ChangeOwner,
  type ComplianceLedgerEntry,
  type DeletedIdRecord,
  deletedIdRecordBytes,
  hasConflictingReservationForBlocks,
  type OutboxIntent,
  readLeaseReservation,
  type ScopeRecord,
  type StoredEntry,
  type StoredProjectionRead,
  type StoredRoom,
  type StoredSnapshot,
  type SyncActorLeasePutResult,
  type SyncActorLeaseRemoveResult,
  type SyncComplianceAppendResult,
  type SyncProjectionCursorCommitResult,
  type SyncRoomUpdateResult,
  type SyncSettleResult,
  type SyncStorage,
} from './storage';
import {
  assertValidConsumer,
  cloneJsonRecord,
  normalizeProjectionLimit,
  type PreparedOutboxIntent,
  prepareOutboxIntents,
} from './storage-helpers';
import {
  buildCommittedActorLease,
  computeSettleQuarantineNow,
  decideActorLeasePut,
  decideProjectionCursorCommit,
  decideResetComplianceAppend,
  evaluateComplianceHoldsForRoom,
  exceedsOutboxCapacity,
  extractComplianceTargetEpochIds,
  hasCrossedSchemaBoundary,
} from './storage-policy';

export type SqlStorageDriver = Readonly<{
  appendComplianceEntry: (
    name: string,
    entry: ComplianceLedgerEntry,
    options?: Readonly<{ trustRoots?: readonly DidKey[] }>
  ) => Promise<SyncComplianceAppendResult>;
  limits: ResolvedStorageLimits;
  runRead: <T>(
    name: string | null,
    step: (d: SqlDialect) => SqlStep<T>
  ) => Promise<T>;
  runWrite: <T>(
    name: string,
    step: (d: SqlDialect) => SqlStep<T>,
    options?: Readonly<{ lockRoom?: boolean }>
  ) => Promise<T>;
}>;

export function* readRoomStep(
  d: SqlDialect,
  name: string,
  lock?: SqlRoomLock
): SqlStep<StoredRoom | null> {
  const q = makeQ(d);
  const [row] = yield* qQuery(
    d,
    `SELECT epoch, schema, floor, schema_identity, schema_boundaries, wire_contract, rules, upgrade_version, revision FROM ${d.table('room')}${q.roomWhere(name)}${d.rowLock(lock)}`,
    q.params
  );

  if (!row) return null;

  const hq = makeQ(d);
  const [headRow] = yield* qQuery(
    d,
    `SELECT MAX(version) AS head FROM ${d.table('entries')}${hq.roomWhere(name)}`,
    hq.params
  );

  return roomFromRow(row, toNullableInt(headRow?.head, 'head'));
}

export function* bindOwnersStep(
  d: SqlDialect,
  name: string,
  owners: readonly ChangeOwner[]
): SqlStep<void> {
  for (const { author, change } of owners) {
    const q = makeQ(d);
    const rc = q.roomCol(name);

    yield* qExec(
      d,
      `INSERT INTO ${d.table('owners')} (${rc.cols}change, author) VALUES (${rc.vals}${q.add(change)}, ${q.add(author)}) ON CONFLICT (${q.conflictRoom}change) DO NOTHING`,
      q.params
    );
  }
}

export function* bindScopesStep(
  d: SqlDialect,
  name: string,
  scopes: readonly ScopeRecord[]
): SqlStep<void> {
  for (const { maxCounter, scope, writer } of scopes) {
    const q = makeQ(d);
    const rc = q.roomCol(name);

    yield* qExec(
      d,
      `INSERT INTO ${d.table('scopes')} (${rc.cols}scope, writer, max_counter) VALUES (${rc.vals}${q.add(scope)}, ${q.add(writer)}, ${q.add(maxCounter)}) ON CONFLICT (${q.conflictRoom}scope) DO UPDATE SET max_counter = ${d.greatest(`${d.table('scopes')}.max_counter`, 'EXCLUDED.max_counter')}`,
      q.params
    );
  }
}

function* readComplianceStateStep(
  d: SqlDialect,
  name: string
): SqlStep<StoredComplianceState> {
  const q = makeQ(d);
  const rows = yield* qQuery(
    d,
    `SELECT payload, recorded_at FROM ${d.table('compliance_ledger')}${q.roomWhere(name)} ORDER BY sequence ASC`,
    q.params
  );

  return decodeComplianceRows(rows);
}

function* readEntriesStep(
  d: SqlDialect,
  name: string,
  afterVersion: number,
  throughVersion?: number,
  limit?: number
): SqlStep<readonly StoredEntry[]> {
  const q = makeQ(d);
  let sql = `SELECT version, at, writer, seq, change, principal, entry_meta, origin, hop_depth, split_right_bias_at FROM ${d.table('entries')} WHERE ${q.roomAnd(name)}version > ${q.add(afterVersion)}`;

  if (throughVersion !== undefined) {
    sql += ` AND version <= ${q.add(throughVersion)}`;
  }
  sql += ' ORDER BY version ASC';
  if (limit !== undefined) sql += ` LIMIT ${q.add(limit)}`;

  const rows = yield* qQuery(d, sql, q.params);
  const entries: StoredEntry[] = [];

  for (const row of rows) {
    entries.push(yield* call(() => d.readEntryRow(row)));
  }

  return entries;
}

function* applyDeletedIdsStep(
  d: SqlDialect,
  name: string,
  deletedIds: readonly DeletedIdRecord[],
  restoredIds: readonly string[],
  limits: ResolvedStorageLimits
): SqlStep<void> {
  for (const batch of chunkList(restoredIds, d.maxInBatch)) {
    const q = makeQ(d);

    yield* qExec(
      d,
      `DELETE FROM ${d.table('deleted_ids')} WHERE ${q.roomAnd(name)}id IN (${q.addAll(batch)})`,
      q.params
    );
  }

  for (const record of deletedIds) {
    const q = makeQ(d);
    const rc = q.roomCol(name);

    yield* qExec(
      d,
      `INSERT INTO ${d.table('deleted_ids')} (${rc.cols}id, kind, node_hash, target_id, deleted_by, version, bytes) VALUES (${rc.vals}${q.add(record.id)}, ${q.add(record.kind)}, ${q.add(record.nodeHash)}, ${q.add(record.targetId)}, ${q.add(record.deletedBy)}, ${q.add(record.version)}, ${q.add(deletedIdRecordBytes(record))}) ON CONFLICT (${q.conflictRoom}id) DO UPDATE SET kind = EXCLUDED.kind, node_hash = EXCLUDED.node_hash, target_id = EXCLUDED.target_id, deleted_by = EXCLUDED.deleted_by, version = EXCLUDED.version, bytes = EXCLUDED.bytes`,
      q.params
    );
  }

  const tq = makeQ(d);
  const [totals] = yield* qQuery(
    d,
    `SELECT COUNT(*) AS count, COALESCE(SUM(bytes), 0) AS total_bytes FROM ${d.table('deleted_ids')}${tq.roomWhere(name)}`,
    tq.params
  );
  let remainingRows = toInt(totals?.count ?? 0, 'count');
  let remainingBytes = toInt(totals?.total_bytes ?? 0, 'total_bytes');

  if (
    remainingRows <= limits.maxDeletedIdRows &&
    remainingBytes <= limits.maxDeletedIdBytes
  ) {
    return;
  }

  const lq = makeQ(d);
  const ordered = yield* qQuery(
    d,
    `SELECT id, bytes FROM ${d.table('deleted_ids')}${lq.roomWhere(name)} ORDER BY version ASC, id${d.byteCollation} ASC`,
    lq.params
  );
  const evicted: string[] = [];

  for (const row of ordered) {
    if (
      remainingRows <= limits.maxDeletedIdRows &&
      remainingBytes <= limits.maxDeletedIdBytes
    ) {
      break;
    }
    evicted.push(toStr(row.id, 'id'));
    remainingRows -= 1;
    remainingBytes -= toInt(row.bytes, 'bytes');
  }

  for (const batch of chunkList(evicted, d.maxInBatch)) {
    const dq = makeQ(d);

    yield* qExec(
      d,
      `DELETE FROM ${d.table('deleted_ids')} WHERE ${dq.roomAnd(name)}id IN (${dq.addAll(batch)})`,
      dq.params
    );
  }
}

function* compactThroughStep(
  d: SqlDialect,
  name: string,
  through: number,
  epoch: string,
  currentFloor: number
): SqlStep<number> {
  const cq = makeQ(d);
  const [cpRow] = yield* qQuery(
    d,
    `SELECT MAX(version) AS version FROM ${d.table('checkpoints')} WHERE ${cq.roomAnd(name)}version <= ${cq.add(through)}`,
    cq.params
  );
  const floor = Math.max(
    currentFloor,
    toNullableInt(cpRow?.version, 'version') ?? 0
  );

  if (floor === currentFloor) return currentFloor;

  const uq = makeQ(d);

  yield* qExec(
    d,
    `UPDATE ${d.table('room')} SET floor = ${uq.add(floor)}${uq.roomWhere(name)}`,
    uq.params
  );

  const eq = makeQ(d);

  yield* qExec(
    d,
    `DELETE FROM ${d.table('entries')} WHERE ${eq.roomAnd(name)}version <= ${eq.add(floor)}`,
    eq.params
  );

  const cpq = makeQ(d);

  yield* qExec(
    d,
    `DELETE FROM ${d.table('checkpoints')} WHERE ${cpq.roomAnd(name)}version < ${cpq.add(floor)}`,
    cpq.params
  );

  const dq = makeQ(d);

  yield* qExec(
    d,
    `DELETE FROM ${d.table('deleted_ids')} WHERE ${dq.roomAnd(name)}version <= ${dq.add(floor)}`,
    dq.params
  );

  const { compactExtra } = d;

  if (compactExtra) {
    yield* call(() => compactExtra(name, epoch, floor));
  }

  const rq = makeQ(d);

  yield* qExec(
    d,
    `UPDATE ${d.table('receipts')} SET published = NULL WHERE ${rq.roomAnd(name)}epoch = ${rq.add(epoch)} AND version <= ${rq.add(floor)} AND published IS NOT NULL`,
    rq.params
  );

  return floor;
}

/** Builds a complete `SyncStorage` from a synchronous (SQLite) or async (Postgres) SQL dialect driver. */
export const createSqlSyncStorage = (driver: SqlStorageDriver): SyncStorage => {
  const { limits, runRead, runWrite } = driver;

  return {
    ackOutbox: (name, options) =>
      runWrite(name, (d) => ackOutboxStep(d, name, options, limits), {
        lockRoom: true,
      }),
    appendComplianceEntry: driver.appendComplianceEntry,
    checkpoint: (name, version) =>
      runRead(name, function* checkpoint(d) {
        return yield* call(() => d.readCheckpoint(name, version));
      }),
    checkpoints: (name, version) =>
      runRead(name, function* checkpoints(d) {
        const q = makeQ(d);
        const outer = q.roomAnd(name);
        const v1 = q.add(version);
        const inner = q.roomAnd(name);
        const v2 = q.add(version);
        const rows = yield* qQuery(
          d,
          `SELECT version, at FROM ${d.table('checkpoints')} WHERE ${outer}version >= (SELECT COALESCE(MAX(version), ${v1}) FROM ${d.table('checkpoints')} WHERE ${inner}version <= ${v2}) ORDER BY version ASC`,
          q.params
        );

        return rows.map((row) => ({
          at: toInt(row.at, 'at'),
          version: toInt(row.version, 'version'),
        }));
      }),
    claimOutbox: (name, options) =>
      runWrite(name, (d) => claimOutboxStep(d, name, options, limits), {
        lockRoom: true,
      }),
    commitProjectionCursor: async (name, consumer, update) => {
      const validConsumer = assertValidConsumer(consumer);
      const clonedMeta = cloneJsonRecord(update.meta);

      return runWrite(
        name,
        function* commitProjectionCursor(
          d
        ): SqlStep<SyncProjectionCursorCommitResult> {
          const current = yield* readRoomStep(d, name, 'update');
          const cq = makeQ(d);
          const [existingRow] = yield* qQuery(
            d,
            `SELECT consumer, epoch, version, meta, schema, updated_at FROM ${d.table('projection_cursors')} WHERE ${cq.roomAnd(name)}consumer = ${cq.add(validConsumer)}`,
            cq.params
          );
          const existing = existingRow ? cursorOf(name, existingRow) : null;
          const decision = decideProjectionCursorCommit(
            current,
            existing,
            update
          );

          if (!decision.ok) return decision.result;

          const updatedAt = Date.now();
          const uq = makeQ(d);
          const rc = uq.roomCol(name);

          yield* qExec(
            d,
            `INSERT INTO ${d.table('projection_cursors')} (${rc.cols}consumer, epoch, version, meta, schema, updated_at) VALUES (${rc.vals}${uq.add(validConsumer)}, ${uq.add(update.epoch)}, ${uq.add(update.version)}, ${uq.add(clonedMeta === undefined ? null : JSON.stringify(clonedMeta))}, ${uq.add(decision.nextSchema ?? null)}, ${uq.add(updatedAt)}) ON CONFLICT (${uq.conflictRoom}consumer) DO UPDATE SET epoch = EXCLUDED.epoch, version = EXCLUDED.version, meta = EXCLUDED.meta, schema = EXCLUDED.schema, updated_at = EXCLUDED.updated_at`,
            uq.params
          );

          return {
            cursor: {
              consumer: validConsumer,
              epoch: update.epoch,
              ...(clonedMeta === undefined ? {} : { meta: clonedMeta }),
              room: name,
              ...(decision.nextSchema === undefined
                ? {}
                : { schema: decision.nextSchema }),
              updatedAt,
              version: update.version,
            },
            ok: true,
          };
        }
      );
    },
    deletedIds: (name, ids) =>
      runRead(name, function* deletedIds(d) {
        if (ids.length === 0) return [];
        const byId = new Map<string, DeletedIdRecord>();

        for (const batch of chunkList(ids, d.maxInBatch)) {
          const q = makeQ(d);
          const rows = yield* qQuery(
            d,
            `SELECT id, kind, node_hash, target_id, deleted_by, version FROM ${d.table('deleted_ids')} WHERE ${q.roomAnd(name)}id IN (${q.addAll(batch)})`,
            q.params
          );

          for (const row of rows) {
            const rec = deletedIdOf(row);

            byId.set(rec.id, rec);
          }
        }

        return ids.flatMap((id) => {
          const rec = byId.get(id);

          return rec ? [rec] : [];
        });
      }),
    discardDeadLetter: (name, options) =>
      runWrite(name, (d) => discardDeadLetterStep(d, name, options, limits), {
        lockRoom: true,
      }),
    entries: (name, version, throughVersion) =>
      runRead(name, (d) => readEntriesStep(d, name, version, throughVersion)),
    getProjectionCursor: async (name, consumer) => {
      const validConsumer = assertValidConsumer(consumer);

      return runRead(name, function* getProjectionCursor(d) {
        const q = makeQ(d);
        const [row] = yield* qQuery(
          d,
          `SELECT consumer, epoch, version, meta, schema, updated_at FROM ${d.table('projection_cursors')} WHERE ${q.roomAnd(name)}consumer = ${q.add(validConsumer)}`,
          q.params
        );

        return row ? cursorOf(name, row) : null;
      });
    },
    lastSeq: (name, writer) =>
      runRead(name, function* lastSeq(d) {
        const current = yield* readRoomStep(d, name);

        if (!current) return 0;

        const q = makeQ(d);
        const [row] = yield* qQuery(
          d,
          `SELECT COALESCE(MAX(seq), 0) AS seq FROM ${d.table('receipts')} WHERE ${q.roomAnd(name)}epoch = ${q.add(current.epoch)} AND writer = ${q.add(writer)}`,
          q.params
        );

        return toInt(row?.seq ?? 0, 'seq');
      }),
    listActorLeases: (name, now = Date.now()) =>
      runRead(name, function* listActorLeases(d) {
        const q = makeQ(d);
        const rows = yield* qQuery(
          d,
          `SELECT peer, actor, lease_id, epoch, generation, acquired_at, renewed_at, expires_at, ttl_ms, presence, reservation FROM ${d.table('actor_leases')} WHERE ${q.roomAnd(name)}expires_at > ${q.add(now)} ORDER BY peer${d.byteCollation} ASC`,
          q.params
        );

        return rows.map(leaseOf);
      }),
    listComplianceEntries: (name) =>
      runRead(name, function* listComplianceEntries(d) {
        const state = yield* readComplianceStateStep(d, name);

        return Object.freeze([...state.entries]);
      }),
    listOutbox: (name, options) =>
      runWrite(name, (d) => listOutboxStep(d, name, options, limits), {
        lockRoom: true,
      }),
    listOutboxRooms: (now = Date.now(), limit = 100) =>
      runRead(null, (d) => listOutboxRoomsStep(d, now, limit)),
    load: async (name, create) => {
      const fast = await runRead(name, (d) => readRoomStep(d, name));

      if (fast) return fast;

      return runWrite(
        name,
        function* load(d): SqlStep<StoredRoom> {
          const existing = yield* readRoomStep(d, name);

          if (existing) return existing;

          return yield* call(() => d.initRoomRow(name, create));
        },
        { lockRoom: true }
      );
    },
    logged: (name, version) =>
      runRead(name, function* logged(d) {
        const q = makeQ(d);
        const [row] = yield* qQuery(
          d,
          `SELECT COALESCE(SUM(bytes), 0) AS bytes FROM ${d.table('entries')} WHERE ${q.roomAnd(name)}version > ${q.add(version)}`,
          q.params
        );

        return toInt(row?.bytes ?? 0, 'bytes');
      }),
    mark: (name, writer) =>
      runRead(name, function* mark(d) {
        const q = makeQ(d);
        const [row] = yield* qQuery(
          d,
          `SELECT writer, actor FROM ${d.table('marks')} WHERE ${q.roomAnd(name)}writer = ${q.add(writer)}`,
          q.params
        );

        return row
          ? {
              actor: toStr(row.actor, 'actor'),
              writer: toStr(row.writer, 'writer'),
            }
          : null;
      }),
    nackOutbox: (name, options) =>
      runWrite(name, (d) => nackOutboxStep(d, name, options, limits), {
        lockRoom: true,
      }),
    nextLeaseDeadline: (name) =>
      runRead(name, function* nextLeaseDeadline(d) {
        const q = makeQ(d);
        const [row] = yield* qQuery(
          d,
          `SELECT MIN(expires_at) AS next_deadline FROM ${d.table('actor_leases')}${q.roomWhere(name)}`,
          q.params
        );

        return toNullableInt(row?.next_deadline, 'next_deadline');
      }),
    nextOutboxDeadline: (name, now = Date.now()) =>
      runRead(name, (d) => nextOutboxDeadlineStep(d, name, now)),
    owners: (name, changes) =>
      runRead(name, function* owners(d) {
        if (changes.length === 0) return [];
        const byChange = new Map<string, ChangeOwner>();

        for (const batch of chunkList(changes, d.maxInBatch)) {
          const q = makeQ(d);
          const rows = yield* qQuery(
            d,
            `SELECT change, author FROM ${d.table('owners')} WHERE ${q.roomAnd(name)}change IN (${q.addAll(batch)})`,
            q.params
          );

          for (const row of rows) {
            const change = toStr(row.change, 'change');

            byChange.set(change, {
              author: toNullableStr(row.author, 'author'),
              change,
            });
          }
        }

        return changes.flatMap((change) => {
          const owner = byChange.get(change);

          return owner ? [owner] : [];
        });
      }),
    peek: (name) => runRead(name, (d) => readRoomStep(d, name)),
    pruneActorLeases: (name, now) =>
      runWrite(
        name,
        function* pruneActorLeases(d): SqlStep<readonly string[]> {
          const q = makeQ(d);
          const rows = yield* qQuery(
            d,
            `SELECT peer FROM ${d.table('actor_leases')} WHERE ${q.roomAnd(name)}expires_at <= ${q.add(now)}`,
            q.params
          );

          if (rows.length === 0) return [];

          const dq = makeQ(d);

          yield* qExec(
            d,
            `DELETE FROM ${d.table('actor_leases')} WHERE ${dq.roomAnd(name)}expires_at <= ${dq.add(now)}`,
            dq.params
          );

          return rows.map((row) => toStr(row.peer, 'peer')).sort();
        },
        { lockRoom: true }
      ),
    putActorLease: (name, input) =>
      runWrite(
        name,
        function* putActorLease(d): SqlStep<SyncActorLeasePutResult> {
          const lq = makeQ(d);
          const activeRows = yield* qQuery(
            d,
            `SELECT peer, actor, lease_id, epoch, generation, acquired_at, renewed_at, expires_at, ttl_ms, presence, reservation FROM ${d.table('actor_leases')} WHERE ${lq.roomAnd(name)}expires_at > ${lq.add(input.now)} ORDER BY peer${d.byteCollation} ASC`,
            lq.params
          );
          const activeLeases = activeRows.map(leaseOf);
          const currentRoom =
            input.expectedEpoch !== undefined ||
            input.expectedRevision !== undefined
              ? yield* readRoomStep(d, name, 'update')
              : null;
          const plan = decideActorLeasePut(activeLeases, currentRoom, input);

          if (!plan.ok) return plan.result;

          const dq = makeQ(d);

          yield* qExec(
            d,
            `DELETE FROM ${d.table('actor_leases')} WHERE ${dq.roomAnd(name)}expires_at <= ${dq.add(input.now)}`,
            dq.params
          );

          const generation =
            plan.isRenewal && plan.existing
              ? plan.existing.generation
              : yield* call(() => d.nextCounter(name, 'lease_generation'));

          const uq = makeQ(d);
          const rc = uq.roomCol(name);

          yield* qExec(
            d,
            `INSERT INTO ${d.table('actor_leases')} (${rc.cols}peer, actor, lease_id, epoch, generation, acquired_at, renewed_at, expires_at, ttl_ms, presence, reservation) VALUES (${rc.vals}${uq.add(input.peer)}, ${uq.add(input.actor)}, ${uq.add(input.leaseId)}, ${uq.add(input.epoch)}, ${uq.add(generation)}, ${uq.add(plan.acquiredAt)}, ${uq.add(input.now)}, ${uq.add(input.expiresAt)}, ${uq.add(plan.ttlMs)}, ${uq.add(JSON.stringify(plan.storedPresence))}, ${uq.add(plan.storedReservation === undefined ? null : JSON.stringify(plan.storedReservation))}) ON CONFLICT (${uq.conflictRoom}peer) DO UPDATE SET actor = EXCLUDED.actor, lease_id = EXCLUDED.lease_id, epoch = EXCLUDED.epoch, generation = EXCLUDED.generation, acquired_at = EXCLUDED.acquired_at, renewed_at = EXCLUDED.renewed_at, expires_at = EXCLUDED.expires_at, ttl_ms = EXCLUDED.ttl_ms, presence = EXCLUDED.presence, reservation = EXCLUDED.reservation`,
            uq.params
          );

          return {
            lease: buildCommittedActorLease(input, plan, generation),
            ok: true,
          };
        },
        { lockRoom: true }
      ),
    reach: (name, limit) =>
      runRead(name, function* reach(d) {
        const current = yield* readRoomStep(d, name);

        if (!current) return 0;

        const q = makeQ(d);
        const rows = yield* qQuery(
          d,
          `SELECT version, bytes FROM ${d.table('entries')}${q.roomWhere(name)} ORDER BY version DESC`,
          q.params
        );
        let total = 0;

        for (const row of rows) {
          total += toInt(row.bytes, 'bytes');
          if (total > limit) return toInt(row.version, 'version');
        }

        return current.floor;
      }),
    readProjectionDelta: async (name, consumer, options) => {
      const validConsumer = assertValidConsumer(consumer);
      const limit = normalizeProjectionLimit(options?.limit);

      return runRead(
        name,
        function* readProjectionDelta(d): SqlStep<StoredProjectionRead | null> {
          const current = yield* readRoomStep(d, name, 'share');

          if (!current) return null;

          const cq = makeQ(d);
          const [cursorRow] = yield* qQuery(
            d,
            `SELECT consumer, epoch, version, meta, schema, updated_at FROM ${d.table('projection_cursors')} WHERE ${cq.roomAnd(name)}consumer = ${cq.add(validConsumer)}`,
            cq.params
          );
          const cursor = cursorRow ? cursorOf(name, cursorRow) : null;

          if (
            !cursor ||
            cursor.epoch !== current.epoch ||
            cursor.version < current.floor ||
            hasCrossedSchemaBoundary(cursor, current.schema)
          ) {
            const checkpoint = yield* call(() =>
              d.readCheckpoint(name, current.head)
            );

            if (!checkpoint) return null;

            const tail = yield* readEntriesStep(
              d,
              name,
              checkpoint.version,
              current.head
            );

            return {
              checkpoint,
              cursor,
              entries: tail,
              epoch: current.epoch,
              floor: current.floor,
              kind: 'snapshot',
              room: name,
              schema: current.schema,
              version: current.head,
            };
          }

          if (cursor.version >= current.head) {
            return {
              cursor,
              epoch: current.epoch,
              kind: 'up-to-date',
              room: name,
              schema: current.schema,
              version: current.head,
            };
          }

          const rows = yield* readEntriesStep(
            d,
            name,
            cursor.version,
            current.head,
            limit + 1
          );
          const hasMore = rows.length > limit;
          const page = hasMore ? rows.slice(0, limit) : rows;

          return {
            cursor,
            entries: page,
            epoch: current.epoch,
            fromVersion: cursor.version,
            hasMore,
            kind: 'delta',
            room: name,
            schema: current.schema,
            toVersion: page.at(-1)?.version ?? cursor.version,
          };
        }
      );
    },
    readSnapshot: (name, version) => {
      if (version !== undefined && !Number.isSafeInteger(version)) {
        return Promise.resolve(null);
      }

      return runRead(
        name,
        function* readSnapshot(d): SqlStep<StoredSnapshot | null> {
          const current = yield* readRoomStep(d, name, 'share');

          if (!current) return null;

          const target = version ?? current.head;

          if (
            !Number.isSafeInteger(target) ||
            target < current.floor ||
            target > current.head
          ) {
            return null;
          }

          const checkpoint = yield* call(() => d.readCheckpoint(name, target));

          if (!checkpoint) return null;

          const eq = makeQ(d);
          const entryRows = yield* qQuery(
            d,
            `SELECT version, at, writer, seq, bytes, change, principal, entry_meta, origin, hop_depth, split_right_bias_at FROM ${d.table('entries')} WHERE ${eq.roomAnd(name)}version > ${eq.add(checkpoint.version)} AND version <= ${eq.add(target)} ORDER BY version ASC`,
            eq.params
          );
          let logged = 0;
          const entries: StoredEntry[] = [];

          for (const row of entryRows) {
            logged += toInt(row.bytes, 'bytes');
            entries.push(yield* call(() => d.readEntryRow(row)));
          }

          return { checkpoint, entries, logged, room: current };
        }
      );
    },
    receipt: (name, { epoch, seq, writer }) =>
      runRead(name, function* receipt(d) {
        const q = makeQ(d);
        const [row] = yield* qQuery(
          d,
          `SELECT * FROM ${d.table('receipts')} WHERE ${q.roomAnd(name)}epoch = ${q.add(epoch)} AND writer = ${q.add(writer)} AND seq = ${q.add(seq)}`,
          q.params
        );

        return row ? yield* call(() => d.readReceiptRow(row)) : null;
      }),
    removeActorLease: (name, peer, expectedGeneration) =>
      runWrite(
        name,
        function* removeActorLease(d): SqlStep<SyncActorLeaseRemoveResult> {
          const q = makeQ(d);
          const [existingRow] = yield* qQuery(
            d,
            `SELECT generation FROM ${d.table('actor_leases')} WHERE ${q.roomAnd(name)}peer = ${q.add(peer)}`,
            q.params
          );
          const existingGen = existingRow
            ? toInt(existingRow.generation, 'generation')
            : null;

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

          const dq = makeQ(d);

          yield* qExec(
            d,
            `DELETE FROM ${d.table('actor_leases')} WHERE ${dq.roomAnd(name)}peer = ${dq.add(peer)}`,
            dq.params
          );

          return { ok: true, removed: true };
        },
        { lockRoom: true }
      ),
    replayDeadLetter: (name, options) =>
      runWrite(name, (d) => replayDeadLetterStep(d, name, options, limits), {
        lockRoom: true,
      }),
    reset: (name, create, expected) =>
      runWrite(
        name,
        function* reset(d): SqlStep<SyncRoomUpdateResult> {
          const current = yield* readRoomStep(d, name, 'update');
          const compliance = yield* readComplianceStateStep(d, name);
          const holdCheck = evaluateComplianceHoldsForRoom(
            compliance.entries,
            name,
            current?.epoch,
            create.holdEvalAt ?? create.checkpoint.at,
            compliance.persistedHighWater,
            extractComplianceTargetEpochIds(create.complianceEntry)
          );

          if (holdCheck.held) {
            return Object.freeze({
              blockingHoldIds: holdCheck.blockingHoldIds,
              ok: false,
              reason: 'legal-hold' as const,
            });
          }

          const complianceAppendPlan = create.complianceEntry
            ? decideResetComplianceAppend(
                compliance.entries,
                create.complianceEntry,
                compliance.persistedHighWater
              )
            : null;

          if (create.complianceEntry && !complianceAppendPlan && current) {
            return { alreadyApplied: true, ok: true, room: current };
          }
          if (expected && !matchesExpected(current, expected)) {
            return { actual: current, ok: false };
          }

          const nextRoom = yield* call(() =>
            d.resetRoomRow(name, create, current)
          );

          if (create.complianceEntry && complianceAppendPlan) {
            const cq = makeQ(d);
            const rc = cq.roomCol(name);

            yield* qExec(
              d,
              `INSERT INTO ${d.table('compliance_ledger')} (${rc.cols}sequence, kind, recorded_at, payload) VALUES (${rc.vals}${cq.add(complianceAppendPlan.sequence)}, ${cq.add(create.complianceEntry.kind)}, ${cq.add(complianceAppendPlan.recordedAt)}, ${cq.add(JSON.stringify(create.complianceEntry))})`,
              cq.params
            );
          }

          return { ok: true, room: nextRoom };
        },
        { lockRoom: true }
      ),
    scopes: (name, scopeNames) =>
      runRead(name, function* scopes(d) {
        if (scopeNames.length === 0) return [];
        const byScope = new Map<string, ScopeRecord>();

        for (const batch of chunkList(scopeNames, d.maxInBatch)) {
          const q = makeQ(d);
          const rows = yield* qQuery(
            d,
            `SELECT scope, writer, max_counter FROM ${d.table('scopes')} WHERE ${q.roomAnd(name)}scope IN (${q.addAll(batch)})`,
            q.params
          );

          for (const row of rows) {
            const rec = scopeOf(row);

            byScope.set(rec.scope, rec);
          }
        }

        return scopeNames.flatMap((scope) => {
          const rec = byScope.get(scope);

          return rec ? [rec] : [];
        });
      }),
    settle: async (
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
    ) => {
      const preparedOutbox = prepareOutboxIntents(outbox);

      return runWrite(
        name,
        function* settle(d): SqlStep<SyncSettleResult> {
          const current = yield* readRoomStep(d, name, 'update');

          if (!current || current.epoch !== expected.epoch) {
            return { actual: current, ok: false, reason: 'conflict' };
          }

          if (turnIdempotencyKey) {
            const existingTurn = yield* readTurnReceiptStep(
              d,
              name,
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
            const lq = makeQ(d);
            const [leaseRow] = yield* qQuery(
              d,
              `SELECT generation, expires_at FROM ${d.table('actor_leases')} WHERE ${lq.roomAnd(name)}peer = ${lq.add(expectedLease.peer)}`,
              lq.params
            );
            const activeGen =
              leaseRow &&
              toInt(leaseRow.expires_at, 'expires_at') > expectedLease.now
                ? toInt(leaseRow.generation, 'generation')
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
            const rq = makeQ(d);
            const reservedRows = yield* qQuery(
              d,
              `SELECT peer, actor, lease_id, epoch, generation, acquired_at, renewed_at, expires_at, ttl_ms, presence, reservation FROM ${d.table('actor_leases')} WHERE ${rq.roomAnd(name)}expires_at > ${rq.add(reservationCheck.now)} AND reservation IS NOT NULL`,
              rq.params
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

          const mq = makeQ(d);
          const [existingMark] = yield* qQuery(
            d,
            `SELECT actor FROM ${d.table('marks')} WHERE ${mq.roomAnd(name)}writer = ${mq.add(mark.writer)}`,
            mq.params
          );

          if (
            existingMark &&
            toStr(existingMark.actor, 'actor') !== mark.actor
          ) {
            return { actual: current, ok: false, reason: 'conflict' };
          }

          const rcq = makeQ(d);
          const existingReceipts = yield* qQuery(
            d,
            `SELECT digest FROM ${d.table('receipts')} WHERE ${rcq.roomAnd(name)}epoch = ${rcq.add(receipt.key.epoch)} AND writer = ${rcq.add(receipt.key.writer)} AND seq = ${rcq.add(receipt.key.seq)}`,
            rcq.params
          );

          if (existingReceipts.length > 0) {
            return { actual: current, ok: false, reason: 'conflict' };
          }

          const toInsert: PreparedOutboxIntent[] = [];

          for (const item of preparedOutbox) {
            const kq = makeQ(d);
            const existingKey = yield* qQuery(
              d,
              `SELECT seq FROM ${d.table('outbox_keys')} WHERE ${kq.roomAnd(name)}epoch = ${kq.add(item.intent.epoch)} AND idempotency_key = ${kq.add(item.intent.idempotencyKey)}`,
              kq.params
            );

            if (existingKey.length === 0) toInsert.push(item);
          }

          let settleOutboxNow = 0;

          if (toInsert.length > 0) {
            settleOutboxNow = computeSettleQuarantineNow(entry?.at, toInsert);
            const tq = makeQ(d);
            const base = `${tq.roomAnd(name)}acked_at IS NULL AND dead_lettered_at IS NULL`;
            const extra =
              settleOutboxNow > 0
                ? ` AND NOT (claim_expires_at IS NOT NULL AND claim_expires_at <= ${tq.add(settleOutboxNow)} AND attempts >= max_attempts)`
                : '';
            const [totals] = yield* qQuery(
              d,
              `SELECT COUNT(*) AS count, COALESCE(SUM(bytes), 0) AS total_bytes FROM ${d.table('outbox')} WHERE ${base}${extra}`,
              tq.params
            );

            if (
              exceedsOutboxCapacity(
                toInt(totals?.count ?? 0, 'count'),
                toInt(totals?.total_bytes ?? 0, 'total_bytes'),
                toInsert,
                limits.maxOutboxRows,
                limits.maxOutboxBytes
              )
            ) {
              return { ok: false, reason: 'outbox-limit' };
            }
          }

          if (toInsert.length > 0 && settleOutboxNow > 0) {
            yield* quarantineExpiredOutboxStep(
              d,
              name,
              settleOutboxNow,
              limits
            );
          }

          if (entry) {
            yield* call(() => d.insertEntry(name, entry));
          }
          if (owners && owners.length > 0) {
            yield* bindOwnersStep(d, name, owners);
          }
          if (scopes && scopes.length > 0) {
            yield* bindScopesStep(d, name, scopes);
          }
          if ((deletedIds?.length ?? 0) > 0 || (restoredIds?.length ?? 0) > 0) {
            yield* applyDeletedIdsStep(
              d,
              name,
              deletedIds ?? [],
              restoredIds ?? [],
              limits
            );
          }
          if (!existingMark) {
            const imq = makeQ(d);
            const rc = imq.roomCol(name);

            yield* qExec(
              d,
              `INSERT INTO ${d.table('marks')} (${rc.cols}writer, actor) VALUES (${rc.vals}${imq.add(mark.writer)}, ${imq.add(mark.actor)})`,
              imq.params
            );
          }
          yield* call(() => d.insertReceipt(name, receipt));

          let compactionSkipped: 'legal-hold' | undefined;
          let nextFloor = current.floor;

          if (entry && checkpoint) {
            yield* call(() =>
              d.writeCheckpoint(name, {
                at: entry.at,
                document: checkpoint.document,
                version: entry.version,
              })
            );
            if (checkpoint.compactThrough !== undefined) {
              const compliance = yield* readComplianceStateStep(d, name);
              const holdCheck = evaluateComplianceHoldsForRoom(
                compliance.entries,
                name,
                current.epoch,
                entry.at,
                compliance.persistedHighWater
              );

              if (holdCheck.held) {
                compactionSkipped = 'legal-hold';
              } else {
                nextFloor = yield* compactThroughStep(
                  d,
                  name,
                  checkpoint.compactThrough,
                  current.epoch,
                  current.floor
                );
              }
            }
          }

          const nextRevision = current.revision + 1;
          const rvq = makeQ(d);

          yield* qExec(
            d,
            `UPDATE ${d.table('room')} SET revision = ${rvq.add(nextRevision)}${rvq.roomWhere(name)}`,
            rvq.params
          );

          const committedOutbox: OutboxIntent[] = [];
          const insertedSeqs: number[] = [];

          for (const item of toInsert) {
            const seq = yield* call(() => d.nextCounter(name, 'outbox_seq'));
            const oq = makeQ(d);
            const orc = oq.roomCol(name);

            yield* qExec(
              d,
              `INSERT INTO ${d.table('outbox')} (${orc.cols}seq, epoch, version, revision, at, topic, idempotency_key, origin, hop_depth, actor, principal, trigger_id, tx_id, payload, bytes, attempts, max_attempts, dead_letter_generation, replayed_count) VALUES (${orc.vals}${oq.add(seq)}, ${oq.add(item.intent.epoch)}, ${oq.add(item.intent.version)}, ${oq.add(nextRevision)}, ${oq.add(item.intent.at)}, ${oq.add(item.intent.topic)}, ${oq.add(item.intent.idempotencyKey)}, ${oq.add(item.intent.origin)}, ${oq.add(item.intent.hopDepth)}, ${oq.add(item.intent.actor)}, ${oq.add(item.intent.principal)}, ${oq.add(item.intent.trigger ?? null)}, ${oq.add(item.intent.txId ?? null)}, ${oq.add(item.json)}, ${oq.add(item.bytes)}, 0, ${oq.add(item.maxAttempts)}, 0, 0)`,
              oq.params
            );

            const kq = makeQ(d);
            const krc = kq.roomCol(name);

            yield* qExec(
              d,
              `INSERT INTO ${d.table('outbox_keys')} (${krc.cols}epoch, idempotency_key, seq) VALUES (${krc.vals}${kq.add(item.intent.epoch)}, ${kq.add(item.intent.idempotencyKey)}, ${kq.add(seq)})`,
              kq.params
            );
            insertedSeqs.push(seq);
            committedOutbox.push(
              buildCommittedOutboxIntent(name, seq, nextRevision, item)
            );
          }

          if (toInsert.length > 0) {
            yield* pruneAckedOutboxStep(d, name, limits);
          }

          if (turnIdempotencyKey) {
            const trq = makeQ(d);
            const trrc = trq.roomCol(name);

            yield* qExec(
              d,
              `INSERT INTO ${d.table('turn_receipts')} (${trrc.cols}epoch, actor, idempotency_key, writer, seq, revision, outbox_seqs) VALUES (${trrc.vals}${trq.add(current.epoch)}, ${trq.add(turnIdempotencyKey.actor)}, ${trq.add(turnIdempotencyKey.key)}, ${trq.add(receipt.key.writer)}, ${trq.add(receipt.key.seq)}, ${trq.add(nextRevision)}, ${trq.add(JSON.stringify(insertedSeqs))})`,
              trq.params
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
              const rq = makeQ(d);

              yield* qExec(
                d,
                `UPDATE ${d.table('actor_leases')} SET reservation = ${rq.add(encoded === 'null' ? null : encoded)} WHERE ${rq.roomAnd(name)}peer = ${rq.add(remap.peer)} AND generation = ${rq.add(remap.generation)}`,
                rq.params
              );
            }
          }

          return {
            ...(compactionSkipped !== undefined ? { compactionSkipped } : {}),
            floor: nextFloor,
            ok: true,
            outbox: committedOutbox,
            revision: nextRevision,
          };
        },
        { lockRoom: true }
      );
    },
    turnReceipt: (name, epoch, actor, idempotencyKey) =>
      runRead(name, (d) =>
        readTurnReceiptStep(d, name, epoch, actor, idempotencyKey)
      ),
    updateSchema: (
      name,
      {
        expected,
        expectedSchema,
        rules,
        schema,
        schemaIdentity,
        upgradeVersion,
        wireContract,
      }
    ) =>
      runWrite(
        name,
        function* updateSchema(d): SqlStep<SyncRoomUpdateResult> {
          const current = yield* readRoomStep(d, name, 'update');

          if (
            !matchesExpected(current, expected) ||
            current.schema !== expectedSchema
          ) {
            return { actual: current, ok: false };
          }

          const nextUpgrade = Math.max(current.upgradeVersion, upgradeVersion);
          const nextRevision = current.revision + 1;
          const uq = makeQ(d);
          const setClauses = [
            `schema = ${uq.add(schema)}`,
            `schema_identity = ${uq.add(JSON.stringify(schemaIdentity))}`,
            ...(wireContract === undefined
              ? []
              : [
                  `wire_contract = ${uq.add(
                    wireContract ? JSON.stringify(wireContract) : null
                  )}`,
                ]),
            `rules = ${uq.add(rules)}`,
            `upgrade_version = ${uq.add(nextUpgrade)}`,
            `revision = ${uq.add(nextRevision)}`,
          ];

          yield* qExec(
            d,
            `UPDATE ${d.table('room')} SET ${setClauses.join(', ')}${uq.roomWhere(name)}`,
            uq.params
          );

          return {
            ok: true,
            room: (yield* readRoomStep(d, name)) as StoredRoom,
          };
        },
        { lockRoom: true }
      ),
  };
};
