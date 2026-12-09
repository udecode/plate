import type { DocumentChange } from '../core/change/document-change';
import { cloneJson, isRecord } from '../core/change/json';
import type { EditorRuntimeCarrier } from '../core/editor-runtime';
import {
  getValueRecords,
  showsValueRecords,
  showValueRecords,
  withValueRecords,
} from '../core/record-store';
import type {
  EditorBranchConflict,
  EditorBranchConflictChoice,
} from '../interfaces/branch';
import type {
  BlockIdSpanMap,
  TextSourceSpan,
  WorkspaceDocumentCodec,
} from '../interfaces/bridge';
import type { Editor, EditorDocumentValue } from '../interfaces/editor';
import type { Frontiers } from '../sync/wire/coordinates';
import { isPlainObject } from '../sync/wire/json';
import { sha256HexSync } from '../sync/wire/sha256';
import type { StorageAdapter } from '../sync/wire/storage-adapter';
import type {
  FolderAuthorityAcquireOptions,
  FolderAuthorityConflict,
  FolderAuthorityLock,
} from './authority-lock';
import type {
  CloudSafeFilePayload,
  CloudSafePolicy,
  CloudSafeResult,
} from './frontmatter-cloud-safe';
import {
  type FileSystemAdapter,
  normalizeVaultPath,
  type VaultPath,
} from './fs-adapter';
import type { DocId, DocSummary, Workspace } from './types';

export const UTF8_ENCODER = new TextEncoder();
// Preserve leading UTF-8 BOM (`\uFEFF`) so span-preserving writes never strip BOM bytes.
export const UTF8_DECODER = new TextDecoder('utf-8', {
  fatal: true,
  ignoreBOM: true,
});
const UTF8_JSON_DECODER = new TextDecoder('utf-8', { fatal: true });
const MARKDOWN_FRONTMATTER_KEY = 'markdown.frontmatter';
const CONFLICT_FILE_PATTERN = /\.conflict-[0-9a-f]{6,16}\.[^./]+$/i;
const IGNORED_PATH_PREFIXES = ['.git/', '.obsidian/', '.workspace/'] as const;
export const MAX_CAS_RETRIES = 3;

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
export type PendingBridgeIntent = Readonly<{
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
export type StoredPendingConflict = Readonly<{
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

export const defaultPathToDocId = (relPath: VaultPath): DocId =>
  `md-${sha256HexSync(relPath).slice(0, 24)}` as DocId;

export const defaultDocIdToPath = (docId: DocId): VaultPath | null =>
  normalizeVaultPath(`${docId}.md`);

export const isIgnoredVaultFile = (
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

export const makeConflictSiblingPath = (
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

export const icloudStubPathFor = (relPath: VaultPath): VaultPath | null => {
  const lastSlash = relPath.lastIndexOf('/');
  const dir = lastSlash === -1 ? '' : relPath.slice(0, lastSlash + 1);
  const base = lastSlash === -1 ? relPath : relPath.slice(lastSlash + 1);

  return normalizeVaultPath(`${dir}.${base}.icloud`);
};

export const canonicalDocProjection = (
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

export const hashDocProjection = (doc: EditorDocumentValue): string =>
  sha256HexSync(JSON.stringify(canonicalDocProjection(doc)));

export const getStoredFrontmatter = (doc: EditorDocumentValue): unknown =>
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

export const applyFrontmatterToDoc = (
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

export const overlayMainProjection = (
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

export const extractBlockEncodedHashes = (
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

export const findTouchedLossyBlockIds = (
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

export const preserveNonFrontmatterMeta = (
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

export const decodeJsonRecord = <T>(bytes: Uint8Array | null): T | null => {
  if (!bytes) return null;
  try {
    return JSON.parse(UTF8_JSON_DECODER.decode(bytes)) as T;
  } catch {
    return null;
  }
};

export const encodeJsonRecord = (value: unknown): Uint8Array =>
  UTF8_ENCODER.encode(JSON.stringify(value));

export const isValidStoredBridgeRecord = (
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
