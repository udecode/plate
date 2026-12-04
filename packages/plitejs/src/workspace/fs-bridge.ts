import { computeThreeWayBranchMerge } from '../core/branch-merge';
import {
  type DocumentChange,
  documentChangeBetween,
} from '../core/change/document-change';
import { cloneJson, isRecord, jsonEqual } from '../core/change/json';
import { applyV4Steps } from '../core/change/v4/apply';
import { extractV4Between } from '../core/change/v4/extract';
import type { EditorRuntimeCarrier } from '../core/editor-runtime';
import {
  getValueRecords,
  preserveValueRecords,
  showsValueRecords,
  showValueRecords,
  withValueRecords,
} from '../core/record-store';
import { getRegisteredSetValuedResolver } from '../core/schema-compiler/properties';
import type {
  EditorBranchConflict,
  EditorBranchConflictChoice,
} from '../interfaces/branch';
import type {
  BlockIdSpanMap,
  ParsedBlockSpan,
  TextSourceSpan,
  WorkspaceDocumentCodec,
} from '../interfaces/bridge';
import type { Editor, EditorDocumentValue } from '../interfaces/editor';
import {
  frontiersEqualWire,
  type Frontiers,
  normalizeFrontiersWire,
} from '../sync/wire/coordinates';
import { isPlainObject } from '../sync/wire/json';
import { sha256HexSync } from '../sync/wire/sha256';
import type { StorageAdapter, StorageKey } from '../sync/wire/storage-adapter';
import {
  acquireFolderAuthorityLock,
  type FolderAuthorityAcquireOptions,
  type FolderAuthorityConflict,
  type FolderAuthorityLock,
  isLockBoundToFileSystem,
} from './authority-lock';
import {
  type CloudSafeFilePayload,
  type CloudSafePolicy,
  type CloudSafeResult,
  inspectDocumentMetaCloudSafe,
  inspectFrontmatterCloudSafe,
  verifyCloudSafeFile,
} from './frontmatter-cloud-safe';
import {
  type FileSystemAdapter,
  normalizeVaultPath,
  type VaultPath,
} from './fs-adapter';
import { rebindDocumentIds } from './rebind-ids';
import type { DocId, DocSummary, Workspace } from './types';
import { parseDocId } from './url';
import { getWorkspaceBridgePort } from './workspace';

const UTF8_ENCODER = new TextEncoder();
// Preserve leading UTF-8 BOM (`\uFEFF`) so span-preserving writes never strip BOM bytes.
const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const UTF8_JSON_DECODER = new TextDecoder('utf-8', { fatal: true });
const MARKDOWN_FRONTMATTER_KEY = 'markdown.frontmatter';
const CONFLICT_FILE_PATTERN = /\.conflict-[0-9a-f]{6,16}\.[^./]+$/i;
const IGNORED_PATH_PREFIXES = ['.git/', '.obsidian/', '.workspace/'] as const;
const MAX_CAS_RETRIES = 3;

/** Structural handle for an optional `#7 LocalOplog` bound to a document. */
export type WorkspaceOplogHandle = Readonly<{
  commit: (change: DocumentChange) => unknown;
  document: () => EditorDocumentValue;
  flush: () => Promise<void>;
  frontiers: () => Frontiers;
}>;

/** Rebuildable per-file bridge checkpoint persisted in `StorageAdapter`. */
export type FileBridgeRecord = Readonly<{
  blockIdSpanMap: BlockIdSpanMap;
  docId: DocId;
  frontmatterSpan?: TextSourceSpan;
  lastBaseText: string;
  /** Canonical SHA-256 of the last settled CRDT document projection. */
  lastDocHash: string;
  lastDiskMtimeMs?: number;
  lastDiskSha256: string;
  lastDiskSize?: number;
  lastFrontiers: Frontiers;
  /** Markdown-owned projection (primary root + frontmatter) at the last settled checkpoint. */
  lastProjectedDoc: EditorDocumentValue;
  relPath: VaultPath;
  version: 1;
}>;

/** Crash-recovery write-ahead intent persisted before mutating disk or CRDT. */
type PendingBridgeIntent = Readonly<{
  baseDoc?: EditorDocumentValue | null;
  direction: 'first-export' | 'flush' | 'merge' | 'pull';
  docId: DocId;
  expectedDiskSha256: string | null;
  relPath: VaultPath;
  targetDiskSha256?: string;
  targetDoc?: EditorDocumentValue;
  targetDocHash?: string;
  targetSyncTransport?: boolean;
  version: 1;
}>;

/** Stored unresolved conflict state for `'keep-conflicts'` policy. */
type StoredPendingConflict = Readonly<{
  baseDoc: EditorDocumentValue;
  conflicts: readonly EditorBranchConflict[];
  crdtDoc: EditorDocumentValue;
  diskDoc: EditorDocumentValue;
  diskSha256: string;
  diskText: string;
  docId: DocId;
  frontmatterConflict: boolean;
  relPath: VaultPath;
  version: 1;
}>;

/** Policy governing concurrent same-span disk-vs-CRDT conflicts. */
export type WorkspaceBridgeConflictPolicy =
  | 'conflict-file'
  | 'crdt-wins'
  | 'disk-wins'
  | 'keep-conflicts';

/** Policy governing missing disk files for previously bridged documents. */
export type WorkspaceBridgeDeletePolicy = 'delete' | 'keep-crdt';

/** Unambiguous target selector for `checkCloudSafe`, `getRecord`, and `resolveConflict`. */
export type WorkspaceBridgeTarget =
  | Readonly<{ docId: DocId }>
  | Readonly<{ path: string | VaultPath }>;

/** Observable work-accounting telemetry for honest echo/reconcile verification. */
export type FileReconcileMetrics = Readonly<{
  bytesRead: number;
  merged: boolean;
  parsed: boolean;
  written: boolean;
}>;

/** Discriminated result of reconciling or flushing one vault file. */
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
      conflicts: readonly EditorBranchConflict[];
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

/** Aggregate report returned by `WorkspaceFilesystemBridge.reconcileAll()`. */
export type VaultReconcileReport = Readonly<{
  abortedReason?: 'list-failed' | 'mass-absence';
  results: readonly FileReconcileResult[];
}>;

/** Resolution inputs for `WorkspaceFilesystemBridge.resolveConflict`. */
export type WorkspaceBridgeConflictResolution = Readonly<{
  frontmatter?: 'crdt' | 'disk';
  resolutions: Readonly<Record<string, EditorBranchConflictChoice>>;
}>;

/** Configuration options for `openWorkspaceFilesystemBridge`. */
export type WorkspaceFilesystemBridgeOptions<
  TEditor extends EditorRuntimeCarrier = Editor,
> = Readonly<{
  authority?: FolderAuthorityAcquireOptions;
  /**
   * When `true` (default), files failing `CloudSafe` are never pushed over a
   * transport-backed workspace (imported local-only or blocked when `blockPrivateFiles` is set).
   */
  blockPrivateOnTransport?: boolean;
  cloudSafePolicy?: CloudSafePolicy;
  codec: WorkspaceDocumentCodec;
  conflictPolicy?: WorkspaceBridgeConflictPolicy;
  /** Winner kept on `relPath` under `'conflict-file'` policy (default `'crdt'`). */
  conflictWinner?: 'crdt' | 'disk';
  /** Missing-file behavior (default `'keep-crdt'` so iCloud stubs/unmounts never wipe peers). */
  deletePolicy?: WorkspaceBridgeDeletePolicy;
  /** Maps a newly created workspace `DocId` to its vault path during `flushDoc`. */
  docIdToPath?: (docId: DocId, summary: DocSummary | null) => VaultPath | null;
  fs: FileSystemAdapter;
  /** File extensions managed by the bridge (default `['.md']`). */
  includeExtensions?: readonly string[];
  /** Optional pre-acquired `FolderAuthorityLock` bound to `fs`. */
  lock?: FolderAuthorityLock;
  /** Abort `reconcileAll` if >= this fraction of >=4 tracked files vanish at once (default `0.5`). */
  massAbsenceThreshold?: number;
  namespace?: string;
  now?: () => number;
  /** Optional provider binding a document to its `#7 LocalOplog` authority. */
  oplogForDoc?: (
    docId: DocId
  ) => Promise<WorkspaceOplogHandle | null> | WorkspaceOplogHandle | null;
  /** Maps a `VaultPath` to a valid `DocId` (defaults to collision-free `md-<sha24>`). */
  pathToDocId?: (relPath: VaultPath) => DocId;
  storage: StorageAdapter;
  /** When `false`, matching `(size, mtimeMs)` skips re-reading file bytes for echo detection (default `true`). */
  verifyDigestOnEcho?: boolean;
  workspace: Workspace<TEditor>;
}>;

/** Live filesystem-to-workspace bridge managing lossless 3-way Markdown reconciliation. */
export type WorkspaceFilesystemBridge = Readonly<{
  /** True when the underlying `FileSystemAdapter` supports atomic CAS writes. */
  readonly atomicCas: boolean;
  checkCloudSafe: (
    target: WorkspaceBridgeTarget,
    options?: Readonly<{ policy?: CloudSafePolicy }>
  ) => Promise<CloudSafeResult<CloudSafeFilePayload>>;
  destroy: () => Promise<void>;
  flushDoc: (docId: DocId) => Promise<FileReconcileResult>;
  getRecord: (
    target: WorkspaceBridgeTarget
  ) => Promise<FileBridgeRecord | null>;
  readonly lock: FolderAuthorityLock;
  reconcileAll: () => Promise<VaultReconcileReport>;
  reconcileFile: (relPath: string | VaultPath) => Promise<FileReconcileResult>;
  resolveConflict: (
    target: WorkspaceBridgeTarget,
    resolution: WorkspaceBridgeConflictResolution
  ) => Promise<FileReconcileResult>;
}>;

/** Result of `openWorkspaceFilesystemBridge`. */
export type OpenWorkspaceFilesystemBridgeResult =
  | Readonly<{ bridge: WorkspaceFilesystemBridge; ok: true }>
  | Readonly<{ conflict: FolderAuthorityConflict; ok: false }>;

const defaultPathToDocId = (relPath: VaultPath): DocId =>
  `md-${sha256HexSync(relPath).slice(0, 24)}` as DocId;

const defaultDocIdToPath = (docId: DocId): VaultPath | null =>
  normalizeVaultPath(`${docId}.md`);

const isIgnoredVaultFile = (
  relPath: VaultPath,
  extensions: readonly string[]
): boolean => {
  for (const prefix of IGNORED_PATH_PREFIXES) {
    if (relPath.startsWith(prefix)) return true;
  }
  const base = relPath.split('/').at(-1) ?? relPath;

  if (
    base.startsWith('.') ||
    base.endsWith('.tmp') ||
    base.endsWith('.bak') ||
    base.endsWith('.icloud') ||
    CONFLICT_FILE_PATTERN.test(base)
  ) {
    return true;
  }
  const lower = base.toLowerCase();

  return !extensions.some((ext) => lower.endsWith(ext));
};

const makeConflictSiblingPath = (
  relPath: VaultPath,
  shortHash: string
): VaultPath => {
  const lastSlash = relPath.lastIndexOf('/');
  const dir = lastSlash === -1 ? '' : relPath.slice(0, lastSlash + 1);
  const base = lastSlash === -1 ? relPath : relPath.slice(lastSlash + 1);
  const dot = base.lastIndexOf('.');
  const stem = dot > 0 ? base.slice(0, dot) : base;
  const ext = dot > 0 ? base.slice(dot) : '.md';
  const candidate = normalizeVaultPath(
    `${dir}${stem}.conflict-${shortHash.slice(0, 8)}${ext}`
  );

  if (!candidate) {
    throw new RangeError(
      `Cannot derive conflict sibling path for "${relPath}".`
    );
  }

  return candidate;
};

const icloudStubPathFor = (relPath: VaultPath): VaultPath | null => {
  const lastSlash = relPath.lastIndexOf('/');
  const dir = lastSlash === -1 ? '' : relPath.slice(0, lastSlash + 1);
  const base = lastSlash === -1 ? relPath : relPath.slice(lastSlash + 1);

  return normalizeVaultPath(`${dir}.${base}.icloud`);
};

const canonicalDocProjection = (
  doc: EditorDocumentValue
): EditorDocumentValue => {
  const fm = doc.meta?.[MARKDOWN_FRONTMATTER_KEY];

  return {
    children: cloneJson(doc.children),
    ...(fm !== undefined
      ? { meta: { [MARKDOWN_FRONTMATTER_KEY]: cloneJson(fm) } }
      : {}),
  };
};

const hashDocProjection = (doc: EditorDocumentValue): string =>
  sha256HexSync(JSON.stringify(canonicalDocProjection(doc)));

const getStoredFrontmatter = (doc: EditorDocumentValue): unknown =>
  doc.meta?.[MARKDOWN_FRONTMATTER_KEY];

const withDocumentMeta = (
  source: EditorDocumentValue,
  nextMeta: Record<string, NonNullable<EditorDocumentValue['meta']>[string]>
): EditorDocumentValue => {
  const cloned = cloneJson(source);
  const recordsStore = getValueRecords(source);

  if (Object.keys(nextMeta).length === 0) {
    const { meta: _removed, records, ...rest } = cloned;
    const withoutMeta: EditorDocumentValue =
      records === undefined ? rest : { ...rest, records };

    return showsValueRecords(source)
      ? showValueRecords(withoutMeta, recordsStore)
      : withValueRecords(withoutMeta, recordsStore);
  }

  return showsValueRecords(source)
    ? showValueRecords({ ...cloned, meta: nextMeta }, recordsStore)
    : withValueRecords({ ...cloned, meta: nextMeta }, recordsStore);
};

const applyFrontmatterToDoc = (
  doc: EditorDocumentValue,
  frontmatter: unknown
): EditorDocumentValue => {
  const nextMeta = doc.meta ? cloneJson({ ...doc.meta }) : {};

  if (frontmatter === undefined) {
    delete nextMeta[MARKDOWN_FRONTMATTER_KEY];
  } else {
    nextMeta[MARKDOWN_FRONTMATTER_KEY] = cloneJson(
      frontmatter as NonNullable<EditorDocumentValue['meta']>[string]
    );
  }

  return withDocumentMeta(doc, nextMeta);
};

const overlayMainProjection = (
  liveDoc: EditorDocumentValue,
  nextMainChildren: EditorDocumentValue['children'],
  nextFrontmatter: unknown
): EditorDocumentValue => {
  const cloned = cloneJson(liveDoc);
  const recordsStore = getValueRecords(liveDoc);
  const nextChildren = cloneJson(nextMainChildren);
  const withMain: EditorDocumentValue = showsValueRecords(liveDoc)
    ? showValueRecords({ ...cloned, children: nextChildren }, recordsStore)
    : withValueRecords({ ...cloned, children: nextChildren }, recordsStore);

  return applyFrontmatterToDoc(withMain, nextFrontmatter);
};

const extractBlockEncodedHashes = (
  doc: EditorDocumentValue
): ReadonlyMap<string, string> => {
  const map = new Map<string, string>();

  for (const child of doc.children) {
    if (!isRecord(child)) continue;
    const { id } = child;

    if (typeof id === 'string' && id.length > 0) {
      map.set(id, sha256HexSync(JSON.stringify(child)));
    }
  }

  return map;
};

const findTouchedLossyBlockIds = (
  baseDoc: EditorDocumentValue,
  crdtDoc: EditorDocumentValue,
  baseSpans: BlockIdSpanMap
): readonly string[] => {
  const baseHashes = extractBlockEncodedHashes(baseDoc);
  const crdtHashes = extractBlockEncodedHashes(crdtDoc);
  const touched: string[] = [];

  for (const [blockId, entry] of Object.entries(baseSpans)) {
    if (entry.fidelity !== 'lossy') continue;
    const baseHash = baseHashes.get(blockId);
    const crdtHash = crdtHashes.get(blockId);

    if (baseHash !== crdtHash) {
      touched.push(blockId);
    }
  }

  return Object.freeze(touched);
};

const preserveNonFrontmatterMeta = (
  sourceMeta: EditorDocumentValue['meta'] | undefined,
  targetDoc: EditorDocumentValue,
  frontmatter: unknown
): EditorDocumentValue => {
  const nextMeta: Record<
    string,
    NonNullable<EditorDocumentValue['meta']>[string]
  > = sourceMeta ? cloneJson(sourceMeta) : {};

  if (targetDoc.meta) {
    for (const [k, v] of Object.entries(targetDoc.meta)) {
      if (k !== MARKDOWN_FRONTMATTER_KEY) {
        nextMeta[k] = cloneJson(v);
      }
    }
  }

  if (frontmatter === undefined) {
    delete nextMeta[MARKDOWN_FRONTMATTER_KEY];
  } else {
    nextMeta[MARKDOWN_FRONTMATTER_KEY] = cloneJson(
      frontmatter as NonNullable<EditorDocumentValue['meta']>[string]
    );
  }

  return withDocumentMeta(targetDoc, nextMeta);
};

const decodeJsonRecord = <T>(bytes: Uint8Array | null): T | null => {
  if (!bytes) return null;
  try {
    return JSON.parse(UTF8_JSON_DECODER.decode(bytes)) as T;
  } catch {
    return null;
  }
};

const encodeJsonRecord = (value: unknown): Uint8Array =>
  UTF8_ENCODER.encode(JSON.stringify(value));

const isValidStoredBridgeRecord = (
  value: unknown
): value is FileBridgeRecord => {
  if (!isPlainObject(value)) return false;

  return (
    value.version === 1 &&
    typeof value.relPath === 'string' &&
    typeof value.docId === 'string' &&
    typeof value.lastDiskSha256 === 'string' &&
    typeof value.lastBaseText === 'string' &&
    typeof value.lastDocHash === 'string' &&
    Array.isArray(value.lastFrontiers) &&
    isPlainObject(value.blockIdSpanMap) &&
    isPlainObject(value.lastProjectedDoc)
  );
};

/**
 * Opens a single-authority, crash-safe, span-preserving 3-way filesystem bridge
 * between a plain-file vault (`FileSystemAdapter`) and a `Workspace` (+ optional `#7 LocalOplog`).
 */
export const openWorkspaceFilesystemBridge = async <
  TEditor extends EditorRuntimeCarrier = Editor,
>(
  options: WorkspaceFilesystemBridgeOptions<TEditor>
): Promise<OpenWorkspaceFilesystemBridgeResult> => {
  const { codec, fs, storage, workspace } = options;
  const bridgePort = getWorkspaceBridgePort(workspace);

  if (!bridgePort) {
    throw new TypeError(
      'openWorkspaceFilesystemBridge requires a Workspace created by createWorkspace or openWorkspace.'
    );
  }

  let lock: FolderAuthorityLock;
  let ownsLock = false;

  if (options.lock) {
    if (!isLockBoundToFileSystem(options.lock, fs)) {
      throw new Error(
        'Injected FolderAuthorityLock was not acquired on the same FileSystemAdapter.'
      );
    }
    const verified = await options.lock.verify();

    if (!verified.ok) {
      return Object.freeze({
        conflict:
          verified.conflict ??
          Object.freeze({
            kind: 'foreign-sync-detected' as const,
            sentinels: [
              Object.freeze({
                kind: 'foreign-lock' as const,
                label: `Injected lock is not active (${verified.reason})`,
                path: options.lock.lockPath,
              }),
            ] as const,
          }),
        ok: false,
      });
    }
    ({ lock } = options);
  } else {
    const acquired = await acquireFolderAuthorityLock(fs, options.authority);

    if (!acquired.ok) {
      return acquired;
    }
    ({ lock } = acquired);
    ownsLock = true;
  }

  const namespace = options.namespace?.trim() || 'fs-bridge';
  const conflictPolicy: WorkspaceBridgeConflictPolicy =
    options.conflictPolicy ?? 'conflict-file';
  const conflictWinner: 'crdt' | 'disk' = options.conflictWinner ?? 'crdt';
  const deletePolicy: WorkspaceBridgeDeletePolicy =
    options.deletePolicy ?? 'keep-crdt';
  const blockPrivateOnTransport = options.blockPrivateOnTransport ?? true;
  const verifyDigestOnEcho = options.verifyDigestOnEcho ?? true;
  const massAbsenceThreshold = options.massAbsenceThreshold ?? 0.5;
  const now = options.now ?? (() => Date.now());
  const includeExtensions = (options.includeExtensions ?? ['.md']).map((ext) =>
    ext.toLowerCase()
  );
  const pathToDocId = options.pathToDocId ?? defaultPathToDocId;
  const docIdToPath =
    options.docIdToPath ??
    ((docId: DocId, _summary: DocSummary | null) => defaultDocIdToPath(docId));
  const atomicCas = typeof fs.writeFileIfMatch === 'function';

  if (blockPrivateOnTransport) {
    bridgePort.setCloudSafePolicy(options.cloudSafePolicy);
  }

  let destroyed = false;
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null;

  if (ownsLock) {
    const initialLease = lock.lease();
    const intervalMs = Math.max(
      50,
      Math.floor((initialLease?.leaseMs ?? 30_000) / 3)
    );

    heartbeatTimer = setInterval(() => {
      if (!destroyed) {
        void lock.renew();
      }
    }, intervalMs);
    if (
      typeof heartbeatTimer === 'object' &&
      heartbeatTimer !== null &&
      'unref' in heartbeatTimer &&
      typeof heartbeatTimer.unref === 'function'
    ) {
      heartbeatTimer.unref();
    }
  }

  // Per-path async mutex preventing concurrent reconcile/flush races on the same file.
  const pathQueues = new Map<string, Promise<unknown>>();
  const pendingWriteHashes = new Map<string, Set<string>>();

  const withPathLock = async <T>(
    relPath: VaultPath,
    fn: () => Promise<T>
  ): Promise<T> => {
    const prev = pathQueues.get(relPath) ?? Promise.resolve();
    let releaseNext!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseNext = resolve;
    });
    const chained = prev.then(() => gate);

    pathQueues.set(relPath, chained);
    await prev;
    try {
      return await fn();
    } finally {
      releaseNext();
      if (pathQueues.get(relPath) === chained) {
        pathQueues.delete(relPath);
      }
    }
  };

  const recordKeyForPath = (relPath: VaultPath): StorageKey => [
    namespace,
    'records',
    sha256HexSync(relPath),
  ];

  const docIndexKeyForDocId = (docId: DocId): StorageKey => [
    namespace,
    'doc-to-path',
    docId,
  ];

  const intentKeyForPath = (relPath: VaultPath): StorageKey => [
    namespace,
    'intents',
    sha256HexSync(relPath),
  ];

  const conflictKeyForPath = (relPath: VaultPath): StorageKey => [
    namespace,
    'conflicts',
    sha256HexSync(relPath),
  ];

  const loadRecordByPath = async (
    relPath: VaultPath
  ): Promise<FileBridgeRecord | null> => {
    const raw = decodeJsonRecord<unknown>(
      await storage.load(recordKeyForPath(relPath))
    );

    return isValidStoredBridgeRecord(raw) ? raw : null;
  };

  const loadPathForDocId = async (docId: DocId): Promise<VaultPath | null> => {
    const raw = decodeJsonRecord<Readonly<{ relPath?: string }>>(
      await storage.load(docIndexKeyForDocId(docId))
    );

    return typeof raw?.relPath === 'string'
      ? normalizeVaultPath(raw.relPath)
      : null;
  };

  const saveRecord = async (record: FileBridgeRecord): Promise<void> => {
    await storage.save(
      recordKeyForPath(record.relPath),
      encodeJsonRecord(record)
    );
    await storage.save(
      docIndexKeyForDocId(record.docId),
      encodeJsonRecord({ relPath: record.relPath })
    );
  };

  const deleteRecord = async (
    relPath: VaultPath,
    docId: DocId
  ): Promise<void> => {
    await storage.remove(recordKeyForPath(relPath));
    await storage.remove(docIndexKeyForDocId(docId));
    await storage.remove(conflictKeyForPath(relPath));
  };

  const listAllRecords = async (): Promise<FileBridgeRecord[]> => {
    const chunks = await storage.loadRange([namespace, 'records']);
    const out: FileBridgeRecord[] = [];

    for (const chunk of chunks) {
      const parsed = decodeJsonRecord<unknown>(chunk.data);

      if (isValidStoredBridgeRecord(parsed)) {
        out.push(parsed);
      }
    }

    return out;
  };

  const ensureAuthority = async (
    skipSentinelScan = false
  ): Promise<Awaited<ReturnType<FolderAuthorityLock['verify']>>> => {
    const check = await lock.verify({ skipSentinelScan });

    if (!check.ok) {
      // If we own the lock and it expired uncontested (e.g. laptop sleep or fake-clock jump),
      // atomically reclaim only if the lock on disk still carries our exact leaseToken.
      if (
        ownsLock &&
        check.reason === 'authority-lost' &&
        check.conflict === null
      ) {
        return lock.renew({ reclaimUncontested: true });
      }

      return check;
    }
    const elapsed = now() - check.lease.heartbeatAt;
    const renewThreshold = Math.max(1, Math.floor(check.lease.leaseMs / 3));

    if (elapsed >= renewThreshold) {
      return lock.renew();
    }

    return check;
  };

  const projectMarkdownCheckpoint = (
    liveDoc: EditorDocumentValue,
    diskText: string,
    baseSpans?: BlockIdSpanMap,
    fallbackSpans?: readonly ParsedBlockSpan[]
  ) => {
    const reparsed = codec.parseWithSpans(diskText);

    if (reparsed.ok) {
      const rebound = rebindDocumentIds({
        baseDoc: liveDoc,
        ...(baseSpans ? { baseSpans } : {}),
        nextDoc: reparsed.document,
        nextSpans: reparsed.blockSpans,
      });

      return {
        blockIdSpanMap: rebound.blockIdSpanMap,
        frontmatterSpan: reparsed.frontmatterSpan,
        parsed: true,
        projectedDoc: canonicalDocProjection(rebound.document),
      };
    }

    const fallback = rebindDocumentIds({
      baseDoc: liveDoc,
      ...(baseSpans ? { baseSpans } : {}),
      nextDoc: liveDoc,
      nextSpans: fallbackSpans ?? [],
    });

    return {
      blockIdSpanMap: fallback.blockIdSpanMap,
      frontmatterSpan: undefined,
      parsed: false,
      projectedDoc: canonicalDocProjection(fallback.document),
    };
  };

  const evaluateCloudSafeDual = (
    diskBytes: Uint8Array | null,
    liveDoc: EditorDocumentValue | null
  ): ReturnType<typeof inspectFrontmatterCloudSafe> => {
    if (diskBytes !== null) {
      const diskEval = inspectFrontmatterCloudSafe(
        diskBytes,
        options.cloudSafePolicy
      );

      if (!diskEval.ok) return diskEval;
    }
    if (liveDoc !== null) {
      const liveEval = inspectDocumentMetaCloudSafe(
        liveDoc,
        options.cloudSafePolicy
      );

      if (!liveEval.ok) return liveEval;
    }

    return Object.freeze({ frontmatter: null, ok: true });
  };

  const readUnifiedDocAndFrontiers = async (
    docId: DocId
  ): Promise<
    Readonly<{
      doc: EditorDocumentValue | null;
      frontiers: Frontiers;
      oplog: WorkspaceOplogHandle | null;
      wsDoc: EditorDocumentValue | null;
    }>
  > => {
    const wsDoc = await workspace.readDocument(docId);
    const oplog = options.oplogForDoc ? await options.oplogForDoc(docId) : null;

    if (oplog) {
      const frontiers = normalizeFrontiersWire(oplog.frontiers());

      if (frontiers.length === 0 && wsDoc === null) {
        return { doc: null, frontiers, oplog, wsDoc };
      }
      const rawOplogDoc = oplog.document();
      const doc = preserveNonFrontmatterMeta(
        wsDoc?.meta,
        rawOplogDoc,
        getStoredFrontmatter(wsDoc ?? rawOplogDoc)
      );

      return { doc, frontiers, oplog, wsDoc };
    }

    return { doc: wsDoc, frontiers: Object.freeze([]), oplog: null, wsDoc };
  };

  const commitUnifiedDoc = async (
    docId: DocId,
    prevDoc: EditorDocumentValue | null,
    nextDoc: EditorDocumentValue,
    oplog: WorkspaceOplogHandle | null,
    syncTransport: boolean,
    conflictRelPath?: VaultPath
  ): Promise<
    Readonly<{
      concurrentEditMerged: boolean;
      doc: EditorDocumentValue;
      frontiers: Frontiers;
    }>
  > => {
    const latestState = await readUnifiedDocAndFrontiers(docId);
    const latestDoc = latestState.doc;
    const latestWsDoc = latestState.wsDoc;

    let targetToCommit = preserveValueRecords(nextDoc, cloneJson(nextDoc));
    let concurrentEditMerged = false;

    // If a live CRDT edit landed while disk I/O was awaiting, 3-way merge it onto nextDoc
    // instead of clobbering the newer CRDT edit with a stale pre-await snapshot.
    if (
      prevDoc !== null &&
      latestDoc !== null &&
      !jsonEqual(prevDoc, latestDoc) &&
      !jsonEqual(latestDoc, nextDoc)
    ) {
      const schemaCtx = bridgePort.getSchemaContext(docId);
      const baseMain: EditorDocumentValue = {
        children: cloneJson(prevDoc.children),
      };
      const liveMain: EditorDocumentValue = {
        children: cloneJson(latestDoc.children),
      };
      const bridgeMain: EditorDocumentValue = {
        children: cloneJson(nextDoc.children),
      };
      const liveChange = documentChangeBetween(baseMain, liveMain, {
        isSetValued: schemaCtx.isSetValued,
      });
      const bridgeChange = documentChangeBetween(baseMain, bridgeMain, {
        isSetValued: schemaCtx.isSetValued,
      });
      let mergedChildren = latestDoc.children;

      if (!liveChange.empty && !bridgeChange.empty) {
        const probeStrategy =
          conflictPolicy === 'conflict-file'
            ? 'abort'
            : conflictPolicy === 'disk-wins'
              ? 'branch'
              : 'parent';
        const merged = computeThreeWayBranchMerge({
          base: baseMain,
          branchChanges: [bridgeChange],
          branchHead: bridgeMain,
          gridSpec: schemaCtx.gridSpec,
          isSetValued: schemaCtx.isSetValued,
          parentChanges: [liveChange],
          parentHead: liveMain,
          schema: schemaCtx.compiledSchema,
          strategy: probeStrategy,
          validateDocument: schemaCtx.validateDocument,
        });

        if (merged.kind === 'merged') {
          mergedChildren = merged.document.children;
        } else if (merged.kind === 'conflict' && conflictRelPath) {
          // Under `'conflict-file'`, preserve the colliding disk/bridge edits in a conflict
          // sibling before settling the live CRDT winner so disk edits are never silently lost.
          const losingSer = codec.serializeFresh(nextDoc);

          if (losingSer.ok) {
            await writeConflictSibling(conflictRelPath, losingSer.text);
          }
          const parentMerged = computeThreeWayBranchMerge({
            base: baseMain,
            branchChanges: [bridgeChange],
            branchHead: bridgeMain,
            gridSpec: schemaCtx.gridSpec,
            isSetValued: schemaCtx.isSetValued,
            parentChanges: [liveChange],
            parentHead: liveMain,
            schema: schemaCtx.compiledSchema,
            strategy: 'parent',
            validateDocument: schemaCtx.validateDocument,
          });

          if (parentMerged.kind === 'merged') {
            mergedChildren = parentMerged.document.children;
          }
        }
      } else if (liveChange.empty && !bridgeChange.empty) {
        mergedChildren = nextDoc.children;
      }

      const prevFm = getStoredFrontmatter(prevDoc);
      const liveFm = getStoredFrontmatter(latestDoc);
      const bridgeFm = getStoredFrontmatter(nextDoc);
      const resolvedFm = !jsonEqual(prevFm, liveFm) ? liveFm : bridgeFm;

      targetToCommit = preserveNonFrontmatterMeta(
        latestDoc.meta,
        overlayMainProjection(latestDoc, mergedChildren, resolvedFm),
        resolvedFm
      );
      concurrentEditMerged = true;
    }

    const effectiveSyncTransport =
      syncTransport &&
      !bridgePort.isTransportBlocked(docId) &&
      (!blockPrivateOnTransport ||
        !bridgePort.hasTransport() ||
        inspectDocumentMetaCloudSafe(targetToCommit, options.cloudSafePolicy)
          .ok);

    if (
      blockPrivateOnTransport &&
      bridgePort.hasTransport() &&
      !inspectDocumentMetaCloudSafe(targetToCommit, options.cloudSafePolicy).ok
    ) {
      bridgePort.setTransportBlocked(docId, true);
    }

    let settledDoc = preserveValueRecords(
      targetToCommit,
      cloneJson(targetToCommit)
    );
    let frontiers: Frontiers = Object.freeze([]);

    if (oplog) {
      const isSetValued =
        getRegisteredSetValuedResolver(oplog) ??
        bridgePort.getSchemaContext(docId).isSetValued;
      const oplogBefore = oplog.document();
      const change = documentChangeBetween(oplogBefore, settledDoc, {
        isSetValued,
      });

      if (!change.empty) {
        oplog.commit(change);
        await oplog.flush();
      }
      // Preserve ALL meta keys alongside oplog body materialization.
      settledDoc = preserveNonFrontmatterMeta(
        targetToCommit.meta,
        oplog.document(),
        getStoredFrontmatter(targetToCommit)
      );
      frontiers = normalizeFrontiersWire(oplog.frontiers());
    }

    const shouldUpdateWorkspace =
      latestWsDoc === null || !jsonEqual(latestWsDoc, settledDoc);

    if (shouldUpdateWorkspace) {
      await workspace.importCold(docId, settledDoc, {
        syncTransport: effectiveSyncTransport,
      });
      await workspace.flush();
    }

    return { concurrentEditMerged, doc: settledDoc, frontiers };
  };

  const atomicWriteDisk = async (
    relPath: VaultPath,
    bytes: Uint8Array,
    expectedDiskSha256: string | null
  ): Promise<
    | Readonly<{ ok: true; sha256: string }>
    | Readonly<{
        conflict?: FolderAuthorityConflict | null;
        ok: false;
        reason: 'authority-lost' | 'cas-mismatch';
      }>
  > => {
    const preAuth = await lock.verify({ skipSentinelScan: true });

    if (!preAuth.ok) {
      return {
        conflict: preAuth.conflict,
        ok: false,
        reason: 'authority-lost',
      };
    }

    const nextSha = sha256HexSync(bytes);
    let pendingSet = pendingWriteHashes.get(relPath);

    if (!pendingSet) {
      pendingSet = new Set();
      pendingWriteHashes.set(relPath, pendingSet);
    }
    pendingSet.add(nextSha);

    try {
      if (fs.writeFileIfMatch) {
        const postAuth = await lock.verify({ skipSentinelScan: true });

        if (!postAuth.ok) {
          return {
            conflict: postAuth.conflict,
            ok: false,
            reason: 'authority-lost',
          };
        }
        const swapped = await fs.writeFileIfMatch(
          relPath,
          bytes,
          expectedDiskSha256
        );

        return swapped
          ? { ok: true, sha256: nextSha }
          : { ok: false, reason: 'cas-mismatch' };
      }

      // Non-CAS adapter fallback: write temp file first, then re-verify lock + current digest
      // immediately before rename so intervening external writes during staging are rejected.
      const beforeBytes = await fs.readFile(relPath);
      const beforeSha = beforeBytes ? sha256HexSync(beforeBytes) : null;

      if (beforeSha !== expectedDiskSha256) {
        return { ok: false, reason: 'cas-mismatch' };
      }

      const suffix = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
      const tmpPath = normalizeVaultPath(
        `.workspace/.tmp-${sha256HexSync(relPath).slice(0, 12)}-${suffix}.tmp`
      ) as VaultPath;

      await fs.writeFile(tmpPath, bytes);
      try {
        const preRenameAuth = await lock.verify({ skipSentinelScan: true });

        if (!preRenameAuth.ok) {
          await fs.deleteFile(tmpPath).catch(() => undefined);

          return {
            conflict: preRenameAuth.conflict,
            ok: false,
            reason: 'authority-lost',
          };
        }
        const recheckBytes = await fs.readFile(relPath);
        const recheckSha = recheckBytes ? sha256HexSync(recheckBytes) : null;

        if (recheckSha !== expectedDiskSha256) {
          await fs.deleteFile(tmpPath).catch(() => undefined);

          return { ok: false, reason: 'cas-mismatch' };
        }
        await fs.rename(tmpPath, relPath);
      } catch (error) {
        await fs.deleteFile(tmpPath).catch(() => undefined);
        throw error;
      }

      return { ok: true, sha256: nextSha };
    } finally {
      pendingSet.delete(nextSha);
      if (pendingSet.size === 0) {
        pendingWriteHashes.delete(relPath);
      }
    }
  };

  const writeConflictSibling = async (
    relPath: VaultPath,
    losingText: string
  ): Promise<VaultPath> => {
    const bytes = UTF8_ENCODER.encode(losingText);
    const shortHash = sha256HexSync(bytes).slice(0, 8);
    const candidate = makeConflictSiblingPath(relPath, shortHash);

    for (let suffix = 0; suffix < 8; suffix += 1) {
      const path =
        suffix === 0
          ? candidate
          : makeConflictSiblingPath(relPath, `${shortHash}${suffix}`);

      if (fs.createFileExclusive) {
        const created = await fs.createFileExclusive(path, bytes);

        if (created) return path;
        const existing = await fs.readFile(path);

        if (existing && sha256HexSync(existing) === sha256HexSync(bytes)) {
          return path;
        }
      } else {
        await fs.writeFile(path, bytes);

        return path;
      }
    }

    return candidate;
  };

  const settlePendingIntentIfAny = async (
    relPath: VaultPath
  ): Promise<void> => {
    const intent = decodeJsonRecord<PendingBridgeIntent>(
      await storage.load(intentKeyForPath(relPath))
    );

    if (!intent || intent.version !== 1) return;

    const [record, diskBytes] = await Promise.all([
      loadRecordByPath(relPath),
      fs.readFile(relPath),
    ]);
    const diskSha = diskBytes ? sha256HexSync(diskBytes) : null;
    const {
      doc: currentDoc,
      frontiers: currentFrontiers,
      oplog,
      wsDoc,
    } = await readUnifiedDocAndFrontiers(intent.docId);

    // Case A: Non-pull disk write ALREADY succeeded before crash (flush, first-export, merge).
    if (
      intent.direction !== 'pull' &&
      diskBytes &&
      intent.targetDiskSha256 !== undefined &&
      diskSha === intent.targetDiskSha256 &&
      intent.targetDoc !== undefined &&
      intent.targetDocHash !== undefined
    ) {
      let checkpointDoc = intent.targetDoc;
      let checkpointDocHash = intent.targetDocHash;
      let settledFrontiers = currentFrontiers;

      if (intent.direction === 'merge') {
        const wsMatches =
          wsDoc !== null && hashDocProjection(wsDoc) === intent.targetDocHash;
        const docMatches =
          currentDoc !== null &&
          hashDocProjection(currentDoc) === intent.targetDocHash;

        if (!wsMatches || !docMatches) {
          // Replay merge against the pre-commit `baseDoc` so any newer live edit made after
          // restart is 3-way merged instead of overwritten back to `intent.targetDoc`.
          const committed = await commitUnifiedDoc(
            intent.docId,
            intent.baseDoc ?? null,
            intent.targetDoc,
            oplog,
            intent.targetSyncTransport ?? true,
            relPath
          );

          settledFrontiers = committed.frontiers;
          if (!committed.concurrentEditMerged) {
            checkpointDoc = committed.doc;
            checkpointDocHash = hashDocProjection(committed.doc);
          }
        }
      }
      // For `flush` and `first-export`, disk already matches `intent.targetDoc`; never revert
      // a newer post-restart CRDT edit — record `lastDocHash = intent.targetDocHash` so the
      // caller's normal Case 1 path flushes any newer CRDT edits to disk immediately.

      const diskText = UTF8_DECODER.decode(diskBytes);
      const checkpoint = projectMarkdownCheckpoint(
        checkpointDoc,
        diskText,
        record?.blockIdSpanMap
      );
      const stat = await fs.stat(relPath);

      await saveRecord({
        blockIdSpanMap: checkpoint.blockIdSpanMap,
        docId: intent.docId,
        ...(checkpoint.frontmatterSpan
          ? { frontmatterSpan: checkpoint.frontmatterSpan }
          : {}),
        lastBaseText: diskText,
        lastDiskMtimeMs: stat?.mtimeMs,
        lastDiskSha256: diskSha,
        lastDiskSize: stat?.size,
        lastDocHash: checkpointDocHash,
        lastFrontiers: settledFrontiers,
        lastProjectedDoc: checkpoint.projectedDoc,
        relPath,
        version: 1,
      });

      await storage.remove(intentKeyForPath(relPath));

      return;
    }

    // Case B: Pull crashed after CRDT/oplog commit but before workspace publish or checkpoint save.
    if (
      intent.direction === 'pull' &&
      diskBytes &&
      diskSha !== null &&
      diskSha === intent.expectedDiskSha256 &&
      intent.targetDoc !== undefined &&
      intent.targetDocHash !== undefined &&
      currentDoc !== null &&
      hashDocProjection(currentDoc) === intent.targetDocHash
    ) {
      let settledDoc = currentDoc;
      let settledFrontiers = currentFrontiers;

      if (wsDoc === null || hashDocProjection(wsDoc) !== intent.targetDocHash) {
        const committed = await commitUnifiedDoc(
          intent.docId,
          intent.baseDoc ?? wsDoc,
          currentDoc,
          oplog,
          intent.targetSyncTransport ?? true,
          relPath
        );

        settledDoc = committed.doc;
        settledFrontiers = committed.frontiers;
      }

      const diskText = UTF8_DECODER.decode(diskBytes);
      const checkpoint = projectMarkdownCheckpoint(
        settledDoc,
        diskText,
        record?.blockIdSpanMap
      );
      const stat = await fs.stat(relPath);

      await saveRecord({
        blockIdSpanMap: checkpoint.blockIdSpanMap,
        docId: intent.docId,
        ...(checkpoint.frontmatterSpan
          ? { frontmatterSpan: checkpoint.frontmatterSpan }
          : {}),
        lastBaseText: diskText,
        lastDiskMtimeMs: stat?.mtimeMs,
        lastDiskSha256: diskSha,
        lastDiskSize: stat?.size,
        lastDocHash: hashDocProjection(settledDoc),
        lastFrontiers: settledFrontiers,
        lastProjectedDoc: checkpoint.projectedDoc,
        relPath,
        version: 1,
      });
    }

    await storage.remove(intentKeyForPath(relPath));
  };

  const resolveTarget = async (
    target: WorkspaceBridgeTarget
  ): Promise<Readonly<{ docId: DocId | null; relPath: VaultPath | null }>> => {
    if ('path' in target) {
      const normalized = normalizeVaultPath(target.path);

      if (!normalized) return { docId: null, relPath: null };
      const record = await loadRecordByPath(normalized);

      return {
        docId: record?.docId ?? null,
        relPath: normalized,
      };
    }
    const relPath = await loadPathForDocId(target.docId);

    return { docId: target.docId, relPath };
  };

  const reconcileFileUnlocked = async (
    relPath: VaultPath,
    casAttempt = 0,
    skipSentinelScan = false
  ): Promise<FileReconcileResult> => {
    if (destroyed) {
      return Object.freeze({
        message: 'WorkspaceFilesystemBridge has been destroyed.',
        relPath,
        status: 'error',
      });
    }

    const authCheck = await ensureAuthority(skipSentinelScan);

    if (!authCheck.ok) {
      return Object.freeze({
        conflict: authCheck.conflict,
        relPath,
        status: 'authority-lost',
      });
    }

    await settlePendingIntentIfAny(relPath);

    const [record, stat] = await Promise.all([
      loadRecordByPath(relPath),
      fs.stat(relPath),
    ]);

    // Never import ignored vault artifacts (e.g. `*.conflict-*.md`, `.workspace/`, `.tmp`)
    // when invoked directly by a filesystem watcher.
    if (!record && isIgnoredVaultFile(relPath, includeExtensions)) {
      return Object.freeze({
        docId: pathToDocId(relPath),
        echoDropped: true,
        metrics: Object.freeze({
          bytesRead: 0,
          merged: false,
          parsed: false,
          written: false,
        }),
        relPath,
        sha256: '',
        status: 'unchanged',
      });
    }

    // Fast-path echo check when stat matches and verifyDigestOnEcho === false.
    if (
      record &&
      stat &&
      stat.kind === 'file' &&
      !verifyDigestOnEcho &&
      record.lastDiskSize === stat.size &&
      record.lastDiskMtimeMs === stat.mtimeMs
    ) {
      const { doc: crdtDoc, frontiers: crdtFrontiers } =
        await readUnifiedDocAndFrontiers(record.docId);
      const crdtChanged =
        crdtDoc !== null &&
        (hashDocProjection(crdtDoc) !== record.lastDocHash ||
          !frontiersEqualWire(crdtFrontiers, record.lastFrontiers));

      if (!crdtChanged) {
        return Object.freeze({
          docId: record.docId,
          echoDropped: true,
          metrics: Object.freeze({
            bytesRead: 0,
            merged: false,
            parsed: false,
            written: false,
          }),
          relPath,
          sha256: record.lastDiskSha256,
          status: 'unchanged',
        });
      }
    }

    const diskBytes = await fs.readFile(relPath);
    const bytesRead = diskBytes ? diskBytes.byteLength : 0;

    // Handle missing disk file.
    if (diskBytes === null) {
      if (!record) {
        return Object.freeze({
          message: `File "${relPath}" does not exist on disk and has no bridge record.`,
          relPath,
          status: 'error',
        });
      }

      // Check for iCloud eviction stub: treat evicted file as still present, never delete CRDT.
      const stubPath = icloudStubPathFor(relPath);

      if (stubPath && (await fs.stat(stubPath)) !== null) {
        return Object.freeze({
          docId: record.docId,
          echoDropped: false,
          metrics: Object.freeze({
            bytesRead: 0,
            merged: false,
            parsed: false,
            written: false,
          }),
          relPath,
          sha256: record.lastDiskSha256,
          status: 'unchanged',
        });
      }

      const { doc: crdtDoc, frontiers: crdtFrontiers } =
        await readUnifiedDocAndFrontiers(record.docId);
      const crdtChanged =
        crdtDoc !== null &&
        (hashDocProjection(crdtDoc) !== record.lastDocHash ||
          !frontiersEqualWire(crdtFrontiers, record.lastFrontiers));

      if (deletePolicy === 'delete' && !crdtChanged) {
        const canSyncDelete =
          !bridgePort.isTransportBlocked(record.docId) &&
          (!blockPrivateOnTransport ||
            !bridgePort.hasTransport() ||
            crdtDoc === null ||
            inspectDocumentMetaCloudSafe(crdtDoc, options.cloudSafePolicy).ok);

        bridgePort.deleteDocument(record.docId, canSyncDelete);
        await deleteRecord(relPath, record.docId);

        return Object.freeze({
          docId: record.docId,
          metrics: Object.freeze({
            bytesRead: 0,
            merged: false,
            parsed: false,
            written: false,
          }),
          relPath,
          status: 'deleted',
        });
      }

      // Default `'keep-crdt'` or delete-vs-edit conflict: preserve CRDT and recreate on disk.
      if (crdtDoc !== null) {
        const serialized = codec.serializeFresh(crdtDoc);

        if (!serialized.ok) {
          return Object.freeze({
            message: serialized.message,
            relPath,
            status: 'error',
          });
        }
        const outBytes = UTF8_ENCODER.encode(serialized.text);
        const written = await atomicWriteDisk(relPath, outBytes, null);

        if (!written.ok) {
          if (written.reason === 'authority-lost') {
            return Object.freeze({
              conflict: written.conflict ?? null,
              relPath,
              status: 'authority-lost',
            });
          }
          if (casAttempt < MAX_CAS_RETRIES) {
            return reconcileFileUnlocked(
              relPath,
              casAttempt + 1,
              skipSentinelScan
            );
          }

          return Object.freeze({
            message: `CAS conflict recreating "${relPath}".`,
            relPath,
            status: 'error',
          });
        }
        const nextStat = await fs.stat(relPath);
        const checkpoint = projectMarkdownCheckpoint(
          crdtDoc,
          serialized.text,
          record.blockIdSpanMap,
          serialized.blockSpans
        );

        await saveRecord({
          blockIdSpanMap: checkpoint.blockIdSpanMap,
          docId: record.docId,
          ...((checkpoint.frontmatterSpan ?? serialized.frontmatterSpan)
            ? {
                frontmatterSpan:
                  checkpoint.frontmatterSpan ?? serialized.frontmatterSpan,
              }
            : {}),
          lastBaseText: serialized.text,
          lastDiskMtimeMs: nextStat?.mtimeMs,
          lastDiskSha256: written.sha256,
          lastDiskSize: nextStat?.size,
          lastDocHash: hashDocProjection(crdtDoc),
          lastFrontiers: crdtFrontiers,
          lastProjectedDoc: checkpoint.projectedDoc,
          relPath,
          version: 1,
        });

        return Object.freeze({
          docId: record.docId,
          fellBackToFresh: true,
          metrics: Object.freeze({
            bytesRead: 0,
            merged: false,
            parsed: false,
            written: true,
          }),
          preservedSpanCount: 0,
          relPath,
          rewrittenSpanCount: serialized.rewrittenSpanCount,
          sha256: written.sha256,
          status: 'flushed-to-disk',
        });
      }

      await deleteRecord(relPath, record.docId);

      return Object.freeze({
        docId: record.docId,
        metrics: Object.freeze({
          bytesRead: 0,
          merged: false,
          parsed: false,
          written: false,
        }),
        relPath,
        status: 'deleted',
      });
    }

    const diskSha256 = sha256HexSync(diskBytes);

    // Self-write echo suppression while an in-flight write hash is registered.
    if (pendingWriteHashes.get(relPath)?.has(diskSha256) && record) {
      return Object.freeze({
        docId: record.docId,
        echoDropped: true,
        metrics: Object.freeze({
          bytesRead,
          merged: false,
          parsed: false,
          written: false,
        }),
        relPath,
        sha256: diskSha256,
        status: 'unchanged',
      });
    }

    // --- Initial import (no existing bridge record) ---
    if (!record) {
      const docId = pathToDocId(relPath);

      if (!parseDocId(docId)) {
        return Object.freeze({
          message: `pathToDocId("${relPath}") returned invalid DocId "${String(docId)}".`,
          relPath,
          status: 'error',
        });
      }

      const cloudEval = inspectFrontmatterCloudSafe(
        diskBytes,
        options.cloudSafePolicy
      );
      const hasTransport = bridgePort.hasTransport();

      if (!cloudEval.ok && hasTransport && blockPrivateOnTransport) {
        return Object.freeze({
          detail: cloudEval.detail,
          docId,
          metrics: Object.freeze({
            bytesRead,
            merged: false,
            parsed: false,
            written: false,
          }),
          relPath,
          status: 'blocked-private',
        });
      }

      let diskText: string;

      try {
        diskText = UTF8_DECODER.decode(diskBytes);
      } catch {
        return Object.freeze({
          message: `File "${relPath}" is not valid UTF-8.`,
          relPath,
          status: 'error',
        });
      }

      const parsed = codec.parseWithSpans(diskText);

      if (!parsed.ok) {
        return Object.freeze({
          message: parsed.message,
          relPath,
          status: 'error',
        });
      }

      const {
        doc: existingDoc,
        frontiers: existingFrontiers,
        oplog,
      } = await readUnifiedDocAndFrontiers(docId);
      const rebound = rebindDocumentIds({
        baseDoc: existingDoc ?? { children: [] },
        nextDoc: parsed.document,
        nextSpans: parsed.blockSpans,
      });

      const dualEval = evaluateCloudSafeDual(
        diskBytes,
        existingDoc ?? rebound.document
      );
      const parsedMetaEval = inspectDocumentMetaCloudSafe(
        rebound.document,
        options.cloudSafePolicy
      );

      if (
        (!dualEval.ok || !parsedMetaEval.ok) &&
        hasTransport &&
        blockPrivateOnTransport
      ) {
        bridgePort.setTransportBlocked(docId, true);

        return Object.freeze({
          detail: !parsedMetaEval.ok
            ? parsedMetaEval.detail
            : !dualEval.ok
              ? dualEval.detail
              : 'Blocked private document on transport-backed workspace.',
          docId,
          metrics: Object.freeze({
            bytesRead,
            merged: false,
            parsed: true,
            written: false,
          }),
          relPath,
          status: 'blocked-private',
        });
      }
      const syncTransport =
        (dualEval.ok && parsedMetaEval.ok) ||
        !blockPrivateOnTransport ||
        !hasTransport;
      const targetDoc = existingDoc
        ? overlayMainProjection(
            existingDoc,
            rebound.document.children,
            getStoredFrontmatter(rebound.document)
          )
        : rebound.document;

      // Base-less reattachment: if doc already existed with different content, honor all conflictPolicy modes.
      const reattachDiffers =
        existingDoc !== null &&
        !jsonEqual(
          canonicalDocProjection(existingDoc),
          canonicalDocProjection(rebound.document)
        );

      if (existingDoc && reattachDiffers) {
        if (conflictPolicy === 'crdt-wins') {
          const serialized = codec.serializeFresh(existingDoc);

          if (!serialized.ok) {
            return Object.freeze({
              message: serialized.message,
              relPath,
              status: 'error',
            });
          }
          const outBytes = UTF8_ENCODER.encode(serialized.text);
          const wrote = await atomicWriteDisk(relPath, outBytes, diskSha256);

          if (!wrote.ok) {
            if (wrote.reason === 'authority-lost') {
              return Object.freeze({
                conflict: wrote.conflict ?? null,
                relPath,
                status: 'authority-lost',
              });
            }
            if (casAttempt < MAX_CAS_RETRIES) {
              return reconcileFileUnlocked(
                relPath,
                casAttempt + 1,
                skipSentinelScan
              );
            }

            return Object.freeze({
              message: `CAS conflict during crdt-wins reattachment on "${relPath}".`,
              relPath,
              status: 'error',
            });
          }
          const nextStat = await fs.stat(relPath);
          const checkpoint = projectMarkdownCheckpoint(
            existingDoc,
            serialized.text,
            undefined,
            serialized.blockSpans
          );

          await saveRecord({
            blockIdSpanMap: checkpoint.blockIdSpanMap,
            docId,
            ...((checkpoint.frontmatterSpan ?? serialized.frontmatterSpan)
              ? {
                  frontmatterSpan:
                    checkpoint.frontmatterSpan ?? serialized.frontmatterSpan,
                }
              : {}),
            lastBaseText: serialized.text,
            lastDiskMtimeMs: nextStat?.mtimeMs,
            lastDiskSha256: wrote.sha256,
            lastDiskSize: nextStat?.size,
            lastDocHash: hashDocProjection(existingDoc),
            lastFrontiers: existingFrontiers,
            lastProjectedDoc: checkpoint.projectedDoc,
            relPath,
            version: 1,
          });

          return Object.freeze({
            docId,
            fellBackToFresh: true,
            metrics: Object.freeze({
              bytesRead,
              merged: false,
              parsed: true,
              written: true,
            }),
            preservedSpanCount: 0,
            relPath,
            rewrittenSpanCount: serialized.rewrittenSpanCount,
            sha256: wrote.sha256,
            status: 'flushed-to-disk',
          });
        }

        if (conflictPolicy === 'keep-conflicts') {
          await storage.save(
            conflictKeyForPath(relPath),
            encodeJsonRecord({
              baseDoc: { children: [] },
              conflicts: [],
              crdtDoc: existingDoc,
              diskDoc: rebound.document,
              diskSha256,
              diskText,
              docId,
              frontmatterConflict: !jsonEqual(
                getStoredFrontmatter(existingDoc),
                getStoredFrontmatter(rebound.document)
              ),
              relPath,
              version: 1,
            } satisfies StoredPendingConflict)
          );

          return Object.freeze({
            conflicts: Object.freeze([]),
            docId,
            frontmatterConflict: !jsonEqual(
              getStoredFrontmatter(existingDoc),
              getStoredFrontmatter(rebound.document)
            ),
            lossyBlockIds: Object.freeze([]),
            metrics: Object.freeze({
              bytesRead,
              merged: false,
              parsed: true,
              written: false,
            }),
            relPath,
            status: 'conflict',
          });
        }

        if (conflictPolicy === 'conflict-file') {
          const winnerIsCrdt = conflictWinner === 'crdt';
          const losingDoc = winnerIsCrdt ? rebound.document : existingDoc;
          const losingSerialized = codec.serializeFresh(losingDoc);
          const losingText = winnerIsCrdt
            ? diskText
            : losingSerialized.ok
              ? losingSerialized.text
              : diskText;
          const conflictPath = await writeConflictSibling(relPath, losingText);
          const winningDoc = winnerIsCrdt ? existingDoc : targetDoc;
          const winningSerialized = winnerIsCrdt
            ? codec.serializeFresh(winningDoc)
            : null;
          let finalSha = diskSha256;
          let finalText = diskText;

          if (winnerIsCrdt && winningSerialized?.ok) {
            const outBytes = UTF8_ENCODER.encode(winningSerialized.text);
            const wrote = await atomicWriteDisk(relPath, outBytes, diskSha256);

            if (!wrote.ok) {
              if (wrote.reason === 'authority-lost') {
                return Object.freeze({
                  conflict: wrote.conflict ?? null,
                  relPath,
                  status: 'authority-lost',
                });
              }
              if (casAttempt < MAX_CAS_RETRIES) {
                return reconcileFileUnlocked(
                  relPath,
                  casAttempt + 1,
                  skipSentinelScan
                );
              }

              return Object.freeze({
                message: `CAS conflict settling reattachment on "${relPath}".`,
                relPath,
                status: 'error',
              });
            }
            finalSha = wrote.sha256;
            finalText = winningSerialized.text;
          }
          const committed = await commitUnifiedDoc(
            docId,
            existingDoc,
            winningDoc,
            oplog,
            syncTransport
          );
          const nextStat = await fs.stat(relPath);
          const checkpoint = projectMarkdownCheckpoint(
            committed.doc,
            finalText,
            undefined,
            winningSerialized?.ok
              ? winningSerialized.blockSpans
              : parsed.blockSpans
          );

          await saveRecord({
            blockIdSpanMap: checkpoint.blockIdSpanMap,
            docId,
            ...(checkpoint.frontmatterSpan
              ? { frontmatterSpan: checkpoint.frontmatterSpan }
              : {}),
            lastBaseText: finalText,
            lastDiskMtimeMs: nextStat?.mtimeMs,
            lastDiskSha256: finalSha,
            lastDiskSize: nextStat?.size,
            lastDocHash: hashDocProjection(committed.doc),
            lastFrontiers: committed.frontiers,
            lastProjectedDoc: checkpoint.projectedDoc,
            relPath,
            version: 1,
          });

          return Object.freeze({
            conflictPath,
            conflicts: Object.freeze([]),
            docId,
            frontmatterConflict: false,
            lossyBlockIds: Object.freeze([]),
            metrics: Object.freeze({
              bytesRead,
              merged: false,
              parsed: true,
              written: true,
            }),
            relPath,
            status: 'conflict',
          });
        }
        // `'disk-wins'` falls through to commit `targetDoc`.
      }

      const committed = await commitUnifiedDoc(
        docId,
        existingDoc,
        targetDoc,
        oplog,
        syncTransport
      );

      await saveRecord({
        blockIdSpanMap: rebound.blockIdSpanMap,
        docId,
        ...(parsed.frontmatterSpan
          ? { frontmatterSpan: parsed.frontmatterSpan }
          : {}),
        lastBaseText: diskText,
        lastDiskMtimeMs: stat?.mtimeMs,
        lastDiskSha256: diskSha256,
        lastDiskSize: stat?.size,
        lastDocHash: hashDocProjection(committed.doc),
        lastFrontiers: committed.frontiers,
        lastProjectedDoc: canonicalDocProjection(rebound.document),
        relPath,
        version: 1,
      });

      return Object.freeze({
        docId,
        metrics: Object.freeze({
          bytesRead,
          merged: false,
          parsed: true,
          written: false,
        }),
        preservedIds: rebound.preservedIds,
        relPath,
        remintedIds: rebound.remintedIds,
        sha256: diskSha256,
        status: 'imported',
      });
    }

    // --- Existing tracked file: determine which side(s) changed ---
    const {
      doc: crdtDoc,
      frontiers: crdtFrontiers,
      oplog,
    } = await readUnifiedDocAndFrontiers(record.docId);

    const diskChanged = diskSha256 !== record.lastDiskSha256;
    const crdtChanged =
      crdtDoc !== null &&
      (hashDocProjection(crdtDoc) !== record.lastDocHash ||
        !frontiersEqualWire(crdtFrontiers, record.lastFrontiers));

    // Case 0: Echo / unchanged (zero parse, zero merge, zero write!).
    if (!diskChanged && !crdtChanged) {
      return Object.freeze({
        docId: record.docId,
        echoDropped: true,
        metrics: Object.freeze({
          bytesRead,
          merged: false,
          parsed: false,
          written: false,
        }),
        relPath,
        sha256: diskSha256,
        status: 'unchanged',
      });
    }

    // Case 1: Only CRDT changed -> span-preserving flush to disk!
    if (!diskChanged && crdtChanged && crdtDoc !== null) {
      const lossyTouched = findTouchedLossyBlockIds(
        record.lastProjectedDoc,
        crdtDoc,
        record.blockIdSpanMap
      );

      if (lossyTouched.length > 0 && conflictPolicy !== 'crdt-wins') {
        if (conflictPolicy === 'conflict-file') {
          const winnerIsCrdt = conflictWinner === 'crdt';

          if (winnerIsCrdt) {
            // Preserve the untouched lossy disk bytes in a conflict sibling, flush CRDT winner, and advance checkpoint.
            const conflictPath = await writeConflictSibling(
              relPath,
              record.lastBaseText
            );
            const serializedLossy = codec.serializePreservingSpans({
              baseDoc: record.lastProjectedDoc,
              baseSpans: record.blockIdSpanMap,
              baseText: record.lastBaseText,
              nextDoc: crdtDoc,
            });

            if (!serializedLossy.ok) {
              return Object.freeze({
                message: serializedLossy.message,
                relPath,
                status: 'error',
              });
            }
            const outBytesLossy = UTF8_ENCODER.encode(serializedLossy.text);
            const wroteLossy = await atomicWriteDisk(
              relPath,
              outBytesLossy,
              record.lastDiskSha256
            );

            if (!wroteLossy.ok) {
              if (wroteLossy.reason === 'authority-lost') {
                return Object.freeze({
                  conflict: wroteLossy.conflict ?? null,
                  relPath,
                  status: 'authority-lost',
                });
              }
              if (casAttempt < MAX_CAS_RETRIES) {
                return reconcileFileUnlocked(
                  relPath,
                  casAttempt + 1,
                  skipSentinelScan
                );
              }

              return Object.freeze({
                message: `CAS conflict settling lossy conflict-file on "${relPath}".`,
                relPath,
                status: 'error',
              });
            }
            const nextStatLossy = await fs.stat(relPath);
            const checkpointLossy = projectMarkdownCheckpoint(
              crdtDoc,
              serializedLossy.text,
              record.blockIdSpanMap,
              serializedLossy.blockSpans
            );

            await saveRecord({
              blockIdSpanMap: checkpointLossy.blockIdSpanMap,
              docId: record.docId,
              ...((checkpointLossy.frontmatterSpan ??
              serializedLossy.frontmatterSpan)
                ? {
                    frontmatterSpan:
                      checkpointLossy.frontmatterSpan ??
                      serializedLossy.frontmatterSpan,
                  }
                : {}),
              lastBaseText: serializedLossy.text,
              lastDiskMtimeMs: nextStatLossy?.mtimeMs,
              lastDiskSha256: wroteLossy.sha256,
              lastDiskSize: nextStatLossy?.size,
              lastDocHash: hashDocProjection(crdtDoc),
              lastFrontiers: crdtFrontiers,
              lastProjectedDoc: checkpointLossy.projectedDoc,
              relPath,
              version: 1,
            });

            return Object.freeze({
              conflictPath,
              conflicts: Object.freeze([]),
              docId: record.docId,
              frontmatterConflict: false,
              lossyBlockIds: lossyTouched,
              metrics: Object.freeze({
                bytesRead,
                merged: false,
                parsed: checkpointLossy.parsed,
                written: true,
              }),
              relPath,
              status: 'conflict',
            });
          }

          // Disk winner: save losing CRDT edit to conflict sibling and restore disk snapshot into CRDT.
          const freshCrdt = codec.serializeFresh(crdtDoc);
          const conflictPath = await writeConflictSibling(
            relPath,
            freshCrdt.ok ? freshCrdt.text : record.lastBaseText
          );
          const restoredDoc = overlayMainProjection(
            crdtDoc,
            record.lastProjectedDoc.children,
            getStoredFrontmatter(record.lastProjectedDoc)
          );
          const dualEval = evaluateCloudSafeDual(diskBytes, restoredDoc);
          const committedLossy = await commitUnifiedDoc(
            record.docId,
            crdtDoc,
            restoredDoc,
            oplog,
            dualEval.ok ||
              !blockPrivateOnTransport ||
              !bridgePort.hasTransport()
          );

          await saveRecord({
            ...record,
            lastDocHash: hashDocProjection(committedLossy.doc),
            lastFrontiers: committedLossy.frontiers,
          });

          return Object.freeze({
            conflictPath,
            conflicts: Object.freeze([]),
            docId: record.docId,
            frontmatterConflict: false,
            lossyBlockIds: lossyTouched,
            metrics: Object.freeze({
              bytesRead,
              merged: false,
              parsed: false,
              written: true,
            }),
            relPath,
            status: 'conflict',
          });
        }

        // `'keep-conflicts'` or `'disk-wins'`: persist conflict record so `resolveConflict` can settle it.
        await storage.save(
          conflictKeyForPath(relPath),
          encodeJsonRecord({
            baseDoc: record.lastProjectedDoc,
            conflicts: [],
            crdtDoc,
            diskDoc: record.lastProjectedDoc,
            diskSha256,
            diskText: record.lastBaseText,
            docId: record.docId,
            frontmatterConflict: false,
            relPath,
            version: 1,
          } satisfies StoredPendingConflict)
        );

        return Object.freeze({
          conflicts: Object.freeze([]),
          docId: record.docId,
          frontmatterConflict: false,
          lossyBlockIds: lossyTouched,
          metrics: Object.freeze({
            bytesRead,
            merged: false,
            parsed: false,
            written: false,
          }),
          relPath,
          status: 'conflict',
        });
      }

      const serialized = codec.serializePreservingSpans({
        baseDoc: record.lastProjectedDoc,
        baseSpans: record.blockIdSpanMap,
        baseText: record.lastBaseText,
        nextDoc: crdtDoc,
      });

      if (!serialized.ok) {
        return Object.freeze({
          message: serialized.message,
          relPath,
          status: 'error',
        });
      }

      const outBytes = UTF8_ENCODER.encode(serialized.text);
      const targetDiskSha256 = sha256HexSync(outBytes);
      const targetDocHash = hashDocProjection(crdtDoc);
      const flushDualEval = evaluateCloudSafeDual(outBytes, crdtDoc);

      if (
        !flushDualEval.ok &&
        blockPrivateOnTransport &&
        bridgePort.hasTransport()
      ) {
        bridgePort.setTransportBlocked(record.docId, true);
      }

      // Persist crash-recovery WAL intent BEFORE writing disk.
      await storage.save(
        intentKeyForPath(relPath),
        encodeJsonRecord({
          direction: 'flush',
          docId: record.docId,
          expectedDiskSha256: record.lastDiskSha256,
          relPath,
          targetDiskSha256,
          targetDoc: crdtDoc,
          targetDocHash,
          targetSyncTransport:
            flushDualEval.ok ||
            !blockPrivateOnTransport ||
            !bridgePort.hasTransport(),
          version: 1,
        } satisfies PendingBridgeIntent)
      );

      const wrote = await atomicWriteDisk(
        relPath,
        outBytes,
        record.lastDiskSha256
      );

      if (!wrote.ok) {
        await storage.remove(intentKeyForPath(relPath));
        if (wrote.reason === 'authority-lost') {
          return Object.freeze({
            conflict: wrote.conflict ?? null,
            relPath,
            status: 'authority-lost',
          });
        }
        if (casAttempt < MAX_CAS_RETRIES) {
          return reconcileFileUnlocked(
            relPath,
            casAttempt + 1,
            skipSentinelScan
          );
        }

        return Object.freeze({
          message: `CAS disk write race on "${relPath}" after ${MAX_CAS_RETRIES} retries.`,
          relPath,
          status: 'error',
        });
      }

      const nextStat = await fs.stat(relPath);
      const checkpoint = projectMarkdownCheckpoint(
        crdtDoc,
        serialized.text,
        record.blockIdSpanMap,
        serialized.blockSpans
      );

      await saveRecord({
        blockIdSpanMap: checkpoint.blockIdSpanMap,
        docId: record.docId,
        ...((checkpoint.frontmatterSpan ?? serialized.frontmatterSpan)
          ? {
              frontmatterSpan:
                checkpoint.frontmatterSpan ?? serialized.frontmatterSpan,
            }
          : {}),
        lastBaseText: serialized.text,
        lastDiskMtimeMs: nextStat?.mtimeMs,
        lastDiskSha256: wrote.sha256,
        lastDiskSize: nextStat?.size,
        lastDocHash: targetDocHash,
        lastFrontiers: crdtFrontiers,
        lastProjectedDoc: checkpoint.projectedDoc,
        relPath,
        version: 1,
      });
      await storage.remove(intentKeyForPath(relPath));

      return Object.freeze({
        docId: record.docId,
        fellBackToFresh: serialized.fellBackToFresh,
        metrics: Object.freeze({
          bytesRead,
          merged: false,
          parsed: checkpoint.parsed,
          written: true,
        }),
        preservedSpanCount: serialized.preservedSpanCount,
        relPath,
        rewrittenSpanCount: serialized.rewrittenSpanCount,
        sha256: wrote.sha256,
        status: 'flushed-to-disk',
      });
    }

    // --- Disk changed: check CloudSafe fail-closed BEFORE admitting newly private disk snapshots ---
    const hasTransport = bridgePort.hasTransport();
    const diskCloudEval = inspectFrontmatterCloudSafe(
      diskBytes,
      options.cloudSafePolicy
    );
    const liveCloudEval =
      crdtDoc !== null
        ? inspectDocumentMetaCloudSafe(crdtDoc, options.cloudSafePolicy)
        : Object.freeze({ frontmatter: null, ok: true as const });

    if (hasTransport && blockPrivateOnTransport) {
      if (!liveCloudEval.ok) {
        bridgePort.setTransportBlocked(record.docId, true);
      }
      if (!diskCloudEval.ok) {
        bridgePort.setTransportBlocked(record.docId, true);

        return Object.freeze({
          detail: diskCloudEval.detail,
          docId: record.docId,
          metrics: Object.freeze({
            bytesRead,
            merged: false,
            parsed: false,
            written: false,
          }),
          relPath,
          status: 'blocked-private',
        });
      }
    }

    let diskText: string;

    try {
      diskText = UTF8_DECODER.decode(diskBytes);
    } catch {
      return Object.freeze({
        message: `File "${relPath}" is not valid UTF-8.`,
        relPath,
        status: 'error',
      });
    }

    const parsedDisk = codec.parseWithSpans(diskText);

    if (!parsedDisk.ok) {
      return Object.freeze({
        message: parsedDisk.message,
        relPath,
        status: 'error',
      });
    }

    const rebound = rebindDocumentIds({
      baseDoc: record.lastProjectedDoc,
      baseSpans: record.blockIdSpanMap,
      nextDoc: parsedDisk.document,
      nextSpans: parsedDisk.blockSpans,
    });

    const syncTransport =
      !bridgePort.isTransportBlocked(record.docId) &&
      ((diskCloudEval.ok && liveCloudEval.ok) ||
        !blockPrivateOnTransport ||
        !hasTransport);

    const baseMainDoc: EditorDocumentValue = {
      children: cloneJson(record.lastProjectedDoc.children),
    };
    const diskMainDoc: EditorDocumentValue = {
      children: cloneJson(rebound.document.children),
    };
    const diskBodySteps = extractV4Between(baseMainDoc, diskMainDoc);
    const baseFm = getStoredFrontmatter(record.lastProjectedDoc);
    const diskFm = getStoredFrontmatter(rebound.document);
    const diskFmChanged = !jsonEqual(baseFm, diskFm);

    // Case 2: Only disk changed (CRDT unchanged since last checkpoint) -> pull fast-forward!
    if (!crdtChanged || crdtDoc === null) {
      const targetBase = crdtDoc ?? record.lastProjectedDoc;
      let nextLiveDoc: EditorDocumentValue;

      if (diskBodySteps.length > 0) {
        // Apply primary-root v4 steps onto targetBase to preserve roots, records, and untouched attrs.
        const appliedMain = applyV4Steps(
          { children: cloneJson(targetBase.children) },
          diskBodySteps
        );

        nextLiveDoc = overlayMainProjection(
          targetBase,
          appliedMain.children,
          diskFmChanged ? diskFm : getStoredFrontmatter(targetBase)
        );
      } else {
        nextLiveDoc = applyFrontmatterToDoc(
          targetBase,
          diskFmChanged ? diskFm : getStoredFrontmatter(targetBase)
        );
      }

      const targetDocHash = hashDocProjection(nextLiveDoc);

      await storage.save(
        intentKeyForPath(relPath),
        encodeJsonRecord({
          baseDoc: crdtDoc,
          direction: 'pull',
          docId: record.docId,
          expectedDiskSha256: diskSha256,
          relPath,
          targetDoc: nextLiveDoc,
          targetDocHash,
          targetSyncTransport: syncTransport,
          version: 1,
        } satisfies PendingBridgeIntent)
      );

      const committed = await commitUnifiedDoc(
        record.docId,
        crdtDoc,
        nextLiveDoc,
        oplog,
        syncTransport,
        relPath
      );

      await saveRecord({
        blockIdSpanMap: rebound.blockIdSpanMap,
        docId: record.docId,
        ...(parsedDisk.frontmatterSpan
          ? { frontmatterSpan: parsedDisk.frontmatterSpan }
          : {}),
        lastBaseText: diskText,
        lastDiskMtimeMs: stat?.mtimeMs,
        lastDiskSha256: diskSha256,
        lastDiskSize: stat?.size,
        lastDocHash: hashDocProjection(
          committed.concurrentEditMerged ? nextLiveDoc : committed.doc
        ),
        lastFrontiers: committed.frontiers,
        lastProjectedDoc: canonicalDocProjection(rebound.document),
        relPath,
        version: 1,
      });
      await storage.remove(intentKeyForPath(relPath));

      if (committed.concurrentEditMerged && casAttempt < MAX_CAS_RETRIES) {
        await reconcileFileUnlocked(relPath, casAttempt + 1, skipSentinelScan);
      }

      return Object.freeze({
        docId: record.docId,
        metrics: Object.freeze({
          bytesRead,
          merged: false,
          parsed: true,
          written: false,
        }),
        preservedIds: rebound.preservedIds,
        relPath,
        remintedIds: rebound.remintedIds,
        sha256: diskSha256,
        status: 'pulled-from-disk',
      });
    }

    // Case 3: Concurrent disk + CRDT edits -> 3-way projection merge via #3 branch-merge!
    const crdtMainDoc: EditorDocumentValue = {
      children: cloneJson(crdtDoc.children),
    };
    const crdtFm = getStoredFrontmatter(crdtDoc);
    const crdtFmChanged = !jsonEqual(baseFm, crdtFm);

    // 3-way frontmatter reconciliation.
    let mergedFm: unknown = crdtFm;
    let frontmatterConflict = false;

    if (diskFmChanged && !crdtFmChanged) {
      mergedFm = diskFm;
    } else if (diskFmChanged && crdtFmChanged) {
      if (jsonEqual(diskFm, crdtFm)) {
        mergedFm = crdtFm;
      } else {
        frontmatterConflict = true;
      }
    }

    const schemaCtx = bridgePort.getSchemaContext(record.docId);
    const crdtBodyChange = documentChangeBetween(baseMainDoc, crdtMainDoc, {
      isSetValued: schemaCtx.isSetValued,
    });
    const diskBodyChange = documentChangeBetween(baseMainDoc, diskMainDoc, {
      isSetValued: schemaCtx.isSetValued,
    });

    // Check ambiguous duplicate-ID conflict if CRDT modified an ambiguous base ID.
    let hasAmbiguousConflict = false;

    if (rebound.ambiguousBaseIds.length > 0 && !crdtBodyChange.empty) {
      const crdtHashes = extractBlockEncodedHashes(crdtDoc);
      const baseHashes = extractBlockEncodedHashes(record.lastProjectedDoc);

      for (const ambId of rebound.ambiguousBaseIds) {
        if (crdtHashes.get(ambId) !== baseHashes.get(ambId)) {
          hasAmbiguousConflict = true;
          break;
        }
      }
    }

    const lossyTouched = findTouchedLossyBlockIds(
      record.lastProjectedDoc,
      crdtDoc,
      record.blockIdSpanMap
    );

    let mergedMainChildren = crdtMainDoc.children;
    let bodyConflicts: readonly EditorBranchConflict[] = [];

    if (!diskBodyChange.empty && crdtBodyChange.empty) {
      mergedMainChildren = diskMainDoc.children;
    } else if (!diskBodyChange.empty && !crdtBodyChange.empty) {
      const mergeStrategy =
        conflictPolicy === 'crdt-wins'
          ? 'parent'
          : conflictPolicy === 'disk-wins'
            ? 'branch'
            : 'abort';

      const mergeResult = computeThreeWayBranchMerge({
        base: baseMainDoc,
        branchChanges: [diskBodyChange],
        branchHead: diskMainDoc,
        gridSpec: schemaCtx.gridSpec,
        isSetValued: schemaCtx.isSetValued,
        parentChanges: [crdtBodyChange],
        parentHead: crdtMainDoc,
        schema: schemaCtx.compiledSchema,
        strategy: mergeStrategy,
        validateDocument: schemaCtx.validateDocument,
      });

      if (mergeResult.kind === 'merged') {
        mergedMainChildren = mergeResult.document.children;
      } else if (mergeResult.kind === 'conflict') {
        bodyConflicts = mergeResult.conflicts;
      }
    }

    const hasAnyConflict =
      bodyConflicts.length > 0 ||
      frontmatterConflict ||
      hasAmbiguousConflict ||
      lossyTouched.length > 0;

    if (hasAnyConflict) {
      if (conflictPolicy === 'crdt-wins') {
        // Keep all non-conflicting disk edits already merged into `mergedMainChildren`,
        // resolving only conflicting spans/frontmatter in favor of CRDT.
        const resolvedDoc = overlayMainProjection(
          crdtDoc,
          hasAmbiguousConflict ? crdtDoc.children : mergedMainChildren,
          frontmatterConflict ? crdtFm : mergedFm
        );
        const serialized = codec.serializePreservingSpans({
          baseDoc: rebound.document,
          baseSpans: rebound.blockIdSpanMap,
          baseText: diskText,
          nextDoc: resolvedDoc,
        });

        if (!serialized.ok) {
          return Object.freeze({
            message: serialized.message,
            relPath,
            status: 'error',
          });
        }
        const outBytes = UTF8_ENCODER.encode(serialized.text);
        const targetDiskSha256 = sha256HexSync(outBytes);
        const targetDocHash = hashDocProjection(resolvedDoc);
        const resolvedDualEval = evaluateCloudSafeDual(outBytes, resolvedDoc);
        const resolvedSyncTransport =
          syncTransport &&
          (resolvedDualEval.ok || !blockPrivateOnTransport || !hasTransport);

        await storage.save(
          intentKeyForPath(relPath),
          encodeJsonRecord({
            baseDoc: crdtDoc,
            direction: 'merge',
            docId: record.docId,
            expectedDiskSha256: diskSha256,
            relPath,
            targetDiskSha256,
            targetDoc: resolvedDoc,
            targetDocHash,
            targetSyncTransport: resolvedSyncTransport,
            version: 1,
          } satisfies PendingBridgeIntent)
        );
        const wrote = await atomicWriteDisk(relPath, outBytes, diskSha256);

        if (!wrote.ok) {
          await storage.remove(intentKeyForPath(relPath));
          if (wrote.reason === 'authority-lost') {
            return Object.freeze({
              conflict: wrote.conflict ?? null,
              relPath,
              status: 'authority-lost',
            });
          }
          if (casAttempt < MAX_CAS_RETRIES) {
            return reconcileFileUnlocked(
              relPath,
              casAttempt + 1,
              skipSentinelScan
            );
          }

          return Object.freeze({
            message: `CAS conflict during crdt-wins flush on "${relPath}".`,
            relPath,
            status: 'error',
          });
        }
        const [committed, nextStat] = await Promise.all([
          commitUnifiedDoc(
            record.docId,
            crdtDoc,
            resolvedDoc,
            oplog,
            resolvedSyncTransport,
            relPath
          ),
          fs.stat(relPath),
        ]);
        const checkpoint = projectMarkdownCheckpoint(
          committed.concurrentEditMerged ? resolvedDoc : committed.doc,
          serialized.text,
          rebound.blockIdSpanMap,
          serialized.blockSpans
        );

        await saveRecord({
          blockIdSpanMap: checkpoint.blockIdSpanMap,
          docId: record.docId,
          ...((checkpoint.frontmatterSpan ?? serialized.frontmatterSpan)
            ? {
                frontmatterSpan:
                  checkpoint.frontmatterSpan ?? serialized.frontmatterSpan,
              }
            : {}),
          lastBaseText: serialized.text,
          lastDiskMtimeMs: nextStat?.mtimeMs,
          lastDiskSha256: wrote.sha256,
          lastDiskSize: nextStat?.size,
          lastDocHash: hashDocProjection(
            committed.concurrentEditMerged ? resolvedDoc : committed.doc
          ),
          lastFrontiers: committed.frontiers,
          lastProjectedDoc: checkpoint.projectedDoc,
          relPath,
          version: 1,
        });
        await storage.remove(intentKeyForPath(relPath));

        if (committed.concurrentEditMerged && casAttempt < MAX_CAS_RETRIES) {
          await reconcileFileUnlocked(
            relPath,
            casAttempt + 1,
            skipSentinelScan
          );
        }

        return Object.freeze({
          docId: record.docId,
          fellBackToFresh: serialized.fellBackToFresh,
          metrics: Object.freeze({
            bytesRead,
            merged: true,
            parsed: true,
            written: true,
          }),
          preservedIds: rebound.preservedIds,
          preservedSpanCount: serialized.preservedSpanCount,
          relPath,
          rewrittenSpanCount: serialized.rewrittenSpanCount,
          sha256: wrote.sha256,
          status: 'merged',
        });
      }

      if (conflictPolicy === 'disk-wins') {
        // Keep all non-conflicting CRDT edits already merged into `mergedMainChildren`,
        // resolving only conflicting spans/frontmatter in favor of disk.
        const nextLiveDoc = overlayMainProjection(
          crdtDoc,
          hasAmbiguousConflict ? rebound.document.children : mergedMainChildren,
          frontmatterConflict ? diskFm : mergedFm
        );
        const needsDiskWrite = !jsonEqual(
          canonicalDocProjection(nextLiveDoc),
          canonicalDocProjection(rebound.document)
        );
        let finalSha = diskSha256;
        let finalText = diskText;
        let wroteDisk = false;
        let fallbackSpans = parsedDisk.blockSpans;
        let finalFmSpan = parsedDisk.frontmatterSpan;

        if (needsDiskWrite) {
          const serialized = codec.serializePreservingSpans({
            baseDoc: rebound.document,
            baseSpans: rebound.blockIdSpanMap,
            baseText: diskText,
            nextDoc: nextLiveDoc,
          });

          if (!serialized.ok) {
            return Object.freeze({
              message: serialized.message,
              relPath,
              status: 'error',
            });
          }
          const outBytes = UTF8_ENCODER.encode(serialized.text);
          const resolvedDualEval = evaluateCloudSafeDual(outBytes, nextLiveDoc);
          const resolvedSyncTransport =
            syncTransport &&
            (resolvedDualEval.ok || !blockPrivateOnTransport || !hasTransport);

          await storage.save(
            intentKeyForPath(relPath),
            encodeJsonRecord({
              baseDoc: crdtDoc,
              direction: 'merge',
              docId: record.docId,
              expectedDiskSha256: diskSha256,
              relPath,
              targetDiskSha256: sha256HexSync(outBytes),
              targetDoc: nextLiveDoc,
              targetDocHash: hashDocProjection(nextLiveDoc),
              targetSyncTransport: resolvedSyncTransport,
              version: 1,
            } satisfies PendingBridgeIntent)
          );
          const wrote = await atomicWriteDisk(relPath, outBytes, diskSha256);

          if (!wrote.ok) {
            await storage.remove(intentKeyForPath(relPath));
            if (wrote.reason === 'authority-lost') {
              return Object.freeze({
                conflict: wrote.conflict ?? null,
                relPath,
                status: 'authority-lost',
              });
            }
            if (casAttempt < MAX_CAS_RETRIES) {
              return reconcileFileUnlocked(
                relPath,
                casAttempt + 1,
                skipSentinelScan
              );
            }

            return Object.freeze({
              message: `CAS conflict during disk-wins merge on "${relPath}".`,
              relPath,
              status: 'error',
            });
          }
          finalSha = wrote.sha256;
          finalText = serialized.text;
          fallbackSpans = serialized.blockSpans;
          finalFmSpan = serialized.frontmatterSpan;
          wroteDisk = true;
        } else {
          const pullDualEval = evaluateCloudSafeDual(diskBytes, nextLiveDoc);

          await storage.save(
            intentKeyForPath(relPath),
            encodeJsonRecord({
              baseDoc: crdtDoc,
              direction: 'pull',
              docId: record.docId,
              expectedDiskSha256: diskSha256,
              relPath,
              targetDoc: nextLiveDoc,
              targetDocHash: hashDocProjection(nextLiveDoc),
              targetSyncTransport:
                syncTransport &&
                (pullDualEval.ok || !blockPrivateOnTransport || !hasTransport),
              version: 1,
            } satisfies PendingBridgeIntent)
          );
        }
        const finalBytes = UTF8_ENCODER.encode(finalText);
        const finalDualEval = evaluateCloudSafeDual(finalBytes, nextLiveDoc);
        const [committed, nextStat] = await Promise.all([
          commitUnifiedDoc(
            record.docId,
            crdtDoc,
            nextLiveDoc,
            oplog,
            syncTransport &&
              (finalDualEval.ok || !blockPrivateOnTransport || !hasTransport),
            relPath
          ),
          fs.stat(relPath),
        ]);
        const checkpoint = projectMarkdownCheckpoint(
          committed.concurrentEditMerged ? nextLiveDoc : committed.doc,
          finalText,
          rebound.blockIdSpanMap,
          fallbackSpans
        );

        await saveRecord({
          blockIdSpanMap: checkpoint.blockIdSpanMap,
          docId: record.docId,
          ...((checkpoint.frontmatterSpan ?? finalFmSpan)
            ? { frontmatterSpan: checkpoint.frontmatterSpan ?? finalFmSpan }
            : {}),
          lastBaseText: finalText,
          lastDiskMtimeMs: nextStat?.mtimeMs,
          lastDiskSha256: finalSha,
          lastDiskSize: nextStat?.size,
          lastDocHash: hashDocProjection(
            committed.concurrentEditMerged ? nextLiveDoc : committed.doc
          ),
          lastFrontiers: committed.frontiers,
          lastProjectedDoc: checkpoint.projectedDoc,
          relPath,
          version: 1,
        });
        await storage.remove(intentKeyForPath(relPath));

        if (committed.concurrentEditMerged && casAttempt < MAX_CAS_RETRIES) {
          await reconcileFileUnlocked(
            relPath,
            casAttempt + 1,
            skipSentinelScan
          );
        }

        return Object.freeze({
          docId: record.docId,
          metrics: Object.freeze({
            bytesRead,
            merged: true,
            parsed: true,
            written: wroteDisk,
          }),
          preservedIds: rebound.preservedIds,
          relPath,
          remintedIds: rebound.remintedIds,
          sha256: finalSha,
          status: 'pulled-from-disk',
        });
      }

      if (conflictPolicy === 'conflict-file') {
        const winnerIsCrdt = conflictWinner === 'crdt';
        let conflictPath: VaultPath;
        let finalSha = diskSha256;
        let finalText = diskText;
        let fallbackSpans = parsedDisk.blockSpans;
        let finalFmSpan = parsedDisk.frontmatterSpan;
        let winningDoc = crdtDoc;

        if (winnerIsCrdt) {
          // Preserve losing external disk bytes in `<stem>.conflict-<shortSha>.md`, flush CRDT winner to `relPath`.
          conflictPath = await writeConflictSibling(relPath, diskText);
          const serialized = codec.serializePreservingSpans({
            baseDoc: rebound.document,
            baseSpans: rebound.blockIdSpanMap,
            baseText: diskText,
            nextDoc: crdtDoc,
          });

          if (!serialized.ok) {
            return Object.freeze({
              message: serialized.message,
              relPath,
              status: 'error',
            });
          }
          const outBytes = UTF8_ENCODER.encode(serialized.text);
          const cfDualEval = evaluateCloudSafeDual(outBytes, crdtDoc);

          await storage.save(
            intentKeyForPath(relPath),
            encodeJsonRecord({
              baseDoc: crdtDoc,
              direction: 'flush',
              docId: record.docId,
              expectedDiskSha256: diskSha256,
              relPath,
              targetDiskSha256: sha256HexSync(outBytes),
              targetDoc: crdtDoc,
              targetDocHash: hashDocProjection(crdtDoc),
              targetSyncTransport:
                syncTransport &&
                (cfDualEval.ok || !blockPrivateOnTransport || !hasTransport),
              version: 1,
            } satisfies PendingBridgeIntent)
          );
          const wrote = await atomicWriteDisk(relPath, outBytes, diskSha256);

          if (!wrote.ok) {
            await storage.remove(intentKeyForPath(relPath));
            if (wrote.reason === 'authority-lost') {
              return Object.freeze({
                conflict: wrote.conflict ?? null,
                relPath,
                status: 'authority-lost',
              });
            }
            if (casAttempt < MAX_CAS_RETRIES) {
              return reconcileFileUnlocked(
                relPath,
                casAttempt + 1,
                skipSentinelScan
              );
            }

            return Object.freeze({
              message: `CAS conflict settling conflict-file on "${relPath}".`,
              relPath,
              status: 'error',
            });
          }
          finalSha = wrote.sha256;
          finalText = serialized.text;
          finalFmSpan = serialized.frontmatterSpan;
          fallbackSpans = serialized.blockSpans;
        } else {
          // Keep disk winner on `relPath`, write losing CRDT snapshot to conflict sibling, pull disk to CRDT.
          const crdtSerialized = codec.serializeFresh(crdtDoc);

          conflictPath = await writeConflictSibling(
            relPath,
            crdtSerialized.ok ? crdtSerialized.text : record.lastBaseText
          );
          winningDoc = overlayMainProjection(
            crdtDoc,
            rebound.document.children,
            diskFm
          );
          const cfDualEval = evaluateCloudSafeDual(diskBytes, winningDoc);

          await storage.save(
            intentKeyForPath(relPath),
            encodeJsonRecord({
              baseDoc: crdtDoc,
              direction: 'pull',
              docId: record.docId,
              expectedDiskSha256: diskSha256,
              relPath,
              targetDoc: winningDoc,
              targetDocHash: hashDocProjection(winningDoc),
              targetSyncTransport:
                syncTransport &&
                (cfDualEval.ok || !blockPrivateOnTransport || !hasTransport),
              version: 1,
            } satisfies PendingBridgeIntent)
          );
        }

        const winBytes = UTF8_ENCODER.encode(finalText);
        const winDualEval = evaluateCloudSafeDual(winBytes, winningDoc);
        const [committed, nextStat] = await Promise.all([
          commitUnifiedDoc(
            record.docId,
            crdtDoc,
            winningDoc,
            oplog,
            syncTransport &&
              (winDualEval.ok || !blockPrivateOnTransport || !hasTransport),
            relPath
          ),
          fs.stat(relPath),
        ]);
        const checkpoint = projectMarkdownCheckpoint(
          committed.concurrentEditMerged ? winningDoc : committed.doc,
          finalText,
          rebound.blockIdSpanMap,
          fallbackSpans
        );

        await saveRecord({
          blockIdSpanMap: checkpoint.blockIdSpanMap,
          docId: record.docId,
          ...((checkpoint.frontmatterSpan ?? finalFmSpan)
            ? { frontmatterSpan: checkpoint.frontmatterSpan ?? finalFmSpan }
            : {}),
          lastBaseText: finalText,
          lastDiskMtimeMs: nextStat?.mtimeMs,
          lastDiskSha256: finalSha,
          lastDiskSize: nextStat?.size,
          lastDocHash: hashDocProjection(
            committed.concurrentEditMerged ? winningDoc : committed.doc
          ),
          lastFrontiers: committed.frontiers,
          lastProjectedDoc: checkpoint.projectedDoc,
          relPath,
          version: 1,
        });
        await storage.remove(intentKeyForPath(relPath));

        if (committed.concurrentEditMerged && casAttempt < MAX_CAS_RETRIES) {
          await reconcileFileUnlocked(
            relPath,
            casAttempt + 1,
            skipSentinelScan
          );
        }

        return Object.freeze({
          conflictPath,
          conflicts: Object.freeze([...bodyConflicts]),
          docId: record.docId,
          frontmatterConflict,
          lossyBlockIds: lossyTouched,
          metrics: Object.freeze({
            bytesRead,
            merged: false,
            parsed: true,
            written: true,
          }),
          relPath,
          status: 'conflict',
        });
      }

      // `'keep-conflicts'`: store conflict state for explicit `resolveConflict()`.
      await storage.save(
        conflictKeyForPath(relPath),
        encodeJsonRecord({
          baseDoc: record.lastProjectedDoc,
          conflicts: bodyConflicts,
          crdtDoc,
          diskDoc: rebound.document,
          diskSha256,
          diskText,
          docId: record.docId,
          frontmatterConflict,
          relPath,
          version: 1,
        } satisfies StoredPendingConflict)
      );

      return Object.freeze({
        conflicts: Object.freeze([...bodyConflicts]),
        docId: record.docId,
        frontmatterConflict,
        lossyBlockIds: lossyTouched,
        metrics: Object.freeze({
          bytesRead,
          merged: false,
          parsed: true,
          written: false,
        }),
        relPath,
        status: 'conflict',
      });
    }

    // Clean 3-way merge! Preserve all non-Markdown roots, records, and meta from crdtDoc.
    const mergedLiveDoc = overlayMainProjection(
      crdtDoc,
      mergedMainChildren,
      mergedFm
    );

    const serialized = codec.serializePreservingSpans({
      baseDoc: rebound.document,
      baseSpans: rebound.blockIdSpanMap,
      baseText: diskText,
      nextDoc: mergedLiveDoc,
    });

    if (!serialized.ok) {
      return Object.freeze({
        message: serialized.message,
        relPath,
        status: 'error',
      });
    }

    const outBytes = UTF8_ENCODER.encode(serialized.text);
    const targetDiskSha256 = sha256HexSync(outBytes);
    const targetDocHash = hashDocProjection(mergedLiveDoc);
    const mergedDualEval = evaluateCloudSafeDual(outBytes, mergedLiveDoc);
    const mergedSyncTransport =
      syncTransport &&
      (mergedDualEval.ok || !blockPrivateOnTransport || !hasTransport);

    if (!mergedDualEval.ok && blockPrivateOnTransport && hasTransport) {
      bridgePort.setTransportBlocked(record.docId, true);
    }

    await storage.save(
      intentKeyForPath(relPath),
      encodeJsonRecord({
        baseDoc: crdtDoc,
        direction: 'merge',
        docId: record.docId,
        expectedDiskSha256: diskSha256,
        relPath,
        targetDiskSha256,
        targetDoc: mergedLiveDoc,
        targetDocHash,
        targetSyncTransport: mergedSyncTransport,
        version: 1,
      } satisfies PendingBridgeIntent)
    );

    const wrote = await atomicWriteDisk(relPath, outBytes, diskSha256);

    if (!wrote.ok) {
      await storage.remove(intentKeyForPath(relPath));
      if (wrote.reason === 'authority-lost') {
        return Object.freeze({
          conflict: wrote.conflict ?? null,
          relPath,
          status: 'authority-lost',
        });
      }
      if (casAttempt < MAX_CAS_RETRIES) {
        return reconcileFileUnlocked(relPath, casAttempt + 1, skipSentinelScan);
      }

      return Object.freeze({
        message: `CAS disk write race during 3-way merge on "${relPath}".`,
        relPath,
        status: 'error',
      });
    }

    const [committed, nextStat] = await Promise.all([
      commitUnifiedDoc(
        record.docId,
        crdtDoc,
        mergedLiveDoc,
        oplog,
        mergedSyncTransport,
        relPath
      ),
      fs.stat(relPath),
    ]);
    const checkpoint = projectMarkdownCheckpoint(
      committed.concurrentEditMerged ? mergedLiveDoc : committed.doc,
      serialized.text,
      rebound.blockIdSpanMap,
      serialized.blockSpans
    );

    await saveRecord({
      blockIdSpanMap: checkpoint.blockIdSpanMap,
      docId: record.docId,
      ...((checkpoint.frontmatterSpan ?? serialized.frontmatterSpan)
        ? {
            frontmatterSpan:
              checkpoint.frontmatterSpan ?? serialized.frontmatterSpan,
          }
        : {}),
      lastBaseText: serialized.text,
      lastDiskMtimeMs: nextStat?.mtimeMs,
      lastDiskSha256: wrote.sha256,
      lastDiskSize: nextStat?.size,
      // When a live CRDT edit landed concurrently during disk I/O, record the pre-edit
      // doc hash so a follow-up reconcile flushes that concurrent edit to disk cleanly.
      lastDocHash: hashDocProjection(
        committed.concurrentEditMerged ? mergedLiveDoc : committed.doc
      ),
      lastFrontiers: committed.frontiers,
      lastProjectedDoc: checkpoint.projectedDoc,
      relPath,
      version: 1,
    });
    await storage.remove(intentKeyForPath(relPath));

    if (committed.concurrentEditMerged && casAttempt < MAX_CAS_RETRIES) {
      const followUp = await reconcileFileUnlocked(
        relPath,
        casAttempt + 1,
        skipSentinelScan
      );

      if (followUp.status === 'flushed-to-disk') {
        return Object.freeze({
          docId: record.docId,
          fellBackToFresh: followUp.fellBackToFresh,
          metrics: Object.freeze({
            bytesRead,
            merged: true,
            parsed: true,
            written: true,
          }),
          preservedIds: rebound.preservedIds,
          preservedSpanCount: followUp.preservedSpanCount,
          relPath,
          rewrittenSpanCount: followUp.rewrittenSpanCount,
          sha256: followUp.sha256,
          status: 'merged',
        });
      }
    }

    return Object.freeze({
      docId: record.docId,
      fellBackToFresh: serialized.fellBackToFresh,
      metrics: Object.freeze({
        bytesRead,
        merged: true,
        parsed: true,
        written: true,
      }),
      preservedIds: rebound.preservedIds,
      preservedSpanCount: serialized.preservedSpanCount,
      relPath,
      rewrittenSpanCount: serialized.rewrittenSpanCount,
      sha256: wrote.sha256,
      status: 'merged',
    });
  };

  const reconcileFile = async (
    rawPath: string | VaultPath
  ): Promise<FileReconcileResult> => {
    const relPath = normalizeVaultPath(rawPath);

    if (!relPath) {
      return Object.freeze({
        message: `Invalid VaultPath "${String(rawPath)}".`,
        relPath: rawPath as VaultPath,
        status: 'error',
      });
    }

    return withPathLock(relPath, () => reconcileFileUnlocked(relPath));
  };

  const flushDoc = async (docId: DocId): Promise<FileReconcileResult> => {
    const existingPath = await loadPathForDocId(docId);

    if (existingPath) {
      return reconcileFile(existingPath);
    }

    const summary = workspace.doc(docId).summary();
    const targetPath = docIdToPath(docId, summary);

    if (!targetPath) {
      return Object.freeze({
        message: `docIdToPath returned null for "${docId}".`,
        relPath: `${docId}.md` as VaultPath,
        status: 'error',
      });
    }

    return withPathLock(targetPath, async () => {
      if (destroyed) {
        return Object.freeze({
          message: 'WorkspaceFilesystemBridge has been destroyed.',
          relPath: targetPath,
          status: 'error',
        });
      }
      const authCheck = await ensureAuthority(false);

      if (!authCheck.ok) {
        return Object.freeze({
          conflict: authCheck.conflict,
          relPath: targetPath,
          status: 'authority-lost',
        });
      }

      await settlePendingIntentIfAny(targetPath);

      const existingRecord = await loadRecordByPath(targetPath);

      if (existingRecord) {
        return reconcileFileUnlocked(targetPath, 0, true);
      }

      const { doc, frontiers } = await readUnifiedDocAndFrontiers(docId);

      if (!doc) {
        return Object.freeze({
          message: `Document "${docId}" not found in workspace.`,
          relPath: targetPath,
          status: 'error',
        });
      }

      const serialized = codec.serializeFresh(doc);

      if (!serialized.ok) {
        return Object.freeze({
          message: serialized.message,
          relPath: targetPath,
          status: 'error',
        });
      }

      const outBytes = UTF8_ENCODER.encode(serialized.text);
      const targetDiskSha256 = sha256HexSync(outBytes);
      const targetDocHash = hashDocProjection(doc);
      const exportDualEval = evaluateCloudSafeDual(outBytes, doc);

      // Persist crash-recovery WAL intent BEFORE writing first export so an interrupted
      // export recovers its `targetPath -> docId` binding instead of duplicating on restart.
      await storage.save(
        intentKeyForPath(targetPath),
        encodeJsonRecord({
          direction: 'first-export',
          docId,
          expectedDiskSha256: null,
          relPath: targetPath,
          targetDiskSha256,
          targetDoc: doc,
          targetDocHash,
          targetSyncTransport:
            exportDualEval.ok ||
            !blockPrivateOnTransport ||
            !bridgePort.hasTransport(),
          version: 1,
        } satisfies PendingBridgeIntent)
      );

      const wrote = await atomicWriteDisk(targetPath, outBytes, null);

      if (!wrote.ok) {
        await storage.remove(intentKeyForPath(targetPath));
        if (wrote.reason === 'authority-lost') {
          return Object.freeze({
            conflict: wrote.conflict ?? null,
            relPath: targetPath,
            status: 'authority-lost',
          });
        }

        return reconcileFileUnlocked(targetPath, 0, true);
      }

      const stat = await fs.stat(targetPath);
      const checkpoint = projectMarkdownCheckpoint(
        doc,
        serialized.text,
        undefined,
        serialized.blockSpans
      );

      await saveRecord({
        blockIdSpanMap: checkpoint.blockIdSpanMap,
        docId,
        ...((checkpoint.frontmatterSpan ?? serialized.frontmatterSpan)
          ? {
              frontmatterSpan:
                checkpoint.frontmatterSpan ?? serialized.frontmatterSpan,
            }
          : {}),
        lastBaseText: serialized.text,
        lastDiskMtimeMs: stat?.mtimeMs,
        lastDiskSha256: wrote.sha256,
        lastDiskSize: stat?.size,
        lastDocHash: targetDocHash,
        lastFrontiers: frontiers,
        lastProjectedDoc: checkpoint.projectedDoc,
        relPath: targetPath,
        version: 1,
      });
      await storage.remove(intentKeyForPath(targetPath));

      return Object.freeze({
        docId,
        fellBackToFresh: true,
        metrics: Object.freeze({
          bytesRead: 0,
          merged: false,
          parsed: checkpoint.parsed,
          written: true,
        }),
        preservedSpanCount: 0,
        relPath: targetPath,
        rewrittenSpanCount: serialized.rewrittenSpanCount,
        sha256: wrote.sha256,
        status: 'flushed-to-disk',
      });
    });
  };

  const reconcileAll = async (): Promise<VaultReconcileReport> => {
    const authCheck = await ensureAuthority(false);

    if (!authCheck.ok) {
      return Object.freeze({
        results: Object.freeze([
          Object.freeze({
            conflict: authCheck.conflict,
            relPath: lock.lockPath,
            status: 'authority-lost' as const,
          }),
        ]),
      });
    }

    let entries;

    try {
      entries = await fs.listFiles();
    } catch {
      return Object.freeze({
        abortedReason: 'list-failed',
        results: Object.freeze([]),
      });
    }

    const diskPaths = new Set<VaultPath>();

    for (const entry of entries) {
      if (entry.kind !== 'file') continue;
      if (isIgnoredVaultFile(entry.path, includeExtensions)) continue;
      diskPaths.add(entry.path);
    }

    const records = await listAllRecords();

    // Mass-absence guard protects against unmounted folders or mid-checkout states.
    if (records.length >= 4) {
      let missingCount = 0;

      for (const rec of records) {
        if (!diskPaths.has(rec.relPath)) {
          missingCount += 1;
        }
      }
      if (missingCount / records.length >= massAbsenceThreshold) {
        return Object.freeze({
          abortedReason: 'mass-absence',
          results: Object.freeze([]),
        });
      }
    }

    const unionPaths = new Set<VaultPath>(diskPaths);

    for (const rec of records) {
      unionPaths.add(rec.relPath);
    }

    const sortedPaths = [...unionPaths].sort();
    const results: FileReconcileResult[] = [];

    for (const relPath of sortedPaths) {
      results.push(
        await withPathLock(relPath, () =>
          reconcileFileUnlocked(relPath, 0, true)
        )
      );
    }

    return Object.freeze({
      results: Object.freeze(results),
    });
  };

  const resolveConflict = async (
    target: WorkspaceBridgeTarget,
    resolution: WorkspaceBridgeConflictResolution
  ): Promise<FileReconcileResult> => {
    const resolved = await resolveTarget(target);

    if (!resolved.relPath) {
      return Object.freeze({
        message: 'Could not resolve target to a bridged VaultPath.',
        relPath: ('path' in target ? target.path : target.docId) as VaultPath,
        status: 'error',
      });
    }

    const { relPath } = resolved;

    return withPathLock(relPath, async () => {
      const authCheck = await ensureAuthority(false);

      if (!authCheck.ok) {
        return Object.freeze({
          conflict: authCheck.conflict,
          relPath,
          status: 'authority-lost',
        });
      }

      const pending = decodeJsonRecord<StoredPendingConflict>(
        await storage.load(conflictKeyForPath(relPath))
      );

      if (!pending || pending.version !== 1) {
        return Object.freeze({
          message: `No pending conflict found for "${relPath}".`,
          relPath,
          status: 'error',
        });
      }

      const { doc: currentDoc, oplog } = await readUnifiedDocAndFrontiers(
        pending.docId
      );
      const baseMain: EditorDocumentValue = {
        children: cloneJson(pending.baseDoc.children),
      };
      const crdtMain: EditorDocumentValue = {
        children: cloneJson(pending.crdtDoc.children),
      };
      const diskMain: EditorDocumentValue = {
        children: cloneJson(pending.diskDoc.children),
      };
      const schemaCtx = bridgePort.getSchemaContext(pending.docId);
      const mergeResult = computeThreeWayBranchMerge({
        base: baseMain,
        branchChanges: [
          documentChangeBetween(baseMain, diskMain, {
            isSetValued: schemaCtx.isSetValued,
          }),
        ],
        branchHead: diskMain,
        gridSpec: schemaCtx.gridSpec,
        isSetValued: schemaCtx.isSetValued,
        parentChanges: [
          documentChangeBetween(baseMain, crdtMain, {
            isSetValued: schemaCtx.isSetValued,
          }),
        ],
        parentHead: crdtMain,
        resolutions: resolution.resolutions,
        schema: schemaCtx.compiledSchema,
        strategy: 'abort',
        validateDocument: schemaCtx.validateDocument,
      });

      if (mergeResult.kind === 'conflict') {
        return Object.freeze({
          conflicts: mergeResult.conflicts,
          docId: pending.docId,
          frontmatterConflict: pending.frontmatterConflict,
          lossyBlockIds: Object.freeze([]),
          metrics: Object.freeze({
            bytesRead: 0,
            merged: false,
            parsed: false,
            written: false,
          }),
          relPath,
          status: 'conflict',
        });
      }

      const chosenFm =
        resolution.frontmatter === 'disk'
          ? getStoredFrontmatter(pending.diskDoc)
          : getStoredFrontmatter(pending.crdtDoc);
      const resolvedPendingMain =
        mergeResult.kind === 'merged'
          ? mergeResult.document.children
          : pending.crdtDoc.children;
      const resolvedFromPending = overlayMainProjection(
        pending.crdtDoc,
        resolvedPendingMain,
        chosenFm
      );

      // Carry forward any newer CRDT edits made to unrelated blocks since the conflict
      // was recorded instead of reverting the live document to `pending.crdtDoc`.
      let mergedLiveDoc = resolvedFromPending;

      if (
        currentDoc !== null &&
        !jsonEqual(currentDoc, pending.crdtDoc) &&
        !jsonEqual(currentDoc, resolvedFromPending)
      ) {
        const currentMain: EditorDocumentValue = {
          children: cloneJson(currentDoc.children),
        };
        const resolvedMain: EditorDocumentValue = {
          children: cloneJson(resolvedFromPending.children),
        };
        const newerCrdtChange = documentChangeBetween(crdtMain, currentMain, {
          isSetValued: schemaCtx.isSetValued,
        });
        const resolutionChange = documentChangeBetween(crdtMain, resolvedMain, {
          isSetValued: schemaCtx.isSetValued,
        });
        let combinedMain = resolvedMain.children;

        if (!newerCrdtChange.empty && !resolutionChange.empty) {
          const carried = computeThreeWayBranchMerge({
            base: crdtMain,
            branchChanges: [resolutionChange],
            branchHead: resolvedMain,
            gridSpec: schemaCtx.gridSpec,
            isSetValued: schemaCtx.isSetValued,
            parentChanges: [newerCrdtChange],
            parentHead: currentMain,
            schema: schemaCtx.compiledSchema,
            strategy: 'branch',
            validateDocument: schemaCtx.validateDocument,
          });

          if (carried.kind === 'merged') {
            combinedMain = carried.document.children;
          }
        } else if (!newerCrdtChange.empty && resolutionChange.empty) {
          combinedMain = currentMain.children;
        }

        const liveFm = getStoredFrontmatter(currentDoc);
        const pendingFm = getStoredFrontmatter(pending.crdtDoc);
        const finalFm =
          resolution.frontmatter !== undefined
            ? chosenFm
            : !jsonEqual(liveFm, pendingFm)
              ? liveFm
              : chosenFm;

        mergedLiveDoc = preserveNonFrontmatterMeta(
          currentDoc.meta,
          overlayMainProjection(currentDoc, combinedMain, finalFm),
          finalFm
        );
      }

      const serialized = codec.serializeFresh(mergedLiveDoc);

      if (!serialized.ok) {
        return Object.freeze({
          message: serialized.message,
          relPath,
          status: 'error',
        });
      }
      const outBytes = UTF8_ENCODER.encode(serialized.text);
      const cloudEval = evaluateCloudSafeDual(outBytes, mergedLiveDoc);
      const resolveSyncTransport =
        !bridgePort.isTransportBlocked(pending.docId) &&
        (cloudEval.ok ||
          !blockPrivateOnTransport ||
          !bridgePort.hasTransport());

      if (
        !cloudEval.ok &&
        blockPrivateOnTransport &&
        bridgePort.hasTransport()
      ) {
        bridgePort.setTransportBlocked(pending.docId, true);
      }

      const wrote = await atomicWriteDisk(
        relPath,
        outBytes,
        pending.diskSha256
      );

      if (!wrote.ok) {
        if (wrote.reason === 'authority-lost') {
          return Object.freeze({
            conflict: wrote.conflict ?? null,
            relPath,
            status: 'authority-lost',
          });
        }

        return Object.freeze({
          message: `Disk file "${relPath}" changed while resolving conflict.`,
          relPath,
          status: 'error',
        });
      }
      const [committed, stat] = await Promise.all([
        commitUnifiedDoc(
          pending.docId,
          currentDoc,
          mergedLiveDoc,
          oplog,
          resolveSyncTransport,
          relPath
        ),
        fs.stat(relPath),
      ]);
      const checkpoint = projectMarkdownCheckpoint(
        committed.concurrentEditMerged ? mergedLiveDoc : committed.doc,
        serialized.text,
        undefined,
        serialized.blockSpans
      );

      await saveRecord({
        blockIdSpanMap: checkpoint.blockIdSpanMap,
        docId: pending.docId,
        ...((checkpoint.frontmatterSpan ?? serialized.frontmatterSpan)
          ? {
              frontmatterSpan:
                checkpoint.frontmatterSpan ?? serialized.frontmatterSpan,
            }
          : {}),
        lastBaseText: serialized.text,
        lastDiskMtimeMs: stat?.mtimeMs,
        lastDiskSha256: wrote.sha256,
        lastDiskSize: stat?.size,
        lastDocHash: hashDocProjection(
          committed.concurrentEditMerged ? mergedLiveDoc : committed.doc
        ),
        lastFrontiers: committed.frontiers,
        lastProjectedDoc: checkpoint.projectedDoc,
        relPath,
        version: 1,
      });
      await storage.remove(conflictKeyForPath(relPath));

      if (committed.concurrentEditMerged) {
        await reconcileFileUnlocked(relPath, 1, false);
      }

      return Object.freeze({
        docId: pending.docId,
        fellBackToFresh: true,
        metrics: Object.freeze({
          bytesRead: 0,
          merged: true,
          parsed: checkpoint.parsed,
          written: true,
        }),
        preservedIds: Object.freeze(Object.keys(checkpoint.blockIdSpanMap)),
        preservedSpanCount: 0,
        relPath,
        rewrittenSpanCount: serialized.rewrittenSpanCount,
        sha256: wrote.sha256,
        status: 'merged',
      });
    });
  };

  const checkCloudSafe = async (
    target: WorkspaceBridgeTarget,
    checkOptions?: Readonly<{ policy?: CloudSafePolicy }>
  ): Promise<CloudSafeResult<CloudSafeFilePayload>> => {
    const authCheck = await lock.verify();

    if (!authCheck.ok) {
      return Object.freeze({
        detail: `Folder authority lost (${authCheck.reason}).`,
        ok: false,
        reason: 'authority-lost',
      });
    }

    const resolved = await resolveTarget(target);

    if (!resolved.relPath) {
      return Object.freeze({
        detail: 'Target document is not bridged to a vault path.',
        ok: false,
        reason: 'missing-file',
      });
    }

    const policy = checkOptions?.policy ?? options.cloudSafePolicy;
    const liveDoc = resolved.docId
      ? await workspace.readDocument(resolved.docId)
      : null;

    if (liveDoc) {
      const liveCheck = inspectDocumentMetaCloudSafe(liveDoc, policy);

      if (!liveCheck.ok) {
        return liveCheck;
      }
    }

    return verifyCloudSafeFile(fs, resolved.relPath, {
      ...(resolved.docId ? { docId: resolved.docId } : {}),
      ...(liveDoc ? { liveDocument: liveDoc } : {}),
      now,
      policy,
    });
  };

  const getRecord = async (
    target: WorkspaceBridgeTarget
  ): Promise<FileBridgeRecord | null> => {
    const resolved = await resolveTarget(target);

    if (!resolved.relPath) return null;

    return loadRecordByPath(resolved.relPath);
  };

  const destroy = async (): Promise<void> => {
    if (destroyed) return;
    destroyed = true;
    if (heartbeatTimer !== null) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
    if (ownsLock) {
      await lock.release();
    }
  };

  const bridge: WorkspaceFilesystemBridge = Object.freeze({
    atomicCas,
    checkCloudSafe,
    destroy,
    flushDoc,
    getRecord,
    lock,
    reconcileAll,
    reconcileFile,
    resolveConflict,
  });

  return Object.freeze({ bridge, ok: true });
};
