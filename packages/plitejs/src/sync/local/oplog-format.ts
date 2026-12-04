import {
  DocumentChange,
  type DocumentChangeJson,
} from '../../core/change/document-change';
import type { EditorDocumentValue } from '../../interfaces/editor';
import { isPlainObject } from '../wire/json';
import {
  type Frontiers,
  isValidOpId,
  normalizeFrontiers,
  normalizeVersionVector,
  type OpId,
  type VersionVector,
} from './coordinates';
import { canonicalJsonString } from './crypto';
import { LocalSyncError } from './errors';

// ASCII "PLOP" magic prefix + version(1) + kind(1) + sha256(32).
const PLOP_MAGIC = new Uint8Array([0x50, 0x4c, 0x4f, 0x50]);
const PLOP_VERSION = 1;
const HEADER_BYTES = 4 + 1 + 1 + 32;
const UTF8_ENCODER = new TextEncoder();
const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true });

const SHA256_K = new Uint32Array([
  0x42_8a_2f_98, 0x71_37_44_91, 0xb5_c0_fb_cf, 0xe9_b5_db_a5, 0x39_56_c2_5b,
  0x59_f1_11_f1, 0x92_3f_82_a4, 0xab_1c_5e_d5, 0xd8_07_aa_98, 0x12_83_5b_01,
  0x24_31_85_be, 0x55_0c_7d_c3, 0x72_be_5d_74, 0x80_de_b1_fe, 0x9b_dc_06_a7,
  0xc1_9b_f1_74, 0xe4_9b_69_c1, 0xef_be_47_86, 0x0f_c1_9d_c6, 0x24_0c_a1_cc,
  0x2d_e9_2c_6f, 0x4a_74_84_aa, 0x5c_b0_a9_dc, 0x76_f9_88_da, 0x98_3e_51_52,
  0xa8_31_c6_6d, 0xb0_03_27_c8, 0xbf_59_7f_c7, 0xc6_e0_0b_f3, 0xd5_a7_91_47,
  0x06_ca_63_51, 0x14_29_29_67, 0x27_b7_0a_85, 0x2e_1b_21_38, 0x4d_2c_6d_fc,
  0x53_38_0d_13, 0x65_0a_73_54, 0x76_6a_0a_bb, 0x81_c2_c9_2e, 0x92_72_2c_85,
  0xa2_bf_e8_a1, 0xa8_1a_66_4b, 0xc2_4b_8b_70, 0xc7_6c_51_a3, 0xd1_92_e8_19,
  0xd6_99_06_24, 0xf4_0e_35_85, 0x10_6a_a0_70, 0x19_a4_c1_16, 0x1e_37_6c_08,
  0x27_48_77_4c, 0x34_b0_bc_b5, 0x39_1c_0c_b3, 0x4e_d8_aa_4a, 0x5b_9c_ca_4f,
  0x68_2e_6f_f3, 0x74_8f_82_ee, 0x78_a5_63_6f, 0x84_c8_78_14, 0x8c_c7_02_08,
  0x90_be_ff_fa, 0xa4_50_6c_eb, 0xbe_f9_a3_f7, 0xc6_71_78_f2,
]);

/** Pure-TS FIPS 180-4 SHA-256 for synchronous `commit()` content hashing. */
export const sha256Sync = (data: Uint8Array): Uint8Array => {
  const bitLen = data.byteLength * 8;
  const paddedLen = Math.ceil((data.byteLength + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);

  padded.set(data);
  padded[data.byteLength] = 0x80;
  const dv = new DataView(padded.buffer);

  dv.setUint32(paddedLen - 8, Math.floor(bitLen / 0x1_00_00_00_00), false);
  dv.setUint32(paddedLen - 4, bitLen >>> 0, false);

  let h0 = 0x6a_09_e6_67;
  let h1 = 0xbb_67_ae_85;
  let h2 = 0x3c_6e_f3_72;
  let h3 = 0xa5_4f_f5_3a;
  let h4 = 0x51_0e_52_7f;
  let h5 = 0x9b_05_68_8c;
  let h6 = 0x1f_83_d9_ab;
  let h7 = 0x5b_e0_cd_19;
  const w = new Uint32Array(64);

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = dv.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i += 1) {
      const s0 =
        ((w[i - 15] >>> 7) | (w[i - 15] << 25)) ^
        ((w[i - 15] >>> 18) | (w[i - 15] << 14)) ^
        (w[i - 15] >>> 3);
      const s1 =
        ((w[i - 2] >>> 17) | (w[i - 2] << 15)) ^
        ((w[i - 2] >>> 19) | (w[i - 2] << 13)) ^
        (w[i - 2] >>> 10);

      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i += 1) {
      const S1 =
        ((e >>> 6) | (e << 26)) ^
        ((e >>> 11) | (e << 21)) ^
        ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 =
        ((a >>> 2) | (a << 30)) ^
        ((a >>> 13) | (a << 19)) ^
        ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  const out = new Uint8Array(32);
  const outDv = new DataView(out.buffer);

  outDv.setUint32(0, h0, false);
  outDv.setUint32(4, h1, false);
  outDv.setUint32(8, h2, false);
  outDv.setUint32(12, h3, false);
  outDv.setUint32(16, h4, false);
  outDv.setUint32(20, h5, false);
  outDv.setUint32(24, h6, false);
  outDv.setUint32(28, h7, false);

  return out;
};

export const sha256HexSync = (text: string): string => {
  const bytes = sha256Sync(UTF8_ENCODER.encode(text));
  let out = '';

  for (let i = 0; i < bytes.byteLength; i += 1) {
    out += bytes[i].toString(16).padStart(2, '0');
  }

  return out;
};

export type OplogWireKind =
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

/** One causal operation entry stored inside `LocalOplog`. */
export type OplogEntry = Readonly<{
  change: DocumentChangeJson;
  contentHash: string;
  deps: Frontiers;
  id: OpId;
  lamport: number;
  timestamp?: number;
  writerDeviceId?: string;
}>;

/** Decoded body of one checksummed `PLOP` v1 binary export. */
export type OplogWirePayload = Readonly<{
  baseDocument?: EditorDocumentValue;
  baseHash?: string;
  docId: string;
  entries: readonly OplogEntry[];
  mode: OplogWireKind;
  pending?: readonly OplogEntry[];
  schema: string;
  shallowBaseVv?: VersionVector;
  shallowRoot?: Frontiers;
}>;

/** Computes deterministic synchronous SHA-256 hash of a canonical `baseDocument`. */
export const computeBaseDocumentHash = (doc: EditorDocumentValue): string =>
  sha256HexSync(canonicalJsonString(doc));

/** Computes deterministic synchronous SHA-256 content hash for one `OplogEntry`. */
export const computeOplogEntryHash = (
  entry: Omit<OplogEntry, 'contentHash'>
): string =>
  sha256HexSync(
    canonicalJsonString({
      change: entry.change,
      deps: entry.deps,
      id: entry.id,
      lamport: entry.lamport,
      ...(entry.timestamp !== undefined ? { timestamp: entry.timestamp } : {}),
      ...(entry.writerDeviceId !== undefined
        ? { writerDeviceId: entry.writerDeviceId }
        : {}),
    })
  );

const sha256Raw = async (bytes: Uint8Array): Promise<Uint8Array> => {
  const buf = new ArrayBuffer(bytes.byteLength);
  const view = new Uint8Array(buf);

  view.set(bytes);

  return new Uint8Array(await crypto.subtle.digest('SHA-256', view));
};

/** Encodes an `OplogWirePayload` into a checksummed pure-TS `PLOP` v1 `Uint8Array`. */
export const encodeOplogPayload = async (
  payload: OplogWirePayload
): Promise<Uint8Array> => {
  const body = UTF8_ENCODER.encode(canonicalJsonString(payload));
  const checksum = await sha256Raw(body);
  const out = new Uint8Array(HEADER_BYTES + body.byteLength);

  out.set(PLOP_MAGIC, 0);
  out[4] = PLOP_VERSION;
  out[5] = KIND_TO_BYTE[payload.mode];
  out.set(checksum, 6);
  out.set(body, HEADER_BYTES);

  return out;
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

  try {
    const deps = normalizeFrontiers(raw.deps as readonly OpId[]);
    const changeJson = raw.change as unknown as DocumentChangeJson;

    DocumentChange.fromJSON(changeJson);

    return Object.freeze({
      change: changeJson,
      contentHash: raw.contentHash,
      deps,
      id: Object.freeze({ counter: raw.id.counter, peer: raw.id.peer }),
      lamport: raw.lamport,
      ...(raw.timestamp !== undefined ? { timestamp: raw.timestamp } : {}),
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
  if (bytes[4] !== PLOP_VERSION) {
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
    const verifiedHash = computeOplogEntryHash({
      change: entry.change,
      deps: entry.deps,
      id: entry.id,
      lamport: entry.lamport,
      ...(entry.timestamp !== undefined ? { timestamp: entry.timestamp } : {}),
      ...(entry.writerDeviceId !== undefined
        ? { writerDeviceId: entry.writerDeviceId }
        : {}),
    });

    if (verifiedHash !== entry.contentHash) {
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
      const verifiedPendingHash = computeOplogEntryHash({
        change: entry.change,
        deps: entry.deps,
        id: entry.id,
        lamport: entry.lamport,
        ...(entry.timestamp !== undefined
          ? { timestamp: entry.timestamp }
          : {}),
        ...(entry.writerDeviceId !== undefined
          ? { writerDeviceId: entry.writerDeviceId }
          : {}),
      });

      if (verifiedPendingHash !== entry.contentHash) {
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
      ...(parsed.baseDocument !== undefined
        ? {
            baseDocument: parsed.baseDocument as unknown as EditorDocumentValue,
          }
        : {}),
      ...(baseHash !== undefined ? { baseHash } : {}),
      docId: parsed.docId,
      entries: Object.freeze(entries),
      mode: kind,
      ...(pending !== undefined ? { pending } : {}),
      schema: parsed.schema,
      ...(shallowBaseVv !== undefined ? { shallowBaseVv } : {}),
      ...(shallowRoot !== undefined ? { shallowRoot } : {}),
    }),
  });
};

export { LocalSyncError };
