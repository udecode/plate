import { cloneValue } from '../../core/clone';
import type { EditorSchemaIdentity } from '../../interfaces/schema';
import { readLeaseReservation } from '../wire/presence';
import { type SyncClock, systemClock, uuidForClock } from '../wire/transport';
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
  type ReceiptKey,
  type ScopeRecord,
  type StoredEntry,
  type StoredProjectionRead,
  type StoredReceipt,
  type StoredRoom,
  type StoredTurnReceipt,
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
  type WriterMark,
} from './storage';
import {
  assertValidConsumer,
  cloneJsonRecord,
  normalizeOutboxAck,
  normalizeOutboxClaim,
  normalizeOutboxList,
  normalizeProjectionLimit,
  prepareOutboxIntents,
} from './storage-helpers';

type StoredDeletedId = Readonly<{ bytes: number; record: DeletedIdRecord }>;

type StoredOutboxRow = {
  ackedAt: number | null;
  actor: string;
  at: number;
  attempts: number;
  bytes: number;
  claimExpiresAt: number | null;
  claimToken: string | null;
  consumer: string | null;
  epoch: string;
  hopDepth: number;
  idempotencyKey: string;
  origin: string;
  payload: unknown;
  principal: string;
  revision: number;
  room: string;
  seq: number;
  topic: string;
  trigger?: string;
  txId?: string;
  version: number;
};

type StoredTurnRow = Readonly<{
  actor: string;
  epoch: string;
  idempotencyKey: string;
  outboxSeqs: readonly number[];
  receiptKey: ReceiptKey;
  revision: number;
}>;

type RoomCounters = {
  leaseGeneration: number;
  outboxSeq: number;
};

type MemoryRoom = {
  checkpoints: Checkpoint[];
  deletedIdBytes: number;
  deletedIds: Map<string, StoredDeletedId>;
  entries: Array<Readonly<{ bytes: number; entry: StoredEntry }>>;
  epoch: string;
  floor: number;
  marks: Map<string, WriterMark>;
  owners: Map<string, string | null>;
  receipts: Map<string, StoredReceipt>;
  revision: number;
  rules: number;
  schema: string;
  schemaBoundaries: SyncSchemaBoundary[];
  schemaIdentity: EditorSchemaIdentity | null;
  scopes: Map<string, ScopeRecord>;
  turnReceipts: Map<string, StoredTurnRow>;
  upgradeVersion: number;
};

const bindOwners = (room: MemoryRoom, owners: readonly ChangeOwner[]) => {
  for (const { author, change } of owners) {
    if (!room.owners.has(change)) room.owners.set(change, author);
  }
};

const bindScopes = (room: MemoryRoom, scopes: readonly ScopeRecord[]) => {
  for (const record of scopes) {
    const existing = room.scopes.get(record.scope);

    if (!existing) {
      room.scopes.set(record.scope, record);
    } else if (record.maxCounter > existing.maxCounter) {
      room.scopes.set(record.scope, {
        ...existing,
        maxCounter: record.maxCounter,
      });
    }
  }
};

const applyDeletedIds = (
  room: MemoryRoom,
  deletedIds: readonly DeletedIdRecord[],
  restoredIds: readonly string[],
  maxRows: number,
  maxBytes: number
) => {
  for (const id of restoredIds) {
    const existing = room.deletedIds.get(id);

    if (!existing) continue;
    room.deletedIdBytes -= existing.bytes;
    room.deletedIds.delete(id);
  }

  for (const record of deletedIds) {
    const existing = room.deletedIds.get(record.id);

    if (existing) room.deletedIdBytes -= existing.bytes;

    const bytes = deletedIdRecordBytes(record);

    room.deletedIds.set(record.id, { bytes, record });
    room.deletedIdBytes += bytes;
  }

  if (room.deletedIds.size <= maxRows && room.deletedIdBytes <= maxBytes) {
    return;
  }

  const ordered = [...room.deletedIds.values()].sort(
    (a, b) =>
      a.record.version - b.record.version ||
      (a.record.id < b.record.id ? -1 : a.record.id > b.record.id ? 1 : 0)
  );

  for (const item of ordered) {
    if (room.deletedIds.size <= maxRows && room.deletedIdBytes <= maxBytes) {
      break;
    }
    room.deletedIds.delete(item.record.id);
    room.deletedIdBytes -= item.bytes;
  }
};

const compactThrough = (room: MemoryRoom, through: number) => {
  const floor =
    room.checkpoints.findLast((checkpoint) => checkpoint.version <= through)
      ?.version ?? room.floor;

  if (floor <= room.floor) return;

  room.floor = floor;
  room.entries = room.entries.filter(({ entry }) => entry.version > room.floor);
  room.checkpoints = room.checkpoints.filter(
    (checkpoint) => checkpoint.version >= room.floor
  );
  room.schemaBoundaries = room.schemaBoundaries.filter(
    (boundary) => boundary.version >= room.floor
  );
  for (const [id, item] of room.deletedIds) {
    if (item.record.version <= room.floor) {
      room.deletedIdBytes -= item.bytes;
      room.deletedIds.delete(id);
    }
  }
  for (const [key, receipt] of room.receipts) {
    if (
      receipt.key.epoch === room.epoch &&
      receipt.version <= room.floor &&
      receipt.published !== undefined
    ) {
      const { published: _published, ...withoutPublished } = receipt;

      room.receipts.set(key, withoutPublished);
    }
  }
};

const createRoom = (
  {
    checkpoint,
    owners,
    rules,
    schema,
    schemaIdentity,
    scopes,
  }: SyncStorageInit,
  clock: SyncClock = systemClock
): MemoryRoom => {
  const room: MemoryRoom = {
    checkpoints: [checkpoint],
    deletedIdBytes: 0,
    deletedIds: new Map(),
    entries: [],
    epoch: uuidForClock(clock),
    floor: checkpoint.version,
    marks: new Map(),
    owners: new Map(),
    receipts: new Map(),
    revision: 0,
    rules,
    schema,
    schemaBoundaries: [],
    schemaIdentity,
    scopes: new Map(),
    turnReceipts: new Map(),
    upgradeVersion: checkpoint.version,
  };

  bindOwners(room, owners());
  bindScopes(room, scopes?.() ?? []);

  return room;
};

const keyOf = ({ epoch, seq, writer }: ReceiptKey) =>
  JSON.stringify([epoch, writer, seq]);

const turnKeyOf = (epoch: string, actor: string, key: string) =>
  JSON.stringify([epoch, actor, key]);

const outboxKeyOf = (epoch: string, key: string) =>
  JSON.stringify([epoch, key]);

const headOf = (room: MemoryRoom) =>
  room.entries.at(-1)?.entry.version ?? room.floor;

const matchesExpected = (
  room: MemoryRoom,
  expected: SyncStorageExpected
): boolean =>
  room.epoch === expected.epoch &&
  headOf(room) === expected.head &&
  room.revision === expected.revision;

const toPublicOutboxIntent = (row: StoredOutboxRow): OutboxIntent => ({
  ackedAt: row.ackedAt,
  actor: row.actor,
  at: row.at,
  attempts: row.attempts,
  epoch: row.epoch,
  hopDepth: row.hopDepth,
  idempotencyKey: row.idempotencyKey,
  origin: row.origin,
  payload: cloneValue(row.payload),
  principal: row.principal,
  revision: row.revision,
  room: row.room,
  seq: row.seq,
  topic: row.topic,
  ...(row.trigger === undefined ? {} : { trigger: row.trigger }),
  ...(row.txId === undefined ? {} : { txId: row.txId }),
  version: row.version,
});

const toClaimedOutboxIntent = (row: StoredOutboxRow): ClaimedOutboxIntent => ({
  ...toPublicOutboxIntent(row),
  claimExpiresAt: row.claimExpiresAt as number,
  claimToken: row.claimToken as string,
  consumer: row.consumer as string,
});

const cloneLease = (lease: SyncActorLease): SyncActorLease => {
  const reservation =
    lease.reservation === undefined ? undefined : cloneValue(lease.reservation);

  return {
    ...lease,
    presence: composeLeasePresence(cloneValue(lease.presence), reservation),
    ...(reservation === undefined ? {} : { reservation }),
  };
};

const cloneCursor = (cursor: SyncProjectionCursor): SyncProjectionCursor => ({
  ...cursor,
  ...(cursor.meta === undefined ? {} : { meta: cloneValue(cursor.meta) }),
});

const asStorageCall = <T>(read: () => T) =>
  new Promise<T>((resolve) => {
    resolve(read());
  });

/** Internal helper for deterministic simulation storage with an injected clock. */
export const createMemoryStorageWithClock = (
  limits: SyncStorageLimits = {},
  clock: SyncClock = systemClock
): SyncStorage => {
  const maxDeletedIdRows = limits.maxDeletedIdRows ?? DELETED_IDS_MAX_ROWS;
  const maxDeletedIdBytes = limits.maxDeletedIdBytes ?? DELETED_IDS_MAX_BYTES;
  const maxOutboxRows = limits.maxOutboxRows ?? OUTBOX_MAX_ROWS;
  const maxOutboxBytes = limits.maxOutboxBytes ?? OUTBOX_MAX_BYTES;

  const rooms = new Map<string, MemoryRoom>();
  // Persistent per-room tables that survive `reset()` and exist independently of room creation.
  const countersByRoom = new Map<string, RoomCounters>();
  const outboxByRoom = new Map<string, StoredOutboxRow[]>();
  const outboxKeysByRoom = new Map<string, Map<string, number>>();
  const cursorsByRoom = new Map<string, Map<string, SyncProjectionCursor>>();
  const leasesByRoom = new Map<string, Map<string, SyncActorLease>>();

  const countersOf = (name: string): RoomCounters => {
    let counters = countersByRoom.get(name);

    if (!counters) {
      counters = { leaseGeneration: 0, outboxSeq: 0 };
      countersByRoom.set(name, counters);
    }

    return counters;
  };

  const outboxOf = (name: string): StoredOutboxRow[] => {
    let rows = outboxByRoom.get(name);

    if (!rows) {
      rows = [];
      outboxByRoom.set(name, rows);
    }

    return rows;
  };

  const outboxKeysOf = (name: string): Map<string, number> => {
    let keys = outboxKeysByRoom.get(name);

    if (!keys) {
      keys = new Map();
      outboxKeysByRoom.set(name, keys);
    }

    return keys;
  };

  const pruneAckedOutbox = (name: string) => {
    const rows = outboxByRoom.get(name);

    if (!rows || rows.length === 0) return;

    let totalRows = rows.length;
    let totalBytes = 0;

    for (const row of rows) totalBytes += row.bytes;

    if (totalRows <= maxOutboxRows && totalBytes <= maxOutboxBytes) return;

    const kept: StoredOutboxRow[] = [];

    for (const row of rows) {
      if (
        row.ackedAt !== null &&
        (totalRows > maxOutboxRows || totalBytes > maxOutboxBytes)
      ) {
        totalRows -= 1;
        totalBytes -= row.bytes;
        continue;
      }
      kept.push(row);
    }
    outboxByRoom.set(name, kept);
  };

  const roomOf = (name: string) => {
    const room = rooms.get(name);

    if (!room) throw new Error(`No room ${name} is stored.`);

    return room;
  };
  const stored = (room: MemoryRoom): StoredRoom => ({
    epoch: room.epoch,
    floor: room.floor,
    head: headOf(room),
    revision: room.revision,
    rules: room.rules,
    schema: room.schema,
    ...(room.schemaBoundaries.length > 0
      ? { schemaBoundaries: room.schemaBoundaries.map((b) => ({ ...b })) }
      : {}),
    schemaIdentity: room.schemaIdentity,
    upgradeVersion: room.upgradeVersion,
  });
  const after = (name: string, version: number, throughVersion?: number) =>
    roomOf(name).entries.filter(
      ({ entry }) =>
        entry.version > version &&
        (throughVersion === undefined || entry.version <= throughVersion)
    );

  const readTurnReceiptSync = (
    name: string,
    room: MemoryRoom,
    epoch: string,
    actor: string,
    idempotencyKey: string
  ): StoredTurnReceipt | null => {
    const row = room.turnReceipts.get(turnKeyOf(epoch, actor, idempotencyKey));

    if (!row) return null;
    const receipt = room.receipts.get(keyOf(row.receiptKey));

    if (!receipt) return null;

    const outboxRows = outboxByRoom.get(name) ?? [];
    const bySeq = new Map<number, StoredOutboxRow>();

    for (const item of outboxRows) bySeq.set(item.seq, item);

    const outbox = row.outboxSeqs.flatMap((seq) => {
      const found = bySeq.get(seq);

      return found ? [toPublicOutboxIntent(found)] : [];
    });

    return {
      outbox,
      receipt,
      revision: row.revision,
    };
  };

  return {
    ackOutbox: (name, options) =>
      asStorageCall((): SyncOutboxAckResult => {
        const { claimToken, consumer, now, seqs } = normalizeOutboxAck(options);
        const rows = outboxByRoom.get(name);

        if (!rows || rows.length === 0 || seqs.length === 0) {
          return { acked: [], rejected: seqs };
        }

        const bySeq = new Map<number, StoredOutboxRow>();

        for (const row of rows) bySeq.set(row.seq, row);

        const acked: number[] = [];
        const rejected: number[] = [];

        for (const seq of seqs) {
          const row = bySeq.get(seq);

          if (
            row &&
            row.ackedAt === null &&
            row.consumer === consumer &&
            row.claimToken === claimToken &&
            row.claimExpiresAt !== null &&
            row.claimExpiresAt > now
          ) {
            row.ackedAt = now;
            row.claimToken = null;
            row.claimExpiresAt = null;
            acked.push(seq);
          } else {
            rejected.push(seq);
          }
        }

        if (acked.length > 0) {
          pruneAckedOutbox(name);
        }

        return { acked, rejected };
      }),
    checkpoint: (name, version) =>
      asStorageCall(
        () =>
          roomOf(name).checkpoints.findLast(
            (checkpoint) => checkpoint.version <= version
          ) ?? null
      ),
    checkpoints: (name, version) =>
      asStorageCall(() => {
        const { checkpoints } = roomOf(name);
        const newest = checkpoints.findLastIndex(
          (checkpoint) => checkpoint.version <= version
        );

        return checkpoints
          .slice(Math.max(newest, 0))
          .map(({ at, version: checkpointVersion }) => ({
            at,
            version: checkpointVersion,
          }));
      }),
    claimOutbox: (name, options) =>
      asStorageCall((): readonly ClaimedOutboxIntent[] => {
        const { consumer, leaseMs, limit, now, topics } =
          normalizeOutboxClaim(options);
        const rows = outboxByRoom.get(name);

        if (!rows || rows.length === 0) return [];
        if (topics !== null && topics.length === 0) return [];

        const topicSet = topics ? new Set(topics) : null;
        const claimToken = uuidForClock(clock);
        const claimExpiresAt = now + leaseMs;
        const claimed: ClaimedOutboxIntent[] = [];

        for (const row of rows) {
          if (claimed.length >= limit) break;
          if (row.ackedAt !== null) continue;
          if (row.claimExpiresAt !== null && row.claimExpiresAt > now) continue;
          if (topicSet && !topicSet.has(row.topic)) continue;

          row.consumer = consumer;
          row.claimToken = claimToken;
          row.claimExpiresAt = claimExpiresAt;
          row.attempts += 1;
          claimed.push(toClaimedOutboxIntent(row));
        }

        return claimed;
      }),
    commitProjectionCursor: (name, consumer, update) =>
      asStorageCall((): SyncProjectionCursorCommitResult => {
        const validConsumer = assertValidConsumer(consumer);
        const clonedMeta = cloneJsonRecord(update.meta);
        const room = rooms.get(name);
        const roomCursors = cursorsByRoom.get(name);
        const existing = roomCursors?.get(validConsumer) ?? null;

        if (!room || room.epoch !== update.epoch) {
          return {
            actual: existing ? cloneCursor(existing) : null,
            ok: false,
            reason: 'epoch',
          };
        }
        if (
          !Number.isSafeInteger(update.version) ||
          update.version < 0 ||
          update.version > headOf(room)
        ) {
          return {
            actual: existing ? cloneCursor(existing) : null,
            ok: false,
            reason: 'ahead',
          };
        }
        if (
          update.expectedEpoch !== undefined &&
          (existing?.epoch ?? null) !== update.expectedEpoch
        ) {
          return {
            actual: existing ? cloneCursor(existing) : null,
            ok: false,
            reason: 'stale',
          };
        }
        if (
          update.expectedVersion !== undefined &&
          (existing?.version ?? null) !== update.expectedVersion
        ) {
          return {
            actual: existing ? cloneCursor(existing) : null,
            ok: false,
            reason: 'stale',
          };
        }
        if (
          update.expectedSchema !== undefined &&
          room.schema !== update.expectedSchema
        ) {
          return {
            actual: existing ? cloneCursor(existing) : null,
            ok: false,
            reason: 'stale',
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
            actual: cloneCursor(existing),
            ok: false,
            reason: 'regressed',
          };
        }

        const next: SyncProjectionCursor = {
          consumer: validConsumer,
          epoch: update.epoch,
          ...(clonedMeta === undefined ? {} : { meta: clonedMeta }),
          room: name,
          ...(nextSchema === undefined ? {} : { schema: nextSchema }),
          updatedAt: clock.now(),
          version: update.version,
        };

        let target = roomCursors;

        if (!target) {
          target = new Map();
          cursorsByRoom.set(name, target);
        }
        target.set(validConsumer, next);

        return { cursor: cloneCursor(next), ok: true };
      }),
    deletedIds: (name, ids) =>
      asStorageCall(() => {
        const { deletedIds } = roomOf(name);

        return ids.flatMap((id) => {
          const item = deletedIds.get(id);

          return item ? [item.record] : [];
        });
      }),
    entries: (name, version, throughVersion) =>
      asStorageCall(() =>
        after(name, version, throughVersion).map(({ entry }) => entry)
      ),
    getProjectionCursor: (name, consumer) =>
      asStorageCall(() => {
        const validConsumer = assertValidConsumer(consumer);
        const cursor = cursorsByRoom.get(name)?.get(validConsumer) ?? null;

        return cursor ? cloneCursor(cursor) : null;
      }),
    lastSeq: (name, writer) =>
      asStorageCall(() => {
        const room = roomOf(name);
        let max = 0;

        for (const receipt of room.receipts.values()) {
          if (
            receipt.key.epoch === room.epoch &&
            receipt.key.writer === writer &&
            receipt.key.seq > max
          ) {
            max = receipt.key.seq;
          }
        }

        return max;
      }),
    listActorLeases: (name, now = clock.now()) =>
      asStorageCall(() => {
        const roomLeases = leasesByRoom.get(name);

        if (!roomLeases || roomLeases.size === 0) return [];

        const active: SyncActorLease[] = [];

        for (const lease of roomLeases.values()) {
          if (lease.expiresAt > now) {
            active.push(cloneLease(lease));
          }
        }

        return active.sort((a, b) =>
          a.peer < b.peer ? -1 : a.peer > b.peer ? 1 : 0
        );
      }),
    listOutbox: (name, options) =>
      asStorageCall(() => {
        const { afterSeq, includeAcked, limit, topics } =
          normalizeOutboxList(options);
        const rows = outboxByRoom.get(name);

        if (!rows || rows.length === 0) return [];
        if (topics !== null && topics.length === 0) return [];

        const topicSet = topics ? new Set(topics) : null;
        const result: OutboxIntent[] = [];

        for (const row of rows) {
          if (result.length >= limit) break;
          if (row.seq <= afterSeq) continue;
          if (!includeAcked && row.ackedAt !== null) continue;
          if (topicSet && !topicSet.has(row.topic)) continue;
          result.push(toPublicOutboxIntent(row));
        }

        return result;
      }),
    listOutboxRooms: (now = clock.now(), limit = 100) =>
      asStorageCall(() => {
        const validLimit = normalizeOutboxList({ limit }).limit;
        const pending: Array<{ earliestSeq: number; room: string }> = [];

        for (const [roomName, rows] of outboxByRoom) {
          for (const row of rows) {
            if (
              row.ackedAt === null &&
              (row.claimExpiresAt === null || row.claimExpiresAt <= now)
            ) {
              pending.push({ earliestSeq: row.seq, room: roomName });
              break;
            }
          }
        }
        pending.sort(
          (a, b) =>
            a.earliestSeq - b.earliestSeq ||
            (a.room < b.room ? -1 : a.room > b.room ? 1 : 0)
        );

        return pending.slice(0, validLimit).map((item) => item.room);
      }),
    load: (name, create) =>
      asStorageCall(() => {
        let room = rooms.get(name);

        if (!room) {
          room = createRoom(create, clock);
          rooms.set(name, room);
        }

        return stored(room);
      }),
    logged: (name, version) =>
      asStorageCall(() =>
        after(name, version).reduce((total, { bytes }) => total + bytes, 0)
      ),
    mark: (name, writer) =>
      asStorageCall(() => roomOf(name).marks.get(writer) ?? null),
    nextLeaseDeadline: (name) =>
      asStorageCall(() => {
        const roomLeases = leasesByRoom.get(name);

        if (!roomLeases || roomLeases.size === 0) return null;

        let earliest: number | null = null;

        for (const lease of roomLeases.values()) {
          if (earliest === null || lease.expiresAt < earliest) {
            earliest = lease.expiresAt;
          }
        }

        return earliest;
      }),
    owners: (name, changes) =>
      asStorageCall(() => {
        const { owners } = roomOf(name);

        return changes.flatMap((change) => {
          const author = owners.get(change);

          return author === undefined ? [] : [{ author, change }];
        });
      }),
    peek: (name) =>
      asStorageCall(() => {
        const room = rooms.get(name);

        return room ? stored(room) : null;
      }),
    pruneActorLeases: (name, now) =>
      asStorageCall(() => {
        const roomLeases = leasesByRoom.get(name);

        if (!roomLeases || roomLeases.size === 0) return [];

        const pruned: string[] = [];

        for (const [peer, lease] of roomLeases) {
          if (lease.expiresAt <= now) {
            roomLeases.delete(peer);
            pruned.push(peer);
          }
        }
        if (roomLeases.size === 0) {
          leasesByRoom.delete(name);
        }

        return pruned.sort();
      }),
    putActorLease: (name, input) =>
      asStorageCall((): SyncActorLeasePutResult => {
        const roomLeases = leasesByRoom.get(name);
        const activeLeases: SyncActorLease[] = [];

        if (roomLeases) {
          for (const lease of roomLeases.values()) {
            if (lease.expiresAt > input.now) activeLeases.push(lease);
          }
        }

        const existing =
          activeLeases.find((lease) => lease.peer === input.peer) ?? null;

        if (
          input.expectedEpoch !== undefined ||
          input.expectedRevision !== undefined
        ) {
          const room = rooms.get(name);

          if (input.expectedRevision !== undefined) {
            if (
              !room ||
              room.epoch !== input.expectedEpoch ||
              room.revision !== input.expectedRevision
            ) {
              return {
                actualGeneration: existing?.generation ?? null,
                ok: false,
                reason: 'epoch',
              };
            }
          } else if (room && room.epoch !== input.expectedEpoch) {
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
          return {
            actualGeneration: null,
            ok: false,
            reason: 'limit',
          };
        }

        let targetMap = roomLeases;

        if (!targetMap) {
          targetMap = new Map();
          leasesByRoom.set(name, targetMap);
        }
        for (const [peer, lease] of targetMap) {
          if (lease.expiresAt <= input.now) {
            targetMap.delete(peer);
          }
        }

        const counters = countersOf(name);
        const isRenewal =
          existing !== null && input.expectedGeneration !== undefined;
        const generation = isRenewal
          ? existing.generation
          : (counters.leaseGeneration += 1);
        const storedReservation =
          input.reservation === undefined
            ? undefined
            : cloneValue(input.reservation);
        const lease: SyncActorLease = {
          acquiredAt: isRenewal ? existing.acquiredAt : input.now,
          actor: input.actor,
          epoch: input.epoch,
          expiresAt: input.expiresAt,
          generation,
          leaseId: input.leaseId,
          peer: input.peer,
          presence: composeLeasePresence(
            cloneValue(input.presence),
            storedReservation
          ),
          renewedAt: input.now,
          ...(storedReservation === undefined
            ? {}
            : { reservation: storedReservation }),
          ttlMs: Math.max(0, input.expiresAt - input.now),
        };

        targetMap.set(input.peer, lease);

        return { lease: cloneLease(lease), ok: true };
      }),
    reach: (name, limit) =>
      asStorageCall(() => {
        const room = roomOf(name);
        let total = 0;

        for (const { bytes, entry } of room.entries.toReversed()) {
          total += bytes;
          if (total > limit) return entry.version;
        }

        return room.floor;
      }),
    readProjectionDelta: (name, consumer, options) =>
      asStorageCall((): StoredProjectionRead | null => {
        const validConsumer = assertValidConsumer(consumer);
        const limit = normalizeProjectionLimit(options?.limit);
        const room = rooms.get(name);

        if (!room) return null;

        const header = stored(room);
        const cursor = cursorsByRoom.get(name)?.get(validConsumer) ?? null;

        const crossedSchemaBoundary =
          cursor !== null &&
          (cursor.schema === undefined
            ? room.schemaBoundaries.some(
                (boundary) => boundary.version >= cursor.version
              )
            : cursor.schema !== header.schema ||
              room.schemaBoundaries.some(
                (boundary) => boundary.version > cursor.version
              ));

        if (
          !cursor ||
          cursor.epoch !== header.epoch ||
          cursor.version < header.floor ||
          crossedSchemaBoundary
        ) {
          const checkpoint = room.checkpoints.findLast(
            (candidate) => candidate.version <= header.head
          );

          if (!checkpoint) return null;

          const tail = room.entries
            .filter(
              ({ entry }) =>
                entry.version > checkpoint.version &&
                entry.version <= header.head
            )
            .map(({ entry }) => entry);

          return {
            checkpoint,
            cursor: cursor ? cloneCursor(cursor) : null,
            entries: tail,
            epoch: header.epoch,
            floor: header.floor,
            kind: 'snapshot',
            room: name,
            schema: header.schema,
            version: header.head,
          };
        }

        if (cursor.version >= header.head) {
          return {
            cursor: cloneCursor(cursor),
            epoch: header.epoch,
            kind: 'up-to-date',
            room: name,
            schema: header.schema,
            version: header.head,
          };
        }

        const matching = room.entries
          .filter(
            ({ entry }) =>
              entry.version > cursor.version && entry.version <= header.head
          )
          .map(({ entry }) => entry);
        const page = matching.slice(0, limit);
        const hasMore = matching.length > limit;
        const toVersion = page.at(-1)?.version ?? cursor.version;

        return {
          cursor: cloneCursor(cursor),
          entries: page,
          epoch: header.epoch,
          fromVersion: cursor.version,
          hasMore,
          kind: 'delta',
          room: name,
          schema: header.schema,
          toVersion,
        };
      }),
    readSnapshot: (name, version) =>
      asStorageCall(() => {
        const room = rooms.get(name);

        if (!room) return null;

        const header = stored(room);
        const target = version ?? header.head;

        if (
          !Number.isSafeInteger(target) ||
          target < header.floor ||
          target > header.head
        ) {
          return null;
        }

        const checkpoint = room.checkpoints.findLast(
          (candidate) => candidate.version <= target
        );

        if (!checkpoint) return null;

        const slice = room.entries.filter(
          ({ entry }) =>
            entry.version > checkpoint.version && entry.version <= target
        );
        const logged = slice.reduce((total, { bytes }) => total + bytes, 0);

        return {
          checkpoint,
          entries: slice.map(({ entry }) => entry),
          logged,
          room: header,
        };
      }),
    receipt: (name, key) =>
      asStorageCall(() => roomOf(name).receipts.get(keyOf(key)) ?? null),
    removeActorLease: (name, peer, expectedGeneration) =>
      asStorageCall((): SyncActorLeaseRemoveResult => {
        const roomLeases = leasesByRoom.get(name);
        const existing = roomLeases?.get(peer) ?? null;

        if (
          expectedGeneration !== undefined &&
          (existing === null || existing.generation !== expectedGeneration)
        ) {
          return {
            actualGeneration: existing?.generation ?? null,
            ok: false,
            reason: 'generation',
          };
        }
        if (!existing || !roomLeases) {
          return { ok: true, removed: false };
        }
        roomLeases.delete(peer);
        if (roomLeases.size === 0) {
          leasesByRoom.delete(name);
        }

        return { ok: true, removed: true };
      }),
    reset: (name, create, expected) =>
      asStorageCall((): SyncRoomUpdateResult => {
        const existing = rooms.get(name);

        if (expected && (!existing || !matchesExpected(existing, expected))) {
          return {
            actual: existing ? stored(existing) : null,
            ok: false,
          };
        }

        const room = createRoom(create, clock);

        rooms.set(name, room);
        // Clear active actor leases on epoch reset while preserving lease_generation,
        // outbox rows, outbox_seq, outbox dedup keys, and projection cursors.
        leasesByRoom.delete(name);

        return { ok: true, room: stored(room) };
      }),
    scopes: (name, scopeNames) =>
      asStorageCall(() => {
        const { scopes } = roomOf(name);

        return scopeNames.flatMap((scope) => {
          const record = scopes.get(scope);

          return record ? [record] : [];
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
        // Validate and normalize outbox payloads before any state inspection or mutation.
        const preparedOutbox = prepareOutboxIntents(outbox);
        const room = rooms.get(name);

        if (!room || room.epoch !== expected.epoch) {
          return {
            actual: room ? stored(room) : null,
            ok: false,
            reason: 'conflict',
          };
        }

        if (turnIdempotencyKey) {
          const existingTurn = readTurnReceiptSync(
            name,
            room,
            room.epoch,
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
          const roomLeases = leasesByRoom.get(name);
          const activeLease = roomLeases?.get(expectedLease.peer) ?? null;
          const checkNow = expectedLease.now;

          if (
            !activeLease ||
            activeLease.expiresAt <= checkNow ||
            activeLease.generation !== expectedLease.generation
          ) {
            return {
              actualGeneration:
                activeLease && activeLease.expiresAt > checkNow
                  ? activeLease.generation
                  : null,
              ok: false,
              reason: 'lease',
            };
          }
        }

        if (!matchesExpected(room, expected)) {
          return { actual: stored(room), ok: false, reason: 'conflict' };
        }
        if (reservationCheck && reservationCheck.blocks.length > 0) {
          const roomLeases = leasesByRoom.get(name);

          if (
            roomLeases &&
            hasConflictingReservationForBlocks([...roomLeases.values()], {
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
        if (entry && entry.version !== headOf(room) + 1) {
          return { actual: stored(room), ok: false, reason: 'conflict' };
        }

        const existingMark = room.marks.get(mark.writer);

        if (existingMark && existingMark.actor !== mark.actor) {
          return { actual: stored(room), ok: false, reason: 'conflict' };
        }

        const receiptKey = keyOf(receipt.key);

        if (room.receipts.has(receiptKey)) {
          return { actual: stored(room), ok: false, reason: 'conflict' };
        }

        // Pre-check outbox dedup and unacked capacity before mutating anything.
        const existingKeys = outboxKeysByRoom.get(name);
        const toInsert = preparedOutbox.filter(
          (item) =>
            !existingKeys?.has(
              outboxKeyOf(item.intent.epoch, item.intent.idempotencyKey)
            )
        );

        if (toInsert.length > 0) {
          const existingRows = outboxByRoom.get(name) ?? [];
          let unackedRows = 0;
          let unackedBytes = 0;

          for (const row of existingRows) {
            if (row.ackedAt === null) {
              unackedRows += 1;
              unackedBytes += row.bytes;
            }
          }

          let addedBytes = 0;

          for (const item of toInsert) addedBytes += item.bytes;

          if (
            unackedRows + toInsert.length > maxOutboxRows ||
            unackedBytes + addedBytes > maxOutboxBytes
          ) {
            return { ok: false, reason: 'outbox-limit' };
          }
        }

        // Commit phase: all validations succeeded.
        if (entry) {
          const { bytes, ...saved } = entry;

          room.entries.push({ bytes, entry: saved });
        }
        bindOwners(room, owners ?? []);
        bindScopes(room, scopes ?? []);
        if ((deletedIds?.length ?? 0) > 0 || (restoredIds?.length ?? 0) > 0) {
          applyDeletedIds(
            room,
            deletedIds ?? [],
            restoredIds ?? [],
            maxDeletedIdRows,
            maxDeletedIdBytes
          );
        }
        if (!existingMark) {
          room.marks.set(mark.writer, mark);
        }
        room.receipts.set(receiptKey, receipt);
        if (entry && checkpoint) {
          room.checkpoints.push({
            at: entry.at,
            document: checkpoint.document,
            version: entry.version,
          });
          if (checkpoint.compactThrough !== undefined) {
            compactThrough(room, checkpoint.compactThrough);
          }
        }
        room.revision += 1;

        const committedOutbox: OutboxIntent[] = [];
        const insertedSeqs: number[] = [];

        if (toInsert.length > 0) {
          const counters = countersOf(name);
          const roomOutbox = outboxOf(name);
          const roomKeys = outboxKeysOf(name);

          for (const item of toInsert) {
            counters.outboxSeq += 1;
            const seq = counters.outboxSeq;
            const row: StoredOutboxRow = {
              ackedAt: null,
              actor: item.intent.actor,
              at: item.intent.at,
              attempts: 0,
              bytes: item.bytes,
              claimExpiresAt: null,
              claimToken: null,
              consumer: null,
              epoch: item.intent.epoch,
              hopDepth: item.intent.hopDepth,
              idempotencyKey: item.intent.idempotencyKey,
              origin: item.intent.origin,
              payload: item.payload,
              principal: item.intent.principal,
              revision: room.revision,
              room: name,
              seq,
              topic: item.intent.topic,
              ...(item.intent.trigger === undefined
                ? {}
                : { trigger: item.intent.trigger }),
              ...(item.intent.txId === undefined
                ? {}
                : { txId: item.intent.txId }),
              version: item.intent.version,
            };

            roomOutbox.push(row);
            roomKeys.set(
              outboxKeyOf(item.intent.epoch, item.intent.idempotencyKey),
              seq
            );
            insertedSeqs.push(seq);
            committedOutbox.push(toPublicOutboxIntent(row));
          }
          pruneAckedOutbox(name);
        }

        if (turnIdempotencyKey) {
          room.turnReceipts.set(
            turnKeyOf(
              room.epoch,
              turnIdempotencyKey.actor,
              turnIdempotencyKey.key
            ),
            {
              actor: turnIdempotencyKey.actor,
              epoch: room.epoch,
              idempotencyKey: turnIdempotencyKey.key,
              outboxSeqs: insertedSeqs,
              receiptKey: receipt.key,
              revision: room.revision,
            }
          );
        }

        if (remappedReservations && remappedReservations.length > 0) {
          const roomLeases = leasesByRoom.get(name);

          if (roomLeases) {
            for (const remap of remappedReservations) {
              const existing = roomLeases.get(remap.peer);

              if (!existing || existing.generation !== remap.generation) {
                continue;
              }
              const nextReservation =
                remap.reservation === null
                  ? undefined
                  : (readLeaseReservation(remap.reservation) ?? undefined);
              const { reservation: _prev, ...basePresence } = existing.presence;

              roomLeases.set(
                remap.peer,
                Object.freeze({
                  ...existing,
                  presence: Object.freeze({
                    ...basePresence,
                    ...(nextReservation === undefined
                      ? {}
                      : { reservation: nextReservation }),
                  }),
                  ...(nextReservation === undefined
                    ? {}
                    : { reservation: nextReservation }),
                })
              );
            }
          }
        }

        return {
          floor: room.floor,
          ok: true,
          outbox: committedOutbox,
          revision: room.revision,
        };
      }),
    turnReceipt: (name, epoch, actor, idempotencyKey) =>
      asStorageCall(() => {
        const room = rooms.get(name);

        if (!room) return null;

        return readTurnReceiptSync(name, room, epoch, actor, idempotencyKey);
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
        const room = rooms.get(name);

        if (
          !room ||
          !matchesExpected(room, expected) ||
          room.schema !== expectedSchema
        ) {
          return { actual: room ? stored(room) : null, ok: false };
        }

        if (boundary) {
          const head = headOf(room);

          if (
            boundary.version !== head ||
            boundary.checkpoint.version !== head ||
            (rules === room.rules && boundary.fromSchema !== expectedSchema)
          ) {
            return { actual: stored(room), ok: false };
          }
          const existingIdx = room.checkpoints.findIndex(
            (cp) => cp.version === boundary.checkpoint.version
          );

          if (existingIdx !== -1) {
            room.checkpoints[existingIdx] = boundary.checkpoint;
          } else {
            room.checkpoints.push(boundary.checkpoint);
            room.checkpoints.sort((a, b) => a.version - b.version);
          }
          if (boundary.owners) bindOwners(room, boundary.owners);
          if (boundary.scopes) bindScopes(room, boundary.scopes);
          if (boundary.version >= room.floor) {
            room.schemaBoundaries.push({
              fromSchema: boundary.fromSchema,
              toSchema: schema,
              version: boundary.version,
            });
          }
        }

        room.schema = schema;
        room.schemaIdentity = schemaIdentity;
        room.rules = rules;
        room.upgradeVersion = Math.max(room.upgradeVersion, upgradeVersion);
        room.revision += 1;

        return { ok: true, room: stored(room) };
      }),
  };
};

/** Storage that lives as long as the process, for tests and a Node host. */
export const memoryStorage = (limits: SyncStorageLimits = {}): SyncStorage =>
  createMemoryStorageWithClock(limits, systemClock);
