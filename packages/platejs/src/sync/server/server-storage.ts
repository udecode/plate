import {
  cloneValue,
  type CompiledSchema,
  type DocumentValue,
  isElementNode,
  sameValue,
  type SchemaIdentity,
  valueGet,
} from '../../core';
import { cloneDocument } from '../../core/clone';
import {
  getOrInit,
  isFunction,
  isNumber,
  isObj,
  isString,
  nonEmptyString,
} from '../../core/plugin-utils';
import {
  encodeInjectiveFields,
  getSubtle,
  sha256HexFields,
  signEd25519,
  toBase64Url,
} from '../e2ee/crypto';
import { UTF8_ENCODER } from '../e2ee/utf8';
import type { WireEnvelopeV4 } from '../wire';
import { canonicalAuditChange } from './audit';
import { SyncServerRoom } from './room';
import type {
  HoldLedgerRecord,
  IssueLegalHoldOptions,
  LegalHoldRecord,
  SigningIdentity,
  StoredEntry,
  StoredRoom,
  SyncServerOptions,
  SyncStorage,
} from './server-types';
import type { SyncServerRoomOptions } from './types';

/** Generates an Ed25519 `SigningIdentity` with `did:key` and base64url public key. */
export async function generateSigningIdentity(
  options: Readonly<{ extractable?: boolean }> = {}
): Promise<SigningIdentity> {
  const subtle = getSubtle();
  const keyPair = await subtle.generateKey(
    'Ed25519',
    options.extractable ?? false,
    ['sign', 'verify']
  );
  const signingPublicKey = toBase64Url(
    new Uint8Array(await subtle.exportKey('raw', keyPair.publicKey))
  );
  return Object.freeze({
    algorithm: 'Ed25519' as const,
    did: `did:key:z${signingPublicKey}`,
    privateKey: keyPair.privateKey,
    publicKey: keyPair.publicKey,
    signingPublicKey,
  });
}

const assertHoldArg = (ok: boolean, msg: string) => {
  if (!ok) throw new TypeError(msg);
};

/** Creates and signs a frozen v1 legal hold record for retention enforcement. */
export async function issueLegalHold(
  options: IssueLegalHoldOptions
): Promise<LegalHoldRecord> {
  assertHoldArg(
    Boolean(nonEmptyString(options.holdId)),
    'issueLegalHold requires a valid holdId.'
  );
  assertHoldArg(
    Boolean(nonEmptyString(options.matterId)),
    'issueLegalHold requires a valid matterId.'
  );
  assertHoldArg(
    options.mode === 'compliance' || options.mode === 'governance',
    'issueLegalHold mode must be "compliance" or "governance".'
  );
  const issuedAt = options.issuedAt ?? Date.now();
  assertHoldArg(
    Number.isFinite(issuedAt) && issuedAt > 0,
    'issueLegalHold issuedAt must be a positive timestamp.'
  );
  assertHoldArg(
    options.retainUntil === 'indefinite' ||
      (Number.isFinite(options.retainUntil) && options.retainUntil >= issuedAt),
    'issueLegalHold retainUntil must be "indefinite" or a timestamp >= issuedAt.'
  );

  const issuerDid = nonEmptyString(options.issuer.did) ?? 'did:key:anonymous';
  const privateKey =
    options.issuer.privateKey ??
    ('signingKeyPair' in options.issuer
      ? options.issuer.signingKeyPair?.privateKey
      : undefined);
  const scope = cloneValue(options.scope);
  const holdHash = await sha256HexFields([
    'legal-hold-v1',
    options.holdId,
    options.matterId,
    options.mode,
    String(issuedAt),
    String(options.retainUntil),
    issuerDid,
    JSON.stringify(scope),
  ]);
  const signature = privateKey
    ? await signEd25519(
        privateKey,
        encodeInjectiveFields(['legal-hold-sig-v1', holdHash])
      )
    : '';

  return Object.freeze({
    holdHash,
    holdId: options.holdId,
    issuedAt,
    issuer: issuerDid,
    kind: 'legal-hold' as const,
    matterId: options.matterId,
    mode: options.mode,
    ...(options.reason !== undefined && { reason: options.reason }),
    ...(options.releaseAuthorities !== undefined && {
      releaseAuthorities: Object.freeze([...options.releaseAuthorities]),
    }),
    retainUntil: options.retainUntil,
    scope,
    sequence: 1,
    signature,
    version: 1 as const,
  });
}

/** Creates an in-memory `SyncStorage` implementation for tests and local servers. */
export function memoryStorage(): SyncStorage {
  const rooms = new Map<string, StoredRoom>();
  const normalizeRoom = (
    room: string,
    raw?: Readonly<Partial<StoredRoom>>,
    defaultAt = 0
  ): StoredRoom => {
    const log = Array.isArray(raw?.log)
      ? cloneValue(raw.log as WireEnvelopeV4[])
      : [];
    const revision = isNumber(raw?.revision) ? raw.revision : 0;
    return {
      at: isNumber(raw?.at) ? raw.at : (log.at(-1)?.timestamp ?? defaultAt),
      document: cloneDocument(raw?.document ?? { children: [] }),
      epoch: isString(raw?.epoch) ? raw.epoch : 'epoch-1',
      log,
      revision,
      room,
      schema: isString(raw?.schema) ? raw.schema : 'vnext',
      schemaIdentity:
        raw?.schemaIdentity !== undefined ? raw.schemaIdentity : null,
      version: isNumber(raw?.version) ? raw.version : revision,
    };
  };
  const readRoom = (room: string) => {
    const found = rooms.get(room);
    return Promise.resolve(found ? normalizeRoom(found.room, found) : null);
  };
  const seedRoom = async (room: string, create?: unknown) => {
    const raw = isFunction(create) ? await create() : create;
    const stored = normalizeRoom(
      room,
      isObj(raw) ? raw : undefined,
      Date.now()
    );
    rooms.set(room, stored);
    return normalizeRoom(room, stored);
  };

  return {
    deleteRoom: (room) => {
      rooms.delete(room);
      return Promise.resolve();
    },
    entries: (room, sinceVersion, throughVersion) => {
      const found = rooms.get(room);
      if (!found) return Promise.resolve([]);
      const floor =
        isNumber(sinceVersion) && Number.isFinite(sinceVersion)
          ? Math.max(0, Math.floor(sinceVersion))
          : 0;
      const ceiling =
        throughVersion !== undefined && Number.isFinite(throughVersion)
          ? Math.floor(throughVersion)
          : undefined;
      const out: StoredEntry[] = [];
      for (const env of found.log) {
        const ver = env.revision ?? 0;
        if (ver <= floor || (ceiling !== undefined && ver > ceiling)) continue;
        out.push({
          at: env.timestamp,
          change: canonicalAuditChange(env),
          ...(env.entryMeta && { entryMeta: cloneValue(env.entryMeta) }),
          version: ver,
          writer: env.actorId,
        });
      }
      return Promise.resolve(out);
    },
    load: async (room, create) =>
      (await readRoom(room)) ?? seedRoom(room, create),
    loadRoom: readRoom,
    peek: readRoom,
    readSnapshot: async (room) => {
      const normalized = await readRoom(room);
      return normalized
        ? {
            document: cloneDocument(normalized.document ?? { children: [] }),
            room: normalized,
            version: normalized.version ?? normalized.revision,
          }
        : null;
    },
    reset: async (room, create) => {
      const stored = await seedRoom(room, create);
      return { ok: true, revision: stored.revision, room: stored };
    },
    saveRoom: (stored) => {
      rooms.set(stored.room, normalizeRoom(stored.room, stored));
      return Promise.resolve();
    },
    updateSchema: (room, update) => {
      const existing = rooms.get(room);
      if (!existing) {
        return Promise.resolve({ actual: null, ok: false, reason: 'missing' });
      }
      const next = normalizeRoom(room, {
        ...existing,
        ...(update?.document && { document: update.document }),
        ...(isString(update?.schema) && { schema: update.schema }),
        ...(update?.schemaIdentity !== undefined && {
          schemaIdentity: update.schemaIdentity,
        }),
      });
      rooms.set(room, next);
      return Promise.resolve({
        ok: true,
        revision: next.revision,
        room: normalizeRoom(room, next),
      });
    },
  };
}

export async function digestDocumentValue(doc: DocumentValue): Promise<string> {
  const serialized = JSON.stringify(doc);
  const subtle = globalThis.crypto?.subtle;
  if (subtle) {
    const hash = new Uint8Array(
      await subtle.digest('SHA-256', UTF8_ENCODER.encode(serialized))
    );
    return Array.from(hash, (b) => b.toString(16).padStart(2, '0')).join('');
  }
  let h = 2_166_136_261;
  for (let i = 0; i < serialized.length; i += 1) {
    h ^= serialized.charCodeAt(i);
    h = Math.imul(h, 16_777_619);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

function findActiveHoldRecord(
  records: readonly HoldLedgerRecord[] | undefined,
  now = Date.now()
): LegalHoldRecord | null {
  if (!records?.length) return null;
  const holds = new Map<string, LegalHoldRecord>();
  const released = new Set<string>();
  for (const rec of records) {
    if (rec.kind === 'legal-hold') holds.set(rec.holdId, rec);
    else if (rec.kind === 'legal-hold-extension') {
      const existing = holds.get(rec.holdId);
      if (existing && rec.retainUntil !== undefined) {
        holds.set(rec.holdId, { ...existing, retainUntil: rec.retainUntil });
      }
    } else if (rec.kind === 'legal-hold-release') {
      released.add(rec.holdId);
    }
  }
  for (const hold of holds.values()) {
    if (
      !released.has(hold.holdId) &&
      (hold.retainUntil === 'indefinite' || hold.retainUntil > now)
    ) {
      return hold;
    }
  }
  return null;
}

function stampMissingBlockIds(
  doc: DocumentValue,
  schema?: {
    readonly property?: (name: string) => unknown;
    readonly unknown?: unknown;
  }
): DocumentValue {
  if (schema?.unknown === 'reject' && schema.property?.('id') === undefined) {
    return doc;
  }
  const claimed = new Set<string>();
  for (const child of doc.children) {
    const id = isElementNode(child) ? nonEmptyString(child.id) : undefined;
    if (id) claimed.add(id);
  }
  let next = 1;
  let changed = false;
  const nextChildren = doc.children.map((child) => {
    if (!isElementNode(child) || nonEmptyString(child.id)) return child;
    let id = `el_${next}`;
    while (claimed.has(id)) id = `el_${(next += 1)}`;
    next += 1;
    claimed.add(id);
    changed = true;
    return { ...child, id };
  });
  return changed ? { ...doc, children: nextChildren } : doc;
}

export type RoomStore = ReturnType<typeof createRoomStore>;

export function createRoomStore(
  options: SyncServerOptions,
  roomOptions: SyncServerRoomOptions
) {
  const defaultRoom = options.documentId ?? options.room ?? 'default';
  const rooms = new Map<string, SyncServerRoom>();
  const roomEpochNums = new Map<string, number>();
  const roomEpochOverrides = new Map<string, string>();
  const loadedRooms = new Set<string>();
  const roomQueues = new Map<string, Promise<unknown>>();
  const roomHolds = new Map<string, HoldLedgerRecord[]>();
  const allState = [
    rooms,
    roomEpochNums,
    roomEpochOverrides,
    loadedRooms,
    roomQueues,
    roomHolds,
  ] as const;
  let serverClientSeq = 0;

  const getRoomEpoch = (roomName: string): string =>
    roomEpochOverrides.get(roomName) ??
    `epoch-${getOrInit(roomEpochNums, roomName, () => 1)}`;

  const syncHydratedEpoch = (roomName: string, epoch?: string): string => {
    const next = nonEmptyString(epoch);
    if (!next) return getRoomEpoch(roomName);
    const m = /^epoch-(\d+)$/.exec(next);
    if (m) {
      roomEpochNums.set(roomName, Number.parseInt(m[1], 10));
      roomEpochOverrides.delete(roomName);
    } else {
      roomEpochOverrides.set(roomName, next);
    }
    return next;
  };

  const resolveRoomName = (roomName?: string): string =>
    nonEmptyString(roomName) ?? defaultRoom;

  const enqueueRoom = <T>(
    roomName: string,
    fn: () => Promise<T>
  ): Promise<T> => {
    const task = (roomQueues.get(roomName) ?? Promise.resolve()).then(fn);
    const settled = task.then(
      () => undefined,
      () => undefined
    );
    roomQueues.set(roomName, settled);
    void settled.then(() => {
      if (roomQueues.get(roomName) === settled) roomQueues.delete(roomName);
    });
    return task;
  };

  let roomSchema: CompiledSchema | undefined;
  let cachedSchemaIdentityInit = false;
  let cachedSchemaIdentityValue: SchemaIdentity | null = null;
  const getCurrentSchemaIdentity = (): SchemaIdentity | null => {
    if (cachedSchemaIdentityInit) return cachedSchemaIdentityValue;
    cachedSchemaIdentityInit = true;
    if (options.editor) {
      try {
        const ed = options.editor();
        roomSchema = ed.state.schema;
        const id = ed.state.schema.identity();
        if (isObj(id)) cachedSchemaIdentityValue = cloneValue(id);
      } catch {
        cachedSchemaIdentityValue = null;
      }
    }
    return cachedSchemaIdentityValue;
  };

  const createInitialDocument = (): DocumentValue => {
    if (options.initialValue) return cloneDocument(options.initialValue);
    if (options.editor) {
      try {
        const ed = options.editor();
        roomSchema = ed.state.schema;
        return stampMissingBlockIds(
          cloneDocument(valueGet(ed)),
          ed.state.schema
        );
      } catch {
        return { children: [] };
      }
    }
    return { children: [] };
  };

  const makeSeedSpec = (epoch: string) => ({
    document: createInitialDocument(),
    epoch,
    revision: 0,
    schema: 'vnext',
    schemaIdentity: getCurrentSchemaIdentity(),
    version: 0,
  });

  const getRoom = (roomName?: string): SyncServerRoom => {
    const resolved = resolveRoomName(roomName);
    return getOrInit(
      rooms,
      resolved,
      () =>
        new SyncServerRoom(
          createInitialDocument(),
          { ...roomOptions, epoch: getRoomEpoch(resolved), room: resolved },
          roomSchema
        )
    );
  };

  const loadStoredRoom = async (
    roomName: string
  ): Promise<StoredRoom | null> => {
    const { storage } = options;
    if (!storage) return null;
    if (isFunction(storage.loadRoom)) return storage.loadRoom(roomName);
    if (!isFunction(storage.loadCheckpoint)) return null;
    const cp = await storage.loadCheckpoint(roomName);
    const steps = isFunction(storage.loadStepsSince)
      ? await storage.loadStepsSince(roomName, cp?.version ?? 0)
      : [];
    return cp || steps.length
      ? {
          document: cp?.document ?? createInitialDocument(),
          log: steps,
          revision: cp?.version ?? 0,
          room: roomName,
          schema: 'vnext',
          schemaIdentity: null,
        }
      : null;
  };

  const saveStoredRoom = async (
    stored: StoredRoom,
    committed?: WireEnvelopeV4
  ): Promise<void> => {
    const { storage } = options;
    if (!storage) return;
    if (isFunction(storage.saveRoom)) {
      await storage.saveRoom(stored);
      return;
    }
    if (committed && isFunction(storage.appendSteps)) {
      await storage.appendSteps(stored.room, [committed]);
    }
    if (stored.document !== undefined && isFunction(storage.saveCheckpoint)) {
      await storage.saveCheckpoint(stored.room, {
        at: Date.now(),
        document: stored.document,
        version: stored.revision,
      });
    }
  };

  const hydrateRoomIfPresent = async (
    roomName: string,
    persistSeed = false
  ): Promise<SyncServerRoom | null> => {
    if (loadedRooms.has(roomName)) return rooms.get(roomName) ?? null;
    if (!options.storage) {
      loadedRooms.add(roomName);
      return getRoom(roomName);
    }
    const stored = persistSeed
      ? await options.storage.load(roomName, () =>
          makeSeedSpec(getRoomEpoch(roomName))
        )
      : await loadStoredRoom(roomName);
    if (!stored) return null;
    if (stored.schemaIdentityState === 'corrupt') {
      throw new Error(`corrupt-schema-identity in room "${roomName}"`);
    }
    let hydratedDoc = stored.document ?? createInitialDocument();
    const targetIdentity = getCurrentSchemaIdentity();
    if (targetIdentity && !sameValue(stored.schemaIdentity, targetIdentity)) {
      if (isFunction(options.migrate)) {
        hydratedDoc = await options.migrate({
          document: cloneDocument(hydratedDoc),
          from: stored.schemaIdentity,
        });
      }
      if (isFunction(options.storage.updateSchema)) {
        await options.storage.updateSchema(roomName, {
          document: hydratedDoc,
          schema: 'vnext',
          schemaIdentity: targetIdentity,
        });
      }
    }
    const hydrated = new SyncServerRoom(
      hydratedDoc,
      {
        ...roomOptions,
        epoch: syncHydratedEpoch(roomName, stored.epoch),
        initialLog: stored.log,
        initialRevision: stored.revision,
        room: roomName,
      },
      roomSchema
    );
    rooms.set(roomName, hydrated);
    loadedRooms.add(roomName);
    return hydrated;
  };

  const ensureRoomLoaded = async (
    roomName: string,
    persistSeed = false
  ): Promise<SyncServerRoom> => {
    const hydrated = await hydrateRoomIfPresent(roomName, persistSeed);
    if (hydrated) return hydrated;
    const created = getRoom(roomName);
    loadedRooms.add(roomName);
    return created;
  };

  const buildStoredRoom = (
    roomName: string,
    epoch: string,
    state: ReturnType<SyncServerRoom['getPersistedState']>
  ): StoredRoom => ({
    at: Date.now(),
    document: state.value,
    epoch,
    log: state.log,
    revision: state.revision,
    room: roomName,
    schema: 'vnext',
    schemaIdentity: getCurrentSchemaIdentity(),
    version: state.revision,
  });

  return {
    applyHoldRecord: (roomName: string, record: HoldLedgerRecord) => {
      const resolvedRoom = resolveRoomName(roomName);
      return enqueueRoom(resolvedRoom, () => {
        const list = getOrInit(roomHolds, resolvedRoom, () => []);
        list.push(cloneValue(record));
        return Promise.resolve(
          Object.freeze({
            records: Object.freeze(cloneValue(list)),
            room: resolvedRoom,
          })
        );
      });
    },
    clearAll: () => {
      for (const c of allState) c.clear();
    },
    enqueueRoom,
    ensureRoomLoaded,
    evictRoom: (resolvedRoom: string) => {
      for (const c of allState) c.delete(resolvedRoom);
    },
    getCurrentSchemaIdentity,
    getExistingRoom: (roomName: string) => rooms.get(roomName),
    getRoom,
    getRoomEpoch,
    hasRoom: (roomName: string) => rooms.has(roomName),
    hydrateRoomIfPresent,
    isRoomLoaded: (roomName: string) => loadedRooms.has(roomName),
    maybeUnloadRoom: (roomName: string) => {
      if (findActiveHoldRecord(roomHolds.get(roomName))) return;
      roomHolds.delete(roomName);
      if (
        options.storage &&
        options.unload !== 'host' &&
        options.unload !== 'manual'
      ) {
        rooms.delete(roomName);
        loadedRooms.delete(roomName);
        if (!roomEpochOverrides.has(roomName)) roomEpochNums.delete(roomName);
      }
    },
    nextServerClientSeqFor: (room: SyncServerRoom, actorId: string) => {
      serverClientSeq = Math.max(
        serverClientSeq + 1,
        room.getNextClientSeqForActor(actorId)
      );
      return serverClientSeq;
    },
    persistCommittedRoom: async (
      roomName: string,
      epoch: string,
      nextState: ReturnType<SyncServerRoom['getPersistedState']>,
      committed: WireEnvelopeV4
    ) => {
      if (!options.storage) return;
      try {
        await saveStoredRoom(
          buildStoredRoom(roomName, epoch, nextState),
          committed
        );
        loadedRooms.add(roomName);
      } catch (error) {
        rooms.delete(roomName);
        loadedRooms.delete(roomName);
        throw error;
      }
    },
    persistInitialRoomIfMissing: async (
      roomName: string,
      epoch: string,
      persisted: ReturnType<SyncServerRoom['getPersistedState']>
    ) => {
      if (options.storage && !(await options.storage.peek?.(roomName))) {
        await saveStoredRoom(buildStoredRoom(roomName, epoch, persisted));
      }
    },
    resetEpochState: async (resolvedRoom: string) => {
      const activeHold = findActiveHoldRecord(roomHolds.get(resolvedRoom));
      if (activeHold) {
        throw new Error(
          `Cannot reset epoch for room "${resolvedRoom}" under active legal hold "${activeHold.holdId}"`
        );
      }
      roomEpochOverrides.delete(resolvedRoom);
      const nextEpochNum = (roomEpochNums.get(resolvedRoom) ?? 1) + 1;
      roomEpochNums.set(resolvedRoom, nextEpochNum);
      const nextEpoch = `epoch-${nextEpochNum}`;
      rooms.delete(resolvedRoom);
      loadedRooms.delete(resolvedRoom);
      roomHolds.delete(resolvedRoom);
      if (isFunction(options.storage?.reset)) {
        await options.storage.reset(resolvedRoom, makeSeedSpec(nextEpoch));
      } else if (options.storage?.deleteRoom) {
        await options.storage.deleteRoom(resolvedRoom);
      } else if (options.storage?.clearRoom) {
        await options.storage.clearRoom(resolvedRoom);
      }
      return nextEpoch;
    },
    resolveRoomName,
  };
}
