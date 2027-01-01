import type { DocumentJSON, NodeJSON } from '../../core';
import type { DocId, DocSummary } from '../types';
import type { FileSystemAdapter } from './adapters';
import type { CloudSafePolicy } from './cloud-safe-policy';
import type { VaultPath } from './path';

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
  readonly liveDocument?: DocumentJSON;
  readonly now?: () => number;
  readonly policy?: CloudSafePolicy;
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
  readonly lastProjectedDoc: DocumentJSON;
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

/** The documents that a bridge keeps the same as files. */
export interface WorkspaceBridgeDocuments {
  /** Puts what a file holds in place of a document, and creates the document when there is none. */
  readonly importCold: (
    docId: DocId,
    document: DocumentJSON
  ) => Promise<unknown>;
  readonly readDocument: (docId: DocId) => Promise<DocumentJSON | null>;
}

/** Configuration options for opening a workspace filesystem bridge. */
export interface WorkspaceFilesystemBridgeOptions {
  readonly authority?: FolderAuthorityAcquireOptions;
  readonly blockPrivateOnTransport?: boolean;
  readonly cloudSafePolicy?: CloudSafePolicy;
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
    options?: Readonly<{ policy?: CloudSafePolicy }>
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

/** Options for preserving or minting stable block IDs across reparsed documents. */
export interface RebindDocumentIdsOptions {
  readonly baseDoc?: DocumentJSON | readonly NodeJSON[];
  readonly baseSpans?: readonly unknown[] | Readonly<Record<string, unknown>>;
  readonly mintId?: (
    index: number,
    block: NodeJSON,
    occupied: ReadonlySet<string>
  ) => string;
  readonly nextDoc: DocumentJSON | readonly NodeJSON[];
  readonly nextSpans?: readonly unknown[] | Readonly<Record<string, unknown>>;
}

/** Result of `rebindDocumentIds` containing the rebound document and span map. */
export interface RebindDocumentIdsResult {
  readonly blockIdSpanMap: BlockIdSpanMap;
  readonly document: DocumentJSON;
}
