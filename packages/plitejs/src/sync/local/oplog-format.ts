import {
  DocumentChange,
  type DocumentChangeJson,
} from '../../core/change/document-change';
import {
  type ORSetEntry,
  type ORSetState,
  addORSet,
  createORSet,
} from '../../core/crdt-aggregates';
import type {
  ObservedRecordSetRemovals,
  RecordCrdtEntry,
  RecordCrdtFieldCell,
  RecordCrdtState,
  RecordStamp,
} from '../../core/record-crdt';
import type { EditorDocumentValue } from '../../interfaces/editor';
import { type CapabilityToken, parseCapabilityToken } from '../wire/capability';
import { type DidKey, isValidDidKey } from '../wire/did-key';
import { isPlainObject } from '../wire/json';
import {
  type CommitProvenance,
  normalizeBaseAttestation,
  normalizeCommitProvenance,
  type OplogBaseAttestation,
} from '../wire/provenance';
import { sha256HexSync, sha256Sync } from '../wire/sha256';
import {
  type Frontiers,
  isValidOpId,
  normalizeFrontiers,
  normalizeVersionVector,
  type OpId,
  type VersionVector,
} from './coordinates';
import { canonicalJsonString } from './crypto';

// ASCII "PLOP" magic prefix + version(1) + kind(1) + sha256(32).
// Version 2 authenticates optional entry attribution (`author`, `origin`, `txId`, `reverts`)
// and shallow-checkpoint causal floor + mutable record CRDT state.
// Version 3 adds optional signed provenance (`signer`, `signature`, `provenance`, `depHashes`,
// `capabilityCid`), deduplicated `capabilities`, `shallowRootHashes`, and `baseAttestation`.
// Encodes v2 when no v3 fields are present, and decodes v1 through v3.
const PLOP_MAGIC = new Uint8Array([0x50, 0x4c, 0x4f, 0x50]);
const PLOP_V2_VERSION = 2;
const PLOP_VERSION = 3;
const MIN_PLOP_VERSION = 1;
const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/;
const HEADER_BYTES = 4 + 1 + 1 + 32;
const UTF8_ENCODER = new TextEncoder();
const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true });

type OplogWireKind =
  | 'shallow-snapshot'
  | 'snapshot'
  | 'update'
  | 'updates-in-range';

const KIND_TO_BYTE: Readonly<Record<OplogWireKind, number>> = {
  'shallow-snapshot': 4,
  snapshot: 3,
  update: 1,
  'updates-in-range': 2,
};

const BYTE_TO_KIND: Readonly<Record<number, OplogWireKind>> = {
  1: 'update',
  2: 'updates-in-range',
  3: 'snapshot',
  4: 'shallow-snapshot',
};

/** Region-attested client provenance carried by federated `SyncServer` oplog entries. */
export type OplogEntryOnBehalfOf = Readonly<{
  actor: string;
  capabilityCid?: string;
  writer?: string;
}>;

/** One causal operation entry stored inside `LocalOplog`. */
export type OplogEntry = Readonly<{
  author?: string;
  capabilityCid?: string;
  change: DocumentChangeJson;
  contentHash: string;
  depHashes?: readonly string[];
  deps: Frontiers;
  id: OpId;
  lamport: number;
  /**
   * Optional causal observed-remove stamps for mutable `#1` record set removals,
   * keyed by `recordSet -> recordId -> field -> canonicalMemberKey -> writer -> observedAddStamp`.
   */
  observedSetRemovals?: Readonly<
    Record<string, Readonly<Record<string, ObservedRecordSetRemovals>>>
  >;
  /** Optional region-attested client identity/capability when committed by a federated `SyncServer`. */
  onBehalfOf?: OplogEntryOnBehalfOf;
  origin?: string;
  provenance?: CommitProvenance;
  reverts?: readonly OpId[];
  schema?: string;
  signature?: string;
  signer?: DidKey;
  timestamp?: number;
  txId?: string;
  writerDeviceId?: string;
}>;

/** Decoded body of one checksummed `PLOP` binary export (v1, v2, or v3). */
export type OplogWirePayload = Readonly<{
  baseAttestation?: OplogBaseAttestation;
  baseDocument?: EditorDocumentValue;
  baseHash?: string;
  capabilities?: readonly CapabilityToken[];
  docId: string;
  entries: readonly OplogEntry[];
  foreignBaseHashes?: Readonly<Record<string, readonly string[]>>;
  foreignWrapperIds?: Readonly<
    Record<string, Readonly<Record<string, string>>>
  >;
  mode: OplogWireKind;
  pending?: readonly OplogEntry[];
  schema: string;
  shallowBaseVv?: VersionVector;
  shallowLamportFloor?: number;
  shallowRecordCrdt?: RecordCrdtState;
  shallowRoot?: Frontiers;
  shallowRootHashes?: readonly string[];
}>;

/** Computes deterministic synchronous SHA-256 hash of a canonical `baseDocument`. */
export const computeBaseDocumentHash = (doc: EditorDocumentValue): string =>
  sha256HexSync(canonicalJsonString(doc));

const hasEntryV3Fields = (entry: Omit<OplogEntry, 'contentHash'>): boolean =>
  entry.signer !== undefined ||
  entry.signature !== undefined ||
  entry.provenance !== undefined ||
  entry.depHashes !== undefined ||
  entry.capabilityCid !== undefined ||
  entry.onBehalfOf !== undefined;

/** Computes deterministic synchronous SHA-256 content hash for one `OplogEntry`. */
export const computeOplogEntryHash = (
  entry: Omit<OplogEntry, 'contentHash'>
): string => {
  const isV3 = hasEntryV3Fields(entry);

  return sha256HexSync(
    canonicalJsonString({
      ...(entry.author !== undefined ? { author: entry.author } : {}),
      ...(entry.capabilityCid !== undefined
        ? { capabilityCid: entry.capabilityCid }
        : {}),
      change: entry.change,
      ...(entry.depHashes !== undefined ? { depHashes: entry.depHashes } : {}),
      deps: entry.deps,
      id: entry.id,
      lamport: entry.lamport,
      ...(entry.observedSetRemovals !== undefined
        ? { observedSetRemovals: entry.observedSetRemovals }
        : {}),
      ...(entry.onBehalfOf !== undefined
        ? { onBehalfOf: entry.onBehalfOf }
        : {}),
      ...(entry.origin !== undefined ? { origin: entry.origin } : {}),
      ...(entry.provenance !== undefined
        ? { provenance: entry.provenance }
        : {}),
      ...(entry.reverts !== undefined && entry.reverts.length > 0
        ? { reverts: normalizeFrontiers(entry.reverts) }
        : {}),
      ...(isV3 && entry.schema !== undefined ? { schema: entry.schema } : {}),
      ...(entry.signer !== undefined ? { signer: entry.signer } : {}),
      ...(entry.timestamp !== undefined ? { timestamp: entry.timestamp } : {}),
      ...(entry.txId !== undefined ? { txId: entry.txId } : {}),
      ...(entry.writerDeviceId !== undefined
        ? { writerDeviceId: entry.writerDeviceId }
        : {}),
    })
  );
};

const verifyEntryContentHash = (entry: OplogEntry): boolean => {
  const { contentHash, ...unsigned } = entry;

  if (computeOplogEntryHash(unsigned) === contentHash) return true;
  if (unsigned.schema !== undefined) {
    const { schema: _schema, ...withoutSchema } = unsigned;

    return computeOplogEntryHash(withoutSchema) === contentHash;
  }

  return false;
};

const payloadUsesV3 = (payload: OplogWirePayload): boolean => {
  if (
    payload.baseAttestation !== undefined ||
    (payload.capabilities !== undefined && payload.capabilities.length > 0) ||
    payload.shallowRootHashes !== undefined
  ) {
    return true;
  }
  for (const entry of payload.entries) {
    if (hasEntryV3Fields(entry)) return true;
  }
  if (payload.pending) {
    for (const entry of payload.pending) {
      if (hasEntryV3Fields(entry)) return true;
    }
  }

  return false;
};

const sha256Raw = async (bytes: Uint8Array): Promise<Uint8Array> => {
  const subtle = globalThis.crypto?.subtle;

  if (typeof subtle?.digest !== 'function') {
    return sha256Sync(bytes);
  }

  const buf = new ArrayBuffer(bytes.byteLength);
  const view = new Uint8Array(buf);

  view.set(bytes);

  return new Uint8Array(await subtle.digest('SHA-256', view));
};

/** Encodes an `OplogWirePayload` into a checksummed pure-TS `PLOP` (v2 or v3) `Uint8Array`. */
export const encodeOplogPayload = async (
  payload: OplogWirePayload
): Promise<Uint8Array> => {
  const body = UTF8_ENCODER.encode(canonicalJsonString(payload));
  const checksum = await sha256Raw(body);
  const out = new Uint8Array(HEADER_BYTES + body.byteLength);

  out.set(PLOP_MAGIC, 0);
  out[4] = payloadUsesV3(payload) ? PLOP_VERSION : PLOP_V2_VERSION;
  out[5] = KIND_TO_BYTE[payload.mode];
  out.set(checksum, 6);
  out.set(body, HEADER_BYTES);

  return out;
};

const isValidRecordStampOrNull = (value: unknown): boolean =>
  value === null || typeof value === 'string';

const isValidNumberBucketMap = (value: unknown): boolean => {
  if (!isPlainObject(value)) return false;
  for (const count of Object.values(value)) {
    if (
      typeof count !== 'number' ||
      !Number.isSafeInteger(count) ||
      count < 0
    ) {
      return false;
    }
  }

  return true;
};

const isValidStampMap = (value: unknown): boolean => {
  if (!isPlainObject(value)) return false;
  for (const stamp of Object.values(value)) {
    if (typeof stamp !== 'string' || stamp.length === 0) return false;
  }

  return true;
};

const isValidObservedSetRemovals = (
  value: unknown
): value is Readonly<
  Record<string, Readonly<Record<string, ObservedRecordSetRemovals>>>
> => {
  if (!isPlainObject(value)) return false;
  for (const byRecord of Object.values(value)) {
    if (!isPlainObject(byRecord)) return false;
    for (const byField of Object.values(byRecord)) {
      if (!isPlainObject(byField)) return false;
      for (const byMember of Object.values(byField)) {
        if (!isPlainObject(byMember)) return false;
        for (const writerMap of Object.values(byMember)) {
          if (!isValidStampMap(writerMap)) return false;
        }
      }
    }
  }

  return true;
};

const decodeRecordCrdtFieldCell = (
  value: unknown
): RecordCrdtFieldCell | null => {
  if (!isPlainObject(value)) return null;
  if (
    value.scalar !== undefined &&
    (!isPlainObject(value.scalar) || typeof value.scalar.stamp !== 'string')
  ) {
    return null;
  }
  if (
    value.setResetStamp !== undefined &&
    !isValidRecordStampOrNull(value.setResetStamp)
  ) {
    return null;
  }
  if (
    value.counter !== undefined &&
    (!isPlainObject(value.counter) ||
      !isValidNumberBucketMap(value.counter.positive) ||
      !isValidNumberBucketMap(value.counter.negative))
  ) {
    return null;
  }
  if (
    value.untaggedRemoves !== undefined &&
    !isValidStampMap(value.untaggedRemoves)
  ) {
    return null;
  }
  if (value.set !== undefined) {
    if (!isPlainObject(value.set)) return null;
    for (const member of Object.values(value.set)) {
      if (
        !isPlainObject(member) ||
        !isValidStampMap(member.adds) ||
        !isValidStampMap(member.removed) ||
        !Object.hasOwn(member, 'value')
      ) {
        return null;
      }
    }
  }

  // Upgrade legacy `members` ({ addStamp, removeStamp, value }) shallow snapshots into OR-Set + untaggedRemoves.
  if (value.members !== undefined) {
    if (!isPlainObject(value.members)) return null;
    let upgradedSet: ORSetState = createORSet();
    const upgradedUntagged: Record<string, RecordStamp> = {};

    for (const [memberKey, member] of Object.entries(value.members)) {
      if (
        !isPlainObject(member) ||
        !isValidRecordStampOrNull(member.addStamp) ||
        !isValidRecordStampOrNull(member.removeStamp) ||
        !Object.hasOwn(member, 'value')
      ) {
        return null;
      }
      if (typeof member.addStamp === 'string') {
        upgradedSet = addORSet(
          upgradedSet,
          member.value as ORSetEntry['value'],
          member.addStamp
        );
      }
      if (typeof member.removeStamp === 'string') {
        upgradedUntagged[memberKey] = member.removeStamp;
      }
    }

    return Object.freeze({
      ...(value.counter !== undefined
        ? { counter: value.counter as RecordCrdtFieldCell['counter'] }
        : {}),
      ...(value.scalar !== undefined
        ? { scalar: value.scalar as RecordCrdtFieldCell['scalar'] }
        : {}),
      ...(Object.keys(upgradedSet).length > 0 ? { set: upgradedSet } : {}),
      ...(value.setResetStamp !== undefined
        ? { setResetStamp: value.setResetStamp as RecordStamp | null }
        : {}),
      ...(Object.keys(upgradedUntagged).length > 0
        ? { untaggedRemoves: Object.freeze(upgradedUntagged) }
        : {}),
    });
  }

  return value;
};

const decodeRecordCrdtState = (value: unknown): RecordCrdtState | null => {
  if (!isPlainObject(value)) return null;
  const decodedSets: Record<
    string,
    Readonly<Record<string, RecordCrdtEntry>>
  > = {};

  for (const [setName, recordMap] of Object.entries(value)) {
    if (!isPlainObject(recordMap)) return null;
    const decodedEntries: Record<string, RecordCrdtEntry> = {};

    for (const [recordId, entry] of Object.entries(recordMap)) {
      if (
        !isPlainObject(entry) ||
        !isValidRecordStampOrNull(entry.dropStamp) ||
        !isValidRecordStampOrNull(entry.putStamp) ||
        !isValidRecordStampOrNull(entry.resetStamp) ||
        !isPlainObject(entry.fields)
      ) {
        return null;
      }
      const decodedFields: Record<string, RecordCrdtFieldCell> = {};

      for (const [fieldKey, cell] of Object.entries(entry.fields)) {
        const decodedCell = decodeRecordCrdtFieldCell(cell);

        if (!decodedCell) return null;
        decodedFields[fieldKey] = decodedCell;
      }
      decodedEntries[recordId] = Object.freeze({
        dropStamp: entry.dropStamp as RecordStamp | null,
        fields: Object.freeze(decodedFields),
        putStamp: entry.putStamp as RecordStamp | null,
        resetStamp: entry.resetStamp as RecordStamp | null,
      });
    }
    decodedSets[setName] = Object.freeze(decodedEntries);
  }

  return Object.freeze(decodedSets);
};

const parseWireEntry = (raw: unknown): OplogEntry | null => {
  if (!isPlainObject(raw)) return null;
  if (!isValidOpId(raw.id)) return null;
  if (
    typeof raw.lamport !== 'number' ||
    !Number.isSafeInteger(raw.lamport) ||
    raw.lamport < 1
  ) {
    return null;
  }
  if (!Array.isArray(raw.deps)) return null;
  if (
    typeof raw.contentHash !== 'string' ||
    !/^[0-9a-f]{64}$/.test(raw.contentHash)
  ) {
    return null;
  }
  if (!isPlainObject(raw.change)) return null;
  if (
    raw.timestamp !== undefined &&
    (typeof raw.timestamp !== 'number' || !Number.isFinite(raw.timestamp))
  ) {
    return null;
  }
  if (
    raw.writerDeviceId !== undefined &&
    (typeof raw.writerDeviceId !== 'string' || raw.writerDeviceId.length === 0)
  ) {
    return null;
  }
  if (raw.author !== undefined && typeof raw.author !== 'string') {
    return null;
  }
  if (raw.origin !== undefined && typeof raw.origin !== 'string') {
    return null;
  }
  if (raw.txId !== undefined && typeof raw.txId !== 'string') {
    return null;
  }
  if (
    raw.schema !== undefined &&
    (typeof raw.schema !== 'string' || raw.schema.length === 0)
  ) {
    return null;
  }
  let observedSetRemovals: OplogEntry['observedSetRemovals'];

  if (raw.observedSetRemovals !== undefined) {
    if (!isValidObservedSetRemovals(raw.observedSetRemovals)) return null;
    ({ observedSetRemovals } = raw);
  }
  let reverts: readonly OpId[] | undefined;

  if (raw.reverts !== undefined) {
    if (!Array.isArray(raw.reverts) || raw.reverts.length === 0) return null;
    for (const revId of raw.reverts) {
      if (!isValidOpId(revId)) return null;
    }
    reverts = normalizeFrontiers(raw.reverts as readonly OpId[]);
  }

  let provenance: CommitProvenance | undefined;

  if (raw.provenance !== undefined) {
    const normalizedProv = normalizeCommitProvenance(raw.provenance);

    if (!normalizedProv) return null;
    provenance = normalizedProv;
  }

  let signer: DidKey | undefined;
  let signature: string | undefined;

  if (raw.signer !== undefined || raw.signature !== undefined) {
    if (
      !isValidDidKey(raw.signer) ||
      typeof raw.signature !== 'string' ||
      raw.signature.length === 0
    ) {
      return null;
    }
    ({ signature, signer } = raw);
  }

  let onBehalfOf: OplogEntryOnBehalfOf | undefined;

  if (raw.onBehalfOf !== undefined) {
    if (
      !isPlainObject(raw.onBehalfOf) ||
      typeof raw.onBehalfOf.actor !== 'string' ||
      raw.onBehalfOf.actor.length === 0
    ) {
      return null;
    }
    if (
      raw.onBehalfOf.capabilityCid !== undefined &&
      (typeof raw.onBehalfOf.capabilityCid !== 'string' ||
        !SHA256_HEX_PATTERN.test(raw.onBehalfOf.capabilityCid))
    ) {
      return null;
    }
    if (
      raw.onBehalfOf.writer !== undefined &&
      (typeof raw.onBehalfOf.writer !== 'string' ||
        raw.onBehalfOf.writer.length === 0)
    ) {
      return null;
    }
    onBehalfOf = Object.freeze({
      actor: raw.onBehalfOf.actor,
      ...(raw.onBehalfOf.capabilityCid !== undefined
        ? { capabilityCid: raw.onBehalfOf.capabilityCid }
        : {}),
      ...(raw.onBehalfOf.writer !== undefined
        ? { writer: raw.onBehalfOf.writer }
        : {}),
    });
  }

  let capabilityCid: string | undefined;

  if (raw.capabilityCid !== undefined) {
    if (
      signer === undefined ||
      typeof raw.capabilityCid !== 'string' ||
      !SHA256_HEX_PATTERN.test(raw.capabilityCid)
    ) {
      return null;
    }
    ({ capabilityCid } = raw);
  }

  try {
    const deps = normalizeFrontiers(raw.deps as readonly OpId[]);
    let depHashes: readonly string[] | undefined;

    if (raw.depHashes !== undefined) {
      if (
        !Array.isArray(raw.depHashes) ||
        raw.depHashes.length !== deps.length ||
        !raw.depHashes.every(
          (h): h is string =>
            typeof h === 'string' && SHA256_HEX_PATTERN.test(h)
        )
      ) {
        return null;
      }
      depHashes = Object.freeze([...raw.depHashes]);
    }

    const changeJson = raw.change as unknown as DocumentChangeJson;

    DocumentChange.fromJSON(changeJson);

    return Object.freeze({
      ...(raw.author !== undefined ? { author: raw.author } : {}),
      ...(capabilityCid !== undefined ? { capabilityCid } : {}),
      change: changeJson,
      contentHash: raw.contentHash,
      ...(depHashes !== undefined ? { depHashes } : {}),
      deps,
      id: Object.freeze({ counter: raw.id.counter, peer: raw.id.peer }),
      lamport: raw.lamport,
      ...(observedSetRemovals !== undefined ? { observedSetRemovals } : {}),
      ...(onBehalfOf !== undefined ? { onBehalfOf } : {}),
      ...(raw.origin !== undefined ? { origin: raw.origin } : {}),
      ...(provenance !== undefined ? { provenance } : {}),
      ...(reverts !== undefined ? { reverts } : {}),
      ...(raw.schema !== undefined ? { schema: raw.schema } : {}),
      ...(signature !== undefined ? { signature } : {}),
      ...(signer !== undefined ? { signer } : {}),
      ...(raw.timestamp !== undefined ? { timestamp: raw.timestamp } : {}),
      ...(raw.txId !== undefined ? { txId: raw.txId } : {}),
      ...(raw.writerDeviceId !== undefined
        ? { writerDeviceId: raw.writerDeviceId }
        : {}),
    });
  } catch {
    return null;
  }
};

/**
 * Decodes and verifies a checksummed `PLOP` v1 binary export.
 * Rejects truncated frames, bad magic/version, SHA-256 mismatches, and malformed entries.
 */
export const decodeOplogPayload = async (
  bytes: Uint8Array
): Promise<
  | Readonly<{ ok: true; payload: OplogWirePayload }>
  | Readonly<{ message: string; ok: false }>
> => {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < HEADER_BYTES + 2) {
    return Object.freeze({
      message: 'Truncated or non-binary oplog payload.',
      ok: false,
    });
  }
  for (let i = 0; i < 4; i += 1) {
    if (bytes[i] !== PLOP_MAGIC[i]) {
      return Object.freeze({
        message: 'Invalid oplog magic header.',
        ok: false,
      });
    }
  }
  if (bytes[4] < MIN_PLOP_VERSION || bytes[4] > PLOP_VERSION) {
    return Object.freeze({
      message: `Unsupported oplog format version ${bytes[4]}.`,
      ok: false,
    });
  }

  const kind = BYTE_TO_KIND[bytes[5]];

  if (!kind) {
    return Object.freeze({
      message: `Unknown oplog export kind byte ${bytes[5]}.`,
      ok: false,
    });
  }

  const expectedHash = bytes.subarray(6, 38);
  const bodyBytes = bytes.subarray(HEADER_BYTES);
  const actualHash = await sha256Raw(bodyBytes);

  for (let i = 0; i < 32; i += 1) {
    if (expectedHash[i] !== actualHash[i]) {
      return Object.freeze({
        message: 'Oplog payload SHA-256 checksum mismatch.',
        ok: false,
      });
    }
  }

  let parsed: unknown;

  try {
    parsed = JSON.parse(UTF8_DECODER.decode(bodyBytes));
  } catch {
    return Object.freeze({
      message: 'Malformed UTF-8 JSON inside oplog payload.',
      ok: false,
    });
  }

  if (
    !isPlainObject(parsed) ||
    parsed.mode !== kind ||
    typeof parsed.docId !== 'string' ||
    parsed.docId.length === 0 ||
    typeof parsed.schema !== 'string' ||
    parsed.schema.length === 0 ||
    !Array.isArray(parsed.entries)
  ) {
    return Object.freeze({
      message: 'Missing required fields in oplog payload body.',
      ok: false,
    });
  }

  const entries: OplogEntry[] = [];

  for (const rawEntry of parsed.entries) {
    const entry = parseWireEntry(rawEntry);

    if (!entry) {
      return Object.freeze({
        message: 'Malformed entry inside oplog payload.',
        ok: false,
      });
    }
    if (!verifyEntryContentHash(entry)) {
      return Object.freeze({
        message: `Entry contentHash mismatch for ${entry.id.peer}@${entry.id.counter}.`,
        ok: false,
      });
    }
    entries.push(entry);
  }

  let pending: readonly OplogEntry[] | undefined;

  if (parsed.pending !== undefined) {
    if (!Array.isArray(parsed.pending)) {
      return Object.freeze({
        message: 'Malformed pending array inside oplog payload.',
        ok: false,
      });
    }
    const parsedPending: OplogEntry[] = [];

    for (const rawEntry of parsed.pending) {
      const entry = parseWireEntry(rawEntry);

      if (!entry) {
        return Object.freeze({
          message: 'Malformed pending entry inside oplog payload.',
          ok: false,
        });
      }
      if (!verifyEntryContentHash(entry)) {
        return Object.freeze({
          message: `Pending entry contentHash mismatch for ${entry.id.peer}@${entry.id.counter}.`,
          ok: false,
        });
      }
      parsedPending.push(entry);
    }
    pending = Object.freeze(parsedPending);
  }

  let baseHash: string | undefined;

  if (parsed.baseHash !== undefined) {
    if (
      typeof parsed.baseHash !== 'string' ||
      !/^[0-9a-f]{64}$/.test(parsed.baseHash)
    ) {
      return Object.freeze({
        message: 'Malformed baseHash in oplog payload.',
        ok: false,
      });
    }
    ({ baseHash } = parsed);
  }

  let foreignBaseHashes:
    | Readonly<Record<string, readonly string[]>>
    | undefined;

  if (parsed.foreignBaseHashes !== undefined) {
    if (!isPlainObject(parsed.foreignBaseHashes)) {
      return Object.freeze({
        message: 'Malformed foreignBaseHashes in oplog payload.',
        ok: false,
      });
    }
    const normalized: Record<string, readonly string[]> = {};

    for (const [schemaKey, hashes] of Object.entries(
      parsed.foreignBaseHashes
    )) {
      if (
        schemaKey.length === 0 ||
        !Array.isArray(hashes) ||
        !hashes.every(
          (h): h is string => typeof h === 'string' && /^[0-9a-f]{64}$/.test(h)
        )
      ) {
        return Object.freeze({
          message: 'Malformed foreignBaseHashes entry in oplog payload.',
          ok: false,
        });
      }
      normalized[schemaKey] = Object.freeze([...hashes]);
    }
    foreignBaseHashes = Object.freeze(normalized);
  }

  let foreignWrapperIds:
    | Readonly<Record<string, Readonly<Record<string, string>>>>
    | undefined;

  if (parsed.foreignWrapperIds !== undefined) {
    if (!isPlainObject(parsed.foreignWrapperIds)) {
      return Object.freeze({
        message: 'Malformed foreignWrapperIds in oplog payload.',
        ok: false,
      });
    }
    const normalized: Record<string, Readonly<Record<string, string>>> = {};

    for (const [schemaKey, mapping] of Object.entries(
      parsed.foreignWrapperIds
    )) {
      if (schemaKey.length === 0 || !isPlainObject(mapping)) {
        return Object.freeze({
          message: 'Malformed foreignWrapperIds entry in oplog payload.',
          ok: false,
        });
      }
      const nextMap: Record<string, string> = {};

      for (const [childId, wrapperId] of Object.entries(mapping)) {
        if (
          childId.length === 0 ||
          typeof wrapperId !== 'string' ||
          wrapperId.length === 0
        ) {
          return Object.freeze({
            message: 'Malformed foreignWrapperIds pair in oplog payload.',
            ok: false,
          });
        }
        nextMap[childId] = wrapperId;
      }
      normalized[schemaKey] = Object.freeze(nextMap);
    }
    foreignWrapperIds = Object.freeze(normalized);
  }

  let shallowRoot: Frontiers | undefined;

  if (parsed.shallowRoot !== undefined) {
    if (!Array.isArray(parsed.shallowRoot)) {
      return Object.freeze({
        message: 'Malformed shallowRoot in oplog payload.',
        ok: false,
      });
    }
    try {
      shallowRoot = normalizeFrontiers(parsed.shallowRoot as readonly OpId[]);
    } catch {
      return Object.freeze({
        message: 'Invalid OpId inside shallowRoot.',
        ok: false,
      });
    }
  }

  let shallowBaseVv: VersionVector | undefined;

  if (parsed.shallowBaseVv !== undefined) {
    if (!isPlainObject(parsed.shallowBaseVv)) {
      return Object.freeze({
        message: 'Malformed shallowBaseVv in oplog payload.',
        ok: false,
      });
    }
    shallowBaseVv = normalizeVersionVector(
      parsed.shallowBaseVv as VersionVector
    );
  }

  let shallowLamportFloor: number | undefined;

  if (parsed.shallowLamportFloor !== undefined) {
    if (
      typeof parsed.shallowLamportFloor !== 'number' ||
      !Number.isSafeInteger(parsed.shallowLamportFloor) ||
      parsed.shallowLamportFloor < 0
    ) {
      return Object.freeze({
        message: 'Malformed shallowLamportFloor in oplog payload.',
        ok: false,
      });
    }
    ({ shallowLamportFloor } = parsed);
  }

  let shallowRecordCrdt: RecordCrdtState | undefined;

  if (parsed.shallowRecordCrdt !== undefined) {
    const decodedCrdt = decodeRecordCrdtState(parsed.shallowRecordCrdt);

    if (!decodedCrdt) {
      return Object.freeze({
        message: 'Malformed shallowRecordCrdt in oplog payload.',
        ok: false,
      });
    }
    shallowRecordCrdt = decodedCrdt;
  }

  let shallowRootHashes: readonly string[] | undefined;

  if (parsed.shallowRootHashes !== undefined) {
    if (
      !Array.isArray(parsed.shallowRootHashes) ||
      !parsed.shallowRootHashes.every(
        (h): h is string => typeof h === 'string' && SHA256_HEX_PATTERN.test(h)
      ) ||
      (shallowRoot !== undefined &&
        parsed.shallowRootHashes.length !== shallowRoot.length)
    ) {
      return Object.freeze({
        message: 'Malformed shallowRootHashes in oplog payload.',
        ok: false,
      });
    }
    shallowRootHashes = Object.freeze([...parsed.shallowRootHashes]);
  }

  let capabilities: readonly CapabilityToken[] | undefined;

  if (parsed.capabilities !== undefined) {
    if (!Array.isArray(parsed.capabilities)) {
      return Object.freeze({
        message: 'Malformed capabilities array in oplog payload.',
        ok: false,
      });
    }
    const parsedCaps: CapabilityToken[] = [];

    for (const rawCap of parsed.capabilities) {
      const cap = parseCapabilityToken(rawCap, 0);

      if (!cap) {
        return Object.freeze({
          message: 'Malformed CapabilityToken in oplog payload.',
          ok: false,
        });
      }
      parsedCaps.push(cap);
    }
    capabilities = Object.freeze(parsedCaps);
  }

  let baseAttestation: OplogBaseAttestation | undefined;

  if (parsed.baseAttestation !== undefined) {
    const normalizedAtt = normalizeBaseAttestation(parsed.baseAttestation);

    if (!normalizedAtt) {
      return Object.freeze({
        message: 'Malformed baseAttestation in oplog payload.',
        ok: false,
      });
    }
    baseAttestation = normalizedAtt;
  }

  if (
    parsed.baseDocument !== undefined &&
    (!isPlainObject(parsed.baseDocument) ||
      !Array.isArray(parsed.baseDocument.children))
  ) {
    return Object.freeze({
      message: `${kind} payload has malformed baseDocument.`,
      ok: false,
    });
  }
  if (
    (kind === 'snapshot' || kind === 'shallow-snapshot') &&
    parsed.baseDocument === undefined
  ) {
    return Object.freeze({
      message: `${kind} payload requires baseDocument.`,
      ok: false,
    });
  }

  return Object.freeze({
    ok: true,
    payload: Object.freeze({
      ...(baseAttestation !== undefined ? { baseAttestation } : {}),
      ...(parsed.baseDocument !== undefined
        ? {
            baseDocument: parsed.baseDocument as unknown as EditorDocumentValue,
          }
        : {}),
      ...(baseHash !== undefined ? { baseHash } : {}),
      ...(capabilities !== undefined ? { capabilities } : {}),
      docId: parsed.docId,
      entries: Object.freeze(entries),
      ...(foreignBaseHashes !== undefined ? { foreignBaseHashes } : {}),
      ...(foreignWrapperIds !== undefined ? { foreignWrapperIds } : {}),
      mode: kind,
      ...(pending !== undefined ? { pending } : {}),
      schema: parsed.schema,
      ...(shallowBaseVv !== undefined ? { shallowBaseVv } : {}),
      ...(shallowLamportFloor !== undefined ? { shallowLamportFloor } : {}),
      ...(shallowRecordCrdt !== undefined ? { shallowRecordCrdt } : {}),
      ...(shallowRoot !== undefined ? { shallowRoot } : {}),
      ...(shallowRootHashes !== undefined ? { shallowRootHashes } : {}),
    }),
  });
};
