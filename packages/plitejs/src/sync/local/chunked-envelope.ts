import { utf8ByteLength } from '../wire/json';
import { SYNC_MAX_MESSAGE_BYTES } from '../wire/protocol';
import { sha256HexSync } from '../wire/sha256';
import {
  decodeJsonBytes,
  decryptEnvelope,
  type DeviceIdentity,
  encodeJsonBytes,
  type EncryptedEnvelope,
  encryptEnvelope,
  type KeyEpochId,
  type KeyEpochRecord,
  type ResolveEnvelopeDek,
  type VerifiedKeyEpochGraph,
} from './crypto';

// Magic header 'PLSC' + sha256(32) + index(4) + total(4).
const CHUNK_MAGIC = [0x50, 0x4c, 0x53, 0x43] as const;
const CHUNK_HEADER_BYTES = 4 + 32 + 4 + 4;
const ENVELOPE_OVERHEAD_BYTES = 8 * 1024;
const MIN_ENVELOPE_OVERHEAD_BYTES = 1600;
const MAX_CHUNKS_PER_SNAPSHOT = 1024;
const MAX_ACTIVE_MANIFESTS = 16;

/** Integrity manifest describing the ordered encrypted chunks of a large snapshot payload. */
export type ChunkedSnapshotManifest = Readonly<{
  chunkCount: number;
  chunkHashes: readonly string[];
  mode: 'shallow-snapshot' | 'snapshot';
  payloadHash: string;
  totalBytes: number;
  version: 1;
}>;

/**
 * Computes the maximum raw plaintext chunk size whose `AES-256-GCM` + base64url +
 * JSON `EncryptedEnvelope` fits strictly inside `maxEnvelopeBytes` (e.g. Cloudflare's
 * default `256 KiB` `blindRelayRoom` cap -> `~190 KiB` plaintext chunks).
 */
export const maxSnapshotPlaintextChunkBytes = (
  maxEnvelopeBytes: number = SYNC_MAX_MESSAGE_BYTES
): number => {
  const overhead = Math.min(
    ENVELOPE_OVERHEAD_BYTES,
    Math.max(MIN_ENVELOPE_OVERHEAD_BYTES, Math.floor(maxEnvelopeBytes * 0.25))
  );
  const usable = Math.max(0, maxEnvelopeBytes - overhead);
  const rawMax = Math.floor((usable * 3) / 4) - CHUNK_HEADER_BYTES - 32;

  return Math.max(1, rawMax);
};

const hexToBytes32 = (hex: string): Uint8Array => {
  const out = new Uint8Array(32);

  for (let i = 0; i < 32; i += 1) {
    out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }

  return out;
};

const bytes32ToHex = (bytes: Uint8Array, offset: number): string => {
  let out = '';

  for (let i = 0; i < 32; i += 1) {
    out += (bytes[offset + i] ?? 0).toString(16).padStart(2, '0');
  }

  return out;
};

const encodeSnapshotChunkBinary = (
  payloadHash: string,
  chunkIndex: number,
  totalChunks: number,
  slice: Uint8Array
): Uint8Array => {
  const out = new Uint8Array(CHUNK_HEADER_BYTES + slice.byteLength);

  out[0] = CHUNK_MAGIC[0];
  out[1] = CHUNK_MAGIC[1];
  out[2] = CHUNK_MAGIC[2];
  out[3] = CHUNK_MAGIC[3];
  out.set(hexToBytes32(payloadHash), 4);
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);

  view.setUint32(36, chunkIndex, false);
  view.setUint32(40, totalChunks, false);
  out.set(slice, CHUNK_HEADER_BYTES);

  return out;
};

const decodeSnapshotChunkBinary = (
  bytes: Uint8Array
): Readonly<{
  chunkIndex: number;
  data: Uint8Array;
  payloadHash: string;
  totalChunks: number;
}> | null => {
  if (bytes.byteLength < CHUNK_HEADER_BYTES) return null;
  if (
    bytes[0] !== CHUNK_MAGIC[0] ||
    bytes[1] !== CHUNK_MAGIC[1] ||
    bytes[2] !== CHUNK_MAGIC[2] ||
    bytes[3] !== CHUNK_MAGIC[3]
  ) {
    return null;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const chunkIndex = view.getUint32(36, false);
  const totalChunks = view.getUint32(40, false);

  if (
    totalChunks < 1 ||
    totalChunks > MAX_CHUNKS_PER_SNAPSHOT ||
    chunkIndex >= totalChunks
  ) {
    return null;
  }

  return {
    chunkIndex,
    data: bytes.subarray(CHUNK_HEADER_BYTES),
    payloadHash: bytes32ToHex(bytes, 4),
    totalChunks,
  };
};

const parseChunkedSnapshotManifest = (
  bytes: Uint8Array
): ChunkedSnapshotManifest | null => {
  try {
    const parsed = decodeJsonBytes(bytes) as Record<string, unknown>;

    if (
      !parsed ||
      typeof parsed !== 'object' ||
      parsed.version !== 1 ||
      (parsed.mode !== 'snapshot' && parsed.mode !== 'shallow-snapshot') ||
      typeof parsed.payloadHash !== 'string' ||
      !/^[0-9a-f]{64}$/.test(parsed.payloadHash) ||
      typeof parsed.totalBytes !== 'number' ||
      !Number.isSafeInteger(parsed.totalBytes) ||
      parsed.totalBytes < 0 ||
      typeof parsed.chunkCount !== 'number' ||
      !Number.isSafeInteger(parsed.chunkCount) ||
      parsed.chunkCount < 1 ||
      parsed.chunkCount > MAX_CHUNKS_PER_SNAPSHOT ||
      !Array.isArray(parsed.chunkHashes) ||
      parsed.chunkHashes.length !== parsed.chunkCount ||
      !parsed.chunkHashes.every(
        (h) => typeof h === 'string' && /^[0-9a-f]{64}$/.test(h)
      )
    ) {
      return null;
    }

    return Object.freeze({
      chunkCount: parsed.chunkCount,
      chunkHashes: Object.freeze([...parsed.chunkHashes]),
      mode: parsed.mode,
      payloadHash: parsed.payloadHash,
      totalBytes: parsed.totalBytes,
      version: 1,
    });
  } catch {
    return null;
  }
};

/**
 * Seals a causal oplog snapshot (`encodeOplogPayload` bytes) into either ONE standard
 * `'snap'`/`'shallow'` envelope (when it fits) or `[...snap-chunk, snap-manifest]`
 * envelopes pinned to ONE `epochId` and strictly bounded by `maxEnvelopeBytes`.
 */
export const sealChunkedEncryptedSnapshot = async (
  options: Readonly<{
    dek?: Readonly<{
      dekId: string;
      dekKey: CryptoKey;
      retentionBucket: string;
    }>;
    docId: string;
    epochKey: CryptoKey;
    epochRecord: KeyEpochRecord;
    identity: DeviceIdentity;
    maxEnvelopeBytes?: number;
    mode: 'shallow-snapshot' | 'snapshot';
    payload: Uint8Array;
    spaceId: string;
  }>
): Promise<readonly EncryptedEnvelope[]> => {
  const {
    dek,
    docId,
    epochKey,
    epochRecord,
    identity,
    mode,
    payload,
    spaceId,
  } = options;
  const maxEnvelopeBytes = options.maxEnvelopeBytes ?? SYNC_MAX_MESSAGE_BYTES;

  if (!Number.isSafeInteger(maxEnvelopeBytes) || maxEnvelopeBytes < 1024) {
    throw new RangeError(
      'maxEnvelopeBytes must be a safe integer >= 1024 bytes.'
    );
  }

  let chunkPlaintextBudget = maxSnapshotPlaintextChunkBytes(maxEnvelopeBytes);

  if (payload.byteLength <= chunkPlaintextBudget) {
    const single = await encryptEnvelope({
      ...(dek ? { dek } : {}),
      docId,
      epochKey,
      epochRecord,
      identity,
      kind: mode === 'shallow-snapshot' ? 'shallow' : 'snap',
      plaintext: payload,
      spaceId,
    });
    const singleBytes = utf8ByteLength(JSON.stringify(single));

    if (singleBytes <= maxEnvelopeBytes) {
      return [single];
    }
    const excess = singleBytes - maxEnvelopeBytes;

    chunkPlaintextBudget = Math.max(
      1,
      payload.byteLength - Math.ceil((excess * 3) / 4) - CHUNK_HEADER_BYTES - 64
    );
  }

  const payloadHash = sha256HexSync(payload);

  for (let attempt = 0; attempt < 4; attempt += 1) {
    const chunkCount = Math.ceil(payload.byteLength / chunkPlaintextBudget);

    if (chunkCount > MAX_CHUNKS_PER_SNAPSHOT) {
      throw new RangeError(
        `Encrypted snapshot exceeds maximum chunk count (${MAX_CHUNKS_PER_SNAPSHOT}).`
      );
    }

    const chunkHashes: string[] = [];
    const envelopes: EncryptedEnvelope[] = [];
    let worstOverflow = 0;

    // Publish chunks FIRST so interrupted uploads leave harmless orphans without a manifest.
    for (let i = 0; i < chunkCount; i += 1) {
      const start = i * chunkPlaintextBudget;
      const slice = payload.subarray(
        start,
        Math.min(payload.byteLength, start + chunkPlaintextBudget)
      );

      chunkHashes.push(sha256HexSync(slice));
      const chunkPlaintext = encodeSnapshotChunkBinary(
        payloadHash,
        i,
        chunkCount,
        slice
      );
      const chunkEnv = await encryptEnvelope({
        ...(dek ? { dek } : {}),
        docId,
        epochKey,
        epochRecord,
        identity,
        kind: 'snap-chunk',
        plaintext: chunkPlaintext,
        spaceId,
      });
      const encodedBytes = utf8ByteLength(JSON.stringify(chunkEnv));

      if (encodedBytes > maxEnvelopeBytes) {
        worstOverflow = Math.max(
          worstOverflow,
          encodedBytes - maxEnvelopeBytes
        );
      }
      envelopes.push(chunkEnv);
    }

    if (worstOverflow > 0) {
      const reduction = Math.max(16, Math.ceil((worstOverflow * 3) / 4) + 32);

      if (chunkPlaintextBudget <= reduction) {
        throw new RangeError(
          `Encrypted snapshot chunk cannot fit within maxEnvelopeBytes (${maxEnvelopeBytes}).`
        );
      }
      chunkPlaintextBudget -= reduction;
      continue;
    }

    const manifest: ChunkedSnapshotManifest = {
      chunkCount,
      chunkHashes,
      mode,
      payloadHash,
      totalBytes: payload.byteLength,
      version: 1,
    };
    const manifestEnv = await encryptEnvelope({
      ...(dek ? { dek } : {}),
      docId,
      epochKey,
      epochRecord,
      identity,
      kind: 'snap-manifest',
      plaintext: encodeJsonBytes(manifest),
      spaceId,
    });
    const manifestBytes = utf8ByteLength(JSON.stringify(manifestEnv));

    if (manifestBytes > maxEnvelopeBytes) {
      throw new RangeError(
        `Encrypted snapshot manifest (${manifestBytes} bytes) exceeds maxEnvelopeBytes (${maxEnvelopeBytes}).`
      );
    }

    envelopes.push(manifestEnv);

    return envelopes;
  }

  throw new RangeError(
    `Encrypted snapshot could not fit within maxEnvelopeBytes (${maxEnvelopeBytes}).`
  );
};

/** Stateful reassembler verifying and joining decrypted chunked snapshot envelopes. */
export type ChunkedSnapshotAssembler = Readonly<{
  /** Clears buffered chunks/manifests. */
  clear: () => void;
  /**
   * Ingests an already signature- and epoch-verified `'snap-chunk'` or `'snap-manifest'`
   * envelope after decryption. Returns the integrity-verified full payload bytes once
   * all chunks and manifest for one `(payloadHash, epochId, writerDeviceId)` match.
   */
  ingestDecrypted: (
    envelope: EncryptedEnvelope,
    plaintext: Uint8Array
  ) => Readonly<{
    mode: 'shallow-snapshot' | 'snapshot';
    payload: Uint8Array;
    payloadHash: string;
  }> | null;
}>;

/**
 * Dedicated bounded assembler for chunked E2EE snapshots (isolated from `MAX_PENDING_ENVELOPES`),
 * binding every chunk to the manifest's `epochId`, `writerDeviceId`, per-chunk SHA-256, and
 * full-payload SHA-256 while tolerating out-of-order delivery and orphan chunks.
 */
export const createChunkedSnapshotAssembler = (): ChunkedSnapshotAssembler => {
  type Bucket = {
    chunks: Map<number, Uint8Array>;
    epochId: KeyEpochId;
    manifest: ChunkedSnapshotManifest | null;
    writerDeviceId: string;
  };
  const buckets = new Map<string, Bucket>();

  const getOrCreate = (
    payloadHash: string,
    epochId: KeyEpochId,
    writerDeviceId: string
  ): Bucket => {
    const key = `${payloadHash}\0${epochId}\0${writerDeviceId}`;
    let bucket = buckets.get(key);

    if (bucket) return bucket;
    if (buckets.size >= MAX_ACTIVE_MANIFESTS) {
      const oldest = buckets.keys().next().value;

      if (oldest !== undefined) buckets.delete(oldest);
    }
    bucket = { chunks: new Map(), epochId, manifest: null, writerDeviceId };
    buckets.set(key, bucket);

    return bucket;
  };

  const tryAssemble = (
    key: string,
    bucket: Bucket
  ): Readonly<{
    mode: 'shallow-snapshot' | 'snapshot';
    payload: Uint8Array;
    payloadHash: string;
  }> | null => {
    const { manifest } = bucket;

    if (!manifest || bucket.chunks.size !== manifest.chunkCount) return null;

    // Validate chunk existence, hashes, and exact total byte sum BEFORE allocating `merged`.
    const orderedParts: Uint8Array[] = [];
    let actualTotalBytes = 0;

    for (let i = 0; i < manifest.chunkCount; i += 1) {
      const part = bucket.chunks.get(i);

      if (!part) return null;
      if (sha256HexSync(part) !== manifest.chunkHashes[i]) {
        buckets.delete(key);

        return null;
      }
      actualTotalBytes += part.byteLength;
      if (actualTotalBytes > manifest.totalBytes) {
        buckets.delete(key);

        return null;
      }
      orderedParts.push(part);
    }

    buckets.delete(key);
    if (actualTotalBytes !== manifest.totalBytes) return null;

    const merged = new Uint8Array(actualTotalBytes);
    let offset = 0;

    for (const part of orderedParts) {
      merged.set(part, offset);
      offset += part.byteLength;
    }

    if (sha256HexSync(merged) !== manifest.payloadHash) return null;

    return {
      mode: manifest.mode,
      payload: merged,
      payloadHash: manifest.payloadHash,
    };
  };

  return {
    clear: () => buckets.clear(),
    ingestDecrypted: (envelope, plaintext) => {
      if (envelope.kind === 'snap-chunk') {
        const decoded = decodeSnapshotChunkBinary(plaintext);

        if (!decoded) return null;
        const key = `${decoded.payloadHash}\0${envelope.epochId}\0${envelope.writerDeviceId}`;
        const bucket = getOrCreate(
          decoded.payloadHash,
          envelope.epochId,
          envelope.writerDeviceId
        );

        bucket.chunks.set(decoded.chunkIndex, decoded.data);

        return tryAssemble(key, bucket);
      }

      if (envelope.kind === 'snap-manifest') {
        const manifest = parseChunkedSnapshotManifest(plaintext);

        if (!manifest) return null;
        const key = `${manifest.payloadHash}\0${envelope.epochId}\0${envelope.writerDeviceId}`;
        const bucket = getOrCreate(
          manifest.payloadHash,
          envelope.epochId,
          envelope.writerDeviceId
        );

        bucket.manifest = manifest;

        return tryAssemble(key, bucket);
      }

      return null;
    },
  };
};

/** Helper to verify, decrypt, and assemble a batch of chunked snapshot envelopes against a BeeKEM epoch DAG. */
export const openChunkedEncryptedSnapshot = async (
  options: Readonly<{
    envelopes: readonly EncryptedEnvelope[];
    epochs?: readonly KeyEpochRecord[];
    expectedDocId: string;
    expectedSpaceId: string;
    identity: DeviceIdentity;
    resolveDek?: ResolveEnvelopeDek;
    verifiedGraph?: VerifiedKeyEpochGraph;
  }>
): Promise<Uint8Array | null> => {
  const assembler = createChunkedSnapshotAssembler();

  for (const envelope of options.envelopes) {
    const decrypted = await decryptEnvelope({
      envelope,
      epochs: options.epochs,
      expectedDocId: options.expectedDocId,
      expectedSpaceId: options.expectedSpaceId,
      identity: options.identity,
      ...(options.resolveDek ? { resolveDek: options.resolveDek } : {}),
      verifiedGraph: options.verifiedGraph,
    });

    if (!decrypted.ok) continue;
    // Reject snapshots from revoked writers (even with a cutoff).
    if (decrypted.revokedCutoff) continue;
    if (envelope.kind === 'snap' || envelope.kind === 'shallow') {
      return decrypted.plaintext;
    }
    if (envelope.kind !== 'snap-chunk' && envelope.kind !== 'snap-manifest') {
      continue;
    }
    const assembled = assembler.ingestDecrypted(envelope, decrypted.plaintext);

    if (assembled) return assembled.payload;
  }

  return null;
};
