import { cloneValue } from '../../core';
import type { EncryptedEnvelope, KeyEpochRecord } from '../local';
import {
  type RoomSocket,
  type RoomState,
  type RoomStorage,
  type SqliteRoomStorage,
  sqliteStorage,
} from './index';
import type { DurableStorageLike } from './kv-adapter';

export const BLIND_RELAY_PROTOCOL = 'blind-relay.2';

export { type SyncRoomHandle as SyncRoomHost } from './index';

export interface BlindRelayAuthorizedSession {
  readonly deviceId: string;
  readonly roomId: string;
  readonly role: 'admin' | 'member' | 'viewer';
}

export interface BlindRelaySocketAttachment {
  readonly deviceId: string;
  readonly roomId: string;
}

export interface BlindRelayRoomHostOptions {
  readonly roomId?: string;
  readonly state: RoomState;
}

export interface BlindRelayRoomHost {
  readonly accept: (
    socket: RoomSocket,
    session: BlindRelayAuthorizedSession
  ) => void;
  readonly appendEnvelope: (envelope: EncryptedEnvelope) => Promise<number>;
  readonly appendEpoch: (epoch: KeyEpochRecord) => Promise<void>;
  readonly fetchEnvelopes: (
    sinceSeq?: number
  ) => Promise<readonly EncryptedEnvelope[]>;
  readonly getEpochs: () => Promise<readonly KeyEpochRecord[]>;
}

export function appendOnlySqliteStorage(
  roomName: string,
  storage: RoomStorage,
  options?: { readonly maxCellBytes?: number }
): SqliteRoomStorage {
  return sqliteStorage(roomName, storage, options);
}

interface StoredRelayEnvelope {
  readonly envelope: EncryptedEnvelope;
  readonly seq: number;
}

interface KvRelayMeta {
  readonly epochCount: number;
  readonly lastSeq: number;
}

function hasSqlStorage(storage: unknown): storage is {
  readonly sql: RoomStorage['sql'];
  readonly transactionSync?: RoomStorage['transactionSync'];
} {
  return (
    typeof storage === 'object' &&
    storage !== null &&
    'sql' in storage &&
    typeof (storage as { sql?: { exec?: unknown } }).sql?.exec === 'function'
  );
}

function hasKvStorage(storage: unknown): storage is DurableStorageLike {
  return (
    typeof storage === 'object' &&
    storage !== null &&
    typeof (storage as { get?: unknown }).get === 'function' &&
    typeof (storage as { put?: unknown }).put === 'function'
  );
}

export function createBlindRelayRoomHost(
  options: BlindRelayRoomHostOptions
): BlindRelayRoomHost {
  const roomId = options.roomId ?? options.state?.id?.name ?? 'default';
  const rawStorage: unknown = options.state?.storage;
  const sockets = new Set<RoomSocket>();

  // In-memory fallback only when state.storage exposes neither SQLite nor KV APIs.
  const memEnvelopes: StoredRelayEnvelope[] = [];
  const memEpochs: KeyEpochRecord[] = [];
  let memNextSeq = 0;

  let sqlInitialized = false;
  let queue: Promise<unknown> = Promise.resolve();

  const enqueue = <T>(fn: () => Promise<T>): Promise<T> => {
    const task = queue.then(fn);
    queue = task.then(
      () => undefined,
      () => undefined
    );
    return task;
  };

  const ensureSqlSchema = (storage: {
    readonly sql: RoomStorage['sql'];
    readonly transactionSync?: RoomStorage['transactionSync'];
  }): void => {
    if (sqlInitialized) return;
    const init = () => {
      storage.sql.exec(
        'CREATE TABLE IF NOT EXISTS blind_relay_meta (room_id TEXT PRIMARY KEY, last_seq INTEGER NOT NULL, epoch_count INTEGER NOT NULL)'
      );
      storage.sql.exec(
        'CREATE TABLE IF NOT EXISTS blind_relay_envelopes (room_id TEXT NOT NULL, seq INTEGER NOT NULL, payload TEXT NOT NULL, PRIMARY KEY (room_id, seq))'
      );
      storage.sql.exec(
        'CREATE TABLE IF NOT EXISTS blind_relay_epochs (room_id TEXT NOT NULL, idx INTEGER NOT NULL, epoch_id TEXT NOT NULL, payload TEXT NOT NULL, PRIMARY KEY (room_id, idx))'
      );
    };
    if (typeof storage.transactionSync === 'function') {
      storage.transactionSync(init);
    } else {
      init();
    }
    sqlInitialized = true;
  };

  const broadcastMessage = (msg: string): void => {
    const targets = new Set<RoomSocket>(sockets);
    if (typeof options.state?.getWebSockets === 'function') {
      for (const s of options.state.getWebSockets()) {
        targets.add(s);
      }
    }
    for (const s of targets) {
      try {
        s.send(msg);
      } catch {
        sockets.delete(s);
      }
    }
  };

  const kvMetaKey = `blind-relay:${roomId}:meta`;
  const kvEnvKey = (seq: number) => `blind-relay:${roomId}:env:${seq}`;
  const kvEpochKey = (idx: number) => `blind-relay:${roomId}:epoch:${idx}`;

  return {
    accept: (socket, session) => {
      options.state.acceptWebSocket(socket);
      const attachment: BlindRelaySocketAttachment = {
        deviceId: session.deviceId,
        roomId: session.roomId,
      };
      socket.serializeAttachment(attachment);
      sockets.add(socket);
    },
    appendEnvelope: (envelope) =>
      enqueue(async () => {
        const storedEnvelope = cloneValue(envelope);
        let assignedSeq: number;

        if (hasSqlStorage(rawStorage)) {
          ensureSqlSchema(rawStorage);
          const write = (): number => {
            const metaRows = rawStorage.sql
              .exec(
                'SELECT last_seq, epoch_count FROM blind_relay_meta WHERE room_id = ?',
                roomId
              )
              .toArray();
            const maxRows = rawStorage.sql
              .exec(
                'SELECT COALESCE(MAX(seq), 0) AS max_seq FROM blind_relay_envelopes WHERE room_id = ?',
                roomId
              )
              .toArray();
            const metaLast =
              typeof metaRows[0]?.last_seq === 'number'
                ? metaRows[0].last_seq
                : 0;
            const epochCount =
              typeof metaRows[0]?.epoch_count === 'number'
                ? metaRows[0].epoch_count
                : 0;
            const maxEnv =
              typeof maxRows[0]?.max_seq === 'number' ? maxRows[0].max_seq : 0;
            const nextSeq = Math.max(metaLast, maxEnv) + 1;
            rawStorage.sql.exec(
              'INSERT INTO blind_relay_envelopes (room_id, seq, payload) VALUES (?, ?, ?)',
              roomId,
              nextSeq,
              JSON.stringify(storedEnvelope)
            );
            rawStorage.sql.exec(
              'INSERT OR REPLACE INTO blind_relay_meta (room_id, last_seq, epoch_count) VALUES (?, ?, ?)',
              roomId,
              nextSeq,
              epochCount
            );
            return nextSeq;
          };
          assignedSeq =
            typeof rawStorage.transactionSync === 'function'
              ? rawStorage.transactionSync(write)
              : write();
        } else if (hasKvStorage(rawStorage)) {
          const meta = (await rawStorage.get<KvRelayMeta>(kvMetaKey)) ?? {
            epochCount: 0,
            lastSeq: 0,
          };
          assignedSeq = meta.lastSeq + 1;
          await rawStorage.put(kvEnvKey(assignedSeq), {
            envelope: storedEnvelope,
            seq: assignedSeq,
          } satisfies StoredRelayEnvelope);
          await rawStorage.put(kvMetaKey, {
            epochCount: meta.epochCount,
            lastSeq: assignedSeq,
          } satisfies KvRelayMeta);
        } else {
          memNextSeq += 1;
          assignedSeq = memNextSeq;
          memEnvelopes.push({ envelope: storedEnvelope, seq: assignedSeq });
        }

        broadcastMessage(
          JSON.stringify({
            envelope: storedEnvelope,
            seq: assignedSeq,
            type: 'envelope',
          })
        );
        return assignedSeq;
      }),
    appendEpoch: (epoch) =>
      enqueue(async () => {
        const storedEpoch = cloneValue(epoch);

        if (hasSqlStorage(rawStorage)) {
          ensureSqlSchema(rawStorage);
          const write = (): void => {
            const metaRows = rawStorage.sql
              .exec(
                'SELECT last_seq, epoch_count FROM blind_relay_meta WHERE room_id = ?',
                roomId
              )
              .toArray();
            const maxRows = rawStorage.sql
              .exec(
                'SELECT COALESCE(MAX(idx), 0) AS max_idx FROM blind_relay_epochs WHERE room_id = ?',
                roomId
              )
              .toArray();
            const lastSeq =
              typeof metaRows[0]?.last_seq === 'number'
                ? metaRows[0].last_seq
                : 0;
            const metaEpochCount =
              typeof metaRows[0]?.epoch_count === 'number'
                ? metaRows[0].epoch_count
                : 0;
            const maxIdx =
              typeof maxRows[0]?.max_idx === 'number' ? maxRows[0].max_idx : 0;
            const nextIdx = Math.max(metaEpochCount, maxIdx) + 1;
            rawStorage.sql.exec(
              'INSERT INTO blind_relay_epochs (room_id, idx, epoch_id, payload) VALUES (?, ?, ?, ?)',
              roomId,
              nextIdx,
              storedEpoch.epochId,
              JSON.stringify(storedEpoch)
            );
            rawStorage.sql.exec(
              'INSERT OR REPLACE INTO blind_relay_meta (room_id, last_seq, epoch_count) VALUES (?, ?, ?)',
              roomId,
              lastSeq,
              nextIdx
            );
          };
          if (typeof rawStorage.transactionSync === 'function') {
            rawStorage.transactionSync(write);
          } else {
            write();
          }
        } else if (hasKvStorage(rawStorage)) {
          const meta = (await rawStorage.get<KvRelayMeta>(kvMetaKey)) ?? {
            epochCount: 0,
            lastSeq: 0,
          };
          const nextIdx = meta.epochCount + 1;
          await rawStorage.put(kvEpochKey(nextIdx), storedEpoch);
          await rawStorage.put(kvMetaKey, {
            epochCount: nextIdx,
            lastSeq: meta.lastSeq,
          } satisfies KvRelayMeta);
        } else {
          memEpochs.push(storedEpoch);
        }

        broadcastMessage(JSON.stringify({ epoch: storedEpoch, type: 'epoch' }));
      }),
    fetchEnvelopes: (sinceSeq = 0) =>
      enqueue(async () => {
        const floor =
          typeof sinceSeq === 'number' && Number.isFinite(sinceSeq)
            ? Math.max(0, Math.floor(sinceSeq))
            : 0;

        if (hasSqlStorage(rawStorage)) {
          ensureSqlSchema(rawStorage);
          const rows = rawStorage.sql
            .exec(
              'SELECT payload FROM blind_relay_envelopes WHERE room_id = ? AND seq > ? ORDER BY seq ASC',
              roomId,
              floor
            )
            .toArray();
          const out: EncryptedEnvelope[] = [];
          for (const row of rows) {
            if (typeof row.payload === 'string') {
              out.push(JSON.parse(row.payload) as EncryptedEnvelope);
            }
          }
          return out;
        }
        if (hasKvStorage(rawStorage)) {
          const meta = await rawStorage.get<KvRelayMeta>(kvMetaKey);
          if (!meta || meta.lastSeq <= floor) return [];
          const out: EncryptedEnvelope[] = [];
          for (let s = floor + 1; s <= meta.lastSeq; s += 1) {
            const record = await rawStorage.get<StoredRelayEnvelope>(
              kvEnvKey(s)
            );
            if (record?.envelope) {
              out.push(cloneValue(record.envelope));
            }
          }
          return out;
        }
        return memEnvelopes
          .filter((item) => item.seq > floor)
          .map((item) => cloneValue(item.envelope));
      }),
    getEpochs: () =>
      enqueue(async () => {
        if (hasSqlStorage(rawStorage)) {
          ensureSqlSchema(rawStorage);
          const rows = rawStorage.sql
            .exec(
              'SELECT payload FROM blind_relay_epochs WHERE room_id = ? ORDER BY idx ASC',
              roomId
            )
            .toArray();
          const out: KeyEpochRecord[] = [];
          for (const row of rows) {
            if (typeof row.payload === 'string') {
              out.push(JSON.parse(row.payload) as KeyEpochRecord);
            }
          }
          return out;
        }
        if (hasKvStorage(rawStorage)) {
          const meta = await rawStorage.get<KvRelayMeta>(kvMetaKey);
          if (!meta || meta.epochCount <= 0) return [];
          const out: KeyEpochRecord[] = [];
          for (let i = 1; i <= meta.epochCount; i += 1) {
            const record = await rawStorage.get<KeyEpochRecord>(kvEpochKey(i));
            if (record) out.push(cloneValue(record));
          }
          return out;
        }
        return memEpochs.map((e) => cloneValue(e));
      }),
  };
}
