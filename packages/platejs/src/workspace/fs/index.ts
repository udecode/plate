export {
  type DirectoryHandleFsOptions,
  type FileSystemAdapter,
  type FileSystemEntry,
  type FileSystemStat,
  directoryHandleFileSystemAdapter,
  memoryFileSystemAdapter,
} from './adapters';
export { openWorkspaceFilesystemBridge } from './bridge';
export {
  CANONICAL_AUTHORITY_LOCK_PATH,
  acquireFolderAuthorityLock,
  assertCloudSafeReceipt,
  isCloudSafeReceipt,
  verifyCloudSafeFile,
} from './cloud-safe';
export {
  type CloudSafeDenialReason,
  type CloudSafeEvaluation,
  type CloudSafePolicy,
  DEFAULT_CLOUD_SAFE_POLICY,
  inspectDocumentMetaCloudSafe,
  inspectFrontmatterCloudSafe,
  parseStrictFrontmatter,
  type StrictFrontmatterResult,
} from './cloud-safe-policy';
export { type VaultPath, isValidVaultPath, normalizeVaultPath } from './path';
export { rebindDocumentIds } from './rebind';
export type {
  BlockIdSpanMap,
  BlockSpanEntry,
  CloudSafeFilePayload,
  CloudSafeReceipt,
  CloudSafeResult,
  FileBridgeRecord,
  FileReconcileMetrics,
  FileReconcileResult,
  FolderAuthorityAcquireOptions,
  FolderAuthorityAcquireResult,
  FolderAuthorityCheckResult,
  FolderAuthorityConflict,
  FolderAuthorityLease,
  FolderAuthorityLock,
  ForeignSyncSentinel,
  ForeignSyncSentinelKind,
  OpenWorkspaceFilesystemBridgeResult,
  RebindDocumentIdsOptions,
  RebindDocumentIdsResult,
  TextSourceSpan,
  VaultReconcileReport,
  VerifyCloudSafeFileOptions,
  WorkspaceBridgeConflictPolicy,
  WorkspaceBridgeConflictResolution,
  WorkspaceBridgeDeletePolicy,
  WorkspaceBridgeDocuments,
  WorkspaceBridgeTarget,
  WorkspaceFilesystemBridge,
  WorkspaceFilesystemBridgeOptions,
} from './types';
