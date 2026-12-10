import { hasLoneSurrogate } from '../../sync/wire/json';
import { sha256HexSync } from '../../sync/wire/sha256';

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

/** Structural subset of `FileSystemWritableFileStream` keeping headless declarations DOM-free. */
export type DirectoryFileWritableLike = Readonly<{
  abort?: () => Promise<void>;
  close: () => Promise<void>;
  write: (data: Uint8Array<ArrayBuffer>) => Promise<void>;
}>;

/** Structural subset of `FileSystemHandle` yielded by `FileSystemDirectoryHandle.entries()`. */
export type DirectoryEntryHandleLike = Readonly<{
  isSameEntry?(other: DirectoryEntryHandleLike): Promise<boolean>;
  readonly kind: 'directory' | 'file';
  readonly name: string;
}>;

/** Structural subset of `FileSystemFileHandle` for browser OPFS and File System Access vaults. */
export type DirectoryFileHandleLike = Readonly<{
  createWritable: () => Promise<DirectoryFileWritableLike>;
  getFile: () => Promise<
    Readonly<{
      arrayBuffer: () => Promise<ArrayBuffer>;
      lastModified?: number;
      size?: number;
    }>
  >;
  isSameEntry?(other: DirectoryEntryHandleLike): Promise<boolean>;
  readonly kind: 'file';
  move?(destination: DirectoryHandleLike, newName: string): Promise<void>;
  readonly name: string;
}>;

/** Structural subset of `FileSystemDirectoryHandle` compatible with `showDirectoryPicker()` and OPFS. */
export type DirectoryHandleLike = Readonly<{
  entries: () => AsyncIterable<readonly [string, DirectoryEntryHandleLike]>;
  getDirectoryHandle: (
    name: string,
    options?: Readonly<{ create?: boolean }>
  ) => Promise<DirectoryHandleLike>;
  getFileHandle: (
    name: string,
    options?: Readonly<{ create?: boolean }>
  ) => Promise<DirectoryFileHandleLike>;
  readonly kind: 'directory';
  readonly name: string;
  removeEntry: (
    name: string,
    options?: Readonly<{ recursive?: boolean }>
  ) => Promise<void>;
}>;

/** Options for `directoryHandleFileSystemAdapter`. */
export type DirectoryHandleFsOptions = Readonly<{
  /** Root directory handle (from `window.showDirectoryPicker()` or `navigator.storage.getDirectory()`). */
  directory: DirectoryHandleLike | (() => Promise<DirectoryHandleLike>);
  /** Directory segment names pruned during `listFiles()` walks (never blocks point `stat`/`readFile`). Default: `['.git', 'node_modules']`. */
  ignoreSegments?: readonly string[];
}>;

const DEFAULT_IGNORED_DIRECTORY_SEGMENTS: readonly string[] = Object.freeze([
  '.git',
  'node_modules',
]);

const getFsErrorField = (
  error: unknown,
  key: 'code' | 'name'
): string | undefined => {
  if (typeof error !== 'object' || error === null || !(key in error)) {
    return undefined;
  }
  const value = (error as Readonly<Record<string, unknown>>)[key];

  return typeof value === 'string' ? value : undefined;
};

const isNotFoundFsError = (error: unknown): boolean => {
  const name = getFsErrorField(error, 'name');
  const code = getFsErrorField(error, 'code');

  return name === 'NotFoundError' || code === 'ENOENT';
};

const isTypeMismatchFsError = (error: unknown): boolean => {
  const name = getFsErrorField(error, 'name');
  const code = getFsErrorField(error, 'code');

  return (
    name === 'TypeMismatchError' || code === 'EISDIR' || code === 'ENOTDIR'
  );
};

const isNotSupportedFsError = (error: unknown): boolean =>
  getFsErrorField(error, 'name') === 'NotSupportedError';

const isDirectoryHandleLike = (
  value: DirectoryEntryHandleLike
): value is DirectoryHandleLike =>
  value.kind === 'directory' &&
  'entries' in value &&
  typeof (value as Partial<DirectoryHandleLike>).entries === 'function' &&
  'getDirectoryHandle' in value &&
  typeof (value as Partial<DirectoryHandleLike>).getDirectoryHandle ===
    'function';

const toArrayBufferBytes = (data: Uint8Array): Uint8Array<ArrayBuffer> => {
  const copy = new Uint8Array(new ArrayBuffer(data.byteLength));

  copy.set(data);

  return copy;
};

const writeToFileHandle = async (
  handle: DirectoryFileHandleLike,
  data: Uint8Array
): Promise<void> => {
  const writable = await handle.createWritable();

  try {
    await writable.write(toArrayBufferBytes(data));
    await writable.close();
  } catch (error) {
    try {
      await writable.abort?.();
    } catch {
      // Preserve the primary write/close failure.
    }
    throw error;
  }
};

/**
 * Pure Web-Standard `FileSystemAdapter` backed by a browser `FileSystemDirectoryHandle`
 * (`window.showDirectoryPicker()` or `navigator.storage.getDirectory()`).
 *
 * Intentionally omits optional atomic CAS methods (`createFileExclusive`, `writeFileIfMatch`,
 * `deleteFileIfMatch`) because browser directory handles lack kernel-atomic exclusive create
 * and compare-and-swap, allowing `FolderAuthorityLock` and `WorkspaceFilesystemBridge` to
 * report `atomic: false` / `atomicCas: false` honestly and use pre-rename digest re-checks.
 */
export const directoryHandleFileSystemAdapter = (
  options: DirectoryHandleFsOptions
): FileSystemAdapter => {
  const ignoreSegments = new Set<string>(
    options.ignoreSegments ?? DEFAULT_IGNORED_DIRECTORY_SEGMENTS
  );
  let rootPromise: Promise<DirectoryHandleLike> | null = null;
  const pathLocks = new Map<VaultPath, Promise<void>>();

  const getRoot = (): Promise<DirectoryHandleLike> => {
    if (!rootPromise) {
      const resolved =
        typeof options.directory === 'function'
          ? Promise.resolve().then(options.directory)
          : Promise.resolve(options.directory);

      rootPromise = resolved.catch((error: unknown) => {
        rootPromise = null;
        throw error;
      });
    }

    return rootPromise;
  };

  const withPathLocks = async <T>(
    paths: readonly VaultPath[],
    fn: () => Promise<T>
  ): Promise<T> => {
    const ordered = [...new Set(paths)].sort((a, b) =>
      a < b ? -1 : a > b ? 1 : 0
    );
    const releases: Array<() => void> = [];

    for (const path of ordered) {
      const previous = pathLocks.get(path) ?? Promise.resolve();
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const tail = previous.then(() => gate);

      pathLocks.set(path, tail);
      releases.push(() => {
        release();
        if (pathLocks.get(path) === tail) {
          pathLocks.delete(path);
        }
      });
      await previous;
    }

    try {
      return await fn();
    } finally {
      for (let i = releases.length - 1; i >= 0; i -= 1) {
        releases[i]?.();
      }
    }
  };

  const splitVaultSegments = (
    key: VaultPath
  ): Readonly<{ leaf: string; parentSegments: readonly string[] }> => {
    const segments = key.split('/');
    const leaf = segments.at(-1) ?? key;

    return { leaf, parentSegments: segments.slice(0, -1) };
  };

  const resolveOrCreateDirectory = async (
    root: DirectoryHandleLike,
    segments: readonly string[]
  ): Promise<DirectoryHandleLike> => {
    let current = root;

    for (const segment of segments) {
      current = await current.getDirectoryHandle(segment, { create: true });
    }

    return current;
  };

  const resolveDirectory = async (
    root: DirectoryHandleLike,
    segments: readonly string[],
    create: boolean
  ): Promise<DirectoryHandleLike | null> => {
    let current = root;

    for (const segment of segments) {
      try {
        current = await current.getDirectoryHandle(segment, { create });
      } catch (error) {
        if (
          !create &&
          (isNotFoundFsError(error) || isTypeMismatchFsError(error))
        ) {
          return null;
        }
        throw error;
      }
    }

    return current;
  };

  return Object.freeze({
    deleteFile: async (path) => {
      const key = assertValidPath(path);

      await withPathLocks([key], async () => {
        const root = await getRoot();
        const { leaf, parentSegments } = splitVaultSegments(key);
        const parent = await resolveDirectory(root, parentSegments, false);

        if (!parent) return;

        try {
          await parent.getFileHandle(leaf, { create: false });
        } catch (error) {
          if (isNotFoundFsError(error) || isTypeMismatchFsError(error)) {
            return;
          }
          throw error;
        }

        try {
          await parent.removeEntry(leaf, { recursive: false });
        } catch (error) {
          if (!isNotFoundFsError(error)) throw error;
        }
      });
    },
    listFiles: async (dirPath) => {
      const root = await getRoot();
      let startDir: DirectoryHandleLike | null = root;
      let startPrefix = '';

      if (dirPath !== undefined) {
        const dirKey = assertValidPath(dirPath);

        startPrefix = dirKey;
        startDir = await resolveDirectory(root, dirKey.split('/'), false);
        if (!startDir) return Object.freeze([]);
      }

      const entries: FileSystemEntry[] = [];

      const walk = async (
        dir: DirectoryHandleLike,
        prefix: string
      ): Promise<void> => {
        for await (const [rawName, entry] of dir.entries()) {
          if (rawName.endsWith('.crswap')) continue;
          if (entry.kind === 'directory' && ignoreSegments.has(rawName)) {
            continue;
          }

          const rawRel = prefix ? `${prefix}/${rawName}` : rawName;
          const normalized = normalizeVaultPath(rawRel);

          if (!normalized) continue;

          if (entry.kind === 'file') {
            entries.push(Object.freeze({ kind: 'file', path: normalized }));
          } else {
            let childDir: DirectoryHandleLike;

            if (isDirectoryHandleLike(entry)) {
              childDir = entry;
            } else {
              try {
                childDir = await dir.getDirectoryHandle(rawName, {
                  create: false,
                });
              } catch (error) {
                if (isNotFoundFsError(error) || isTypeMismatchFsError(error)) {
                  continue;
                }
                throw error;
              }
            }
            await walk(childDir, normalized);
          }
        }
      };

      await walk(startDir, startPrefix);
      entries.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

      return Object.freeze(entries);
    },
    readFile: async (path) => {
      const key = assertValidPath(path);

      return withPathLocks([key], async () => {
        const root = await getRoot();
        const { leaf, parentSegments } = splitVaultSegments(key);
        const parent = await resolveDirectory(root, parentSegments, false);

        if (!parent) return null;

        try {
          const handle = await parent.getFileHandle(leaf, { create: false });
          const file = await handle.getFile();

          return new Uint8Array(await file.arrayBuffer());
        } catch (error) {
          if (isNotFoundFsError(error) || isTypeMismatchFsError(error)) {
            return null;
          }
          throw error;
        }
      });
    },
    rename: async (from, to) => {
      const fromKey = assertValidPath(from);
      const toKey = assertValidPath(to);

      await withPathLocks([fromKey, toKey], async () => {
        const root = await getRoot();
        const { leaf: fromLeaf, parentSegments: fromParentSegs } =
          splitVaultSegments(fromKey);
        const fromParent = await resolveDirectory(root, fromParentSegs, false);

        if (!fromParent) {
          throw new Error(`Cannot rename missing file "${fromKey}".`);
        }

        let fromHandle: DirectoryFileHandleLike;

        try {
          fromHandle = await fromParent.getFileHandle(fromLeaf, {
            create: false,
          });
        } catch (error) {
          if (isNotFoundFsError(error) || isTypeMismatchFsError(error)) {
            throw new Error(`Cannot rename missing file "${fromKey}".`, {
              cause: error,
            });
          }
          throw error;
        }

        if (fromKey === toKey) return;

        const { leaf: toLeaf, parentSegments: toParentSegs } =
          splitVaultSegments(toKey);
        const toParent = await resolveOrCreateDirectory(root, toParentSegs);

        if (typeof fromHandle.move === 'function') {
          try {
            await fromHandle.move(toParent, toLeaf);

            return;
          } catch (error) {
            if (!isNotSupportedFsError(error)) {
              throw error;
            }
          }
        }

        let existingDestHandle: DirectoryFileHandleLike | null = null;

        try {
          existingDestHandle = await toParent.getFileHandle(toLeaf, {
            create: false,
          });
        } catch (error) {
          if (!isNotFoundFsError(error)) {
            throw error;
          }
        }

        const isSameTargetEntry = async (
          candidate: DirectoryFileHandleLike
        ): Promise<boolean> => {
          if (candidate === fromHandle) return true;
          if (typeof fromHandle.isSameEntry === 'function') {
            return fromHandle.isSameEntry(candidate);
          }

          return false;
        };

        if (
          existingDestHandle &&
          (await isSameTargetEntry(existingDestHandle))
        ) {
          return;
        }

        const sourceFile = await fromHandle.getFile();
        const bytes = new Uint8Array(await sourceFile.arrayBuffer());
        const destExisted = existingDestHandle !== null;
        const toHandle =
          existingDestHandle ??
          (await toParent.getFileHandle(toLeaf, { create: true }));

        if (await isSameTargetEntry(toHandle)) {
          return;
        }

        try {
          await writeToFileHandle(toHandle, bytes);
        } catch (error) {
          if (!destExisted) {
            try {
              await toParent.removeEntry(toLeaf, { recursive: false });
            } catch {
              // Preserve the primary copy failure.
            }
          }
          throw error;
        }

        await fromParent.removeEntry(fromLeaf, { recursive: false });
      });
    },
    stat: async (path) => {
      const key = assertValidPath(path);

      return withPathLocks([key], async () => {
        const root = await getRoot();
        const { leaf, parentSegments } = splitVaultSegments(key);
        const parent = await resolveDirectory(root, parentSegments, false);

        if (!parent) return null;

        try {
          const handle = await parent.getFileHandle(leaf, { create: false });
          const file = await handle.getFile();
          let { size } = file;

          if (typeof size !== 'number') {
            const buffer = await file.arrayBuffer();

            size = buffer.byteLength;
          }

          return Object.freeze({
            kind: 'file',
            mtimeMs:
              typeof file.lastModified === 'number' ? file.lastModified : 0,
            size,
          });
        } catch (error) {
          if (isNotFoundFsError(error)) return null;
          if (!isTypeMismatchFsError(error)) throw error;
        }

        try {
          await parent.getDirectoryHandle(leaf, { create: false });

          return Object.freeze({
            kind: 'directory',
            mtimeMs: 0,
            size: 0,
          });
        } catch (error) {
          if (isNotFoundFsError(error) || isTypeMismatchFsError(error)) {
            return null;
          }
          throw error;
        }
      });
    },
    writeFile: async (path, data) => {
      const key = assertValidPath(path);

      await withPathLocks([key], async () => {
        const root = await getRoot();
        const { leaf, parentSegments } = splitVaultSegments(key);
        const parent = await resolveOrCreateDirectory(root, parentSegments);
        const handle = await parent.getFileHandle(leaf, { create: true });

        await writeToFileHandle(handle, data);
      });
    },
  });
};
