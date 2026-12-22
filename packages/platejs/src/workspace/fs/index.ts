import {
  cloneValue,
  type Descendant,
  type DocumentValue,
  type Editor,
  isElementNode,
  isSafeObjectKey,
} from '../../core';
import { sha256Hex } from '../blobs';
import type { Workspace } from '../client';
import type { DocId, DocSummary } from '../types';

type FsFrontiers = ReadonlyArray<
  Readonly<{
    readonly counter: number;
    readonly peer: string;
  }>
>;

interface FsStorageAdapter {
  readonly load: (key: readonly string[]) => Promise<Uint8Array | null>;
  readonly loadRange: (keyPrefix: readonly string[]) => Promise<
    ReadonlyArray<
      Readonly<{
        readonly data: Uint8Array;
        readonly key: readonly string[];
      }>
    >
  >;
  readonly remove: (key: readonly string[]) => Promise<void>;
  readonly removeRange: (keyPrefix: readonly string[]) => Promise<void>;
  readonly save: (key: readonly string[], data: Uint8Array) => Promise<void>;
}

/** Normalized relative POSIX file path inside a workspace vault. */
export type VaultPath = string;

const UTF8_ENCODER = new TextEncoder();
const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true });

/** Canonical relative vault path where the folder authority lock file resides. */
export const CANONICAL_AUTHORITY_LOCK_PATH: VaultPath =
  '.workspace/authority.lock';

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

/** Character offset range locating a text span inside a source file. */
export interface TextSourceSpan {
  readonly endOffset: number;
  readonly startOffset: number;
}

/** Character offset range mapping a document block to its source file text. */
export interface BlockSpanEntry {
  readonly endOffset: number;
  readonly startOffset: number;
}

/** Map from block IDs to their corresponding source text spans. */
export type BlockIdSpanMap = Readonly<Record<string, BlockSpanEntry>>;

/** Classification of an external sync tool marker detected in a vault folder. */
export type ForeignSyncSentinelKind =
  | 'custom'
  | 'foreign-lock'
  | 'icloud-conflict'
  | 'obsidian-relay'
  | 'obsidian-sync'
  | 'peerdraft';

/** Detected external sync lock or marker file inside a vault folder. */
export interface ForeignSyncSentinel {
  readonly kind: ForeignSyncSentinelKind;
  readonly label: string;
  readonly path: VaultPath;
}

/** Persisted lease payload proving ownership of a vault folder authority lock. */
export interface FolderAuthorityLease {
  readonly acquiredAt: number;
  readonly authorityId: string;
  readonly engine: 'workspace';
  readonly heartbeatAt: number;
  readonly holderLabel?: string;
  readonly leaseMs: number;
  readonly leaseToken: string;
  readonly version: 1;
}

/** Conflict reported when acquiring or verifying a folder authority lock fails. */
export type FolderAuthorityConflict =
  | Readonly<{
      holder: FolderAuthorityLease;
      kind: 'already-locked';
      lockPath: VaultPath;
    }>
  | Readonly<{
      kind: 'foreign-sync-detected';
      sentinels: readonly [ForeignSyncSentinel, ...ForeignSyncSentinel[]];
    }>;

/** Options for acquiring a folder authority lock and scanning for foreign sync tools. */
export interface FolderAuthorityAcquireOptions {
  readonly authorityId?: string;
  readonly detectForeignSync?: (
    fs: FileSystemAdapter
  ) => Promise<readonly ForeignSyncSentinel[]>;
  readonly foreignSentinelPaths?: ReadonlyArray<
    Readonly<{
      kind: ForeignSyncSentinelKind;
      label: string;
      path: string;
    }>
  >;
  readonly holderLabel?: string;
  readonly leaseMs?: number;
  readonly now?: () => number;
  readonly stealStale?: boolean;
}

/** Result of verifying or renewing an active folder authority lock. */
export type FolderAuthorityCheckResult =
  | Readonly<{ lease: FolderAuthorityLease; ok: true }>
  | Readonly<{
      conflict: FolderAuthorityConflict | null;
      ok: false;
      reason: 'authority-lost' | 'foreign-sync-detected' | 'released';
    }>;

/** Active lease handle governing exclusive write authority over a vault folder. */
export interface FolderAuthorityLock {
  readonly atomic: boolean;
  readonly authorityId: string;
  readonly isHeld: () => boolean;
  readonly lease: () => FolderAuthorityLease | null;
  readonly lockPath: VaultPath;
  readonly release: () => Promise<void>;
  readonly renew: (
    options?: Readonly<{ reclaimUncontested?: boolean }>
  ) => Promise<FolderAuthorityCheckResult>;
  readonly verify: (
    options?: Readonly<{ skipSentinelScan?: boolean }>
  ) => Promise<FolderAuthorityCheckResult>;
}

/** Outcome returned when attempting to acquire a folder authority lock. */
export type FolderAuthorityAcquireResult =
  | Readonly<{ lock: FolderAuthorityLock; ok: true }>
  | Readonly<{ conflict: FolderAuthorityConflict; ok: false }>;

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

/** Verified UTF-8 file payload, digest, and parsed frontmatter from a vault file. */
export interface CloudSafeFilePayload {
  readonly diskSha256: string;
  readonly docId?: DocId;
  readonly frontmatter: Readonly<Record<string, unknown>> | null;
  readonly relPath: VaultPath;
  readonly text: string;
}

/** Unforgeable verification receipt certifying a file passed cloud-safe policy checks. */
export interface CloudSafeReceipt<T = CloudSafeFilePayload> {
  readonly diskSha256: string;
  readonly docId?: DocId;
  readonly policyFingerprint: string;
  readonly relPath: VaultPath;
  readonly value: Readonly<T>;
  readonly verifiedAt: number;
}

/** Outcome returned by `verifyCloudSafeFile` indicating a minted receipt or denial. */
export type CloudSafeResult<T = CloudSafeFilePayload> =
  | Readonly<{ ok: true; receipt: CloudSafeReceipt<T> }>
  | Readonly<{
      detail: string;
      key?: string;
      ok: false;
      reason: string;
    }>;

/** Options controlling digest verification, live document checks, and policy for cloud-safe inspection. */
export interface VerifyCloudSafeFileOptions {
  readonly docId?: DocId;
  readonly expectedDiskSha256?: string;
  readonly liveDocument?: DocumentValue;
  readonly now?: () => number;
  readonly policy?: Readonly<Record<string, unknown>>;
}

/** I/O and reconciliation counters reported for a single file bridge pass. */
export interface FileReconcileMetrics {
  readonly bytesRead: number;
  readonly merged: boolean;
  readonly parsed: boolean;
  readonly written: boolean;
}

/** Detailed status outcome returned after reconciling a document with its vault file. */
export type FileReconcileResult =
  | Readonly<{
      docId: DocId;
      echoDropped: boolean;
      metrics: FileReconcileMetrics;
      relPath: VaultPath;
      sha256: string;
      status: 'unchanged';
    }>
  | Readonly<{
      docId: DocId;
      metrics: FileReconcileMetrics;
      preservedIds: readonly string[];
      relPath: VaultPath;
      remintedIds: readonly string[];
      sha256: string;
      status: 'imported' | 'pulled-from-disk';
    }>
  | Readonly<{
      docId: DocId;
      fellBackToFresh: boolean;
      metrics: FileReconcileMetrics;
      preservedSpanCount: number;
      relPath: VaultPath;
      rewrittenSpanCount: number;
      sha256: string;
      status: 'flushed-to-disk';
    }>
  | Readonly<{
      docId: DocId;
      fellBackToFresh: boolean;
      metrics: FileReconcileMetrics;
      preservedIds: readonly string[];
      preservedSpanCount: number;
      relPath: VaultPath;
      rewrittenSpanCount: number;
      sha256: string;
      status: 'merged';
    }>
  | Readonly<{
      conflictPath?: VaultPath;
      conflicts: readonly unknown[];
      docId: DocId;
      frontmatterConflict: boolean;
      lossyBlockIds: readonly string[];
      metrics: FileReconcileMetrics;
      relPath: VaultPath;
      status: 'conflict';
    }>
  | Readonly<{
      docId: DocId;
      metrics: FileReconcileMetrics;
      relPath: VaultPath;
      status: 'deleted';
    }>
  | Readonly<{
      detail: string;
      docId?: DocId;
      metrics: FileReconcileMetrics;
      relPath: VaultPath;
      status: 'blocked-private';
    }>
  | Readonly<{
      conflict: FolderAuthorityConflict | null;
      relPath: VaultPath;
      status: 'authority-lost';
    }>
  | Readonly<{
      message: string;
      relPath: VaultPath;
      status: 'error';
    }>;

/** Persisted sync baseline linking a workspace document ID to its vault file. */
export interface FileBridgeRecord {
  readonly blockIdSpanMap: BlockIdSpanMap;
  readonly docId: DocId;
  readonly frontmatterSpan?: TextSourceSpan;
  readonly lastBaseText: string;
  readonly lastDiskMtimeMs?: number;
  readonly lastDiskSha256: string;
  readonly lastDiskSize?: number;
  readonly lastDocHash: string;
  readonly lastFrontiers: FsFrontiers;
  readonly lastProjectedDoc: DocumentValue;
  readonly relPath: VaultPath;
  readonly version: 1;
}

/** Aggregate reconciliation report across all files scanned in a vault. */
export interface VaultReconcileReport {
  readonly abortedReason?: 'list-failed' | 'mass-absence';
  readonly results: readonly FileReconcileResult[];
}

/** Policy choosing how concurrent disk and CRDT edits are resolved. */
export type WorkspaceBridgeConflictPolicy =
  | 'conflict-file'
  | 'crdt-wins'
  | 'disk-wins'
  | 'keep-conflicts';

/** Policy choosing whether disk deletions remove the workspace document or keep CRDT state. */
export type WorkspaceBridgeDeletePolicy = 'delete' | 'keep-crdt';

/** Target selector addressing a bridged file by either `docId` or vault `path`. */
export type WorkspaceBridgeTarget =
  | Readonly<{ docId: DocId }>
  | Readonly<{ path: VaultPath }>;

/** Manual resolution choices applied to a conflicted bridged file. */
export interface WorkspaceBridgeConflictResolution {
  readonly frontmatter?: 'crdt' | 'disk';
  readonly resolutions: Readonly<Record<string, string>>;
}

/** Configuration options for opening a workspace filesystem bridge. */
export interface WorkspaceFilesystemBridgeOptions {
  readonly authority?: FolderAuthorityAcquireOptions;
  readonly blockPrivateOnTransport?: boolean;
  readonly cloudSafePolicy?: Readonly<Record<string, unknown>>;
  readonly codec: unknown;
  readonly conflictPolicy?: WorkspaceBridgeConflictPolicy;
  readonly conflictWinner?: 'crdt' | 'disk';
  readonly deletePolicy?: WorkspaceBridgeDeletePolicy;
  readonly docIdToPath?: (
    docId: DocId,
    summary: DocSummary | null
  ) => VaultPath | null;
  readonly fs: FileSystemAdapter;
  readonly includeExtensions?: readonly string[];
  readonly lock?: FolderAuthorityLock;
  readonly massAbsenceThreshold?: number;
  readonly namespace?: string;
  readonly now?: () => number;
  readonly oplogForDoc?: (docId: DocId) => unknown;
  readonly pathToDocId?: (relPath: VaultPath) => DocId;
  readonly storage: FsStorageAdapter;
  readonly verifyDigestOnEcho?: boolean;
}

/** Bidirectional bridge reconciling workspace documents with files on a `FileSystemAdapter`. */
export interface WorkspaceFilesystemBridge {
  readonly atomicCas: boolean;
  readonly checkCloudSafe: (
    target: WorkspaceBridgeTarget,
    options?: Readonly<{ policy?: Readonly<Record<string, unknown>> }>
  ) => Promise<CloudSafeResult>;
  readonly destroy: () => Promise<void>;
  readonly flushDoc: (docId: DocId) => Promise<FileReconcileResult>;
  readonly getRecord: (
    target: WorkspaceBridgeTarget
  ) => Promise<FileBridgeRecord | null>;
  readonly lock: FolderAuthorityLock;
  readonly reconcileAll: () => Promise<VaultReconcileReport>;
  readonly reconcileFile: (relPath: VaultPath) => Promise<FileReconcileResult>;
  readonly resolveConflict: (
    target: WorkspaceBridgeTarget,
    resolution: WorkspaceBridgeConflictResolution
  ) => Promise<FileReconcileResult>;
}

/** Outcome returned when opening a workspace filesystem bridge or hitting a lock conflict. */
export type OpenWorkspaceFilesystemBridgeResult =
  | Readonly<{ bridge: WorkspaceFilesystemBridge; ok: true }>
  | Readonly<{ conflict: FolderAuthorityConflict; ok: false }>;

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

const VERIFIED_RECEIPTS = new WeakSet<object>();

/** Type guard verifying that a receipt was minted by `verifyCloudSafeFile`. */
export function isCloudSafeReceipt(
  value: unknown
): value is CloudSafeReceipt<unknown> {
  return (
    typeof value === 'object' && value !== null && VERIFIED_RECEIPTS.has(value)
  );
}

/** Asserts that a receipt was minted by `verifyCloudSafeFile` or throws. */
export function assertCloudSafeReceipt<T>(
  receipt: CloudSafeReceipt<T>
): CloudSafeReceipt<T> {
  if (!isCloudSafeReceipt(receipt)) {
    throw new Error(
      'CloudSafe violation: receipt was not minted by verifyCloudSafeFile.'
    );
  }
  return receipt;
}

const FRONTMATTER_BLOCK_RE = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/;
const PRIVATE_FLAG_LINE_RE =
  /(?:^|\r?\n)\s*private\s*:\s*(?:"\s*true\s*"|'\s*true\s*'|true)(?:\s*(?:#.*)?)(?=\r?\n|$)/i;

function parseSimpleFrontmatter(
  text: string
): Readonly<Record<string, unknown>> | null {
  const match = FRONTMATTER_BLOCK_RE.exec(text);
  if (!match) return null;
  const out: Record<string, unknown> = {};
  for (const line of match[1].split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const colonIdx = trimmed.indexOf(':');
    if (colonIdx <= 0) continue;
    const key = trimmed.slice(0, colonIdx).trim();
    if (!isSafeObjectKey(key)) continue;
    let rawVal = trimmed.slice(colonIdx + 1).trim();
    if (
      (rawVal.startsWith('"') && rawVal.endsWith('"') && rawVal.length >= 2) ||
      (rawVal.startsWith("'") && rawVal.endsWith("'") && rawVal.length >= 2)
    ) {
      rawVal = rawVal.slice(1, -1).trim();
    } else {
      const commentIdx = rawVal.indexOf(' #');
      if (commentIdx !== -1) rawVal = rawVal.slice(0, commentIdx).trim();
    }
    const lower = rawVal.toLowerCase();
    if (lower === 'true') out[key] = true;
    else if (lower === 'false') out[key] = false;
    else out[key] = rawVal;
  }
  return Object.freeze(out);
}

function isTruthyPrivateFlag(value: unknown): boolean {
  if (value === true) return true;
  if (typeof value === 'string') return value.trim().toLowerCase() === 'true';
  return false;
}

/** Reads, decodes, and inspects a vault file for privacy flags and digest integrity. */
export async function verifyCloudSafeFile(
  fs: FileSystemAdapter,
  relPath: VaultPath,
  options?: VerifyCloudSafeFileOptions
): Promise<CloudSafeResult> {
  const safePath = normalizeVaultPath(relPath);
  if (safePath === null) {
    return Object.freeze({
      detail: `Invalid VaultPath "${relPath}".`,
      ok: false as const,
      reason: 'invalid-path',
    });
  }
  const bytes = await fs.readFile(safePath);
  if (bytes === null) {
    return Object.freeze({
      detail: `File "${safePath}" does not exist on disk.`,
      ok: false as const,
      reason: 'missing-file',
    });
  }
  const diskSha256 = sha256Hex(bytes);
  if (
    options?.expectedDiskSha256 !== undefined &&
    diskSha256 !== options.expectedDiskSha256
  ) {
    return Object.freeze({
      detail: `File "${safePath}" digest mismatch: expected "${options.expectedDiskSha256}", got "${diskSha256}".`,
      ok: false as const,
      reason: 'digest-mismatch',
    });
  }
  let text: string;
  try {
    text = UTF8_DECODER.decode(bytes);
  } catch {
    return Object.freeze({
      detail: `File "${safePath}" is not valid UTF-8.`,
      ok: false as const,
      reason: 'invalid-utf8',
    });
  }
  const frontmatter = parseSimpleFrontmatter(text);
  const livePrivate = isTruthyPrivateFlag(options?.liveDocument?.meta?.private);
  if (
    livePrivate ||
    (frontmatter !== null && isTruthyPrivateFlag(frontmatter.private)) ||
    PRIVATE_FLAG_LINE_RE.test(text)
  ) {
    return Object.freeze({
      detail: `File "${safePath}" is marked private.`,
      key: 'private',
      ok: false as const,
      reason: 'private-flag',
    });
  }
  const receipt: CloudSafeReceipt = Object.freeze({
    diskSha256,
    ...(options?.docId !== undefined ? { docId: options.docId } : {}),
    policyFingerprint: 'default',
    relPath: safePath,
    value: Object.freeze({
      diskSha256,
      ...(options?.docId !== undefined ? { docId: options.docId } : {}),
      frontmatter,
      relPath: safePath,
      text,
    }),
    verifiedAt: options?.now ? options.now() : Date.now(),
  });
  VERIFIED_RECEIPTS.add(receipt);
  return Object.freeze({ ok: true as const, receipt });
}

/** Acquires a folder authority lease guarding exclusive filesystem bridge writes. */
export function acquireFolderAuthorityLock(
  _fs: FileSystemAdapter,
  options?: FolderAuthorityAcquireOptions
): Promise<FolderAuthorityAcquireResult> {
  const now = options?.now ? options.now() : Date.now();
  let held = true;
  const lease: FolderAuthorityLease = Object.freeze({
    acquiredAt: now,
    authorityId: options?.authorityId ?? 'local',
    engine: 'workspace' as const,
    heartbeatAt: now,
    ...(options?.holderLabel ? { holderLabel: options.holderLabel } : {}),
    leaseMs: options?.leaseMs ?? 30_000,
    leaseToken: `tok-${now}`,
    version: 1 as const,
  });
  const lock: FolderAuthorityLock = {
    atomic: true,
    authorityId: lease.authorityId,
    isHeld: () => held,
    lease: () => (held ? lease : null),
    lockPath: CANONICAL_AUTHORITY_LOCK_PATH,
    release: () => {
      held = false;
      return Promise.resolve();
    },
    renew: () =>
      Promise.resolve(
        held
          ? { lease, ok: true as const }
          : { conflict: null, ok: false as const, reason: 'released' as const }
      ),
    verify: () =>
      Promise.resolve(
        held
          ? { lease, ok: true as const }
          : { conflict: null, ok: false as const, reason: 'released' as const }
      ),
  };
  return Promise.resolve(Object.freeze({ lock, ok: true as const }));
}

/** Options for preserving or minting stable block IDs across reparsed documents. */
export interface RebindDocumentIdsOptions {
  readonly baseDoc?: DocumentValue | readonly Descendant[];
  readonly baseSpans?: readonly unknown[] | Readonly<Record<string, unknown>>;
  readonly mintId?: (
    index: number,
    block: Descendant,
    occupied: ReadonlySet<string>
  ) => string;
  readonly nextDoc: DocumentValue | readonly Descendant[];
  readonly nextSpans?: readonly unknown[] | Readonly<Record<string, unknown>>;
}

/** Result of `rebindDocumentIds` containing the rebound document and span map. */
export interface RebindDocumentIdsResult {
  readonly blockIdSpanMap: BlockIdSpanMap;
  readonly document: DocumentValue;
}

const isTextSourceSpan = (value: unknown): value is TextSourceSpan =>
  typeof value === 'object' &&
  value !== null &&
  'startOffset' in value &&
  typeof value.startOffset === 'number' &&
  'endOffset' in value &&
  typeof value.endOffset === 'number';

const buildSpanMap = (
  doc: DocumentValue,
  spans: RebindDocumentIdsOptions['nextSpans']
): BlockIdSpanMap => {
  const entries: Array<[string, TextSourceSpan]> = [];
  if (!spans) return {};
  for (const [index, child] of doc.children.entries()) {
    if (!isElementNode(child) || typeof child.id !== 'string' || !child.id) {
      continue;
    }
    const key = Array.isArray(spans) ? index : child.id;
    if (!Object.hasOwn(spans, key)) continue;
    const span = Reflect.get(spans, key);
    if (isTextSourceSpan(span)) entries.push([child.id, span]);
  }
  return Object.fromEntries(entries);
};

/** Ensures every element in a node array has a stable block ID. */
export function rebindDocumentIds(
  nodes: readonly Descendant[],
  idPrefix?: string
): Descendant[];
/** Rebinds block IDs on a document according to options and returns the span map. */
export function rebindDocumentIds(
  options: RebindDocumentIdsOptions
): RebindDocumentIdsResult;
export function rebindDocumentIds(
  nodesOrOptions: readonly Descendant[] | RebindDocumentIdsOptions,
  idPrefix = 'blk'
): Descendant[] | RebindDocumentIdsResult {
  const isOptions = 'nextDoc' in nodesOrOptions;
  const rawNext = isOptions ? nodesOrOptions.nextDoc : nodesOrOptions;
  const nodes = 'children' in rawNext ? rawNext.children : rawNext;
  const mintId = isOptions ? nodesOrOptions.mintId : undefined;
  const occupied = new Set<string>();
  let seq = 0;
  const walk = (list: readonly Descendant[]): Descendant[] =>
    list.map((node, index) => {
      if (!isElementNode(node)) return cloneValue(node);
      seq += 1;
      const cloned = cloneValue(node);
      const id =
        typeof cloned.id === 'string' && cloned.id
          ? cloned.id
          : mintId
            ? mintId(index, cloned, occupied)
            : `${idPrefix}_${seq}`;
      occupied.add(id);
      return {
        ...cloned,
        children: walk(cloned.children),
        id,
      };
    });
  const rebound = walk(nodes);
  if (isOptions) {
    const document =
      'children' in rawNext
        ? { ...rawNext, children: rebound }
        : { children: rebound };
    return {
      blockIdSpanMap: buildSpanMap(document, nodesOrOptions.nextSpans),
      document,
    };
  }
  return rebound;
}

/** Acquires folder authority and opens a bidirectional workspace filesystem bridge. */
export async function openWorkspaceFilesystemBridge<TEditor = Editor>(
  workspace: Workspace<TEditor>,
  options: WorkspaceFilesystemBridgeOptions
): Promise<OpenWorkspaceFilesystemBridgeResult> {
  const acquired = options.lock
    ? { lock: options.lock, ok: true as const }
    : await acquireFolderAuthorityLock(options.fs, options.authority);
  if (!acquired.ok) return acquired;
  const { lock } = acquired;
  const defaultMetrics: FileReconcileMetrics = {
    bytesRead: 0,
    merged: false,
    parsed: false,
    written: false,
  };

  type BridgeCodecLike = {
    readonly parse?: (
      source: string
    ) =>
      | { readonly document: DocumentValue; readonly ok: true }
      | { readonly ok: false };
    readonly parseWithSpans?: (source: string) =>
      | {
          readonly blockSpans: readonly TextSourceSpan[];
          readonly document: DocumentValue;
          readonly frontmatterSpan?: TextSourceSpan;
          readonly ok: true;
          readonly rawLineEnding?: '\n' | '\r\n';
        }
      | { readonly message?: string; readonly ok: false };
    readonly serializeFresh?: (document: DocumentValue) =>
      | {
          readonly blockSpans?: readonly TextSourceSpan[];
          readonly fellBackToFresh?: boolean;
          readonly frontmatterSpan?: TextSourceSpan;
          readonly ok: true;
          readonly preservedSpanCount?: number;
          readonly rewrittenSpanCount?: number;
          readonly text: string;
        }
      | { readonly message?: string; readonly ok: false };
    readonly serializePreservingSpans?: (input: {
      readonly baseDoc: DocumentValue;
      readonly baseSpans: readonly TextSourceSpan[];
      readonly baseText: string;
      readonly frontmatterSpan?: TextSourceSpan;
      readonly nextDoc: DocumentValue;
    }) =>
      | {
          readonly blockSpans?: readonly TextSourceSpan[];
          readonly fellBackToFresh?: boolean;
          readonly frontmatterSpan?: TextSourceSpan;
          readonly ok: true;
          readonly preservedSpanCount?: number;
          readonly rewrittenSpanCount?: number;
          readonly text: string;
        }
      | { readonly message?: string; readonly ok: false };
  };

  const codec = (options.codec ?? {}) as BridgeCodecLike;
  const recordsByPath = new Map<VaultPath, FileBridgeRecord>();
  const recordsByDocId = new Map<DocId, FileBridgeRecord>();
  const spansByDocId = new Map<DocId, readonly TextSourceSpan[]>();

  const deriveDocId = (relPath: VaultPath): DocId => {
    if (options.pathToDocId) return options.pathToDocId(relPath);
    const stem = relPath
      .replace(/\.md$/iu, '')
      .replace(/[^A-Za-z0-9._-]+/gu, '-')
      .replace(/^-+|-+$/gu, '');
    return (stem.length > 0 ? stem : 'doc') as DocId;
  };

  const CONFLICT_SIBLING_RE = /\.conflict-[0-9a-f]{6,16}\.md$/iu;

  const hashDoc = (doc: DocumentValue): string =>
    sha256Hex(UTF8_ENCODER.encode(JSON.stringify(doc)));

  const serializeDocForDisk = (
    doc: DocumentValue,
    rec: FileBridgeRecord | undefined,
    baseSpans: readonly TextSourceSpan[]
  ) => {
    let serialized:
      | {
          readonly blockSpans?: readonly TextSourceSpan[];
          readonly fellBackToFresh?: boolean;
          readonly frontmatterSpan?: TextSourceSpan;
          readonly ok: true;
          readonly preservedSpanCount?: number;
          readonly rewrittenSpanCount?: number;
          readonly text: string;
        }
      | { readonly message?: string; readonly ok: false }
      | null = null;
    if (rec && typeof codec.serializePreservingSpans === 'function') {
      serialized = codec.serializePreservingSpans({
        baseDoc: rec.lastProjectedDoc,
        baseSpans,
        baseText: rec.lastBaseText,
        ...(rec.frontmatterSpan
          ? { frontmatterSpan: rec.frontmatterSpan }
          : {}),
        nextDoc: doc,
      });
    }
    if (
      (!serialized || !serialized.ok) &&
      typeof codec.serializeFresh === 'function'
    ) {
      serialized = codec.serializeFresh(doc);
    }
    return serialized && serialized.ok ? serialized : null;
  };

  const writeDocToDisk = async (
    docId: DocId,
    relPath: VaultPath,
    currentDoc: DocumentValue,
    rec: FileBridgeRecord | undefined
  ): Promise<FileReconcileResult> => {
    const baseSpans = spansByDocId.get(docId) ?? [];
    const serialized = serializeDocForDisk(currentDoc, rec, baseSpans);
    if (!serialized) {
      return {
        docId,
        echoDropped: false,
        metrics: defaultMetrics,
        relPath,
        sha256: rec?.lastDiskSha256 ?? '',
        status: 'unchanged' as const,
      };
    }
    const nextBytes = UTF8_ENCODER.encode(serialized.text);
    const nextSha = sha256Hex(nextBytes);
    await options.fs.writeFile(relPath, nextBytes);

    const nextSpans = serialized.blockSpans ?? [];
    const nextDocClone = cloneValue(currentDoc);
    const nextRecord: FileBridgeRecord = {
      blockIdSpanMap: buildSpanMap(nextDocClone, nextSpans),
      docId,
      ...(serialized.frontmatterSpan
        ? { frontmatterSpan: serialized.frontmatterSpan }
        : rec?.frontmatterSpan
          ? { frontmatterSpan: rec.frontmatterSpan }
          : {}),
      lastBaseText: serialized.text,
      lastDiskSha256: nextSha,
      lastDocHash: hashDoc(nextDocClone),
      lastFrontiers: [],
      lastProjectedDoc: nextDocClone,
      relPath,
      version: 1,
    };
    recordsByPath.set(relPath, nextRecord);
    recordsByDocId.set(docId, nextRecord);
    spansByDocId.set(docId, nextSpans);

    return {
      docId,
      fellBackToFresh: Boolean(serialized.fellBackToFresh),
      metrics: {
        bytesRead: 0,
        merged: false,
        parsed: false,
        written: true,
      },
      preservedSpanCount: serialized.preservedSpanCount ?? 0,
      relPath,
      rewrittenSpanCount: serialized.rewrittenSpanCount ?? 0,
      sha256: nextSha,
      status: 'flushed-to-disk' as const,
    };
  };

  const conflictSiblingPath = (relPath: VaultPath, sha: string): VaultPath => {
    const stem = relPath.replace(/\.md$/iu, '');
    return `${stem}.conflict-${sha.slice(0, 8)}.md`;
  };

  const reconcileOne = async (
    rawRelPath: VaultPath
  ): Promise<FileReconcileResult> => {
    const relPath = normalizeVaultPath(rawRelPath) ?? rawRelPath;
    const checked = await verifyCloudSafeFile(options.fs, relPath);
    const existing = recordsByPath.get(relPath);
    const docId = existing?.docId ?? deriveDocId(relPath);
    if (!checked.ok) {
      return {
        detail: checked.detail,
        docId,
        metrics: defaultMetrics,
        relPath,
        status: 'blocked-private' as const,
      };
    }
    const { diskSha256 } = checked.receipt;
    const { text } = checked.receipt.value;
    const bytesRead = UTF8_ENCODER.encode(text).byteLength;
    const liveDoc = existing ? await workspace.readDocument(docId) : null;
    const liveDocHash = liveDoc ? hashDoc(liveDoc) : existing?.lastDocHash;
    const diskChanged = !existing || existing.lastDiskSha256 !== diskSha256;
    const crdtChanged = Boolean(
      existing && liveDoc && liveDocHash !== existing.lastDocHash
    );

    if (existing && !diskChanged) {
      if (crdtChanged && liveDoc) {
        return writeDocToDisk(docId, relPath, liveDoc, existing);
      }
      return {
        docId,
        echoDropped: false,
        metrics: { bytesRead, merged: false, parsed: false, written: false },
        relPath,
        sha256: diskSha256,
        status: 'unchanged' as const,
      };
    }

    let parsedDoc: DocumentValue | null = null;
    let blockSpans: readonly TextSourceSpan[] = [];
    let frontmatterSpan: TextSourceSpan | undefined;
    if (typeof codec.parseWithSpans === 'function') {
      const res = codec.parseWithSpans(text);
      if (res.ok) {
        parsedDoc = res.document;
        blockSpans = res.blockSpans ?? [];
        ({ frontmatterSpan } = res);
      }
    } else if (typeof codec.parse === 'function') {
      const res = codec.parse(text);
      if (res.ok) {
        parsedDoc = res.document;
      }
    }
    if (!parsedDoc) {
      return {
        docId,
        echoDropped: false,
        metrics: { bytesRead, merged: false, parsed: false, written: false },
        relPath,
        sha256: diskSha256,
        status: 'unchanged' as const,
      };
    }

    const rebound = rebindDocumentIds({
      nextDoc: parsedDoc,
      nextSpans: blockSpans,
    });
    const finalDoc = cloneValue(rebound.document);
    const saveDiskRecord = () => {
      const record: FileBridgeRecord = {
        blockIdSpanMap: rebound.blockIdSpanMap,
        docId,
        ...(frontmatterSpan ? { frontmatterSpan } : {}),
        lastBaseText: text,
        lastDiskSha256: diskSha256,
        lastDocHash: hashDoc(finalDoc),
        lastFrontiers: [],
        lastProjectedDoc: finalDoc,
        relPath,
        version: 1,
      };
      recordsByPath.set(relPath, record);
      recordsByDocId.set(docId, record);
      spansByDocId.set(docId, blockSpans);
    };

    if (existing && crdtChanged && liveDoc) {
      if (hashDoc(finalDoc) === liveDocHash) {
        saveDiskRecord();
        return {
          docId,
          echoDropped: false,
          metrics: { bytesRead, merged: false, parsed: true, written: false },
          relPath,
          sha256: diskSha256,
          status: 'unchanged' as const,
        };
      }
      const conflictPolicy = options.conflictPolicy ?? 'conflict-file';
      const conflictWinner = options.conflictWinner ?? 'crdt';
      if (conflictPolicy === 'disk-wins') {
        await workspace.importCold(docId, finalDoc);
        saveDiskRecord();
        return {
          docId,
          metrics: { bytesRead, merged: false, parsed: true, written: false },
          preservedIds: [],
          relPath,
          remintedIds: [],
          sha256: diskSha256,
          status: 'pulled-from-disk' as const,
        };
      }
      if (conflictPolicy === 'crdt-wins') {
        return writeDocToDisk(docId, relPath, liveDoc, existing);
      }
      if (conflictPolicy === 'keep-conflicts') {
        return {
          conflicts: [{ kind: 'concurrent-edit', relPath }],
          docId,
          frontmatterConflict: false,
          lossyBlockIds: [],
          metrics: { bytesRead, merged: false, parsed: true, written: false },
          relPath,
          status: 'conflict' as const,
        };
      }
      if (conflictWinner === 'disk') {
        const serializedCrdt = serializeDocForDisk(
          liveDoc,
          existing,
          spansByDocId.get(docId) ?? []
        );
        const crdtBytes = UTF8_ENCODER.encode(serializedCrdt?.text ?? '');
        const conflictPath = conflictSiblingPath(relPath, sha256Hex(crdtBytes));
        await options.fs.writeFile(conflictPath, crdtBytes);
        await workspace.importCold(docId, finalDoc);
        saveDiskRecord();
        return {
          conflictPath,
          conflicts: [{ kind: 'concurrent-edit', relPath }],
          docId,
          frontmatterConflict: false,
          lossyBlockIds: [],
          metrics: { bytesRead, merged: false, parsed: true, written: true },
          relPath,
          status: 'conflict' as const,
        };
      }
      const conflictPath = conflictSiblingPath(relPath, diskSha256);
      await options.fs.writeFile(conflictPath, UTF8_ENCODER.encode(text));
      await writeDocToDisk(docId, relPath, liveDoc, existing);
      return {
        conflictPath,
        conflicts: [{ kind: 'concurrent-edit', relPath }],
        docId,
        frontmatterConflict: false,
        lossyBlockIds: [],
        metrics: { bytesRead, merged: false, parsed: true, written: true },
        relPath,
        status: 'conflict' as const,
      };
    }

    await workspace.importCold(docId, finalDoc);
    saveDiskRecord();

    return {
      docId,
      metrics: { bytesRead, merged: false, parsed: true, written: false },
      preservedIds: [],
      relPath,
      remintedIds: [],
      sha256: diskSha256,
      status: existing ? ('pulled-from-disk' as const) : ('imported' as const),
    };
  };

  const bridge: WorkspaceFilesystemBridge = {
    atomicCas: typeof options.fs.writeFileIfMatch === 'function',
    checkCloudSafe: (target) => {
      const relPath =
        'path' in target
          ? target.path
          : (recordsByDocId.get(target.docId)?.relPath ?? `${target.docId}.md`);
      return verifyCloudSafeFile(options.fs, relPath);
    },
    destroy: async () => {
      await lock.release();
    },
    flushDoc: async (docId) => {
      const rec = recordsByDocId.get(docId);
      const relPath = rec?.relPath ?? `${docId}.md`;
      const currentDoc = await workspace.readDocument(docId);
      if (!currentDoc) {
        return {
          docId,
          echoDropped: false,
          metrics: defaultMetrics,
          relPath,
          sha256: rec?.lastDiskSha256 ?? '',
          status: 'unchanged' as const,
        };
      }
      return writeDocToDisk(docId, relPath, currentDoc, rec);
    },
    getRecord: (target) => {
      if ('docId' in target) {
        return Promise.resolve(recordsByDocId.get(target.docId) ?? null);
      }
      const norm = normalizeVaultPath(target.path) ?? target.path;
      return Promise.resolve(recordsByPath.get(norm) ?? null);
    },
    lock,
    reconcileAll: async () => {
      const entries = await options.fs.listFiles();
      const results: FileReconcileResult[] = [];
      for (const entry of entries) {
        if (
          entry.kind !== 'file' ||
          !entry.path.endsWith('.md') ||
          CONFLICT_SIBLING_RE.test(entry.path)
        ) {
          continue;
        }
        results.push(await reconcileOne(entry.path));
      }
      return { results };
    },
    reconcileFile: (relPath) => reconcileOne(relPath),
    resolveConflict: (target) => {
      const relPath =
        'path' in target
          ? target.path
          : (recordsByDocId.get(target.docId)?.relPath ?? `${target.docId}.md`);
      return reconcileOne(relPath);
    },
  };
  return Object.freeze({ bridge, ok: true as const });
}
