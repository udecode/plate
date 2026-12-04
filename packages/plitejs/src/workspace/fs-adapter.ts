import { hasLoneSurrogate } from '../sync/wire/json';
import { sha256HexSync } from '../sync/wire/sha256';

declare const vaultPathBrand: unique symbol;

/** Validated, NFC-normalized POSIX relative path inside a vault (`notes/a.md`). */
export type VaultPath = string & { readonly [vaultPathBrand]: true };

const UTF8_ENCODER = new TextEncoder();
const MAX_VAULT_PATH_BYTES = 1024;
const WINDOWS_DRIVE_PATTERN = /^[A-Za-z]:/;

const hasControlChar = (value: string): boolean => {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);

    if (code <= 0x1f || code === 0x7f) return true;
  }

  return false;
};

/**
 * Validates and normalizes a raw POSIX relative vault path (Unicode NFC).
 * Rejects absolute paths, backslashes, `.` / `..` segments, empty segments,
 * Windows drive prefixes, control characters, lone surrogates, and >1024 UTF-8 bytes.
 */
export const normalizeVaultPath = (raw: string): VaultPath | null => {
  if (typeof raw !== 'string' || raw.length === 0) return null;
  if (hasLoneSurrogate(raw) || hasControlChar(raw)) return null;
  if (raw.includes('\\') || raw.startsWith('/') || raw.endsWith('/')) {
    return null;
  }
  if (WINDOWS_DRIVE_PATTERN.test(raw)) return null;

  const normalized = raw.normalize('NFC');

  if (UTF8_ENCODER.encode(normalized).byteLength > MAX_VAULT_PATH_BYTES) {
    return null;
  }

  const segments = normalized.split('/');

  for (const segment of segments) {
    if (segment.length === 0 || segment === '.' || segment === '..') {
      return null;
    }
  }

  return normalized as VaultPath;
};

/** Runtime type guard for validated, NFC-normalized `VaultPath`. */
export const isValidVaultPath = (value: unknown): value is VaultPath =>
  typeof value === 'string' && normalizeVaultPath(value) === value;

/** File metadata returned by `FileSystemAdapter.stat`. */
export type FileSystemStat = Readonly<{
  kind: 'directory' | 'file';
  mtimeMs: number;
  size: number;
}>;

/** Directory listing entry returned by `FileSystemAdapter.listFiles`. */
export type FileSystemEntry = Readonly<{
  kind: 'directory' | 'file';
  path: VaultPath;
}>;

/**
 * Runtime-neutral filesystem port for workspace vaults.
 * `rename` is required for crash-atomic temp-file writes; optional atomic CAS
 * methods (`createFileExclusive`, `writeFileIfMatch`, `deleteFileIfMatch`) enable
 * strict cross-process lock and compare-and-swap guarantees.
 */
export type FileSystemAdapter = Readonly<{
  /** Atomically creates `path` only if it does not exist (`O_CREAT | O_EXCL`). */
  createFileExclusive?: (path: VaultPath, data: Uint8Array) => Promise<boolean>;
  /** Deletes `path` if it exists (idempotent when missing). */
  deleteFile: (path: VaultPath) => Promise<void>;
  /** Atomically deletes `path` only if its current raw SHA-256 hex digest matches `expectedSha256`. */
  deleteFileIfMatch?: (
    path: VaultPath,
    expectedSha256: string
  ) => Promise<boolean>;
  /** Lists all entries recursively under `dirPath` (or the vault root when omitted). */
  listFiles: (dirPath?: VaultPath) => Promise<readonly FileSystemEntry[]>;
  /** Reads raw file bytes at `path`, or returns `null` when missing. */
  readFile: (path: VaultPath) => Promise<Uint8Array | null>;
  /** Atomically renames/replaces `from` to `to` on the same filesystem. */
  rename: (from: VaultPath, to: VaultPath) => Promise<void>;
  /** Returns file metadata at `path`, or `null` when missing. */
  stat: (path: VaultPath) => Promise<FileSystemStat | null>;
  /** Writes raw bytes to `path`, creating parent directories as needed. */
  writeFile: (path: VaultPath, data: Uint8Array) => Promise<void>;
  /**
   * Atomically writes `data` to `path` only if the current file's SHA-256 hex digest
   * matches `expectedSha256` (or the file does not exist when `expectedSha256 === null`).
   */
  writeFileIfMatch?: (
    path: VaultPath,
    data: Uint8Array,
    expectedSha256: string | null
  ) => Promise<boolean>;
}>;

type MemoryFileRecord = {
  data: Uint8Array;
  mtimeMs: number;
};

const toBytes = (value: string | Uint8Array): Uint8Array =>
  typeof value === 'string'
    ? UTF8_ENCODER.encode(value)
    : new Uint8Array(value);

const assertValidPath = (path: VaultPath): VaultPath => {
  const normalized = normalizeVaultPath(path);

  if (!normalized || normalized !== path) {
    throw new RangeError(`Invalid VaultPath "${String(path)}".`);
  }

  return normalized;
};

/**
 * In-memory pure-TypeScript `FileSystemAdapter` implementing full atomic
 * `createFileExclusive`, `writeFileIfMatch`, `deleteFileIfMatch`, and `rename`.
 */
export const memoryFileSystemAdapter = (
  initialFiles?: Readonly<Record<string, string | Uint8Array>>,
  options?: Readonly<{ now?: () => number }>
): FileSystemAdapter => {
  const files = new Map<VaultPath, MemoryFileRecord>();
  const now = options?.now ?? (() => Date.now());
  let clockSeq = 0;
  const nextMtime = (): number => {
    clockSeq += 1;

    return now() + clockSeq * 0.001;
  };

  if (initialFiles) {
    for (const [rawPath, content] of Object.entries(initialFiles)) {
      const normalized = normalizeVaultPath(rawPath);

      if (!normalized) {
        throw new RangeError(
          `Invalid initial VaultPath "${rawPath}" in memoryFileSystemAdapter.`
        );
      }
      files.set(normalized, {
        data: toBytes(content),
        mtimeMs: nextMtime(),
      });
    }
  }

  return Object.freeze({
    createFileExclusive: (path, data) => {
      const key = assertValidPath(path);

      if (files.has(key)) return Promise.resolve(false);
      files.set(key, {
        data: new Uint8Array(data),
        mtimeMs: nextMtime(),
      });

      return Promise.resolve(true);
    },
    deleteFile: (path) => {
      const key = assertValidPath(path);

      files.delete(key);

      return Promise.resolve();
    },
    deleteFileIfMatch: (path, expectedSha256) => {
      const key = assertValidPath(path);
      const current = files.get(key);

      if (!current) return Promise.resolve(false);
      if (sha256HexSync(current.data) !== expectedSha256) {
        return Promise.resolve(false);
      }
      files.delete(key);

      return Promise.resolve(true);
    },
    listFiles: (dirPath) => {
      const prefix =
        dirPath === undefined ? null : `${assertValidPath(dirPath)}/`;
      const entries: FileSystemEntry[] = [];

      for (const path of [...files.keys()].sort()) {
        if (prefix !== null && !path.startsWith(prefix)) continue;
        entries.push(Object.freeze({ kind: 'file', path }));
      }

      return Promise.resolve(Object.freeze(entries));
    },
    readFile: (path) => {
      const key = assertValidPath(path);
      const record = files.get(key);

      return Promise.resolve(record ? new Uint8Array(record.data) : null);
    },
    rename: (from, to) => {
      const fromKey = assertValidPath(from);
      const toKey = assertValidPath(to);
      const record = files.get(fromKey);

      if (!record) {
        return Promise.reject(
          new Error(`Cannot rename missing file "${fromKey}".`)
        );
      }
      files.delete(fromKey);
      files.set(toKey, {
        data: new Uint8Array(record.data),
        mtimeMs: nextMtime(),
      });

      return Promise.resolve();
    },
    stat: (path) => {
      const key = assertValidPath(path);
      const record = files.get(key);

      if (record) {
        return Promise.resolve(
          Object.freeze({
            kind: 'file',
            mtimeMs: record.mtimeMs,
            size: record.data.byteLength,
          })
        );
      }

      const dirPrefix = `${key}/`;

      for (const candidate of files.keys()) {
        if (candidate.startsWith(dirPrefix)) {
          return Promise.resolve(
            Object.freeze({
              kind: 'directory',
              mtimeMs: 0,
              size: 0,
            })
          );
        }
      }

      return Promise.resolve(null);
    },
    writeFile: (path, data) => {
      const key = assertValidPath(path);

      files.set(key, {
        data: new Uint8Array(data),
        mtimeMs: nextMtime(),
      });

      return Promise.resolve();
    },
    writeFileIfMatch: (path, data, expectedSha256) => {
      const key = assertValidPath(path);
      const current = files.get(key);

      if (expectedSha256 === null) {
        if (current !== undefined) return Promise.resolve(false);
      } else {
        if (!current) return Promise.resolve(false);
        if (sha256HexSync(current.data) !== expectedSha256) {
          return Promise.resolve(false);
        }
      }
      files.set(key, {
        data: new Uint8Array(data),
        mtimeMs: nextMtime(),
      });

      return Promise.resolve(true);
    },
  });
};
