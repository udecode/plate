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
  encodeInjectiveFields,
  getSubtle,
  sha256HexFields,
  signEd25519,
  toBase64Url,
} from '../local/crypto';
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
  const extractable = options.extractable ?? false;
  const keyPair = await subtle.generateKey('Ed25519', extractable, [
    'sign',
    'verify',
  ]);
  const raw = new Uint8Array(await subtle.exportKey('raw', keyPair.publicKey));
  const signingPublicKey = toBase64Url(raw);
  const did = `did:key:z${signingPublicKey}`;
  return Object.freeze({
    algorithm: 'Ed25519' as const,
    did,
    privateKey: keyPair.privateKey,
    publicKey: keyPair.publicKey,
    signingPublicKey,
  });
}

/** Creates and signs a frozen v1 legal hold record for retention enforcement. */
export async function issueLegalHold(
  options: IssueLegalHoldOptions
): Promise<LegalHoldRecord> {
  if (typeof options.holdId !== 'string' || options.holdId.length === 0) {
    throw new TypeError('issueLegalHold requires a valid holdId.');
  }
  if (typeof options.matterId !== 'string' || options.matterId.length === 0) {
    throw new TypeError('issueLegalHold requires a valid matterId.');
  }
  if (options.mode !== 'compliance' && options.mode !== 'governance') {
    throw new TypeError(
      'issueLegalHold mode must be "compliance" or "governance".'
    );
  }
  const issuedAt = options.issuedAt ?? Date.now();
  if (!Number.isFinite(issuedAt) || issuedAt <= 0) {
    throw new TypeError(
      'issueLegalHold issuedAt must be a positive timestamp.'
    );
  }
  if (
    options.retainUntil !== 'indefinite' &&
    (!Number.isFinite(options.retainUntil) || options.retainUntil < issuedAt)
  ) {
    throw new TypeError(
      'issueLegalHold retainUntil must be "indefinite" or a timestamp >= issuedAt.'
    );
  }

  const issuerDid =
    typeof options.issuer.did === 'string' && options.issuer.did.length > 0
      ? options.issuer.did
      : 'did:key:anonymous';
  const privateKey =
    options.issuer.privateKey ??
    ('signingKeyPair' in options.issuer
      ? options.issuer.signingKeyPair?.privateKey
      : undefined);
  const scopeCopy = cloneValue(options.scope);
  const holdHash = await sha256HexFields([
    'legal-hold-v1',
    options.holdId,
    options.matterId,
    options.mode,
    String(issuedAt),
    String(options.retainUntil),
    issuerDid,
    JSON.stringify(scopeCopy),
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
    ...(options.reason !== undefined ? { reason: options.reason } : {}),
    ...(options.releaseAuthorities !== undefined
      ? { releaseAuthorities: Object.freeze([...options.releaseAuthorities]) }
      : {}),
    retainUntil: options.retainUntil,
    scope: scopeCopy,
    sequence: 1,
    signature,
    version: 1 as const,
  });
}

/** Creates an in-memory `SyncStorage` implementation for tests and local servers. */
export function memoryStorage(): SyncStorage {
  const rooms = new Map<string, StoredRoom>();
  const makeDefaultRoom = (room: string, create?: any): StoredRoom => {
    const raw = typeof create === 'function' ? create() : create;
    return {
      at: Date.now(),
      document: cloneDocument(raw?.document ?? { children: [] }),
      epoch: typeof raw?.epoch === 'string' ? raw.epoch : 'epoch-1',
      log: Array.isArray(raw?.log) ? cloneValue(raw.log) : [],
      revision: typeof raw?.revision === 'number' ? raw.revision : 0,
      room,
      schema: typeof raw?.schema === 'string' ? raw.schema : 'vnext',
      schemaIdentity:
        raw?.schemaIdentity !== undefined ? raw.schemaIdentity : null,
      version: typeof raw?.version === 'number' ? raw.version : 0,
    };
  };
  const normalizeRoom = (found: StoredRoom): StoredRoom => ({
    at: found.at ?? found.log.at(-1)?.timestamp ?? 0,
    document: cloneDocument(found.document),
    epoch: found.epoch ?? 'epoch-1',
    log: cloneValue(found.log),
    revision: found.revision,
    room: found.room,
    schema: found.schema ?? 'vnext',
    schemaIdentity: found.schemaIdentity ?? null,
    version: found.version ?? found.revision,
  });
  return {
    deleteRoom: (room) => {
      rooms.delete(room);
      return Promise.resolve();
    },
    entries: (room, sinceVersion, throughVersion) => {
      const found = rooms.get(room);
      if (!found) return Promise.resolve([]);
      const floor =
        typeof sinceVersion === 'number' && Number.isFinite(sinceVersion)
          ? Math.max(0, Math.floor(sinceVersion))
          : 0;
      const ceiling =
        throughVersion !== undefined && Number.isFinite(throughVersion)
          ? Math.floor(throughVersion)
          : undefined;
      const out: StoredEntry[] = [];
      for (const env of found.log) {
        const ver = env.revision ?? 0;
        if (ver <= floor) continue;
        if (ceiling !== undefined && ver > ceiling) continue;
        out.push({
          at: env.timestamp,
          change: canonicalAuditChange(env),
          ...(env.entryMeta ? { entryMeta: cloneValue(env.entryMeta) } : {}),
          version: ver,
          writer: env.actorId,
        });
      }
      return Promise.resolve(out);
    },
    load: async (room, create) => {
      const existing = rooms.get(room);
      if (existing) return normalizeRoom(existing);
      const created = makeDefaultRoom(
        room,
        typeof create === 'function' ? await create() : create
      );
      rooms.set(room, normalizeRoom(created));
      return normalizeRoom(created);
    },
    loadRoom: (room) => {
      const found = rooms.get(room);
      return Promise.resolve(found ? normalizeRoom(found) : null);
    },
    peek: (room) => {
      const found = rooms.get(room);
      return Promise.resolve(found ? normalizeRoom(found) : null);
    },
    readSnapshot: (room) => {
      const found = rooms.get(room);
      if (!found) return Promise.resolve(null);
      const normalized = normalizeRoom(found);
      return Promise.resolve({
        document: cloneDocument(normalized.document ?? { children: [] }),
        room: normalized,
        version: normalized.version ?? normalized.revision,
      });
    },
    reset: async (room, create) => {
      const created = makeDefaultRoom(
        room,
        typeof create === 'function' ? await create() : create
      );
      rooms.set(room, normalizeRoom(created));
      return {
        ok: true,
        revision: created.revision,
        room: normalizeRoom(created),
      };
    },
    saveRoom: (stored) => {
      rooms.set(stored.room, normalizeRoom(stored));
      return Promise.resolve();
    },
    updateSchema: (room, update) => {
      const existing = rooms.get(room);
      if (!existing) {
        return Promise.resolve({ actual: null, ok: false, reason: 'missing' });
      }
      const next: StoredRoom = {
        ...existing,
        ...(update?.document
          ? { document: cloneDocument(update.document) }
          : {}),
        ...(typeof update?.schema === 'string'
          ? { schema: update.schema }
          : {}),
        ...(update?.schemaIdentity !== undefined
          ? { schemaIdentity: update.schemaIdentity }
          : {}),
      };
      rooms.set(room, normalizeRoom(next));
      return Promise.resolve({
        ok: true,
        revision: next.revision,
        room: normalizeRoom(next),
      });
    },
  };
}

export async function digestDocumentValue(doc: DocumentValue): Promise<string> {
  const serialized = JSON.stringify(doc);
  const subtle = globalThis.crypto?.subtle;
  if (subtle && typeof TextEncoder === 'function') {
    const hash = new Uint8Array(
      await subtle.digest('SHA-256', new TextEncoder().encode(serialized))
    );
    let hex = '';
    for (let i = 0; i < hash.byteLength; i += 1) {
      hex += hash[i].toString(16).padStart(2, '0');
    }
    return hex;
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
  if (!records || records.length === 0) return null;
  const holds = new Map<string, LegalHoldRecord>();
  const released = new Set<string>();
  for (const rec of records) {
    if (rec.kind === 'legal-hold') {
      holds.set(rec.holdId, rec);
    } else if (rec.kind === 'legal-hold-extension') {
      const existing = holds.get(rec.holdId);
      if (existing && rec.retainUntil !== undefined) {
        holds.set(rec.holdId, { ...existing, retainUntil: rec.retainUntil });
      }
    } else if (rec.kind === 'legal-hold-release') {
      released.add(rec.holdId);
    }
  }
  for (const hold of holds.values()) {
    if (released.has(hold.holdId)) continue;
    if (hold.retainUntil === 'indefinite' || hold.retainUntil > now) {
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
    if (isElementNode(child) && typeof child.id === 'string' && child.id) {
      claimed.add(child.id);
    }
  }
  let next = 1;
  let changed = false;
  const nextChildren = doc.children.map((child) => {
    if (!isElementNode(child)) return child;
    if (typeof child.id === 'string' && child.id.length > 0) return child;
    let id = `el_${next}`;
    next += 1;
    while (claimed.has(id)) {
      id = `el_${next}`;
      next += 1;
    }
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
  let serverClientSeq = 0;

  const findActiveHold = (
    roomName: string,
    now = Date.now()
  ): LegalHoldRecord | null =>
    findActiveHoldRecord(roomHolds.get(roomName), now);

  const getRoomEpoch = (roomName: string): string => {
    const override = roomEpochOverrides.get(roomName);
    if (override) return override;
    const num = roomEpochNums.get(roomName) ?? 1;
    if (!roomEpochNums.has(roomName)) roomEpochNums.set(roomName, num);
    return `epoch-${num}`;
  };

  const syncHydratedEpoch = (roomName: string, epoch?: string): string => {
    if (typeof epoch === 'string' && epoch.length > 0) {
      const m = /^epoch-(\d+)$/.exec(epoch);
      if (m) {
        roomEpochNums.set(roomName, Number.parseInt(m[1], 10));
        roomEpochOverrides.delete(roomName);
      } else {
        roomEpochOverrides.set(roomName, epoch);
      }
      return epoch;
    }
    return getRoomEpoch(roomName);
  };

  const resolveRoomName = (roomName?: string): string =>
    typeof roomName === 'string' && roomName.length > 0
      ? roomName
      : defaultRoom;

  const enqueueRoom = <T>(
    roomName: string,
    fn: () => Promise<T>
  ): Promise<T> => {
    const prev = roomQueues.get(roomName) ?? Promise.resolve();
    const task = prev.then(fn);
    const settled = task.then(
      () => undefined,
      () => undefined
    );
    roomQueues.set(roomName, settled);
    void settled.then(() => {
      if (roomQueues.get(roomName) === settled) {
        roomQueues.delete(roomName);
      }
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
        if (id && typeof id === 'object') {
          cachedSchemaIdentityValue = cloneValue(id);
        }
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

  const getRoom = (roomName?: string): SyncServerRoom => {
    const resolved = resolveRoomName(roomName);
    let r = rooms.get(resolved);
    if (!r) {
      r = new SyncServerRoom(
        createInitialDocument(),
        {
          ...roomOptions,
          epoch: getRoomEpoch(resolved),
          room: resolved,
        },
        roomSchema
      );
      rooms.set(resolved, r);
    }
    return r;
  };

  const loadStoredRoom = async (
    roomName: string
  ): Promise<StoredRoom | null> => {
    const { storage } = options;
    if (!storage) return null;
    if (typeof storage.loadRoom === 'function') {
      return storage.loadRoom(roomName);
    }
    if (typeof storage.loadCheckpoint === 'function') {
      const cp = await storage.loadCheckpoint(roomName);
      const steps =
        typeof storage.loadStepsSince === 'function'
          ? await storage.loadStepsSince(roomName, cp?.version ?? 0)
          : [];
      if (!cp && steps.length === 0) return null;
      return {
        document: cp?.document ?? createInitialDocument(),
        log: steps,
        revision: cp?.version ?? 0,
        room: roomName,
        schema: 'vnext',
        schemaIdentity: null,
      };
    }
    return null;
  };

  const saveStoredRoom = async (
    stored: StoredRoom,
    committed?: WireEnvelopeV4
  ): Promise<void> => {
    const { storage } = options;
    if (!storage) return;
    if (typeof storage.saveRoom === 'function') {
      await storage.saveRoom(stored);
      return;
    }
    if (committed && typeof storage.appendSteps === 'function') {
      await storage.appendSteps(stored.room, [committed]);
    }
    if (
      stored.document !== undefined &&
      typeof storage.saveCheckpoint === 'function'
    ) {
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
    if (options.storage) {
      const stored = persistSeed
        ? await options.storage.load(roomName, () => ({
            document: createInitialDocument(),
            epoch: getRoomEpoch(roomName),
            schema: 'vnext',
            schemaIdentity: getCurrentSchemaIdentity(),
            version: 0,
          }))
        : await loadStoredRoom(roomName);
      if (stored) {
        if (stored.schemaIdentityState === 'corrupt') {
          throw new Error(`corrupt-schema-identity in room "${roomName}"`);
        }
        let hydratedDoc = stored.document ?? createInitialDocument();
        const targetIdentity = getCurrentSchemaIdentity();
        if (
          targetIdentity &&
          !sameValue(stored.schemaIdentity, targetIdentity)
        ) {
          if (typeof options.migrate === 'function') {
            hydratedDoc = await options.migrate({
              document: cloneDocument(hydratedDoc),
              from: stored.schemaIdentity,
            });
          }
          if (typeof options.storage.updateSchema === 'function') {
            await options.storage.updateSchema(roomName, {
              document: hydratedDoc,
              schema: 'vnext',
              schemaIdentity: targetIdentity,
            });
          }
        }
        const epoch = syncHydratedEpoch(roomName, stored.epoch);
        const hydrated = new SyncServerRoom(
          hydratedDoc,
          {
            ...roomOptions,
            epoch,
            initialLog: stored.log,
            initialRevision: stored.revision,
            room: roomName,
          },
          roomSchema
        );
        rooms.set(roomName, hydrated);
        loadedRooms.add(roomName);
        return hydrated;
      }
      return null;
    }
    loadedRooms.add(roomName);
    return getRoom(roomName);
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

  return {
    applyHoldRecord: (roomName: string, record: HoldLedgerRecord) => {
      const resolvedRoom = resolveRoomName(roomName);
      return enqueueRoom(resolvedRoom, () => {
        const list = roomHolds.get(resolvedRoom) ?? [];
        list.push(cloneValue(record));
        roomHolds.set(resolvedRoom, list);
        return Promise.resolve(
          Object.freeze({
            records: Object.freeze(cloneValue(list)),
            room: resolvedRoom,
          })
        );
      });
    },
    clearAll: () => {
      rooms.clear();
      roomEpochNums.clear();
      roomEpochOverrides.clear();
      loadedRooms.clear();
      roomQueues.clear();
      roomHolds.clear();
    },
    enqueueRoom,
    ensureRoomLoaded,
    evictRoom: (resolvedRoom: string) => {
      rooms.delete(resolvedRoom);
      roomEpochNums.delete(resolvedRoom);
      roomEpochOverrides.delete(resolvedRoom);
      loadedRooms.delete(resolvedRoom);
      roomQueues.delete(resolvedRoom);
      roomHolds.delete(resolvedRoom);
    },
    getCurrentSchemaIdentity,
    getExistingRoom: (roomName: string) => rooms.get(roomName),
    getRoom,
    getRoomEpoch,
    hasRoom: (roomName: string) => rooms.has(roomName),
    hydrateRoomIfPresent,
    isRoomLoaded: (roomName: string) => loadedRooms.has(roomName),
    maybeUnloadRoom: (roomName: string) => {
      if (findActiveHold(roomName)) return;
      roomHolds.delete(roomName);
      if (
        options.storage &&
        options.unload !== 'host' &&
        options.unload !== 'manual'
      ) {
        rooms.delete(roomName);
        loadedRooms.delete(roomName);
        if (!roomEpochOverrides.has(roomName)) {
          roomEpochNums.delete(roomName);
        }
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
          {
            at: Date.now(),
            document: nextState.value,
            epoch,
            log: nextState.log,
            revision: nextState.revision,
            room: roomName,
            schema: 'vnext',
            schemaIdentity: getCurrentSchemaIdentity(),
            version: nextState.revision,
          },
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
      if (!options.storage) return;
      const existing = await options.storage.peek?.(roomName);
      if (!existing) {
        await saveStoredRoom({
          at: Date.now(),
          document: persisted.value,
          epoch,
          log: persisted.log,
          revision: persisted.revision,
          room: roomName,
          schema: 'vnext',
          schemaIdentity: getCurrentSchemaIdentity(),
          version: persisted.revision,
        });
      }
    },
    resetEpochState: async (resolvedRoom: string) => {
      const activeHold = findActiveHold(resolvedRoom);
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
      if (typeof options.storage?.reset === 'function') {
        await options.storage.reset(resolvedRoom, {
          document: createInitialDocument(),
          epoch: nextEpoch,
          revision: 0,
          schema: 'vnext',
          schemaIdentity: getCurrentSchemaIdentity(),
          version: 0,
        });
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
