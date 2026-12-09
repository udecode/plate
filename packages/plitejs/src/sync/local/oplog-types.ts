import type { BlameBlockEntry, BlameTextSpan } from '../../causal/step-closure';
import type {
  DocumentChange,
  DocumentChangeJson,
} from '../../core/change/document-change';
import { cloneJson } from '../../core/change/json';
import type { EditorRuntimeCarrier } from '../../core/editor-runtime';
import type { RecordCrdtState } from '../../core/record-crdt';
import type { SensitivityLattice } from '../../core/sensitivity';
import type {
  EditorBranchConflict,
  EditorBranchConflictChoice,
} from '../../interfaces/branch';
import type {
  EditorDocumentValue,
  HistoryMissingParentPolicy,
} from '../../interfaces/editor';
import type { EditorLens } from '../../interfaces/lens';
import type { EditorSchemaIdentity } from '../../interfaces/schema';
import type { SchemaLensGraph } from '../../interfaces/schema-lens';
import type { CapabilityRevocation, CapabilityToken } from '../wire/capability';
import type { ErasureBasis, ErasureCertificate } from '../wire/crypto-shred';
import type { DidKey, SigningInput } from '../wire/did-key';
import type {
  ComplianceLedger,
  EDiscoveryManifest,
  SpoliationConflict,
} from '../wire/ediscovery';
import type {
  LegalHoldExtensionRecord,
  LegalHoldRecord,
  LegalHoldReleaseRecord,
} from '../wire/legal-hold';
import type {
  CommitProvenance,
  OplogBaseAttestation,
} from '../wire/provenance';
import type { StorageAdapter, StorageKey } from '../wire/storage-adapter';
import type {
  ExportOplogAuditChainOptions,
  OplogAuditChain,
  OplogProvenanceVerification,
  VerifyOplogProvenanceOptions,
} from './audit';
import type {
  Frontiers,
  OpId,
  OpSpan,
  PeerId,
  VersionVector,
} from './coordinates';
import type {
  DeviceIdentity,
  EncryptedEnvelope,
  KeyEpochId,
  KeyEpochRecord,
  ShreddableDekSlot,
  UnreadableEnvelope,
} from './crypto';
import type { OplogEntry, OplogEntryOnBehalfOf } from './oplog-format';
import type { BlindRelayTransport } from './relay';

export const DEFAULT_NAMESPACE = 'oplog';
export const PLAINTEXT_EPOCH_SEGMENT = 'plain';

/** Loro-inspired 4-mode export selector. */
export type OplogExportMode =
  | Readonly<{ flushedOnly?: boolean; from?: VersionVector; mode: 'update' }>
  | Readonly<{ mode: 'updates-in-range'; spans: readonly OpSpan[] }>
  | Readonly<{ mode: 'snapshot' }>
  | Readonly<{ frontiers?: Frontiers; mode: 'shallow-snapshot' }>;

/** Conflict policy when importing concurrent edits or running explicit cold 3-way merge. */
export type ColdMergeStrategy = 'auto' | 'keep-conflicts';

/** Signature verification policy enforced on `LocalOplog.importBatch`. */
export type OplogSignaturePolicy =
  | 'accept-all'
  | 'require-valid'
  | 'verify-if-present';

/** Options for `LocalOplog.importBatch`. */
export type OplogImportOptions = Readonly<{
  /** Optional extra capabilities supplementing those attached to the payload or oplog. */
  capabilities?: Iterable<CapabilityToken>;
  /**
   * Mark imported entries as already durable in the shared `StorageAdapter` so
   * subsequent `flush()` calls do not rewrite identical or re-encrypted chunks.
   */
  markFlushed?: boolean;
  /**
   * When `true`, cryptographically valid entries that violate a capability revocation
   * or `revokedCutoff` are retained as masked causal DAG headers rather than failing
   * the whole batch, preventing honest downstream commits from stalling in `pending`.
   */
  maskRevoked?: boolean;
  resolutions?: Readonly<Record<string, EditorBranchConflictChoice>>;
  /** Optional revocations merged with the oplog's configured revocations. */
  revocations?: Iterable<CapabilityRevocation>;
  /** Optional per-batch override of the oplog's `signaturePolicy`. */
  signaturePolicy?: OplogSignaturePolicy;
  strategy?: ColdMergeStrategy;
}>;

/** Discriminated result of `LocalOplog.importBatch` and `LocalOplog.mergeCold`. */
export type OplogImportResult =
  | Readonly<{
      appliedCount: number;
      document: EditorDocumentValue;
      frontiers: Frontiers;
      pendingCount: number;
      status: 'imported';
      versionVector: VersionVector;
    }>
  | Readonly<{
      document: EditorDocumentValue;
      frontiers: Frontiers;
      pendingCount: number;
      status: 'noop';
      versionVector: VersionVector;
    }>
  | Readonly<{
      document: EditorDocumentValue;
      frontiers: Frontiers;
      missingDeps: Frontiers;
      pendingCount: number;
      status: 'pending';
      versionVector: VersionVector;
    }>
  | Readonly<{
      conflicts: readonly [EditorBranchConflict, ...EditorBranchConflict[]];
      document: EditorDocumentValue;
      frontiers: Frontiers;
      mergeBase: EditorDocumentValue;
      pendingCount: number;
      remoteDocument: EditorDocumentValue;
      status: 'conflict';
      versionVector: VersionVector;
    }>
  | Readonly<{
      missingFrontiers: Frontiers;
      shallowRoot: Frontiers;
      status: 'shallow-root-mismatch';
    }>
  | Readonly<{
      actualSchema: string;
      expectedSchema: string;
      status: 'schema-mismatch';
    }>
  | Readonly<{
      message: string;
      status: 'invalid';
    }>;

/** Discriminated result of `LocalOplog.load`. */
export type OplogLoadResult =
  | Readonly<{
      appliedCount: number;
      document: EditorDocumentValue;
      frontiers: Frontiers;
      pendingCount: number;
      status: 'empty' | 'loaded';
      unreadable: readonly UnreadableEnvelope[];
      versionVector: VersionVector;
    }>
  | Readonly<{
      document: EditorDocumentValue;
      frontiers: Frontiers;
      missingDeps: Frontiers;
      pendingCount: number;
      status: 'pending';
      unreadable: readonly UnreadableEnvelope[];
      versionVector: VersionVector;
    }>
  | Readonly<{
      conflicts: readonly [EditorBranchConflict, ...EditorBranchConflict[]];
      document: EditorDocumentValue;
      frontiers: Frontiers;
      mergeBase: EditorDocumentValue;
      pendingCount: number;
      remoteDocument: EditorDocumentValue;
      status: 'conflict';
      unreadable: readonly UnreadableEnvelope[];
      versionVector: VersionVector;
    }>
  | Readonly<{
      missingFrontiers: Frontiers;
      shallowRoot: Frontiers;
      status: 'shallow-root-mismatch';
      unreadable: readonly UnreadableEnvelope[];
    }>
  | Readonly<{
      actualSchema: string;
      expectedSchema: string;
      status: 'schema-mismatch';
      unreadable: readonly UnreadableEnvelope[];
    }>;

/** Options for `LocalOplog.compact`. */
export type OplogCompactOptions = Readonly<{
  frontiers?: Frontiers;
  shallow?: boolean;
}>;

/** Receipt returned by `LocalOplog.compact`. */
export type OplogCompactResult = Readonly<{
  frontiers: Frontiers;
  removedKeys: readonly StorageKey[];
  shallow: boolean;
  snapshotKey: StorageKey;
}>;

/** E2EE configuration for `LocalOplog` and `localSync`. */
export type LocalE2eeConfig = Readonly<{
  identity: DeviceIdentity;
  initialEpochs: readonly [KeyEpochRecord, ...KeyEpochRecord[]];
  /** Optional per-envelope byte budget for chunking large encrypted snapshots on relay publication (defaults to 256 KiB). */
  maxEnvelopeBytes?: number;
  relay?: BlindRelayTransport;
  /** Optional retention bucket tag for v2 shreddable DEK envelopes (enables `useShreddableDek`). */
  retentionBucket?: string;
  spaceId: string;
  trustedGenesisEpochId: KeyEpochId;
  /** When `true`, seals new envelopes as `version: 2` under write-once shreddable DEKs. */
  useShreddableDek?: boolean;
}>;

/** Options for `LocalOplog.cryptoShred`. */
export type LocalOplogCryptoShredOptions = Readonly<{
  /** Must be `true` to purge a plaintext oplog (`method: 'storage-purge'`). */
  allowPlaintextPurge?: boolean;
  /** Legal or policy basis (defaults to `'gdpr-art-17'`). */
  basis?: ErasureBasis;
  /** Optional retention bucket filter for E2EE DEK shredding. */
  bucketIds?: readonly string[];
  /** Optional epoch filter for E2EE DEK shredding. */
  epochIds?: readonly KeyEpochId[];
  /** Explicit wall-clock timestamp (ms) for hold evaluation and certificate issuance. */
  now?: number;
  /** Optional reason string attested in the `ErasureCertificate`. */
  reason?: string;
  /** `'document'` shreds the whole doc (default); `'before-frontier'` seals a shallow root then shreds pre-root DEKs. */
  scope?: 'before-frontier' | 'document';
  /** Target frontier for `scope: 'before-frontier'` (defaults to current frontiers). */
  shallowFrontier?: Frontiers;
  /** Ed25519 signer attesting the signed `ErasureCertificate`. */
  signer: SigningInput;
}>;

/** Options for `LocalOplog.exportEDiscoveryManifest`. */
export type LocalOplogEDiscoveryOptions = Readonly<{
  /** Optional external case reference. */
  caseRef?: string;
  /** Include the signed `OplogAuditChain` (defaults to `true`). */
  includeAuditChain?: boolean;
  /** Include the current document canonical digest (defaults to `true`). */
  includeDocument?: boolean;
  /** Litigation or compliance matter ID (defaults to `docId`). */
  matterId?: string;
  /** Explicit wall-clock timestamp (ms) for manifest issuance. */
  now?: number;
  /** Ed25519 signer attesting the `EDiscoveryManifest`. */
  signer: SigningInput;
}>;

/** Options for `createLocalOplog`. */
export type CreateLocalOplogOptions = Readonly<{
  /** Allow local wall-clock expiry of `'compliance'` holds (defaults to `false`; client devices never expire compliance holds on local clock alone). */
  allowLocalComplianceExpiry?: boolean;
  /** Default `CapabilityToken` attached to commits signed by `signer`. */
  capability?: CapabilityToken;
  /** Trusted root `did:key`s for offline capability chain verification. */
  capabilityTrustRoots?: readonly DidKey[];
  compactAfterOps?: number;
  createEditor?: (initialValue?: EditorDocumentValue) => EditorRuntimeCarrier;
  /** Default C2PA-shaped provenance assertion attached to local commits when `commitOptions.provenance` is omitted. */
  defaultProvenance?: CommitProvenance;
  docId: string;
  e2ee?: LocalE2eeConfig;
  editor?: EditorRuntimeCarrier;
  /** Trusted root `did:key`s for `ErasureCertificate` verification. */
  erasureTrustRoots?: readonly DidKey[];
  /** Trusted root `did:key`s for WORM `LegalHold` placement/extension/release. */
  holdTrustRoots?: readonly DidKey[];
  initialValue?: EditorDocumentValue;
  maxChunkBytes?: number;
  namespace?: string;
  peerId?: PeerId;
  /** Optional named-lens resolver for offline `CapabilityScope.lens` enforcement. */
  resolveLens?: (lensName: string) => EditorLens | null;
  /** Optional resource identifier used for capability matching (defaults to `docId`). */
  resource?: string;
  /** Optional convergent G-Set capability revocations checked on import and provenance verification. */
  revocations?: readonly CapabilityRevocation[];
  schemaLenses?: SchemaLensGraph;
  /** Sensitivity lattice used for capability clearance attenuation and lens compilation. */
  sensitivityLattice?: SensitivityLattice;
  /** Signature verification policy on `importBatch` (defaults to `'verify-if-present'`). */
  signaturePolicy?: OplogSignaturePolicy;
  /** Optional default Ed25519 signer (`SigningIdentity` or `DeviceIdentity`) signing local commits. */
  signer?: SigningInput;
  storage?: StorageAdapter;
  /** Optional direct trusted signer allowlist for `importBatch` / `verifyProvenance`. */
  trustedSigners?: readonly DidKey[];
}>;

/** Options for `LocalOplog.commit` and `LocalOplog.commitSigned`. */
export type OplogCommitOptions = Readonly<{
  author?: string;
  /** Optional `CapabilityToken` authorizing this commit (overrides oplog default). */
  capability?: CapabilityToken;
  /** Optional explicit causal parent frontiers (defaults to current oplog frontiers). */
  deps?: Frontiers;
  /** Optional region-attested client attribution for federated `SyncServer` entries. */
  onBehalfOf?: OplogEntryOnBehalfOf;
  /** Optional client `CapabilityToken` cached alongside `onBehalfOf.capabilityCid`. */
  onBehalfOfCapability?: CapabilityToken;
  origin?: string;
  /** Optional C2PA-shaped provenance assertion authenticated inside `contentHash`. */
  provenance?: CommitProvenance;
  reverts?: readonly OpId[];
  /** Optional per-commit Ed25519 signer (overrides oplog default). */
  signer?: SigningInput;
  timestamp?: number;
  txId?: string;
}>;

/** Result of `LocalOplog.applyRevocations`. */
export type OplogApplyRevocationsResult = Readonly<{
  addedCount: number;
  document: EditorDocumentValue;
  frontiers: Frontiers;
  maskedOpIds: readonly OpId[];
}>;

/** Options for `LocalOplog.applyErasureCertificate`. */
export type OplogApplyErasureOptions = Readonly<{
  allowPlaintextPurge?: boolean;
  erasureTrustRoots?: Iterable<DidKey>;
  now?: number;
}>;

/** Result of `LocalOplog.applyErasureCertificate`. */
export type OplogApplyErasureResult =
  | Readonly<{ status: 'already-applied' }>
  | Readonly<{ status: 'applied' }>
  | Readonly<{ reason: string; status: 'invalid' }>
  | Readonly<{
      blockingHoldIds: readonly string[];
      conflict: SpoliationConflict;
      status: 'spoliation-conflict';
    }>;

/** Filter for `LocalOplog.entries`. */
export type OplogEntryFilter = Readonly<{
  author?: string;
  origin?: string;
  txId?: string;
}>;

/** Discriminated result of `LocalOplog.checkout`. */
export type OplogCheckoutResult =
  | Readonly<{
      document: EditorDocumentValue;
      frontiers: Frontiers;
      status: 'ok';
      versionVector: VersionVector;
    }>
  | Readonly<{ missing: Frontiers; status: 'missing-frontiers' }>
  | Readonly<{ shallowRoot: Frontiers; status: 'before-shallow-root' }>;

/** Discriminated result of `LocalOplog.diff`. */
export type OplogDiffResult =
  | Readonly<{
      added: readonly OplogEntry[];
      change: DocumentChange;
      commonFrontiers: Frontiers;
      fromDocument: EditorDocumentValue;
      removed: readonly OplogEntry[];
      status: 'ok';
      toDocument: EditorDocumentValue;
    }>
  | Readonly<{ missing: Frontiers; status: 'missing-frontiers' }>
  | Readonly<{ shallowRoot: Frontiers; status: 'before-shallow-root' }>;

/** Attributed UTF-16 text span inside a block returned by `LocalOplog.blame`. */
export type BlameSpan = BlameTextSpan<OpId>;

/** Attributed block entry returned by `LocalOplog.blame`. */
export type BlockBlame = BlameBlockEntry<OpId>;

/** Discriminated result of `LocalOplog.blame`. */
export type OplogBlameResult =
  | Readonly<{
      blocks: readonly BlockBlame[];
      frontiers: Frontiers;
      status: 'ok';
    }>
  | Readonly<{ missing: Frontiers; status: 'missing-frontiers' }>
  | Readonly<{ shallowRoot: Frontiers; status: 'before-shallow-root' }>;

/** Discriminated selector for causal selective `LocalOplog.revert`. */
export type OplogRevertTarget =
  | Readonly<{ author: string; kind: 'author' }>
  | Readonly<{ kind: 'opIds'; opIds: readonly OpId[] }>
  | Readonly<{ kind: 'origin'; origin: string }>
  | Readonly<{ kind: 'spans'; spans: readonly OpSpan[] }>
  | Readonly<{ kind: 'txId'; txId: string }>;

/** Options for `LocalOplog.revert`. */
export type OplogRevertOptions = Readonly<{
  dryRun?: boolean;
  onMissingParent?: HistoryMissingParentPolicy;
  revertAuthor?: string;
  revertOrigin?: string;
  timestamp?: number;
  txId?: string;
}>;

/** Discriminated result of `LocalOplog.revert`. */
export type OplogRevertResult =
  | Readonly<{
      change: DocumentChange;
      document: EditorDocumentValue;
      entry: OplogEntry;
      frontiers: Frontiers;
      revertedOps: readonly OpId[];
      skippedOps: readonly OpId[];
      status: 'applied';
    }>
  | Readonly<{
      change: DocumentChange;
      document: EditorDocumentValue;
      frontiers: Frontiers;
      revertedOps: readonly OpId[];
      skippedOps: readonly OpId[];
      status: 'preview';
    }>
  | Readonly<{
      missingParents: readonly string[];
      reason: string;
      status: 'blocked';
    }>
  | Readonly<{ shallowRoot: Frontiers; status: 'before-shallow-root' }>
  | Readonly<{ missing: Frontiers; status: 'missing-frontiers' }>
  | Readonly<{ status: 'empty' }>;

/** Headless causal oplog supporting 4-mode Loro export, pending deps, canonical replay, checkout/diff/blame/revert, cold merge, and E2EE. */
export type LocalOplog = Readonly<{
  applyErasureCertificate: (
    certificate: ErasureCertificate,
    options?: OplogApplyErasureOptions
  ) => Promise<OplogApplyErasureResult>;
  applyHoldRecord: (
    record: LegalHoldExtensionRecord | LegalHoldRecord | LegalHoldReleaseRecord,
    options?: Readonly<{ now?: number; trustRoots?: readonly DidKey[] }>
  ) => Promise<ComplianceLedger>;
  applyRevocations: (
    revocations: Iterable<CapabilityRevocation>,
    options?: Readonly<{ capabilities?: Iterable<CapabilityToken> }>
  ) => Promise<OplogApplyRevocationsResult>;
  blame: (frontiers?: Frontiers) => OplogBlameResult;
  checkout: (frontiers: Frontiers) => OplogCheckoutResult;
  commit: (
    change: DocumentChange | DocumentChangeJson,
    options?: OplogCommitOptions
  ) => OplogEntry;
  commitSigned: (
    change: DocumentChange | DocumentChangeJson,
    options?: OplogCommitOptions
  ) => Promise<OplogEntry>;
  compact: (options?: OplogCompactOptions) => Promise<OplogCompactResult>;
  conflicts: () => readonly EditorBranchConflict[];
  cryptoShred: (
    options: LocalOplogCryptoShredOptions
  ) => Promise<ErasureCertificate>;
  destroy: () => void;
  diff: (from: Frontiers, to: Frontiers) => OplogDiffResult;
  readonly docId: string;
  document: () => EditorDocumentValue;
  readonly e2eeEnabled?: boolean;
  entries: (filter?: OplogEntryFilter) => readonly OplogEntry[];
  export: (mode: OplogExportMode) => Promise<Uint8Array>;
  exportAuditChain: (
    options?: ExportOplogAuditChainOptions
  ) => Promise<OplogAuditChain>;
  exportCapabilities: () => readonly CapabilityToken[];
  exportEDiscoveryManifest: (
    options: LocalOplogEDiscoveryOptions
  ) => Promise<EDiscoveryManifest>;
  exportEntry: (opId: OpId) => Promise<Uint8Array | null>;
  exportRevocations: () => readonly CapabilityRevocation[];
  flush: () => Promise<StorageKey | null>;
  frontiers: () => Frontiers;
  frontiersToVersionVector: (frontiers: Frontiers) => VersionVector | null;
  importBatch: (
    payloads: readonly Uint8Array[],
    options?: OplogImportOptions
  ) => Promise<OplogImportResult>;
  importDekSlot: (slot: ShreddableDekSlot) => Promise<boolean>;
  importEnvelope: (envelope: EncryptedEnvelope) => Promise<boolean>;
  listComplianceLedger: (
    options?: Readonly<{ signer?: SigningInput }>
  ) => Promise<ComplianceLedger>;
  listDekSlots: () => Promise<readonly ShreddableDekSlot[]>;
  listEnvelopes: () => Promise<readonly EncryptedEnvelope[]>;
  listKeyEpochs: () => readonly KeyEpochRecord[];
  load: () => Promise<OplogLoadResult>;
  maskedOpIds: () => readonly OpId[];
  mergeCold: (
    options: Readonly<{
      base: EditorDocumentValue;
      baseSchema?: EditorSchemaIdentity | string;
      remote: EditorDocumentValue;
      remoteSchema?: EditorSchemaIdentity | string;
      resolutions?: Readonly<Record<string, EditorBranchConflictChoice>>;
      strategy?: ColdMergeStrategy;
    }>
  ) => OplogImportResult;
  readonly peerId: PeerId;
  pendingCount: () => number;
  recordCrdtState: () => RecordCrdtState;
  resolveConflicts: (
    resolutions: Readonly<Record<string, EditorBranchConflictChoice>>
  ) => OplogEntry | null;
  revert: (
    target: OplogRevertTarget,
    options?: OplogRevertOptions
  ) => OplogRevertResult;
  rotateEpoch: (
    record: KeyEpochRecord,
    options?: Readonly<{ persist?: boolean }>
  ) => Promise<void>;
  schemaFingerprint: () => Promise<string>;
  shallowRoot: () => Frontiers | null;
  verifyProvenance: (
    options?: VerifyOplogProvenanceOptions
  ) => Promise<OplogProvenanceVerification>;
  versionVector: () => VersionVector;
}>;

/** Conflict metadata retained while unresolved branch conflicts are active. */
type PendingConflictContext = Readonly<{
  base: EditorDocumentValue;
  conflictMaterializedDoc: EditorDocumentValue;
  localHead: EditorDocumentValue;
  remoteHead: EditorDocumentValue;
}>;

/**
 * Single mutable state container for all rollback-covered LocalOplog bindings.
 * Every ingest transaction snapshots and restores this exact record atomically
 * via snapshotOplogIngestState / restoreOplogIngestState.
 */
export type OplogIngestState = {
  activeConflicts: readonly EditorBranchConflict[];
  baseDocument: EditorDocumentValue;
  currentDocument: EditorDocumentValue;
  currentFrontiers: Frontiers;
  currentRecordCrdt: RecordCrdtState;
  currentVv: VersionVector;
  flushedEntryKeys: Set<string>;
  flushedPendingKeys: Set<string>;
  foreignProvenanceDirty: boolean;
  hasAuthoritativeBase: boolean;
  knownCapabilities: Map<string, CapabilityToken>;
  knownForeignBaseHashes: Map<string, Set<string>>;
  knownForeignWrapperIdsBySchema: Map<string, Map<string, string>>;
  lastBaseAttestation: OplogBaseAttestation | undefined;
  localCounter: number;
  maxLamport: number;
  pendingConflictContext: PendingConflictContext | null;
  pendingEntries: Map<string, OplogEntry>;
  readyEntries: Map<string, OplogEntry>;
  revokedMaskedOpKeys: Set<string>;
  shallowBaseVvState: VersionVector;
  shallowLamportFloorState: number;
  shallowRecordCrdtState: RecordCrdtState | null;
  shallowRootHashesState: readonly string[] | null;
  shallowRootState: Frontiers | null;
};

/** Immutable rollback checkpoint of OplogIngestState. */
export type OplogIngestSnapshot = Readonly<{
  activeConflicts: readonly EditorBranchConflict[];
  baseDocument: EditorDocumentValue;
  currentDocument: EditorDocumentValue;
  currentFrontiers: Frontiers;
  currentRecordCrdt: RecordCrdtState;
  currentVv: VersionVector;
  flushedEntryKeys: Set<string>;
  flushedPendingKeys: Set<string>;
  foreignProvenanceDirty: boolean;
  hasAuthoritativeBase: boolean;
  knownCapabilities: Map<string, CapabilityToken>;
  knownForeignBaseHashes: Map<string, Set<string>>;
  knownForeignWrapperIdsBySchema: Map<string, Map<string, string>>;
  lastBaseAttestation: OplogBaseAttestation | undefined;
  localCounter: number;
  maxLamport: number;
  pendingConflictContext: PendingConflictContext | null;
  pendingEntries: Map<string, OplogEntry>;
  readyEntries: Map<string, OplogEntry>;
  revokedMaskedOpKeys: Set<string>;
  shallowBaseVvState: VersionVector;
  shallowLamportFloorState: number;
  shallowRecordCrdtState: RecordCrdtState | null;
  shallowRootHashesState: readonly string[] | null;
  shallowRootState: Frontiers | null;
}>;

/** Captures a deep snapshot of all rollback-covered OplogIngestState fields. */
export const snapshotOplogIngestState = (
  state: OplogIngestState
): OplogIngestSnapshot => ({
  activeConflicts: state.activeConflicts,
  baseDocument: cloneJson(state.baseDocument),
  currentDocument: cloneJson(state.currentDocument),
  currentFrontiers: state.currentFrontiers,
  currentRecordCrdt: state.currentRecordCrdt,
  currentVv: state.currentVv,
  flushedEntryKeys: new Set(state.flushedEntryKeys),
  flushedPendingKeys: new Set(state.flushedPendingKeys),
  foreignProvenanceDirty: state.foreignProvenanceDirty,
  hasAuthoritativeBase: state.hasAuthoritativeBase,
  knownCapabilities: new Map(state.knownCapabilities),
  knownForeignBaseHashes: new Map(
    [...state.knownForeignBaseHashes.entries()].map(([k, set]) => [
      k,
      new Set(set),
    ])
  ),
  knownForeignWrapperIdsBySchema: new Map(
    [...state.knownForeignWrapperIdsBySchema.entries()].map(([k, map]) => [
      k,
      new Map(map),
    ])
  ),
  lastBaseAttestation: state.lastBaseAttestation,
  localCounter: state.localCounter,
  maxLamport: state.maxLamport,
  pendingConflictContext: state.pendingConflictContext,
  pendingEntries: new Map(state.pendingEntries),
  readyEntries: new Map(state.readyEntries),
  revokedMaskedOpKeys: new Set(state.revokedMaskedOpKeys),
  shallowBaseVvState: state.shallowBaseVvState,
  shallowLamportFloorState: state.shallowLamportFloorState,
  shallowRecordCrdtState: state.shallowRecordCrdtState,
  shallowRootHashesState: state.shallowRootHashesState,
  shallowRootState: state.shallowRootState,
});

/** Restores all rollback-covered OplogIngestState fields atomically from a snapshot. */
export const restoreOplogIngestState = (
  state: OplogIngestState,
  snap: OplogIngestSnapshot
): void => {
  state.baseDocument = snap.baseDocument;
  state.currentDocument = snap.currentDocument;
  state.currentRecordCrdt = snap.currentRecordCrdt;
  state.shallowRootState = snap.shallowRootState;
  state.shallowRootHashesState = snap.shallowRootHashesState;
  state.shallowBaseVvState = snap.shallowBaseVvState;
  state.shallowLamportFloorState = snap.shallowLamportFloorState;
  state.shallowRecordCrdtState = snap.shallowRecordCrdtState;
  state.lastBaseAttestation = snap.lastBaseAttestation;
  state.readyEntries.clear();
  for (const [k, v] of snap.readyEntries) state.readyEntries.set(k, v);
  state.pendingEntries.clear();
  for (const [k, v] of snap.pendingEntries) state.pendingEntries.set(k, v);
  state.revokedMaskedOpKeys.clear();
  for (const k of snap.revokedMaskedOpKeys) state.revokedMaskedOpKeys.add(k);
  state.knownCapabilities.clear();
  for (const [k, v] of snap.knownCapabilities) {
    state.knownCapabilities.set(k, v);
  }
  state.flushedEntryKeys.clear();
  for (const k of snap.flushedEntryKeys) state.flushedEntryKeys.add(k);
  state.flushedPendingKeys.clear();
  for (const k of snap.flushedPendingKeys) state.flushedPendingKeys.add(k);
  state.knownForeignBaseHashes.clear();
  for (const [k, set] of snap.knownForeignBaseHashes) {
    state.knownForeignBaseHashes.set(k, set);
  }
  state.knownForeignWrapperIdsBySchema.clear();
  for (const [k, map] of snap.knownForeignWrapperIdsBySchema) {
    state.knownForeignWrapperIdsBySchema.set(k, map);
  }
  state.foreignProvenanceDirty = snap.foreignProvenanceDirty;
  state.currentFrontiers = snap.currentFrontiers;
  state.currentVv = snap.currentVv;
  state.maxLamport = snap.maxLamport;
  state.localCounter = snap.localCounter;
  state.activeConflicts = snap.activeConflicts;
  state.pendingConflictContext = snap.pendingConflictContext;
  state.hasAuthoritativeBase = snap.hasAuthoritativeBase;
};
