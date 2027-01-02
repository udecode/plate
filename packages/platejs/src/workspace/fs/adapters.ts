import { compareStrings } from '../../internal/engine-kit';
import { type VaultPath, normalizeVaultPath, requireVaultPath } from './path';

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

/** Starts the work at once, and turns an error into a rejected promise. */
const run = <T>(work: () => T): Promise<T> =>
  new Promise((resolve) => {
    resolve(work());
  });

/** Creates an in-memory `FileSystemAdapter` preloaded with optional initial files. */
export function memoryFileSystemAdapter(
  initial: Readonly<Record<string, string | Uint8Array>> = {}
): FileSystemAdapter {
  const files = new Map<VaultPath, { data: Uint8Array; mtimeMs: number }>();
  const put = (path: VaultPath, data: Uint8Array) => {
    files.set(path, { data: new Uint8Array(data), mtimeMs: Date.now() });
  };
  for (const [path, content] of Object.entries(initial)) {
    const isText = typeof content === 'string';
    put(
      requireVaultPath(path, 'memoryFileSystemAdapter'),
      isText ? new TextEncoder().encode(content) : content
    );
  }
  return {
    createFileExclusive: (path, data) =>
      run(() => {
        const key = requireVaultPath(path, 'createFileExclusive');
        const isNew = !files.has(key);
        if (isNew) put(key, data);
        return isNew;
      }),
    deleteFile: (path) =>
      run(() => {
        files.delete(requireVaultPath(path, 'deleteFile'));
      }),
    listFiles: (folder) =>
      run(() => {
        const prefix = folder && `${requireVaultPath(folder, 'listFiles')}/`;
        return [...files.keys()]
          .filter((path) => !prefix || path.startsWith(prefix))
          .sort()
          .map((path) => ({ kind: 'file', path }) as const);
      }),
    readFile: (path) =>
      run(() => {
        const file = files.get(requireVaultPath(path, 'readFile'));
        return file ? new Uint8Array(file.data) : null;
      }),
    rename: (from, to) =>
      run(() => {
        const fromKey = requireVaultPath(from, 'rename(from)');
        const toKey = requireVaultPath(to, 'rename(to)');
        const file = files.get(fromKey);
        if (!file) return;
        files.delete(fromKey);
        files.set(toKey, file);
      }),
    stat: (path) =>
      run(() => {
        const file = files.get(requireVaultPath(path, 'stat'));
        if (!file) return null;
        const { data, mtimeMs } = file;
        return { kind: 'file', mtimeMs, size: data.byteLength } as const;
      }),
    writeFile: (path, data) =>
      run(() => put(requireVaultPath(path, 'writeFile'), data)),
  };
}

const USUAL_IGNORED_FOLDERS = ['.git', 'node_modules'];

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
  ['entries', 'getDirectoryHandle', 'getFileHandle'].every(
    (name) => typeof Reflect.get(value, name) === 'function'
  );

/** Whether an error has one of these names, which browsers use, or codes, which Node uses. */
const isError = (error: unknown, kinds: readonly string[]): boolean =>
  typeof error === 'object' &&
  error !== null &&
  ['code', 'name'].some((key) => kinds.includes(Reflect.get(error, key)));
const NOT_FOUND = ['NotFoundError', 'ENOENT'];
const WRONG_KIND = ['TypeMismatchError', 'EISDIR', 'ENOTDIR'];
/** Looks for a file or a folder. Returns null when there is nothing of that kind. */
async function orNull<T>(look: () => Promise<T>): Promise<T | null> {
  try {
    return await look();
  } catch (error) {
    if (isError(error, [...NOT_FOUND, ...WRONG_KIND])) return null;
    throw error;
  }
}

async function writeHandle(
  handle: DirFileHandleLike,
  data: ArrayBuffer | Uint8Array
): Promise<void> {
  const writable = await handle.createWritable();
  try {
    await writable.write(new Uint8Array(data));
    await writable.close();
  } catch (error) {
    try {
      await writable.abort?.();
    } catch {
      // The first error says more.
    }
    throw error;
  }
}

/** Creates a `FileSystemAdapter` backed by a browser `FileSystemDirectoryHandle`. */
export function directoryHandleFileSystemAdapter({
  directory,
  ignoreSegments = USUAL_IGNORED_FOLDERS,
}: DirectoryHandleFsOptions): FileSystemAdapter {
  const ignored = new Set(ignoreSegments);
  let root: Promise<DirHandleLike> | null = null;
  const readRoot = async (): Promise<DirHandleLike> => {
    const handle: unknown = await (typeof directory === 'function'
      ? directory()
      : directory);
    if (isDirHandleLike(handle)) return handle;
    throw new TypeError(
      'directoryHandleFileSystemAdapter requires a FileSystemDirectoryHandle'
    );
  };
  const openFolder = async (
    names: readonly string[],
    create = false
  ): Promise<DirHandleLike> => {
    // After an error, the next call asks for the folder again.
    root ??= readRoot().catch((error: unknown) => {
      root = null;
      throw error;
    });
    let folder = await root;
    for (const name of names) {
      folder = await folder.getDirectoryHandle(name, { create });
    }
    return folder;
  };
  const locate = async (path: VaultPath, op: string, create = false) => {
    const names = requireVaultPath(path, op).split('/');
    const name = names.pop() ?? '';
    return { folder: await openFolder(names, create), name };
  };
  const openFile = async (path: VaultPath, op: string) => {
    const { folder, name } = await locate(path, op);
    return folder.getFileHandle(name, { create: false });
  };

  return {
    deleteFile: async (path) => {
      const place = await orNull(() => locate(path, 'deleteFile'));
      try {
        await place?.folder.removeEntry(place.name, { recursive: false });
      } catch (error) {
        if (!isError(error, NOT_FOUND)) throw error;
      }
    },
    listFiles: async (path) => {
      const key = path ? requireVaultPath(path, 'listFiles') : '';
      const start = await orNull(() => openFolder(key ? key.split('/') : []));
      const entries: FileSystemEntry[] = [];
      const walk = async (folder: DirHandleLike, prefix: string) => {
        for await (const [name, entry] of folder.entries()) {
          const entryPath = normalizeVaultPath(prefix + name);
          const isFolder = entry.kind === 'directory';
          // Chrome writes to a `.crswap` file first.
          const isSkipped =
            name.endsWith('.crswap') || (isFolder && ignored.has(name));
          if (!entryPath || isSkipped) continue;
          if (!isFolder) {
            entries.push({ kind: 'file', path: entryPath });
            continue;
          }
          const child = isDirHandleLike(entry)
            ? entry
            : await orNull(() => folder.getDirectoryHandle(name));
          if (child) await walk(child, `${entryPath}/`);
        }
      };
      if (start) await walk(start, key && `${key}/`);
      return entries.sort((a, b) => compareStrings(a.path, b.path));
    },
    readFile: (path) =>
      orNull(async () => {
        const handle = await openFile(path, 'readFile');
        const file = await handle.getFile();
        return new Uint8Array(await file.arrayBuffer());
      }),
    rename: async (from, to) => {
      const source = await orNull(() => openFile(from, 'rename'));
      if (!source) throw new Error(`Cannot rename missing file "${from}".`);
      if (normalizeVaultPath(from) === normalizeVaultPath(to)) return;
      const target = await locate(to, 'rename', true);
      try {
        if (source.move) {
          await source.move(target.folder, target.name);
          return;
        }
      } catch (error) {
        if (!isError(error, ['NotSupportedError'])) throw error;
      }
      const file = await source.getFile();
      const data = await file.arrayBuffer();
      const copy = await target.folder.getFileHandle(target.name, {
        create: true,
      });
      await writeHandle(copy, data);
      const { folder, name } = await locate(from, 'rename');
      await folder.removeEntry(name, { recursive: false });
    },
    stat: async (path) => {
      const file = await orNull(async () => {
        const handle = await openFile(path, 'stat');
        return handle.getFile();
      });
      if (file) {
        const { lastModified = 0, size } = file;
        if (size !== undefined) {
          return { kind: 'file', mtimeMs: lastModified, size };
        }
        const { byteLength } = await file.arrayBuffer();
        return { kind: 'file', mtimeMs: lastModified, size: byteLength };
      }
      const folder = await orNull(async () => {
        const place = await locate(path, 'stat');
        return place.folder.getDirectoryHandle(place.name, { create: false });
      });
      return folder && { kind: 'directory', mtimeMs: 0, size: 0 };
    },
    writeFile: async (path, data) => {
      const { folder, name } = await locate(path, 'writeFile', true);
      const handle = await folder.getFileHandle(name, { create: true });
      await writeHandle(handle, data);
    },
  };
}
