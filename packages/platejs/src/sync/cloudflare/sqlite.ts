import {
  applyStepsToValue,
  cloneValue,
  type DocumentValue,
  sameValue,
  type SchemaIdentity,
} from '../../core';
import { cloneDocument } from '../../core/clone';
import { isStoredSchemaIdentity } from '../../core/persistence';
import {
  isFunction,
  isNumber,
  isObj,
  isString,
  nonEmptyString,
} from '../../core/plugin-utils';
import { isNonNegativeSafeInt } from '../../core/step-validate';
import { utf8ByteLength } from '../e2ee/utf8';
import { canonicalAuditChange } from '../server/audit';
import type { StoredRoom, SyncRoomUpdateResult } from '../server/runtime';
import { tryOr } from '../server/server-types';
import { isEncryptedEnvelope, type WireEnvelopeV4 } from '../wire';
import {
  asAsync,
  assertRoomMatch,
  assertType,
  assertValidRoomName,
  assertValidStoredEnvelope,
  CHUNKED_PAYLOAD_SENTINEL,
  clearRoomTables,
  createSqlAtomicRunner,
  decodeEntryRow,
  DEFAULT_LOAD_LOG_WINDOW,
  DO_SQLITE_PART_BYTES,
  envelopeTouchesAuthored,
  initRoomSchema,
  readBlobParts,
  type RoomCheckpoint,
  type RoomSocket,
  type RoomState,
  type RoomStorage,
  serializeWireContract,
  type SqliteRoomLogEntry,
  type SqliteRoomStorage,
  type SqlValue,
  synthesizeWireContract,
  writeBlobParts,
} from './sqlite-schema';

export type {
  RoomCheckpoint,
  RoomSocket,
  RoomState,
  RoomStorage,
  SqliteRoomLogEntry,
  SqliteRoomStorage,
  SqlValue,
};

/**
 * Creates a room-isolated Cloudflare Durable Object SQLite storage adapter
 * persisting chunked document checkpoints, epoch metadata, and immutable
 * ordered step logs in the canonical Durable Object SQLite schema across
 * cold restarts while failing closed on foreign room names.
 */
export function sqliteStorage(
  roomName: string,
  storage: RoomStorage,
  options?: { readonly maxCellBytes?: number }
): SqliteRoomStorage {
  assertValidRoomName(roomName);
  if (
    options?.maxCellBytes !== undefined &&
    (!isNumber(options.maxCellBytes) ||
      !Number.isFinite(options.maxCellBytes) ||
      options.maxCellBytes <= 0)
  ) {
    throw new RangeError(
      `Invalid maxCellBytes "${String(options.maxCellBytes)}": expected positive finite number`
    );
  }
  const { sql } = storage;
  const maxCellBytes = Math.max(
    1024,
    Math.min(
      DO_SQLITE_PART_BYTES,
      Math.floor(options?.maxCellBytes ?? DO_SQLITE_PART_BYTES)
    )
  );
  const runAtomic = createSqlAtomicRunner(storage, 'sp_room');
  const queryAll = (query: string, ...bindings: SqlValue[]) =>
    sql.exec(query, ...bindings).toArray();
  const queryOne = (query: string, ...bindings: SqlValue[]) =>
    queryAll(query, ...bindings)[0];
  const queryNum = (query: string, ...bindings: SqlValue[]): number => {
    const row = queryOne(query, ...bindings);
    const val = row ? Object.values(row)[0] : 0;
    return isNumber(val) ? val : 0;
  };
  const writeParts = (
    table: 'checkpoint_parts' | 'entry_parts',
    version: number,
    serialized: string
  ) => writeBlobParts(sql, table, version, serialized, maxCellBytes);
  const readParts = (
    table: 'checkpoint_parts' | 'entry_parts',
    version: number
  ): string => readBlobParts(sql, table, roomName, version);

  runAtomic(() => initRoomSchema(sql, roomName));

  const readEntryPayload = (rawChange: string, version: number): string =>
    rawChange === CHUNKED_PAYLOAD_SENTINEL
      ? readParts('entry_parts', version)
      : rawChange;

  const decodeRow = (row: Record<string, SqlValue>): WireEnvelopeV4 =>
    decodeEntryRow(roomName, row, readEntryPayload);

  let cachedSchema = 'vnext';
  let cachedSchemaIdentity: SchemaIdentity | null = null;
  let cachedWireContract: string | null = null;
  let cachedEpoch = 'epoch-1';
  let cachedRevision = 0;

  const readRoomMetaSync = () => {
    const row = queryOne(
      'SELECT epoch, schema, schema_identity, wire_contract, revision FROM room WHERE id = 0'
    );
    if (!row) {
      return {
        epoch: cachedEpoch,
        exists: false,
        revision: cachedRevision,
        schema: cachedSchema,
        schemaIdentity: cachedSchemaIdentity,
        wireContract: cachedWireContract,
      };
    }
    const parsedIdentity = isString(row.schema_identity)
      ? tryOr(() => {
          const id: unknown = JSON.parse(row.schema_identity as string);
          return isStoredSchemaIdentity(id) ? id : null;
        }, null)
      : null;
    cachedWireContract =
      nonEmptyString(row.wire_contract) ??
      (row.wire_contract === null ? null : cachedWireContract);
    cachedEpoch = nonEmptyString(row.epoch) ?? cachedEpoch;
    cachedSchema = nonEmptyString(row.schema) ?? cachedSchema;
    cachedRevision = Number.isSafeInteger(row.revision)
      ? (row.revision as number)
      : cachedRevision;
    cachedSchemaIdentity = parsedIdentity;
    return {
      epoch: cachedEpoch,
      exists: true,
      revision: cachedRevision,
      schema: cachedSchema,
      schemaIdentity: parsedIdentity,
      ...(row.schema_identity != null && !parsedIdentity
        ? { schemaIdentityState: 'corrupt' as const }
        : {}),
      wireContract: cachedWireContract,
    };
  };

  const writeRoomMetaSync = (revision?: number): void => {
    if (revision !== undefined) cachedRevision = revision;
    sql.exec(
      'INSERT OR IGNORE INTO room_counters (id, outbox_seq, lease_generation) VALUES (0, 0, 0)'
    );
    sql.exec(
      'INSERT INTO room (id, room_name, epoch, schema, floor, schema_identity, wire_contract, revision) VALUES (0, ?, ?, ?, 0, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET room_name = excluded.room_name, epoch = excluded.epoch, schema = excluded.schema, schema_identity = excluded.schema_identity, wire_contract = excluded.wire_contract, revision = excluded.revision',
      roomName,
      cachedEpoch,
      cachedSchema,
      cachedSchemaIdentity ? JSON.stringify(cachedSchemaIdentity) : null,
      cachedWireContract,
      cachedRevision
    );
  };

  const loadCheckpointSync = (): RoomCheckpoint | null => {
    const row = queryOne(
      'SELECT version, at FROM checkpoints ORDER BY version DESC LIMIT 1'
    );
    if (!row || !isNumber(row.version)) return null;
    return {
      at: isNumber(row.at) ? row.at : 0,
      document: cloneDocument(
        JSON.parse(readParts('checkpoint_parts', row.version)) as DocumentValue
      ),
      version: row.version,
    };
  };

  const writeCheckpointPartsSync = (
    version: number,
    at: number,
    serialized: string
  ): void => {
    sql.exec(
      'INSERT OR REPLACE INTO checkpoints (version, at) VALUES (?, ?)',
      version,
      at
    );
    sql.exec('DELETE FROM checkpoint_parts WHERE version = ?', version);
    writeParts('checkpoint_parts', version, serialized);
  };

  const saveCheckpointSync = (checkpoint: RoomCheckpoint): void => {
    assertType(
      isNonNegativeSafeInt(checkpoint.version),
      `Invalid checkpoint version ${String(checkpoint.version)}`
    );
    const serialized = JSON.stringify(checkpoint.document);
    const at = Number.isFinite(checkpoint.at)
      ? Math.floor(checkpoint.at)
      : Date.now();
    if (
      queryOne(
        'SELECT version FROM checkpoints WHERE version = ? LIMIT 1',
        checkpoint.version
      )
    ) {
      const existingDoc = tryOr(
        () => JSON.parse(readParts('checkpoint_parts', checkpoint.version)),
        null
      );
      if (sameValue(existingDoc, JSON.parse(serialized))) return;
      throw new Error(
        `Checkpoint conflict: version ${checkpoint.version} already persisted in room "${roomName}"`
      );
    }

    if (
      queryNum(
        'SELECT COALESCE(MAX(version), -1) AS max_ver FROM checkpoints'
      ) > checkpoint.version
    ) {
      return;
    }

    sql.exec(
      'DELETE FROM checkpoint_parts WHERE version <= ?',
      checkpoint.version
    );
    sql.exec('DELETE FROM checkpoints WHERE version < ?', checkpoint.version);
    writeCheckpointPartsSync(checkpoint.version, at, serialized);
    if (checkpoint.version > cachedRevision) {
      cachedRevision = checkpoint.version;
    }
    writeRoomMetaSync(cachedRevision);
  };

  const readStepsSinceSync = (
    targetRoom: string,
    sinceRevision: number
  ): readonly WireEnvelopeV4[] => {
    assertRoomMatch(roomName, targetRoom);
    assertType(
      isNonNegativeSafeInt(sinceRevision),
      `Invalid sinceRevision "${String(sinceRevision)}": expected non-negative integer`
    );
    const decoded = queryAll(
      'SELECT version, at, writer, seq, change, entry_meta FROM entries WHERE version > ? ORDER BY version ASC',
      sinceRevision
    ).map(decodeRow);
    const cp = loadCheckpointSync();
    let prevRev: number | undefined =
      cp !== null && sinceRevision >= cp.version ? sinceRevision : undefined;
    for (const envelope of decoded) {
      const itemRev = envelope.revision ?? 0;
      assertType(
        prevRev === undefined || itemRev === prevRev + 1,
        `Non-contiguous log revision ${itemRev}: expected ${(prevRev ?? 0) + 1}`
      );
      prevRev = itemRev;
    }
    return decoded;
  };

  const appendStepsSync = (
    envelopes: readonly WireEnvelopeV4[],
    allowInitialCompactedOffset: boolean,
    targetCheckpointVersion?: number
  ): void => {
    if (!envelopes.length) return;
    const currentMaxStepRev = queryNum(
      'SELECT COALESCE(MAX(version), 0) AS max_rev FROM entries'
    );
    const currentMaxCpVer = queryNum(
      'SELECT COALESCE(MAX(version), 0) AS max_ver FROM checkpoints'
    );
    let expectedNextRev = Math.max(currentMaxStepRev, currentMaxCpVer) + 1;
    let seededInitialOffset = false;

    for (const env of envelopes) {
      assertValidStoredEnvelope(env);
      const rev = env.revision as number;
      const serialized = JSON.stringify(env);
      const byteLength = utf8ByteLength(serialized);
      const existing = queryOne(
        'SELECT writer, seq, change FROM entries WHERE version = ? LIMIT 1',
        rev
      );
      if (existing && isString(existing.change)) {
        const existingObj = tryOr(
          () => JSON.parse(readEntryPayload(existing.change as string, rev)),
          null
        );
        if (
          existing.writer === env.actorId &&
          existing.seq === env.clientSeq &&
          sameValue(existingObj, JSON.parse(serialized))
        ) {
          continue;
        }
        throw new Error(
          `Revision conflict: immutable revision ${rev} already committed in room "${roomName}"`
        );
      }
      if (
        allowInitialCompactedOffset &&
        currentMaxStepRev === 0 &&
        !seededInitialOffset
      ) {
        const lastRaw = envelopes.at(-1)?.revision;
        const lastRev = Number.isSafeInteger(lastRaw)
          ? (lastRaw as number)
          : rev;
        const canSeedOffset =
          currentMaxCpVer === 0
            ? rev >= 1
            : lastRev >= currentMaxCpVer &&
              (rev <= currentMaxCpVer + 1 ||
                (targetCheckpointVersion !== undefined &&
                  lastRev === targetCheckpointVersion));
        if (canSeedOffset) {
          expectedNextRev = rev;
          seededInitialOffset = true;
        }
      }
      if (rev !== expectedNextRev) {
        throw new Error(
          `Non-monotonic revision ${rev} in room "${roomName}": expected ${expectedNextRev}`
        );
      }
      expectedNextRev += 1;

      const chunked = byteLength > maxCellBytes;
      sql.exec(
        'INSERT INTO entries (version, at, writer, seq, bytes, change, entry_meta) VALUES (?, ?, ?, ?, ?, ?, ?)',
        rev,
        env.timestamp,
        env.actorId,
        env.clientSeq,
        byteLength,
        chunked ? CHUNKED_PAYLOAD_SENTINEL : serialized,
        env.entryMeta ? JSON.stringify(env.entryMeta) : null
      );
      if (chunked) writeParts('entry_parts', rev, serialized);
      if (envelopeTouchesAuthored(env) && env.actorId.length > 0) {
        const writer = env.actorId.startsWith('server:')
          ? env.actorId
          : `server:${env.actorId}`;
        sql.exec(
          'INSERT INTO scopes (scope, writer, max_counter) VALUES (?, ?, ?) ON CONFLICT (scope) DO UPDATE SET writer = COALESCE(scopes.writer, excluded.writer), max_counter = MAX(scopes.max_counter, excluded.max_counter)',
          `ev:${writer}`,
          writer,
          Math.max(1, env.clientSeq)
        );
      }
      if (rev > cachedRevision) cachedRevision = rev;
    }
    writeRoomMetaSync(cachedRevision);
  };

  const clearRoomImpl = (targetRoom: string): Promise<void> =>
    asAsync(() => {
      assertRoomMatch(roomName, targetRoom);
      runAtomic(() => {
        clearRoomTables(sql, roomName);
        cachedWireContract = null;
        cachedRevision = 0;
      });
    });

  const loadRoomImpl = (targetRoom: string): Promise<StoredRoom | null> =>
    asAsync(() => {
      assertRoomMatch(roomName, targetRoom);
      const cp = loadCheckpointSync();
      const cpVer = cp?.version ?? 0;
      const recentDesc = queryAll(
        'SELECT version, at, writer, seq, change, entry_meta FROM entries ORDER BY version DESC LIMIT ?',
        DEFAULT_LOAD_LOG_WINDOW
      );
      let decoded: WireEnvelopeV4[] = [];
      for (const row of recentDesc.reverse()) {
        const rowVer = isNumber(row.version) ? row.version : 0;
        if (cp !== null && rowVer > 0 && rowVer <= cpVer) {
          try {
            decoded.push(decodeRow(row));
          } catch {
            // Drop pre-vNext rows already covered by the checkpoint so stored.log stays contiguous.
            decoded = [];
          }
        } else {
          decoded.push(decodeRow(row));
        }
      }
      const firstRev = decoded[0]?.revision;
      if (firstRev !== undefined && firstRev > cpVer + 1) {
        const tail = queryAll(
          'SELECT version, at, writer, seq, change, entry_meta FROM entries WHERE version > ? AND version < ? ORDER BY version ASC',
          cpVer,
          firstRev
        ).map(decodeRow);
        decoded = [...tail, ...decoded];
      }
      const meta = readRoomMetaSync();
      if (!meta.exists && !cp && !decoded.length) return null;

      let document = cloneDocument(cp?.document ?? { children: [] });
      let docRevision = cpVer;
      let expectedTailRev = cpVer;
      let effectiveAt = cp?.at ?? 0;
      let lastDecodedRev: number | undefined;
      const steps: WireEnvelopeV4[] = [];

      for (const envelope of decoded) {
        const itemRev = envelope.revision ?? 0;
        if (itemRev > 0) lastDecodedRev = itemRev;
        if (itemRev > expectedTailRev) {
          assertType(
            itemRev === expectedTailRev + 1,
            `Non-contiguous log revision ${itemRev}: expected ${expectedTailRev + 1}`
          );
          expectedTailRev = itemRev;
          if (cp !== null && !isEncryptedEnvelope(envelope)) {
            if (envelope.steps.length > 0) {
              document = applyStepsToValue(document, envelope.steps);
            }
            docRevision = itemRev;
          }
          if (envelope.timestamp > 0) effectiveAt = envelope.timestamp;
        }
        steps.push(envelope);
      }

      const durableHead =
        cp !== null || lastDecodedRev !== undefined
          ? Math.max(cpVer, lastDecodedRev ?? 0)
          : meta.revision;
      return {
        at: effectiveAt || steps.at(-1)?.timestamp || 0,
        document,
        epoch: meta.epoch,
        log: steps,
        revision: cp === null && steps.length > 0 ? docRevision : durableHead,
        room: targetRoom,
        schema: meta.schema,
        schemaIdentity: meta.schemaIdentity,
        ...(meta.schemaIdentityState && {
          schemaIdentityState: meta.schemaIdentityState,
        }),
        version: durableHead,
      };
    });

  const seedRoomAsync = async (
    targetRoom: string,
    create: unknown,
    preserveExistingContract: boolean
  ): Promise<StoredRoom> => {
    const raw = isFunction(create) ? await create() : create;
    const rec = isObj(raw) ? raw : null;
    const doc: DocumentValue = cloneDocument(
      (rec?.document as DocumentValue | undefined) ?? { children: [] }
    );
    const ver = isNumber(rec?.version) ? rec.version : 0;
    if (isString(rec?.schema)) cachedSchema = rec.schema;
    if (rec?.schemaIdentity !== undefined) {
      cachedSchemaIdentity = rec.schemaIdentity as SchemaIdentity | null;
    }
    if (isString(rec?.epoch)) cachedEpoch = rec.epoch;
    cachedWireContract =
      serializeWireContract(rec?.wireContract) ??
      (preserveExistingContract ? cachedWireContract : null) ??
      synthesizeWireContract(cachedSchemaIdentity, cachedSchema);
    cachedRevision = ver;
    await asAsync(() => {
      runAtomic(() => {
        saveCheckpointSync({ at: Date.now(), document: doc, version: ver });
        writeRoomMetaSync(ver);
      });
    });
    return {
      at: Date.now(),
      document: doc,
      epoch: cachedEpoch,
      log: [],
      revision: ver,
      room: targetRoom,
      schema: cachedSchema,
      schemaIdentity: cachedSchemaIdentity,
      version: ver,
    };
  };

  return {
    appendSteps: (targetRoom, envelopes) =>
      asAsync(() => {
        assertRoomMatch(roomName, targetRoom);
        runAtomic(() => appendStepsSync(envelopes, false));
      }),
    clearRoom: clearRoomImpl,
    deleteRoom: clearRoomImpl,
    entries: (targetRoom, sinceRevision, throughVersion) =>
      asAsync(() => {
        const steps = readStepsSinceSync(targetRoom, sinceRevision ?? 0);
        const filtered =
          throughVersion !== undefined && Number.isFinite(throughVersion)
            ? steps.filter((env) => (env.revision ?? 0) <= throughVersion)
            : steps;
        return filtered.map((env) => ({
          at: env.timestamp,
          change: canonicalAuditChange(env),
          ...(env.entryMeta && { entryMeta: cloneValue(env.entryMeta) }),
          version: env.revision ?? 0,
          writer: env.actorId,
        }));
      }),
    load: async (targetRoom, create) =>
      (await loadRoomImpl(targetRoom)) ??
      seedRoomAsync(targetRoom, create, true),
    loadCheckpoint: (targetRoom) =>
      asAsync(() => {
        assertRoomMatch(roomName, targetRoom);
        return loadCheckpointSync();
      }),
    loadRoom: loadRoomImpl,
    loadStepsSince: (targetRoom, sinceRevision) =>
      asAsync(() => readStepsSinceSync(targetRoom, sinceRevision)),
    peek: loadRoomImpl,
    readSnapshot: async (targetRoom) => {
      const loaded = await loadRoomImpl(targetRoom);
      return loaded
        ? {
            document: cloneDocument(loaded.document),
            room: loaded,
            version: loaded.version ?? loaded.revision,
          }
        : null;
    },
    reset: async (targetRoom, create): Promise<SyncRoomUpdateResult> => {
      await clearRoomImpl(targetRoom);
      const stored = await seedRoomAsync(targetRoom, create, false);
      return { ok: true, revision: stored.revision, room: stored };
    },
    roomName,
    saveCheckpoint: (targetRoom, checkpoint) =>
      asAsync(() => {
        assertRoomMatch(roomName, targetRoom);
        runAtomic(() => saveCheckpointSync(checkpoint));
      }),
    saveRoom: (stored) =>
      asAsync(() => {
        assertRoomMatch(roomName, stored.room);
        runAtomic(() => {
          cachedEpoch = nonEmptyString(stored.epoch) ?? cachedEpoch;
          cachedSchema = nonEmptyString(stored.schema) ?? cachedSchema;
          if (stored.schemaIdentity !== undefined) {
            cachedSchemaIdentity = stored.schemaIdentity;
          }
          cachedWireContract =
            serializeWireContract(
              (stored as StoredRoom & { readonly wireContract?: unknown })
                .wireContract
            ) ??
            cachedWireContract ??
            synthesizeWireContract(cachedSchemaIdentity, cachedSchema);
          const currentMax = queryNum(
            'SELECT COALESCE(MAX(version), 0) AS max_rev FROM entries'
          );
          appendStepsSync(
            stored.log.filter(
              (env) => isNumber(env.revision) && env.revision > currentMax
            ),
            true,
            stored.document !== undefined ? stored.revision : undefined
          );
          if (stored.document !== undefined) {
            saveCheckpointSync({
              at: Date.now(),
              document: stored.document,
              version: stored.revision,
            });
          }
          writeRoomMetaSync(Math.max(cachedRevision, stored.revision));
        });
      }),
    updateSchema: async (targetRoom, update): Promise<SyncRoomUpdateResult> => {
      const existing = await loadRoomImpl(targetRoom);
      if (!existing) return { actual: null, ok: false, reason: 'missing' };
      if (isString(update?.schema)) cachedSchema = update.schema;
      if (update?.schemaIdentity !== undefined) {
        cachedSchemaIdentity = update.schemaIdentity;
      }
      cachedWireContract =
        serializeWireContract(update?.wireContract) ??
        synthesizeWireContract(cachedSchemaIdentity, cachedSchema);
      const nextDoc = update?.document
        ? cloneDocument(update.document)
        : existing.document;
      await asAsync(() => {
        runAtomic(() => {
          if (update?.document) {
            writeCheckpointPartsSync(
              existing.revision,
              Date.now(),
              JSON.stringify(nextDoc)
            );
          }
          writeRoomMetaSync(existing.revision);
        });
      });
      const updated = await loadRoomImpl(targetRoom);
      return updated
        ? { ok: true, revision: updated.revision, room: updated }
        : { actual: null, ok: false, reason: 'missing' };
    },
  };
}
