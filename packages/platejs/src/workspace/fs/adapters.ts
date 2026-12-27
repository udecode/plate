/** Normalized relative POSIX file path inside a workspace vault. */
export type VaultPath = string;

export const UTF8_ENCODER = new TextEncoder();

const WINDOWS_DRIVE_RE = /^[A-Za-z]:/;

function hasControlChar(raw: string): boolean {
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

/** Normalizes a relative vault path to NFC POSIX form or returns null if unsafe. */
export function normalizeVaultPath(raw: string): VaultPath | null {
  if (typeof raw !== 'string' || raw.length === 0) return null;
  if (
    hasControlChar(raw) ||
    raw.includes('\\') ||
    raw.startsWith('/') ||
    raw.endsWith('/') ||
    WINDOWS_DRIVE_RE.test(raw)
  ) {
    return null;
  }
  const normalized = raw.normalize('NFC');
  const segments = normalized.split('/');
  for (const segment of segments) {
    if (segment.length === 0 || segment === '.' || segment === '..') {
      return null;
    }
  }
  return normalized;
}

function requireVaultPath(raw: string, op: string): VaultPath {
  const normalized = normalizeVaultPath(raw);
  if (normalized === null) {
    throw new Error(`Invalid VaultPath "${raw}" in ${op}.`);
  }
  return normalized;
}

/** Type guard checking whether a value is already a normalized `VaultPath`. */
export function isValidVaultPath(value: unknown): value is VaultPath {
  return typeof value === 'string' && normalizeVaultPath(value) === value;
}

/** File or directory metadata returned by `FileSystemAdapter.stat`. */
export interface FileSystemStat {
  readonly kind: 'directory' | 'file';
  readonly mtimeMs: number;
  readonly size: number;
}

/** Directory listing entry pairing a vault path with its entry kind. */
export interface FileSystemEntry {
  readonly kind: 'directory' | 'file';
  readonly path: VaultPath;
}

/** Minimal async filesystem contract supporting atomic CAS operations over vault paths. */
export interface FileSystemAdapter {
  readonly createFileExclusive?: (
    path: VaultPath,
    data: Uint8Array
  ) => Promise<boolean>;
  readonly deleteFile: (path: VaultPath) => Promise<void>;
  readonly deleteFileIfMatch?: (
    path: VaultPath,
    expectedSha256: string
  ) => Promise<boolean>;
  readonly listFiles: (
    dirPath?: VaultPath
  ) => Promise<readonly FileSystemEntry[]>;
  readonly readFile: (path: VaultPath) => Promise<Uint8Array | null>;
  readonly rename: (from: VaultPath, to: VaultPath) => Promise<void>;
  readonly stat: (path: VaultPath) => Promise<FileSystemStat | null>;
  readonly writeFile: (path: VaultPath, data: Uint8Array) => Promise<void>;
  readonly writeFileIfMatch?: (
    path: VaultPath,
    data: Uint8Array,
    expectedSha256: string | null
  ) => Promise<boolean>;
}

/** Options for adapting a browser `FileSystemDirectoryHandle` into a `FileSystemAdapter`. */
export interface DirectoryHandleFsOptions {
  readonly directory: unknown;
  readonly ignoreSegments?: readonly string[];
}

const toBytes = (value: string | Uint8Array): Uint8Array =>
  typeof value === 'string'
    ? UTF8_ENCODER.encode(value)
    : new Uint8Array(value);

/** Creates an in-memory `FileSystemAdapter` preloaded with optional initial files. */
export function memoryFileSystemAdapter(
  initial?: Readonly<Record<string, string | Uint8Array>>
): FileSystemAdapter {
  const files = new Map<VaultPath, { data: Uint8Array; mtimeMs: number }>();
  if (initial) {
    const now = Date.now();
    for (const [rawPath, content] of Object.entries(initial)) {
      const p = requireVaultPath(rawPath, 'memoryFileSystemAdapter');
      files.set(p, { data: toBytes(content), mtimeMs: now });
    }
  }
  const runAsync = <T>(fn: () => T): Promise<T> => {
    try {
      return Promise.resolve(fn());
    } catch (error) {
      return Promise.reject(
        error instanceof Error ? error : new Error(String(error))
      );
    }
  };
  return {
    createFileExclusive: (path, data) =>
      runAsync(() => {
        const p = requireVaultPath(path, 'createFileExclusive');
        if (files.has(p)) return false;
        files.set(p, { data: new Uint8Array(data), mtimeMs: Date.now() });
        return true;
      }),
    deleteFile: (path) =>
      runAsync(() => {
        const p = requireVaultPath(path, 'deleteFile');
        files.delete(p);
      }),
    listFiles: (dirPath) =>
      runAsync(() => {
        const prefix =
          dirPath !== undefined && dirPath !== ''
            ? `${requireVaultPath(dirPath, 'listFiles')}/`
            : '';
        return [...files.keys()]
          .filter((k) => !prefix || k.startsWith(prefix))
          .sort()
          .map((path) => ({ kind: 'file' as const, path }));
      }),
    readFile: (path) =>
      runAsync(() => {
        const p = requireVaultPath(path, 'readFile');
        const rec = files.get(p);
        return rec ? new Uint8Array(rec.data) : null;
      }),
    rename: (from, to) =>
      runAsync(() => {
        const safeFrom = requireVaultPath(from, 'rename(from)');
        const safeTo = requireVaultPath(to, 'rename(to)');
        const rec = files.get(safeFrom);
        if (!rec) return;
        files.delete(safeFrom);
        files.set(safeTo, rec);
      }),
    stat: (path) =>
      runAsync(() => {
        const p = requireVaultPath(path, 'stat');
        const rec = files.get(p);
        return rec
          ? {
              kind: 'file' as const,
              mtimeMs: rec.mtimeMs,
              size: rec.data.byteLength,
            }
          : null;
      }),
    writeFile: (path, data) =>
      runAsync(() => {
        const p = requireVaultPath(path, 'writeFile');
        files.set(p, { data: new Uint8Array(data), mtimeMs: Date.now() });
      }),
  };
}

const DEFAULT_IGNORED_DIRECTORY_SEGMENTS = new Set(['.git', 'node_modules']);

type DirEntryLike = Readonly<{
  readonly kind: 'directory' | 'file';
  readonly name: string;
}>;

type DirWritableLike = Readonly<{
  abort?: () => Promise<void>;
  close: () => Promise<void>;
  write: (data: Uint8Array<ArrayBuffer>) => Promise<void>;
}>;

type DirFileHandleLike = Readonly<{
  createWritable: () => Promise<DirWritableLike>;
  getFile: () => Promise<
    Readonly<{
      arrayBuffer: () => Promise<ArrayBuffer>;
      lastModified?: number;
      size?: number;
    }>
  >;
  isSameEntry?: (other: DirEntryLike) => Promise<boolean>;
  readonly kind: 'file';
  move?: (destination: DirHandleLike, newName: string) => Promise<void>;
  readonly name: string;
}>;

type DirHandleLike = Readonly<{
  entries: () => AsyncIterable<readonly [string, DirEntryLike]>;
  getDirectoryHandle: (
    name: string,
    options?: Readonly<{ create?: boolean }>
  ) => Promise<DirHandleLike>;
  getFileHandle: (
    name: string,
    options?: Readonly<{ create?: boolean }>
  ) => Promise<DirFileHandleLike>;
  readonly kind: 'directory';
  readonly name: string;
  removeEntry: (
    name: string,
    options?: Readonly<{ recursive?: boolean }>
  ) => Promise<void>;
}>;

const isDirHandleLike = (value: unknown): value is DirHandleLike =>
  typeof value === 'object' &&
  value !== null &&
  'entries' in value &&
  typeof value.entries === 'function' &&
  'getDirectoryHandle' in value &&
  typeof value.getDirectoryHandle === 'function' &&
  'getFileHandle' in value &&
  typeof value.getFileHandle === 'function';

const getFsErrField = (error: unknown, key: 'code' | 'name') => {
  if (typeof error !== 'object' || error === null || !(key in error)) {
    return undefined;
  }
  const value = Reflect.get(error, key);
  return typeof value === 'string' ? value : undefined;
};

const isNotFoundErr = (error: unknown) => {
  const name = getFsErrField(error, 'name');
  const code = getFsErrField(error, 'code');
  return name === 'NotFoundError' || code === 'ENOENT';
};

const isTypeMismatchErr = (error: unknown) => {
  const name = getFsErrField(error, 'name');
  const code = getFsErrField(error, 'code');
  return (
    name === 'TypeMismatchError' || code === 'EISDIR' || code === 'ENOTDIR'
  );
};

const toArrayBufferView = (data: Uint8Array): Uint8Array<ArrayBuffer> => {
  const copy = new Uint8Array(new ArrayBuffer(data.byteLength));
  copy.set(data);
  return copy;
};

const writeFileHandle = async (handle: DirFileHandleLike, data: Uint8Array) => {
  const writable = await handle.createWritable();
  try {
    await writable.write(toArrayBufferView(data));
    await writable.close();
  } catch (error) {
    try {
      await writable.abort?.();
    } catch {
      // Preserve primary write error.
    }
    throw error;
  }
};

/** Creates a `FileSystemAdapter` backed by a browser `FileSystemDirectoryHandle`. */
export function directoryHandleFileSystemAdapter(
  options: DirectoryHandleFsOptions
): FileSystemAdapter {
  const ignoreSegments = new Set(
    options.ignoreSegments ?? DEFAULT_IGNORED_DIRECTORY_SEGMENTS
  );
  let rootPromise: Promise<DirHandleLike> | null = null;

  const getRoot = (): Promise<DirHandleLike> => {
    if (!rootPromise) {
      const resolveHandle =
        typeof options.directory === 'function'
          ? Promise.resolve().then(options.directory as () => unknown)
          : Promise.resolve(options.directory);
      rootPromise = resolveHandle
        .then((handle) => {
          if (!isDirHandleLike(handle)) {
            throw new TypeError(
              'directoryHandleFileSystemAdapter requires a FileSystemDirectoryHandle'
            );
          }
          return handle;
        })
        .catch((error: unknown) => {
          rootPromise = null;
          throw error;
        });
    }
    return rootPromise;
  };

  const splitSegments = (key: VaultPath) => {
    const segments = key.split('/');
    return {
      leaf: segments.at(-1) ?? key,
      parentSegments: segments.slice(0, -1),
    };
  };

  const resolveDir = async (
    root: DirHandleLike,
    segments: readonly string[],
    create: boolean
  ): Promise<DirHandleLike | null> => {
    let current = root;
    for (const segment of segments) {
      try {
        current = await current.getDirectoryHandle(segment, { create });
      } catch (error) {
        if (!create && (isNotFoundErr(error) || isTypeMismatchErr(error))) {
          return null;
        }
        throw error;
      }
    }
    return current;
  };

  return Object.freeze<FileSystemAdapter>({
    deleteFile: async (path) => {
      const key = requireVaultPath(path, 'deleteFile');
      const root = await getRoot();
      const { leaf, parentSegments } = splitSegments(key);
      const parent = await resolveDir(root, parentSegments, false);
      if (!parent) return;
      try {
        await parent.removeEntry(leaf, { recursive: false });
      } catch (error) {
        if (!isNotFoundErr(error)) throw error;
      }
    },
    listFiles: async (dirPath) => {
      const root = await getRoot();
      let startDir: DirHandleLike | null = root;
      let startPrefix = '';
      if (dirPath !== undefined) {
        const dirKey = requireVaultPath(dirPath, 'listFiles');
        startPrefix = dirKey;
        startDir = await resolveDir(root, dirKey.split('/'), false);
        if (!startDir) return Object.freeze([]);
      }
      const entries: FileSystemEntry[] = [];
      const walk = async (dir: DirHandleLike, prefix: string) => {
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
            let childDir: DirHandleLike;
            if (isDirHandleLike(entry)) {
              childDir = entry;
            } else {
              try {
                childDir = await dir.getDirectoryHandle(rawName, {
                  create: false,
                });
              } catch (error) {
                if (isNotFoundErr(error) || isTypeMismatchErr(error)) continue;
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
      const key = requireVaultPath(path, 'readFile');
      const root = await getRoot();
      const { leaf, parentSegments } = splitSegments(key);
      const parent = await resolveDir(root, parentSegments, false);
      if (!parent) return null;
      try {
        const handle = await parent.getFileHandle(leaf, { create: false });
        const file = await handle.getFile();
        return new Uint8Array(await file.arrayBuffer());
      } catch (error) {
        if (isNotFoundErr(error) || isTypeMismatchErr(error)) return null;
        throw error;
      }
    },
    rename: async (from, to) => {
      const fromKey = requireVaultPath(from, 'rename');
      const toKey = requireVaultPath(to, 'rename');
      const root = await getRoot();
      const { leaf: fromLeaf, parentSegments: fromParents } =
        splitSegments(fromKey);
      const fromParent = await resolveDir(root, fromParents, false);
      if (!fromParent) {
        throw new Error(`Cannot rename missing file "${fromKey}".`);
      }
      const fromHandle = await fromParent.getFileHandle(fromLeaf, {
        create: false,
      });
      if (fromKey === toKey) return;
      const { leaf: toLeaf, parentSegments: toParents } = splitSegments(toKey);
      const toParent = await resolveDir(root, toParents, true);
      if (!toParent) {
        throw new Error(`Cannot create parent directory for "${toKey}".`);
      }
      if (typeof fromHandle.move === 'function') {
        try {
          await fromHandle.move(toParent, toLeaf);
          return;
        } catch (error) {
          if (getFsErrField(error, 'name') !== 'NotSupportedError') throw error;
        }
      }
      const sourceFile = await fromHandle.getFile();
      const sourceBuffer = await sourceFile.arrayBuffer();
      const bytes = new Uint8Array(sourceBuffer);
      const toHandle = await toParent.getFileHandle(toLeaf, { create: true });
      await writeFileHandle(toHandle, bytes);
      await fromParent.removeEntry(fromLeaf, { recursive: false });
    },
    stat: async (path) => {
      const key = requireVaultPath(path, 'stat');
      const root = await getRoot();
      const { leaf, parentSegments } = splitSegments(key);
      const parent = await resolveDir(root, parentSegments, false);
      if (!parent) return null;
      try {
        const handle = await parent.getFileHandle(leaf, { create: false });
        const file = await handle.getFile();
        let size: number;
        if (typeof file.size === 'number') {
          ({ size } = file);
        } else {
          const buf = await file.arrayBuffer();
          size = buf.byteLength;
        }
        return Object.freeze({
          kind: 'file' as const,
          mtimeMs:
            typeof file.lastModified === 'number' ? file.lastModified : 0,
          size,
        });
      } catch (error) {
        if (isNotFoundErr(error)) return null;
        if (!isTypeMismatchErr(error)) throw error;
      }
      try {
        await parent.getDirectoryHandle(leaf, { create: false });
        return Object.freeze({
          kind: 'directory' as const,
          mtimeMs: 0,
          size: 0,
        });
      } catch (error) {
        if (isNotFoundErr(error) || isTypeMismatchErr(error)) return null;
        throw error;
      }
    },
    writeFile: async (path, data) => {
      const key = requireVaultPath(path, 'writeFile');
      const root = await getRoot();
      const { leaf, parentSegments } = splitSegments(key);
      const parent = await resolveDir(root, parentSegments, true);
      if (!parent) {
        throw new Error(`Cannot create parent directory for "${key}".`);
      }
      const handle = await parent.getFileHandle(leaf, { create: true });
      await writeFileHandle(handle, data);
    },
  });
}
