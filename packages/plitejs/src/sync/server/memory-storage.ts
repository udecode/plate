import type { EditorSchemaIdentity } from '../../interfaces/schema';
import { randomUuid } from '../../internal/random-uuid';
import {
  type ChangeOwner,
  type Checkpoint,
  DELETED_IDS_MAX_BYTES,
  DELETED_IDS_MAX_ROWS,
  type DeletedIdRecord,
  deletedIdRecordBytes,
  type ReceiptKey,
  type ScopeRecord,
  type StoredEntry,
  type StoredReceipt,
  type StoredRoom,
  type SyncRoomUpdateResult,
  type SyncSettleResult,
  type SyncStorage,
  type SyncStorageExpected,
  type SyncStorageInit,
  type SyncStorageLimits,
  type WriterMark,
} from './storage';

type StoredDeletedId = Readonly<{ bytes: number; record: DeletedIdRecord }>;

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
  schemaIdentity: EditorSchemaIdentity | null;
  scopes: Map<string, ScopeRecord>;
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

const createRoom = ({
  checkpoint,
  owners,
  rules,
  schema,
  schemaIdentity,
  scopes,
}: SyncStorageInit): MemoryRoom => {
  const room: MemoryRoom = {
    checkpoints: [checkpoint],
    deletedIdBytes: 0,
    deletedIds: new Map(),
    entries: [],
    epoch: randomUuid(),
    floor: checkpoint.version,
    marks: new Map(),
    owners: new Map(),
    receipts: new Map(),
    revision: 0,
    rules,
    schema,
    schemaIdentity,
    scopes: new Map(),
    upgradeVersion: checkpoint.version,
  };

  bindOwners(room, owners());
  bindScopes(room, scopes?.() ?? []);

  return room;
};

const keyOf = ({ epoch, seq, writer }: ReceiptKey) =>
  JSON.stringify([epoch, writer, seq]);

const headOf = (room: MemoryRoom) =>
  room.entries.at(-1)?.entry.version ?? room.floor;

const matchesExpected = (
  room: MemoryRoom,
  expected: SyncStorageExpected
): boolean =>
  room.epoch === expected.epoch &&
  headOf(room) === expected.head &&
  room.revision === expected.revision;

const asStorageCall = <T>(read: () => T) =>
  new Promise<T>((resolve) => {
    resolve(read());
  });

/** Storage that lives as long as the process, for tests and a Node host. */
export const memoryStorage = (limits: SyncStorageLimits = {}): SyncStorage => {
  const maxDeletedIdRows = limits.maxDeletedIdRows ?? DELETED_IDS_MAX_ROWS;
  const maxDeletedIdBytes = limits.maxDeletedIdBytes ?? DELETED_IDS_MAX_BYTES;
  const rooms = new Map<string, MemoryRoom>();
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
    schemaIdentity: room.schemaIdentity,
    upgradeVersion: room.upgradeVersion,
  });
  const after = (name: string, version: number, throughVersion?: number) =>
    roomOf(name).entries.filter(
      ({ entry }) =>
        entry.version > version &&
        (throughVersion === undefined || entry.version <= throughVersion)
    );

  return {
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
    load: (name, create) =>
      asStorageCall(() => {
        let room = rooms.get(name);

        if (!room) {
          room = createRoom(create);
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
    reset: (name, create, expected) =>
      asStorageCall((): SyncRoomUpdateResult => {
        const existing = rooms.get(name);

        if (expected && (!existing || !matchesExpected(existing, expected))) {
          return {
            actual: existing ? stored(existing) : null,
            ok: false,
          };
        }

        const room = createRoom(create);

        rooms.set(name, room);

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
        mark,
        owners,
        receipt,
        restoredIds,
        scopes,
      }
    ) =>
      asStorageCall((): SyncSettleResult => {
        const room = rooms.get(name);

        if (!room || !matchesExpected(room, expected)) {
          return { actual: room ? stored(room) : null, ok: false };
        }
        if (entry && entry.version !== headOf(room) + 1) {
          return { actual: stored(room), ok: false };
        }

        const existingMark = room.marks.get(mark.writer);

        if (existingMark && existingMark.actor !== mark.actor) {
          return { actual: stored(room), ok: false };
        }

        const receiptKey = keyOf(receipt.key);

        if (room.receipts.has(receiptKey)) {
          return { actual: stored(room), ok: false };
        }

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

        return { floor: room.floor, ok: true, revision: room.revision };
      }),
    updateSchema: (
      name,
      {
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

        room.schema = schema;
        room.schemaIdentity = schemaIdentity;
        room.rules = rules;
        room.upgradeVersion = Math.max(room.upgradeVersion, upgradeVersion);
        room.revision += 1;

        return { ok: true, room: stored(room) };
      }),
  };
};
