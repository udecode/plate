import {
  encodeStorageKey,
  type StorageAdapter,
  type StorageChunk,
  type StorageKey,
  validateStorageKey,
} from '../../sync/wire/storage-adapter';
import {
  type FileSystemAdapter,
  normalizeVaultPath,
  type VaultPath,
} from '../fs/fs-adapter';
import { type BlobHash, BlobStoreError, type MemoryBlobRemote } from './types';

const UTF8_ENCODER = new TextEncoder();
const MAX_VAULT_PATH_BYTES = 1024;
const MAX_SEGMENT_BYTES = 255;

const copyBytes = (bytes: Uint8Array): Uint8Array => {
  const out = new Uint8Array(bytes.byteLength);

  out.set(bytes);

  return out;
};

const throwIfAborted = (signal?: AbortSignal): void => {
  if (signal?.aborted) {
    throw new BlobStoreError('aborted', 'Blob remote operation was aborted.', {
      cause: signal.reason,
    });
  }
};

/** Creates an in-memory content-addressed `BlobRemote` supporting create-only `putManifest`. */
export const createMemoryBlobRemote = (): MemoryBlobRemote => {
  const manifests = new Map<string, Uint8Array>();
  const chunks = new Map<string, Uint8Array>();
  let chunkGets = 0;
  let chunkPuts = 0;
  let manifestGets = 0;
  let manifestPuts = 0;

  const chunkKey = (objectId: string, chunkIndex: number): string =>
    `${objectId}:${chunkIndex}`;

  return Object.freeze({
    chunkCount: () => chunks.size,
    clear: () => {
      manifests.clear();
      chunks.clear();
    },
    deleteManifest: (slotId, options) => {
      throwIfAborted(options?.signal);

      return Promise.resolve(manifests.delete(slotId));
    },
    getChunk: (objectId, chunkIndex, options) => {
      throwIfAborted(options?.signal);
      chunkGets += 1;
      const found = chunks.get(chunkKey(objectId, chunkIndex));

      return Promise.resolve(found ? copyBytes(found) : null);
    },
    getManifest: (slotId, options) => {
      throwIfAborted(options?.signal);
      manifestGets += 1;
      const found = manifests.get(slotId);

      return Promise.resolve(found ? copyBytes(found) : null);
    },
    hasChunk: (objectId, chunkIndex, options) => {
      throwIfAborted(options?.signal);

      return Promise.resolve(chunks.has(chunkKey(objectId, chunkIndex)));
    },
    hasManifest: (slotId, options) => {
      throwIfAborted(options?.signal);

      return Promise.resolve(manifests.has(slotId));
    },
    manifestCount: () => manifests.size,
    putChunk: (objectId, chunkIndex, bytes, options) => {
      throwIfAborted(options?.signal);
      chunkPuts += 1;
      const key = chunkKey(objectId, chunkIndex);

      if (!chunks.has(key)) {
        chunks.set(key, copyBytes(bytes));
      }

      return Promise.resolve();
    },
    putManifest: (slotId: BlobHash, bytes, options) => {
      throwIfAborted(options?.signal);
      manifestPuts += 1;
      const ifAbsent = options?.ifAbsent ?? true;

      if (ifAbsent && manifests.has(slotId)) {
        return Promise.resolve(false);
      }
      manifests.set(slotId, copyBytes(bytes));

      return Promise.resolve(true);
    },
    stats: () =>
      Object.freeze({
        chunkGets,
        chunkPuts,
        manifestGets,
        manifestPuts,
      }),
  });
};

const segmentToHexDir = (segment: string): string => {
  const utf8 = UTF8_ENCODER.encode(segment);
  let hex = 's_';

  for (let i = 0; i < utf8.byteLength; i += 1) {
    hex += utf8[i].toString(16).padStart(2, '0');
  }
  if (hex.length > MAX_SEGMENT_BYTES) {
    throw new BlobStoreError(
      'invalid-argument',
      `Encoded storage key segment exceeds ${MAX_SEGMENT_BYTES} bytes.`
    );
  }

  return hex;
};

const UTF8_DECODER_NO_BOM = new TextDecoder('utf-8', {
  fatal: true,
  ignoreBOM: true,
});

const hexDirToSegment = (dir: string): string | null => {
  if (!dir.startsWith('s_')) return null;
  const hex = dir.slice(2);

  if (hex.length % 2 !== 0 || !/^[0-9a-f]*$/.test(hex)) return null;

  const bytes = new Uint8Array(hex.length / 2);

  for (let i = 0; i < bytes.byteLength; i += 1) {
    bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }

  try {
    return UTF8_DECODER_NO_BOM.decode(bytes);
  } catch {
    return null;
  }
};

let tmpSeq = 0;

/**
 * Bridges a `FileSystemAdapter` into a blob-scoped `StorageAdapter` under `rootDir` (default `.workspace/blobs`).
 * Encodes segments injectively as lowercase `s_<hex>` with reserved `_v` leaf files and temp-file atomic renames.
 * Human-visible vault attachment files (`![[photo.png]]`) remain owned by `WorkspaceFilesystemBridge`.
 */
export const fileSystemBlobStorageAdapter = (
  fs: FileSystemAdapter,
  rootDir = '.workspace/blobs'
): StorageAdapter => {
  const normalizedRoot = normalizeVaultPath(rootDir);

  if (!normalizedRoot) {
    throw new BlobStoreError(
      'invalid-argument',
      `Invalid blob storage root directory: ${JSON.stringify(rootDir)}.`
    );
  }

  const rootSegments = normalizedRoot.split('/');

  const toLeafPath = (key: StorageKey): VaultPath => {
    validateStorageKey(key);
    const encoded = key.map(segmentToHexDir);
    const raw = [...rootSegments, ...encoded, '_v'].join('/');

    if (UTF8_ENCODER.encode(raw).byteLength > MAX_VAULT_PATH_BYTES) {
      throw new BlobStoreError(
        'invalid-argument',
        `Blob filesystem path exceeds ${MAX_VAULT_PATH_BYTES} UTF-8 bytes.`
      );
    }
    const vaultPath = normalizeVaultPath(raw);

    if (!vaultPath) {
      throw new BlobStoreError(
        'invalid-argument',
        'Blob storage key could not be normalized to a valid VaultPath.'
      );
    }

    return vaultPath;
  };

  const toTempPath = (key: StorageKey): VaultPath => {
    validateStorageKey(key);
    tmpSeq += 1;
    const encoded = key.map(segmentToHexDir);
    const raw = [
      ...rootSegments,
      ...encoded,
      `.tmp_${Date.now().toString(36)}_${tmpSeq.toString(36)}`,
    ].join('/');

    if (UTF8_ENCODER.encode(raw).byteLength > MAX_VAULT_PATH_BYTES) {
      throw new BlobStoreError(
        'invalid-argument',
        `Blob filesystem temp path exceeds ${MAX_VAULT_PATH_BYTES} UTF-8 bytes.`
      );
    }
    const vaultPath = normalizeVaultPath(raw);

    if (!vaultPath) {
      throw new BlobStoreError(
        'invalid-argument',
        'Blob storage temp key could not be normalized to a valid VaultPath.'
      );
    }

    return vaultPath;
  };

  const toPrefixPath = (prefix: StorageKey): string => {
    if (prefix.length === 0) return `${normalizedRoot}/`;
    validateStorageKey(prefix);
    const encoded = prefix.map(segmentToHexDir);
    const raw = [...rootSegments, ...encoded].join('/');

    if (UTF8_ENCODER.encode(raw).byteLength > MAX_VAULT_PATH_BYTES) {
      throw new BlobStoreError(
        'invalid-argument',
        `Blob filesystem prefix exceeds ${MAX_VAULT_PATH_BYTES} UTF-8 bytes.`
      );
    }

    return `${raw}/`;
  };

  const decodeLeafKey = (filePath: VaultPath): StorageKey | null => {
    const prefix = `${normalizedRoot}/`;

    if (!filePath.startsWith(prefix)) return null;
    const rel = filePath.slice(prefix.length);
    const parts = rel.split('/');

    if (parts.length < 2 || parts.at(-1) !== '_v') return null;

    const segments: string[] = [];

    for (let i = 0; i < parts.length - 1; i += 1) {
      const decoded = hexDirToSegment(parts[i]);

      if (decoded === null) return null;
      segments.push(decoded);
    }

    return Object.freeze(segments);
  };

  const listMatchingLeaves = async (
    keyPrefix: StorageKey
  ): Promise<
    ReadonlyArray<
      Readonly<{ encoded: string; key: StorageKey; path: VaultPath }>
    >
  > => {
    const dirPrefix = toPrefixPath(keyPrefix);
    const listRoot = normalizeVaultPath(dirPrefix.slice(0, -1));
    const allFiles = listRoot
      ? await fs.listFiles(listRoot)
      : await fs.listFiles();
    const matched: Array<{
      encoded: string;
      key: StorageKey;
      path: VaultPath;
    }> = [];

    for (const entry of allFiles) {
      const filePath = entry.path;

      if (!filePath.startsWith(dirPrefix)) continue;
      const key = decodeLeafKey(filePath);

      if (!key) continue;
      if (key.length < keyPrefix.length) continue;
      let prefixMatch = true;

      for (let i = 0; i < keyPrefix.length; i += 1) {
        if (key[i] !== keyPrefix[i]) {
          prefixMatch = false;
          break;
        }
      }
      if (!prefixMatch) continue;
      matched.push({ encoded: encodeStorageKey(key), key, path: filePath });
    }

    matched.sort((a, b) =>
      a.encoded < b.encoded ? -1 : a.encoded > b.encoded ? 1 : 0
    );

    return matched;
  };

  return Object.freeze({
    load: async (key) => {
      const leaf = toLeafPath(key);
      const bytes = await fs.readFile(leaf);

      return bytes ? copyBytes(bytes) : null;
    },
    loadRange: async (keyPrefix) => {
      const leaves = await listMatchingLeaves(keyPrefix);
      const chunks: StorageChunk[] = [];

      for (const leaf of leaves) {
        const bytes = await fs.readFile(leaf.path);

        if (bytes === null) continue;
        chunks.push(Object.freeze({ data: copyBytes(bytes), key: leaf.key }));
      }

      return Object.freeze(chunks);
    },
    remove: async (key) => {
      const leaf = toLeafPath(key);

      await fs.deleteFile(leaf);
    },
    removeRange: async (keyPrefix) => {
      const leaves = await listMatchingLeaves(keyPrefix);

      for (const leaf of leaves) {
        await fs.deleteFile(leaf.path);
      }
    },
    save: async (key, data) => {
      const leaf = toLeafPath(key);
      const temp = toTempPath(key);

      try {
        await fs.writeFile(temp, copyBytes(data));
        await fs.rename(temp, leaf);
      } catch (error) {
        try {
          await fs.deleteFile(temp);
        } catch {
          // Best-effort cleanup of abandoned temp file.
        }
        throw error;
      }
    },
  });
};
