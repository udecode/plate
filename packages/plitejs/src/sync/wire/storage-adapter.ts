import { hasLoneSurrogate } from './json';

/** Hierarchical tuple key identifying one stored chunk in a lock-free `StorageAdapter`. */
export type StorageKey = readonly string[];

/** One stored key-value chunk returned by `StorageAdapter.loadRange`. */
export type StorageChunk = Readonly<{
  data: Uint8Array;
  key: StorageKey;
}>;

/**
 * Lock-free 5-method binary persistence contract inspired by Automerge Repo.
 * Every adapter preserves exact binary prefix ordering and collision-free
 * segment isolation across memory, IndexedDB, OPFS, and SQLite.
 */
export type StorageAdapter = Readonly<{
  load: (key: StorageKey) => Promise<Uint8Array | null>;
  loadRange: (keyPrefix: StorageKey) => Promise<readonly StorageChunk[]>;
  remove: (key: StorageKey) => Promise<void>;
  removeRange: (keyPrefix: StorageKey) => Promise<void>;
  save: (key: StorageKey, data: Uint8Array) => Promise<void>;
}>;

const UTF8_ENCODER = new TextEncoder();
const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true });
const MAX_STORAGE_KEY_SEGMENTS = 32;
const MAX_STORAGE_SEGMENT_BYTES = 1024;
const SEGMENT_TERMINATOR = '\u0000';
const PREFIX_UPPER_BOUND = '\u0001';
const OPFS_SEGMENT_PREFIX = 's_';

/** Validates a non-empty `StorageKey` (or prefix when `allowEmpty` is true). */
export const validateStorageKey = (
  key: StorageKey,
  allowEmpty = false
): void => {
  if (!Array.isArray(key)) {
    throw new TypeError('StorageKey must be a readonly array of strings.');
  }
  if (!allowEmpty && key.length === 0) {
    throw new RangeError('StorageKey must contain at least one segment.');
  }
  if (key.length > MAX_STORAGE_KEY_SEGMENTS) {
    throw new RangeError(
      `StorageKey exceeds maximum depth (${MAX_STORAGE_KEY_SEGMENTS}).`
    );
  }
  for (let i = 0; i < key.length; i += 1) {
    const segment = key[i];

    if (typeof segment !== 'string' || segment.length === 0) {
      throw new RangeError(
        `StorageKey segment at index ${i} must be a non-empty string.`
      );
    }
    if (segment.includes('\u0000') || hasLoneSurrogate(segment)) {
      throw new RangeError(
        `StorageKey segment at index ${i} contains NUL or lone surrogate characters.`
      );
    }
    if (UTF8_ENCODER.encode(segment).length > MAX_STORAGE_SEGMENT_BYTES) {
      throw new RangeError(
        `StorageKey segment at index ${i} exceeds ${MAX_STORAGE_SEGMENT_BYTES} UTF-8 bytes.`
      );
    }
  }
};

const bytesToLowerHex = (bytes: Uint8Array): string => {
  let out = '';

  for (const byte of bytes) {
    out += byte.toString(16).padStart(2, '0');
  }

  return out;
};

const lowerHexToBytes = (hex: string): Uint8Array => {
  if (hex.length === 0 || hex.length % 2 !== 0 || !/^[0-9a-f]+$/.test(hex)) {
    throw new RangeError(`Invalid encoded storage segment "${hex}".`);
  }

  const out = new Uint8Array(hex.length / 2);

  for (let i = 0; i < out.length; i += 1) {
    out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }

  return out;
};

/**
 * Injective binary-order-preserving encoding for SQLite (`COLLATE BINARY`) and IndexedDB
 * string keys. Each segment is UTF-8 lowercase hex terminated by `\u0000`.
 * Because `'\u0000' < '\u0001' < '0'`, prefix bounds `[encoded, encoded.slice(0,-1) + '\u0001')`
 * match `keyPrefix` and all descendants without ever colliding with sibling prefixes.
 */
export const encodeStorageKey = (key: StorageKey): string => {
  validateStorageKey(key, false);

  let out = '';

  for (const segment of key) {
    out += bytesToLowerHex(UTF8_ENCODER.encode(segment));
    out += SEGMENT_TERMINATOR;
  }

  return out;
};

/** Decodes an encoded string storage key back into its frozen `StorageKey` tuple. */
export const decodeStorageKey = (encoded: string): StorageKey => {
  if (
    typeof encoded !== 'string' ||
    encoded.length === 0 ||
    !encoded.endsWith(SEGMENT_TERMINATOR)
  ) {
    throw new RangeError('Invalid encoded StorageKey.');
  }

  const parts = encoded.slice(0, -1).split(SEGMENT_TERMINATOR);
  const decoded = parts.map((hex) => UTF8_DECODER.decode(lowerHexToBytes(hex)));

  validateStorageKey(decoded, false);

  return Object.freeze(decoded);
};

/** Computes inclusive `start` and exclusive `end` string bounds for a key prefix scan. */
export const storageKeyPrefixBounds = (
  keyPrefix: StorageKey
): Readonly<{ end: string; start: string }> | null => {
  validateStorageKey(keyPrefix, true);
  if (keyPrefix.length === 0) return null;

  const start = encodeStorageKey(keyPrefix);

  return Object.freeze({
    end: `${start.slice(0, -1)}${PREFIX_UPPER_BOUND}`,
    start,
  });
};

/** Encodes one key segment as a strictly lowercase ASCII OPFS directory name (`s_<hex>`). */
export const encodeOpfsSegment = (segment: string): string =>
  `${OPFS_SEGMENT_PREFIX}${bytesToLowerHex(UTF8_ENCODER.encode(segment))}`;

/** Decodes an `s_<hex>` OPFS directory name back into its original segment string. */
export const decodeOpfsSegment = (dirName: string): string | null => {
  if (!dirName.startsWith(OPFS_SEGMENT_PREFIX)) return null;

  const hex = dirName.slice(OPFS_SEGMENT_PREFIX.length);

  try {
    return UTF8_DECODER.decode(lowerHexToBytes(hex));
  } catch {
    return null;
  }
};

/** True when `key` starts with every segment of `prefix`. */
export const storageKeyStartsWith = (
  key: StorageKey,
  prefix: StorageKey
): boolean => {
  if (prefix.length > key.length) return false;

  for (let i = 0; i < prefix.length; i += 1) {
    if (key[i] !== prefix[i]) return false;
  }

  return true;
};
