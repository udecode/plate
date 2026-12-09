import type { KeyEpochId } from '../../sync/local';
import { isPlainObject } from '../../sync/wire/json';
import {
  EMPTY_SHA256_HEX,
  isValidObjectId,
  type OpenedBlobSlot,
} from './crypto';
import {
  type BlobByteRange,
  type BlobHash,
  type BlobManifest,
  BlobStoreError,
  MAX_BLOB_CHUNK_BYTES,
  MIN_BLOB_CHUNK_BYTES,
} from './types';
import { formatBlobUri, isBlobHash } from './uri';

export const UTF8_ENCODER = new TextEncoder();
export const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true });
export const DEFAULT_MAX_READ_BYTES = 64 * 1024 * 1024;
export const DEFAULT_GC_GRACE_MS = 60_000;
export const INDEX_PAGE_ENTRIES = 1024;
export const HASH_BYTES = 32;
export const LEASE_REFRESH_CHUNK_INTERVAL = 8;
export const LEASE_REFRESH_INTERVAL_MS = 15_000;
export const STORE_GC_COMMIT_LOCK = 'gc-or-commit';

export type PlaintextSlotPayload = Readonly<{
  chunkCount: number;
  chunkSize: number;
  hash: BlobHash;
  objectId: string;
  size: number;
  version: 1;
}>;

export type BlobHeadRecord = Readonly<{
  chunkCount?: number;
  chunkSize: number;
  encrypted: boolean;
  epochId?: KeyEpochId;
  /** Stored only in plaintext mode; omitted in E2EE mode so local head records carry no plaintext hashes. */
  hash?: BlobHash;
  leaseAt: number;
  objectId: string;
  /** True when a local reencrypt() must overwrite an existing remote slot on retry. */
  overwriteRemote?: boolean;
  pendingPush?: boolean;
  size?: number;
  slotId?: BlobHash;
  /** All local slot IDs (across rewraps) pointing to this objectId so GC deletes every alias. */
  slotIds?: readonly BlobHash[];
  state: 'committed' | 'writing';
  version: 1;
}>;

export type ResolvedSlot =
  | Readonly<{
      encrypted: false;
      payload: PlaintextSlotPayload;
      slotBytes: Uint8Array;
      slotId: BlobHash;
    }>
  | Readonly<{
      encrypted: true;
      opened: OpenedBlobSlot;
      slotBytes: Uint8Array;
      slotId: BlobHash;
    }>;

export type SinglePageCache = {
  data: Uint8Array | null;
  pageIndex: number;
} | null;

export const padHex8 = (value: number): string =>
  (value >>> 0).toString(16).padStart(8, '0');

export const throwIfAborted = (signal?: AbortSignal): void => {
  if (signal?.aborted) {
    throw new BlobStoreError('aborted', 'Blob store operation was aborted.', {
      cause: signal.reason,
    });
  }
};

export const bytesEqual = (a: Uint8Array, b: Uint8Array): boolean => {
  if (a.byteLength !== b.byteLength) return false;
  let diff = 0;

  for (let i = 0; i < a.byteLength; i += 1) {
    diff |= a[i] ^ b[i];
  }

  return diff === 0;
};

export const uniqueSlotIds = (
  existing: readonly BlobHash[] | undefined,
  ...extra: Array<BlobHash | undefined>
): readonly BlobHash[] => {
  const out = new Set<BlobHash>(existing);

  for (const id of extra) {
    if (id !== undefined) out.add(id);
  }

  return Object.freeze([...out]);
};

export const parsePlaintextSlot = (
  bytes: Uint8Array,
  expectedHash: BlobHash
): PlaintextSlotPayload => {
  let raw: unknown;

  try {
    raw = JSON.parse(UTF8_DECODER.decode(bytes));
  } catch (error) {
    throw new BlobStoreError(
      'corrupt-manifest',
      'Plaintext blob manifest is not valid UTF-8 JSON.',
      { cause: error }
    );
  }

  if (
    !isPlainObject(raw) ||
    raw.version !== 1 ||
    !isBlobHash(raw.hash) ||
    raw.hash !== expectedHash ||
    !isValidObjectId(raw.objectId) ||
    typeof raw.size !== 'number' ||
    !Number.isSafeInteger(raw.size) ||
    raw.size < 0 ||
    typeof raw.chunkSize !== 'number' ||
    !Number.isInteger(raw.chunkSize) ||
    raw.chunkSize < MIN_BLOB_CHUNK_BYTES ||
    raw.chunkSize > MAX_BLOB_CHUNK_BYTES ||
    typeof raw.chunkCount !== 'number' ||
    !Number.isInteger(raw.chunkCount) ||
    raw.chunkCount < 0
  ) {
    throw new BlobStoreError(
      'corrupt-manifest',
      'Plaintext blob manifest failed schema or hash validation.'
    );
  }

  const expectedChunks =
    raw.size === 0 ? 0 : Math.ceil(raw.size / raw.chunkSize);

  if (
    raw.chunkCount !== expectedChunks ||
    (raw.size === 0 && raw.hash !== EMPTY_SHA256_HEX) ||
    (raw.size > 0 && raw.hash === EMPTY_SHA256_HEX)
  ) {
    throw new BlobStoreError(
      'corrupt-manifest',
      'Plaintext blob manifest size, hash, and chunkCount are inconsistent.'
    );
  }

  return Object.freeze({
    chunkCount: raw.chunkCount,
    chunkSize: raw.chunkSize,
    hash: raw.hash,
    objectId: raw.objectId,
    size: raw.size,
    version: 1,
  });
};

export const parseHeadRecord = (bytes: Uint8Array): BlobHeadRecord | null => {
  try {
    const raw: unknown = JSON.parse(UTF8_DECODER.decode(bytes));

    if (
      !isPlainObject(raw) ||
      raw.version !== 1 ||
      (raw.state !== 'writing' && raw.state !== 'committed') ||
      !isValidObjectId(raw.objectId) ||
      typeof raw.chunkSize !== 'number' ||
      typeof raw.leaseAt !== 'number' ||
      typeof raw.encrypted !== 'boolean'
    ) {
      return null;
    }

    return raw as BlobHeadRecord;
  } catch {
    return null;
  }
};

export const toManifest = (resolved: ResolvedSlot): BlobManifest => {
  if (resolved.encrypted) {
    const { payload } = resolved.opened;

    return Object.freeze({
      chunkCount: payload.chunkCount,
      chunkSize: payload.chunkSize,
      encrypted: true,
      epochId: resolved.opened.epochId,
      hash: payload.hash,
      size: payload.size,
      uri: formatBlobUri(payload.hash),
      version: 1,
    });
  }

  return Object.freeze({
    chunkCount: resolved.payload.chunkCount,
    chunkSize: resolved.payload.chunkSize,
    encrypted: false,
    hash: resolved.payload.hash,
    size: resolved.payload.size,
    uri: formatBlobUri(resolved.payload.hash),
    version: 1,
  });
};

export const validateRangeBounds = (
  range: BlobByteRange
): Readonly<{ end?: number; start: number }> => {
  if (
    typeof range.start !== 'number' ||
    !Number.isSafeInteger(range.start) ||
    range.start < 0
  ) {
    throw new BlobStoreError(
      'invalid-range',
      `Range start must be a non-negative safe integer; received ${String(range.start)}.`
    );
  }
  if (
    range.end !== undefined &&
    (typeof range.end !== 'number' ||
      !Number.isSafeInteger(range.end) ||
      range.end < range.start)
  ) {
    throw new BlobStoreError(
      'invalid-range',
      `Range end must be a safe integer >= start (${range.start}); received ${String(range.end)}.`
    );
  }

  return range;
};

const isReadableStreamLike = (
  source: AsyncIterable<Uint8Array> | ReadableStream<Uint8Array>
): source is ReadableStream<Uint8Array> =>
  'getReader' in source && typeof source.getReader === 'function';

export const toAsyncIterable = (
  source: AsyncIterable<Uint8Array> | ReadableStream<Uint8Array> | Uint8Array
): AsyncIterable<Uint8Array> => {
  if (source instanceof Uint8Array) {
    return {
      [Symbol.asyncIterator]() {
        let done = source.byteLength === 0;

        return {
          next: () => {
            if (done) {
              return Promise.resolve({ done: true as const, value: undefined });
            }
            done = true;

            return Promise.resolve({ done: false as const, value: source });
          },
        };
      },
    };
  }
  if (isReadableStreamLike(source)) {
    const reader = source.getReader();

    return {
      async *[Symbol.asyncIterator]() {
        try {
          while (true) {
            const next = await reader.read();

            if (next.done) break;
            if (next.value.byteLength > 0) yield next.value;
          }
        } finally {
          reader.releaseLock();
        }
      },
    };
  }

  return source;
};

/** Creates a content-addressed chunked `BlobStore` over `#7` `StorageAdapter`. */
