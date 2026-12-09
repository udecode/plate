import { hasAuthoredRuntime } from '../../core/authored-runtime';
import { computeThreeWayBranchMerge } from '../../core/branch-merge';
import {
  canonicalDocumentDigest,
  canonicalJsonString,
} from '../../core/canonical-digest';
import {
  type AppliedOpTraceEntry,
  type BlameBlockEntry,
  type BlameTextSpan,
  computeDocumentBlame,
  deduplicateRestoredSteps,
  evaluateStepLiveness,
  remapV4StepsIds,
} from '../../core/causal/step-closure';
import {
  createV4DocumentChange,
  DocumentChange,
  type DocumentChangeJson,
  documentChangeBetween,
  getV4RecordSteps,
  getV4Steps,
} from '../../core/change/document-change';
import { cloneJson, isRecord, jsonEqual } from '../../core/change/json';
import type { JsonEditorValue } from '../../core/change/tokens';
import { extractV4Between } from '../../core/change/v4/extract';
import { gridSchemaSpecOf } from '../../core/change/v4/grid';
import {
  collectAllValueElementIds,
  remintIntroducedV4Steps,
} from '../../core/change/v4/ids';
import {
  applyRecordPropDelta,
  composeRecordPropDeltas,
  isEmptyRecordPropDelta,
  stripOverriddenRecordPropDelta,
} from '../../core/change/v4/record-delta';
import {
  applyV4RecordSteps,
  filterDeltaByExpected,
  readRecordFieldBaseWriteId,
  readRecordFieldWriteId,
  readRecordWriteId,
} from '../../core/change/v4/record-steps';
import {
  type V4RecordPropDelta,
  type V4Step,
  V4_RECORD_META_SET,
  V4_REGISTER_SET,
} from '../../core/change/v4/types';
import {
  type EditorRuntimeCarrier,
  getEditorRuntimeOwner,
} from '../../core/editor-runtime';
import { isEditorLens } from '../../core/lens';
import { getCompiledEditorSchema } from '../../core/plugin-registry';
import {
  applyRecordCrdtOp,
  compareRecordStamp,
  createRecordCrdtState,
  createRecordStamp,
  materializeRecordCrdtState,
  observeRecordSetRemovals,
  type RecordCrdtOp,
  type RecordCrdtState,
  type RecordStamp,
} from '../../core/record-crdt';
import {
  getRecordSetVersion,
  getValueRecords,
  readRecord,
  recordStoreFromJson,
  recordStoreToJson,
  showValueRecords,
} from '../../core/record-store';
import {
  registerSetValuedResolver,
  schemaSetValuedResolver,
} from '../../core/schema-compiler';
import {
  isSchemaLensGraph,
  isSchemaLensWrapperId,
  SchemaLensError,
  translateDocumentChangeWithSchemaLens,
  translateDocumentWithSchemaLens,
  translateRecordCrdtStateWithSchemaLens,
} from '../../core/schema-lens';
import { computeEditorWireSchemaFingerprint } from '../../core/schema-wire-fingerprint';
import {
  DEFAULT_SENSITIVITY_LATTICE,
  type SensitivityLattice,
} from '../../core/sensitivity';
import { readDocumentSensitivity } from '../../core/sensitivity-document';
import { createEditor } from '../../create-editor';
import type {
  EditorBranchConflict,
  EditorBranchConflictChoice,
} from '../../interfaces/branch';
import type {
  EditorDocumentValue,
  HistoryMissingParentPolicy,
} from '../../interfaces/editor';
import type { EditorJsonValue } from '../../interfaces/json';
import type { EditorLens } from '../../interfaces/lens';
import type { EditorSchemaIdentity } from '../../interfaces/schema';
import type { SchemaLensGraph } from '../../interfaces/schema-lens';
import {
  getAttachedTelemetrySink,
  registerTelemetryHost,
} from '../../telemetry/internal';
import { TelemetryOp } from '../../telemetry/types';
import {
  type CapabilityRevocation,
  type CapabilityToken,
  verifyCapability,
} from '../wire/capability';
import {
  capabilityScopeToLens,
  composeLenses,
  verifyLensCanonicalTransition,
} from '../wire/capability-lens';
import {
  computeDestroyedKeyDigest,
  type ErasureBasis,
  type ErasureCertificate,
  issueErasureCertificate,
  type ShreddedEntryHeader,
  verifyErasureCertificate,
} from '../wire/crypto-shred';
import { type DidKey, didKeyOf, type SigningInput } from '../wire/did-key';
import {
  buildComplianceLedger,
  type ComplianceLedger,
  type ComplianceLedgerEntry,
  complianceEntryTimestamp,
  createEDiscoveryManifest,
  type EDiscoveryManifest,
  materializeHoldStates,
  type SpoliationConflict,
} from '../wire/ediscovery';
import type {
  LegalHoldExtensionRecord,
  LegalHoldRecord,
  LegalHoldReleaseRecord,
} from '../wire/legal-hold';
import {
  evaluateActiveLegalHolds,
  validateHoldTransition,
} from '../wire/legal-hold-eval';
import { rebaseOver, SYNC_REBASE } from '../wire/protocol';
import {
  type CommitProvenance,
  normalizeCommitProvenance,
  type OplogBaseAttestation,
  signBaseAttestation,
  signOplogEntryHash,
  verifyBaseAttestation,
} from '../wire/provenance';
import { sha256HexSync } from '../wire/sha256';
import type {
  StorageAdapter,
  StorageChunk,
  StorageKey,
} from '../wire/storage-adapter';
import {
  buildOplogAuditChain,
  type ExportOplogAuditChainOptions,
  type OplogAuditChain,
  type OplogProvenanceVerification,
  verifyOplogEntriesProvenance,
  type VerifyOplogProvenanceOptions,
} from './audit';
import {
  compareOpId,
  formatOpId,
  type Frontiers,
  frontiersEqual,
  generatePeerId,
  normalizeFrontiers,
  normalizeVersionVector,
  type OpId,
  type OpSpan,
  parsePeerId,
  type PeerId,
  type VersionVector,
  versionVectorContains,
  versionVectorGet,
  versionVectorMerge,
} from './coordinates';
import {
  createShreddableDekSlot,
  decodeJsonBytes,
  decryptEnvelope,
  type DeviceIdentity,
  encodeJsonBytes,
  encryptEnvelope,
  type EncryptedEnvelope,
  envelopeIdOf,
  isShreddableDekSlot,
  isValidDekId,
  isValidKeyEpochId,
  isValidRetentionBucket,
  isWithinRevokedCutoff,
  type KeyEpochId,
  type KeyEpochRecord,
  type ResolveEnvelopeDek,
  sha256HexBytes,
  type ShreddableDekSlot,
  type ShreddableRetentionDek,
  type UnreadableEnvelope,
  unwrapEpochKey,
  unwrapShreddableDekSlot,
  type VerifiedKeyEpochGraph,
  verifyEnvelopeSignature,
  verifyKeyEpochGraph,
  verifyShreddableDekSlotSignature,
} from './crypto';
import { LocalSyncError } from './errors';
import {
  computeBaseDocumentHash,
  computeOplogEntryHash,
  decodeOplogPayload,
  encodeOplogPayload,
  type OplogEntry,
  type OplogEntryOnBehalfOf,
  type OplogWirePayload,
} from './oplog-format';
import type { BlindRelayTransport } from './relay';

const DEFAULT_NAMESPACE = 'oplog';
const PLAINTEXT_EPOCH_SEGMENT = 'plain';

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
    options?: Readonly<{ now?: number }>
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

const compareCanonicalEntries = (a: OplogEntry, b: OplogEntry): number => {
  if (a.lamport !== b.lamport) return a.lamport - b.lamport;

  return compareOpId(a.id, b.id);
};

const frontiersKey = (frontiers: Frontiers): string =>
  frontiers.map(formatOpId).join('|');

const buildV4Change = (
  steps: readonly V4Step[],
  jsonRecords?: Readonly<
    Record<string, Readonly<Record<string, string | null>>>
  >
): DocumentChange => {
  const hasRecords =
    jsonRecords !== undefined && Object.keys(jsonRecords).length > 0;

  if (steps.length === 0 && !hasRecords) return DocumentChange.empty;
  if (!hasRecords) return createV4DocumentChange(steps);

  return DocumentChange.fromJSON({
    ...(steps.length > 0 ? { steps: [...steps] } : {}),
    records: jsonRecords,
    version: 4,
  });
};

const diffPlainRecords = (
  beforeDoc: JsonEditorValue,
  afterDoc: JsonEditorValue,
  mutableSets: ReadonlySet<string>
): Record<string, Record<string, string | null>> | undefined => {
  const beforeRecs = recordStoreToJson(getValueRecords(beforeDoc));
  const afterRecs = recordStoreToJson(getValueRecords(afterDoc));
  const allSets = new Set([
    ...Object.keys(beforeRecs),
    ...Object.keys(afterRecs),
  ]);
  const out: Record<string, Record<string, string | null>> = {};

  for (const setName of allSets) {
    if (
      setName === V4_RECORD_META_SET ||
      setName === V4_REGISTER_SET ||
      mutableSets.has(setName)
    ) {
      continue;
    }
    const bSet = beforeRecs[setName] ?? {};
    const aSet = afterRecs[setName] ?? {};
    const keys = new Set([...Object.keys(bSet), ...Object.keys(aSet)]);
    const diff: Record<string, string | null> = {};

    for (const id of keys) {
      const bVal = bSet[id];
      const aVal = aSet[id];

      if (jsonEqual(bVal, aVal)) continue;
      diff[id] = aVal === undefined ? null : canonicalJsonString(aVal);
    }
    if (Object.keys(diff).length > 0) {
      out[setName] = diff;
    }
  }

  return Object.keys(out).length > 0 ? out : undefined;
};

const extractRecordOpsFromChange = (
  change: DocumentChange,
  entry: OplogEntry,
  mutableSets: ReadonlySet<string>,
  setFieldsByRecordSet: ReadonlyMap<string, readonly string[]>,
  currentDoc?: JsonEditorValue
): readonly RecordCrdtOp[] => {
  const stamp = createRecordStamp(
    entry.lamport,
    entry.id.peer,
    entry.id.counter
  );
  const steps = getV4RecordSteps(change);
  let checkedRecords = currentDoc ? getValueRecords(currentDoc) : undefined;
  // Fold consecutive same-commit steps per `(recordSet, id)` before assigning
  // the single commit stamp so same-stamp LWW/counter/set tie-breaking never
  // discards intra-commit step order. Split safe-integer-overflowing counter
  // increments into distinct `stepIndex` ops so BigInt counter sums stay exact.
  const foldedByKey = new Map<string, RecordCrdtOp[]>();

  for (let stepIndex = 0; stepIndex < steps.length; stepIndex += 1) {
    const step = steps[stepIndex];

    if (
      !step ||
      step.recordSet === V4_RECORD_META_SET ||
      step.recordSet === V4_REGISTER_SET ||
      !mutableSets.has(step.recordSet)
    ) {
      continue;
    }
    const opKey = JSON.stringify([step.recordSet, step.id]);

    if (step.action === 'put') {
      if (
        checkedRecords !== undefined &&
        step.expectedWriteId !== undefined &&
        readRecordWriteId(checkedRecords, step.recordSet, step.id) !==
          step.expectedWriteId
      ) {
        continue;
      }
      const setFields = setFieldsByRecordSet.get(step.recordSet);

      foldedByKey.set(opKey, [
        {
          action: 'put',
          id: step.id,
          record: cloneJson(step.record) as Readonly<
            Record<string, EditorJsonValue>
          >,
          recordSet: step.recordSet,
          ...(setFields && setFields.length > 0 ? { setFields } : {}),
          stamp,
        },
      ]);
      if (checkedRecords !== undefined) {
        checkedRecords = applyV4RecordSteps(checkedRecords, [step]);
      }
    } else if (step.action === 'patch') {
      let effectiveDelta = step.delta;

      if (checkedRecords !== undefined && step.expectedWriteIds !== undefined) {
        const targetRecord = readRecord(
          getRecordSetVersion(checkedRecords, step.recordSet),
          step.id
        );
        const { delta: filtered } = filterDeltaByExpected(
          checkedRecords,
          step.recordSet,
          step.id,
          step.delta,
          step.expectedWriteIds,
          targetRecord
        );

        if (isEmptyRecordPropDelta(filtered)) {
          continue;
        }
        effectiveDelta = filtered;
      }

      const list = foldedByKey.get(opKey);
      const firstOp = list?.[0];
      const observedSetRemovals =
        entry.observedSetRemovals?.[step.recordSet]?.[step.id];

      if (firstOp?.action === 'drop') {
        // Patch after drop in the same commit is a no-op against a dropped record.
      } else if (firstOp?.action === 'put') {
        const nextRecord = applyRecordPropDelta(firstOp.record, effectiveDelta);

        foldedByKey.set(opKey, [
          {
            ...firstOp,
            record: cloneJson(nextRecord) as Readonly<
              Record<string, EditorJsonValue>
            >,
          },
        ]);
      } else if (list && list.length > 0) {
        const nonIncDelta: V4RecordPropDelta = {
          ...(effectiveDelta.add ? { add: effectiveDelta.add } : {}),
          ...(effectiveDelta.remove ? { remove: effectiveDelta.remove } : {}),
          ...(effectiveDelta.set ? { set: effectiveDelta.set } : {}),
          ...(effectiveDelta.unset ? { unset: effectiveDelta.unset } : {}),
        };
        const nextList: Array<Extract<RecordCrdtOp, { action: 'patch' }>> = [];

        if (!isEmptyRecordPropDelta(nonIncDelta)) {
          const patchItems = list.filter(
            (item): item is Extract<RecordCrdtOp, { action: 'patch' }> =>
              item.action === 'patch'
          );

          if (patchItems.length > 0) {
            const head = patchItems[0];
            const composed = composeRecordPropDeltas(head.delta, nonIncDelta);

            if (!isEmptyRecordPropDelta(composed)) {
              nextList.push({
                ...head,
                delta: composed,
                ...(observedSetRemovals
                  ? { observedSetRemovals }
                  : head.observedSetRemovals
                    ? { observedSetRemovals: head.observedSetRemovals }
                    : {}),
                stepIndex,
              });
            }
            for (let idx = 1; idx < patchItems.length; idx += 1) {
              const tail = patchItems[idx];
              const stripped = stripOverriddenRecordPropDelta(
                tail.delta,
                nonIncDelta
              );

              if (!isEmptyRecordPropDelta(stripped)) {
                nextList.push({ ...tail, delta: stripped });
              }
            }
          } else {
            nextList.push({
              action: 'patch',
              delta: nonIncDelta,
              id: step.id,
              ...(observedSetRemovals ? { observedSetRemovals } : {}),
              recordSet: step.recordSet,
              stamp,
              stepIndex,
            });
          }
        } else {
          for (const item of list) {
            if (item.action === 'patch') nextList.push(item);
          }
        }

        if (effectiveDelta.increment) {
          const standaloneInc: Record<string, number> = {};

          for (const [key, amount] of Object.entries(
            effectiveDelta.increment
          )) {
            if (amount === 0) continue;

            const primary = nextList[0];

            if (
              primary &&
              (Object.hasOwn(primary.delta.set ?? {}, key) ||
                primary.delta.unset?.includes(key) ||
                Object.hasOwn(primary.delta.add ?? {}, key))
            ) {
              const composed = composeRecordPropDeltas(primary.delta, {
                increment: { [key]: amount },
              });

              if (isEmptyRecordPropDelta(composed)) {
                nextList.shift();
              } else {
                nextList[0] = { ...primary, delta: composed };
              }
              continue;
            }

            if (primary && Object.hasOwn(primary.delta.remove ?? {}, key)) {
              const nextRemove = { ...primary.delta.remove };

              delete nextRemove[key];
              const { remove: _oldRemove, ...restDelta } = primary.delta;
              const cleanedDelta: V4RecordPropDelta = {
                ...restDelta,
                ...(Object.keys(nextRemove).length > 0
                  ? { remove: nextRemove }
                  : {}),
              };

              if (isEmptyRecordPropDelta(cleanedDelta)) {
                nextList.shift();
              } else {
                nextList[0] = { ...primary, delta: cleanedDelta };
              }
            }

            // Never fold a standalone counter increment into an earlier pure
            // increment op: distinct `stepIndex` slots preserve both net-zero
            // absent-field materialization (`+1` then `-1` -> `0`) and exact
            // BigInt summation across `MAX_SAFE_INTEGER` boundaries.
            standaloneInc[key] = amount;
          }

          if (Object.keys(standaloneInc).length > 0) {
            nextList.push({
              action: 'patch',
              delta: { increment: standaloneInc },
              id: step.id,
              recordSet: step.recordSet,
              stamp,
              stepIndex,
            });
          }
        }

        if (nextList.length === 0) {
          foldedByKey.delete(opKey);
        } else {
          foldedByKey.set(opKey, nextList);
        }
      } else {
        foldedByKey.set(opKey, [
          {
            action: 'patch',
            delta: effectiveDelta,
            id: step.id,
            ...(observedSetRemovals ? { observedSetRemovals } : {}),
            recordSet: step.recordSet,
            stamp,
            stepIndex,
          },
        ]);
      }

      if (checkedRecords !== undefined) {
        checkedRecords = applyV4RecordSteps(checkedRecords, [
          { ...step, delta: effectiveDelta },
        ]);
      }
    } else if (step.action === 'drop') {
      if (
        checkedRecords !== undefined &&
        step.expectedWriteId !== undefined &&
        readRecordWriteId(checkedRecords, step.recordSet, step.id) !==
          step.expectedWriteId
      ) {
        continue;
      }
      foldedByKey.set(opKey, [
        {
          action: 'drop',
          id: step.id,
          recordSet: step.recordSet,
          stamp,
        },
      ]);
      if (checkedRecords !== undefined) {
        checkedRecords = applyV4RecordSteps(checkedRecords, [step]);
      }
    }
  }

  const ops: RecordCrdtOp[] = [];

  for (const list of foldedByKey.values()) {
    let slotIdx = 0;

    for (const op of list) {
      if (op.action === 'patch') {
        ops.push({ ...op, stepIndex: slotIdx });
        slotIdx += 1;
      } else {
        ops.push(op);
      }
    }
  }

  return ops;
};

const seedRecordCrdtFromDocument = (
  doc: EditorDocumentValue,
  mutableSets: ReadonlySet<string>,
  setFieldsByRecordSet: ReadonlyMap<string, readonly string[]>
): RecordCrdtState => {
  let state = createRecordCrdtState();
  const baseStamp = createRecordStamp(0, '0-base', 0);
  const rawRecords = (doc as JsonEditorValue).records;

  if (!rawRecords) return state;

  for (const [recordSet, entries] of Object.entries(rawRecords)) {
    if (!mutableSets.has(recordSet) || !isRecord(entries)) continue;
    const setFields = setFieldsByRecordSet.get(recordSet);

    for (const [id, rec] of Object.entries(entries)) {
      if (!isRecord(rec)) continue;
      state = applyRecordCrdtOp(state, {
        action: 'put',
        id,
        record: cloneJson(rec) as Readonly<Record<string, EditorJsonValue>>,
        recordSet,
        ...(setFields && setFields.length > 0 ? { setFields } : {}),
        stamp: baseStamp,
      });
    }
  }

  return state;
};

const applyMaterializedRecords = (
  doc: JsonEditorValue,
  crdtState: RecordCrdtState,
  mutableSets: ReadonlySet<string>
): JsonEditorValue => {
  if (mutableSets.size === 0) return doc;

  const materialized = materializeRecordCrdtState(crdtState);
  const existingJson = recordStoreToJson(getValueRecords(doc));
  const nextRecords: Record<string, Record<string, unknown>> = {};

  for (const [setName, entries] of Object.entries(existingJson)) {
    if (!mutableSets.has(setName)) {
      nextRecords[setName] = cloneJson(entries);
    }
  }

  for (const [setName, entries] of Object.entries(materialized)) {
    if (Object.keys(entries).length > 0) {
      nextRecords[setName] = cloneJson(entries);
    }
  }

  const nextStore = recordStoreFromJson(nextRecords);
  const { records: _prevRecords, ...rest } = doc;

  return showValueRecords({ ...rest }, nextStore);
};

const applyChangeWithDeterministicSalvage = (
  change: DocumentChange,
  doc: JsonEditorValue
): Readonly<{ applied: DocumentChange; document: JsonEditorValue }> => {
  try {
    return { applied: change, document: change.apply(doc) };
  } catch {
    const steps = getV4Steps(change);

    if (!steps || steps.length === 0) {
      return { applied: DocumentChange.empty, document: doc };
    }

    let cur = doc;
    const keptSteps = [];

    for (const step of steps) {
      const single = createV4DocumentChange([step]);

      try {
        cur = single.apply(cur);
        keptSteps.push(step);
      } catch {
        // When an insert_node targets a root index shifted down because an earlier
        // masked/deleted sibling is absent, clamp to the root's current end deterministically.
        if (
          step.op === 'insert_node' &&
          'root' in step.to &&
          typeof step.to.index === 'number'
        ) {
          const rootChildren =
            step.to.root === 'main'
              ? cur.children
              : cur.roots && Object.hasOwn(cur.roots, step.to.root)
                ? cur.roots[step.to.root]
                : undefined;

          if (
            Array.isArray(rootChildren) &&
            step.to.index > rootChildren.length
          ) {
            const clampedStep: V4Step = {
              ...step,
              to: { index: rootChildren.length, root: step.to.root },
            };

            try {
              cur = createV4DocumentChange([clampedStep]).apply(cur);
              keptSteps.push(clampedStep);
              continue;
            } catch {
              // Fall through to skip deterministically.
            }
          }
        }
        // Step targets a node deleted by an earlier canonical entry; skip deterministically.
      }
    }

    return {
      applied:
        keptSteps.length > 0
          ? createV4DocumentChange(keptSteps)
          : DocumentChange.empty,
      document: cur,
    };
  }
};

const remintCollidingIdsForEntry = (
  change: DocumentChange,
  currentDoc: JsonEditorValue,
  entryIdKey: string
): Readonly<{ change: DocumentChange; idMap: ReadonlyMap<string, string> }> => {
  const steps = getV4Steps(change);

  if (!steps || steps.length === 0) {
    return { change, idMap: new Map() };
  }

  const occupied = collectAllValueElementIds(currentDoc);
  let seq = 0;
  const reminted = remintIntroducedV4Steps(steps, occupied, () => {
    seq += 1;

    return `lo.${entryIdKey}.${seq.toString(36)}`;
  });

  if (reminted.idMap.size === 0) {
    return { change, idMap: reminted.idMap };
  }

  return {
    change: buildV4Change(reminted.steps, change.toJSON().records),
    idMap: reminted.idMap,
  };
};

/**
 * Verifies whether a decoded payload from a revoked/downgraded writer satisfies
 * a signed `revokedCutoff` version vector. Rejects snapshots and checks both
 * `entries` and `pending` arrays so post-cutoff ops cannot be smuggled.
 */
export const isPayloadAllowedByRevokedCutoff = (
  payload: OplogWirePayload,
  revokedCutoff: VersionVector
): boolean => {
  if (payload.mode === 'snapshot' || payload.mode === 'shallow-snapshot') {
    return false;
  }

  for (const entry of payload.entries) {
    if (
      !isWithinRevokedCutoff(revokedCutoff, entry.id.peer, entry.id.counter)
    ) {
      return false;
    }
  }
  for (const entry of payload.pending ?? []) {
    if (
      !isWithinRevokedCutoff(revokedCutoff, entry.id.peer, entry.id.counter)
    ) {
      return false;
    }
  }

  return true;
};

const isEncryptedEnvelopeShape = (raw: unknown): raw is EncryptedEnvelope =>
  isRecord(raw) &&
  (raw.version === 1 ||
    (raw.version === 2 &&
      isValidDekId(raw.dekId) &&
      isValidRetentionBucket(raw.retentionBucket))) &&
  typeof raw.algorithm === 'string' &&
  raw.algorithm.length > 0 &&
  typeof raw.ciphertext === 'string' &&
  typeof raw.docId === 'string' &&
  isValidKeyEpochId(raw.epochId) &&
  typeof raw.iv === 'string' &&
  (raw.kind === 'inc' || raw.kind === 'snap' || raw.kind === 'shallow') &&
  typeof raw.salt === 'string' &&
  typeof raw.sig === 'string' &&
  typeof raw.spaceId === 'string' &&
  typeof raw.writerDeviceId === 'string';

/**
 * Creates a pure-TypeScript causal `LocalOplog` backed by canonical v4
 * `DocumentChange`, `#1 RecordCrdtState` join-semilattice, Loro 4-mode export,
 * durable pending-dependency queue, proof-of-coverage lock-free compaction, and
 * optional WebCrypto E2EE envelopes.
 */
export const createLocalOplog = (
  options: CreateLocalOplogOptions
): LocalOplog => {
  if (typeof options.docId !== 'string' || options.docId.length === 0) {
    throw new LocalSyncError(
      'invalid-payload',
      'createLocalOplog requires a non-empty docId.'
    );
  }

  const { docId } = options;
  const peerId = options.peerId ?? generatePeerId('p');
  const namespace = options.namespace ?? DEFAULT_NAMESPACE;
  const { schemaLenses, storage } = options;
  const { compactAfterOps } = options;
  const defaultSigner = options.signer;
  const defaultCapability = options.capability;
  const defaultProvenance =
    options.defaultProvenance !== undefined
      ? normalizeCommitProvenance(options.defaultProvenance)
      : undefined;

  if (options.defaultProvenance !== undefined && !defaultProvenance) {
    throw new LocalSyncError(
      'invalid-payload',
      'createLocalOplog defaultProvenance is invalid.'
    );
  }
  const defaultSignaturePolicy: OplogSignaturePolicy =
    options.signaturePolicy ?? 'verify-if-present';
  const configuredTrustedSigners = options.trustedSigners
    ? [...options.trustedSigners]
    : undefined;
  const configuredCapabilityTrustRoots = options.capabilityTrustRoots
    ? [...options.capabilityTrustRoots]
    : undefined;
  const configuredRevocations = options.revocations
    ? [...options.revocations]
    : [];
  const capabilityResource = options.resource ?? docId;
  const resolveOfflineLens = options.resolveLens;
  const sensitivityLattice =
    options.sensitivityLattice ?? DEFAULT_SENSITIVITY_LATTICE;
  const configuredHoldTrustRoots = options.holdTrustRoots
    ? [...options.holdTrustRoots]
    : undefined;
  const allowLocalComplianceExpiry =
    options.allowLocalComplianceExpiry ?? false;
  const useShreddableDek =
    options.e2ee?.useShreddableDek === true ||
    options.e2ee?.retentionBucket !== undefined;
  const configuredRetentionBucket = options.e2ee?.retentionBucket ?? 'default';

  if (useShreddableDek && !isValidRetentionBucket(configuredRetentionBucket)) {
    throw new LocalSyncError(
      'invalid-payload',
      `Invalid e2ee.retentionBucket "${String(configuredRetentionBucket)}".`
    );
  }

  if (schemaLenses !== undefined && !isSchemaLensGraph(schemaLenses)) {
    throw new LocalSyncError(
      'invalid-payload',
      'createLocalOplog schemaLenses must be created with defineSchemaLensGraph().'
    );
  }

  const authorityCarrier =
    options.editor ??
    (options.createEditor
      ? options.createEditor(options.initialValue)
      : createEditor({
          ...(options.initialValue !== undefined
            ? { initialValue: options.initialValue }
            : {}),
        }));
  const authorityOwner = getEditorRuntimeOwner(authorityCarrier);
  const ownsAuthorityEditor = options.editor === undefined;
  const compiledSchema = getCompiledEditorSchema(authorityOwner);
  const gridSpec = gridSchemaSpecOf(compiledSchema);
  const isSetValued = schemaSetValuedResolver(compiledSchema);
  const schemaApi: Readonly<{
    assertDocument: (doc: EditorDocumentValue) => void;
  }> = authorityOwner.read.schema;
  const validateDocument = (doc: EditorDocumentValue): void => {
    schemaApi.assertDocument(doc);
  };

  const mutableRecordSets = new Set<string>();
  const setFieldsByRecordSet = new Map<string, readonly string[]>();

  for (const [setName, spec] of compiledSchema.recordSets) {
    if (spec.mutable) {
      mutableRecordSets.add(setName);
      const setFields: string[] = [];

      if (spec.fields) {
        for (const [fieldName, fieldSpec] of spec.fields) {
          if (fieldSpec.descriptor.kind === 'set') setFields.push(fieldName);
        }
      }
      if (spec.mixins) {
        for (const mixinFields of spec.mixins.values()) {
          for (const [fieldName, fieldSpec] of mixinFields) {
            if (
              fieldSpec.descriptor.kind === 'set' &&
              !setFields.includes(fieldName)
            ) {
              setFields.push(fieldName);
            }
          }
        }
      }
      setFieldsByRecordSet.set(setName, Object.freeze(setFields));
    }
  }

  let cachedSchemaFingerprint: string | null = null;
  const getSchemaFingerprint = (): string => {
    if (cachedSchemaFingerprint === null) {
      cachedSchemaFingerprint =
        computeEditorWireSchemaFingerprint(authorityOwner);
    }

    return cachedSchemaFingerprint;
  };
  const resolveSchemaIdInput = (
    input: EditorSchemaIdentity | string
  ): string => {
    const resolved = schemaLenses?.version(input);

    if (resolved) return resolved.schema;
    if (typeof input === 'string') return input;

    const localIdentity = authorityOwner.read.schema.identity();

    if (input.fingerprint === localIdentity.fingerprint) {
      return getSchemaFingerprint();
    }

    return input.fingerprint;
  };
  const translateForeignDoc = (
    doc: EditorDocumentValue,
    fromSchema: string,
    toSchema: string
  ): EditorDocumentValue => {
    if (fromSchema === toSchema) return cloneJson(doc);
    const lens = schemaLenses?.resolve(fromSchema, toSchema) ?? null;

    if (!lens) {
      throw new SchemaLensError(
        'no-path',
        `No schema lens path from "${fromSchema}" to "${toSchema}".`
      );
    }

    return translateDocumentWithSchemaLens(
      doc,
      lens
    ) as unknown as EditorDocumentValue;
  };
  const translateForeignRecordCrdt = (
    state: RecordCrdtState,
    fromSchema: string,
    toSchema: string
  ): RecordCrdtState => {
    if (fromSchema === toSchema) return cloneJson(state);
    const lens = schemaLenses?.resolve(fromSchema, toSchema) ?? null;

    if (!lens) {
      throw new SchemaLensError(
        'no-path',
        `No schema lens path from "${fromSchema}" to "${toSchema}".`
      );
    }

    return translateRecordCrdtStateWithSchemaLens(state, lens);
  };

  let baseDocument: EditorDocumentValue;

  try {
    baseDocument = cloneJson(
      options.initialValue ?? authorityOwner.read.value()
    );
    validateDocument(baseDocument);
  } catch (error) {
    if (ownsAuthorityEditor) {
      try {
        authorityOwner.destroy();
      } catch {
        // Ignore teardown error after invalid initialValue rejection.
      }
    }
    throw error;
  }
  let currentDocument: EditorDocumentValue = cloneJson(baseDocument);
  let currentRecordCrdt: RecordCrdtState = seedRecordCrdtFromDocument(
    baseDocument,
    mutableRecordSets,
    setFieldsByRecordSet
  );
  let shallowRootState: Frontiers | null = null;
  let shallowRootHashesState: readonly string[] | null = null;
  let shallowBaseVvState: VersionVector = Object.freeze({});
  let shallowLamportFloorState = 0;
  let shallowRecordCrdtState: RecordCrdtState | null = null;
  let lastBaseAttestation: OplogBaseAttestation | undefined;

  const readyEntries = new Map<string, OplogEntry>();
  const pendingEntries = new Map<string, OplogEntry>();
  const revokedMaskedOpKeys = new Set<string>();
  const flushedEntryKeys = new Set<string>();
  const flushedPendingKeys = new Set<string>();
  const knownCapabilities = new Map<string, CapabilityToken>();

  if (defaultCapability) {
    knownCapabilities.set(defaultCapability.cid, defaultCapability);
  }

  const rootIssuerOfToken = (token: CapabilityToken): DidKey => {
    let cur: CapabilityToken = token;

    while (cur.proof) cur = cur.proof;

    return cur.issuer;
  };

  const isEntryRevokedUnder = async (
    entry: OplogEntry,
    revocationsList: readonly CapabilityRevocation[],
    capsMap: ReadonlyMap<string, CapabilityToken>
  ): Promise<boolean> => {
    if (revocationsList.length === 0) return false;
    const cidsToCheck: string[] = [];

    if (entry.capabilityCid) cidsToCheck.push(entry.capabilityCid);
    if (
      entry.onBehalfOf?.capabilityCid &&
      entry.onBehalfOf.capabilityCid !== entry.capabilityCid
    ) {
      cidsToCheck.push(entry.onBehalfOf.capabilityCid);
    }

    for (const cid of cidsToCheck) {
      const token = capsMap.get(cid);

      if (!token) continue;
      const trustRoots = configuredCapabilityTrustRoots ?? [
        rootIssuerOfToken(token),
      ];
      const res = await verifyCapability(token, {
        checkExpiration: false,
        resource: capabilityResource,
        revocations: revocationsList,
        sensitivityLattice,
        trustRoots,
      });

      if (!res.ok && res.code === 'revoked') {
        return true;
      }
      if (res.ok && res.verified.revocationCutoffs.length > 0) {
        for (const revCutoff of res.verified.revocationCutoffs) {
          if (!versionVectorContains(revCutoff.cutoff, entry.id)) {
            return true;
          }
        }
      }
    }

    return false;
  };

  let signingQueue: Promise<void> = Promise.resolve();
  let lastSigningError: Error | null = null;
  const pendingSignKeys = new Set<string>();
  let activeMaterializeCapLenses: ReadonlyMap<string, EditorLens> | null = null;

  const drainPendingSignatures = async (): Promise<void> => {
    await signingQueue;
    if (lastSigningError !== null) {
      const err = lastSigningError;

      lastSigningError = null;
      throw err;
    }
  };

  const collectReferencedCapabilities = (
    entriesList: readonly OplogEntry[],
    extraCid?: string
  ): readonly CapabilityToken[] => {
    const out: CapabilityToken[] = [];
    const seen = new Set<string>();
    const addCid = (cid: string | undefined) => {
      if (!cid || seen.has(cid)) return;
      const cap = knownCapabilities.get(cid);

      if (cap) {
        seen.add(cid);
        out.push(cap);
      }
    };

    for (const entry of entriesList) {
      addCid(entry.capabilityCid);
      addCid(entry.onBehalfOf?.capabilityCid);
    }
    addCid(extraCid);

    return Object.freeze(out);
  };

  const resolveDepHashes = (deps: Frontiers): readonly string[] | undefined => {
    if (deps.length === 0) return Object.freeze([]);
    const shallowHashMap = new Map<string, string>();

    if (shallowRootState && shallowRootHashesState) {
      for (let i = 0; i < shallowRootState.length; i += 1) {
        const h = shallowRootHashesState[i];

        if (h) shallowHashMap.set(formatOpId(shallowRootState[i]), h);
      }
    }
    const hashes: string[] = [];

    for (const dep of deps) {
      const key = formatOpId(dep);
      const present = readyEntries.get(key);

      if (present) {
        hashes.push(present.contentHash);
      } else {
        const sh = shallowHashMap.get(key);

        if (!sh) return undefined;
        hashes.push(sh);
      }
    }

    return Object.freeze(hashes);
  };

  const buildBaseAttestationIfSigned = async (
    params: Readonly<{
      baseDoc: EditorDocumentValue;
      schema: string;
      shallowBaseVv?: VersionVector;
      shallowRecordCrdt?: RecordCrdtState | null;
      shallowRootHashes?: readonly string[];
    }>
  ): Promise<OplogBaseAttestation | undefined> => {
    if (!defaultSigner) return lastBaseAttestation;
    const signerDid = didKeyOf(defaultSigner);

    return signBaseAttestation(defaultSigner, docId, {
      baseHash: computeBaseDocumentHash(params.baseDoc),
      ...(defaultCapability ? { capabilityCid: defaultCapability.cid } : {}),
      schema: params.schema,
      ...(params.shallowBaseVv
        ? {
            shallowBaseVvHash: sha256HexSync(
              canonicalJsonString(params.shallowBaseVv)
            ),
          }
        : {}),
      ...(params.shallowRecordCrdt
        ? {
            shallowRecordCrdtHash: sha256HexSync(
              canonicalJsonString(params.shallowRecordCrdt)
            ),
          }
        : {}),
      ...(params.shallowRootHashes
        ? { shallowRootHashes: params.shallowRootHashes }
        : {}),
      signer: signerDid,
    });
  };
  const knownForeignBaseHashes = new Map<string, Set<string>>();
  const knownForeignWrapperIdsBySchema = new Map<string, Map<string, string>>();
  let foreignProvenanceDirty = false;
  const serializeForeignProvenance = (): Readonly<{
    foreignBaseHashes?: Readonly<Record<string, readonly string[]>>;
    foreignWrapperIds?: Readonly<
      Record<string, Readonly<Record<string, string>>>
    >;
  }> => {
    const hashesOut: Record<string, readonly string[]> = {};

    for (const [schemaKey, set] of knownForeignBaseHashes) {
      if (set.size > 0) {
        hashesOut[schemaKey] = [...set].sort();
      }
    }
    const wrappersOut: Record<string, Readonly<Record<string, string>>> = {};

    for (const [schemaKey, map] of knownForeignWrapperIdsBySchema) {
      if (map.size > 0) {
        wrappersOut[schemaKey] = Object.fromEntries(
          [...map.entries()].sort(([a], [b]) => a.localeCompare(b))
        );
      }
    }

    return {
      ...(Object.keys(hashesOut).length > 0
        ? { foreignBaseHashes: hashesOut }
        : {}),
      ...(Object.keys(wrappersOut).length > 0
        ? { foreignWrapperIds: wrappersOut }
        : {}),
    };
  };
  const recordForeignWrapperPairs = (
    nodes: readonly unknown[],
    out: Map<string, string>
  ): void => {
    for (const item of nodes) {
      if (!isRecord(item) || !Array.isArray(item.children)) continue;
      const parentId = typeof item.id === 'string' ? item.id : '';

      if (parentId.length > 0 && !isSchemaLensWrapperId(parentId)) {
        for (const child of item.children) {
          if (
            isRecord(child) &&
            typeof child.id === 'string' &&
            child.id.length > 0
          ) {
            out.set(child.id, parentId);
          }
        }
      }
      recordForeignWrapperPairs(item.children, out);
    }
  };
  const recordForeignWrapperPairsFromDoc = (
    docVal: EditorDocumentValue,
    schemaKey: string
  ): void => {
    let map = knownForeignWrapperIdsBySchema.get(schemaKey);

    if (!map) {
      map = new Map<string, string>();
      knownForeignWrapperIdsBySchema.set(schemaKey, map);
    }
    recordForeignWrapperPairs(docVal.children, map);
    if (docVal.roots) {
      for (const rootName of Object.keys(docVal.roots)) {
        if (!Object.hasOwn(docVal.roots, rootName)) continue;
        const list = docVal.roots[rootName];

        if (Array.isArray(list)) recordForeignWrapperPairs(list, map);
      }
    }
  };
  const rewriteWrapperIdsInNodes = (
    nodes: readonly unknown[],
    wrapperMap: ReadonlyMap<string, string>
  ): unknown[] =>
    nodes.map((item) => {
      if (!isRecord(item) || !Array.isArray(item.children)) return item;
      const nextChildren = rewriteWrapperIdsInNodes(item.children, wrapperMap);
      let nextId = item.id;

      if (typeof item.id === 'string' && isSchemaLensWrapperId(item.id)) {
        for (const child of nextChildren) {
          if (isRecord(child) && typeof child.id === 'string') {
            const authoredWrapperId = wrapperMap.get(child.id);

            if (authoredWrapperId !== undefined) {
              nextId = authoredWrapperId;
              break;
            }
          }
        }
      }

      return {
        ...item,
        children: nextChildren,
        ...(nextId !== undefined ? { id: nextId } : {}),
      };
    });
  const rewriteForeignWrapperIdsInDoc = (
    docVal: JsonEditorValue,
    wrapperMap: ReadonlyMap<string, string> | undefined
  ): JsonEditorValue => {
    if (!wrapperMap || wrapperMap.size === 0) return docVal;
    const nextRoots = docVal.roots
      ? Object.fromEntries(
          Object.entries(docVal.roots).map(([rootName, list]) => [
            rootName,
            Array.isArray(list)
              ? rewriteWrapperIdsInNodes(list, wrapperMap)
              : list,
          ])
        )
      : undefined;

    const recordStore = getValueRecords(docVal);

    return showValueRecords(
      {
        ...docVal,
        children: rewriteWrapperIdsInNodes(
          docVal.children,
          wrapperMap
        ) as JsonEditorValue['children'],
        ...(nextRoots !== undefined
          ? { roots: nextRoots as JsonEditorValue['roots'] }
          : {}),
      },
      recordStore
    );
  };
  let currentFrontiers: Frontiers = Object.freeze([]);
  let currentVv: VersionVector = Object.freeze({});
  let maxLamport = 0;
  let localCounter = 0;
  let opsSinceCompact = 0;
  let activeConflicts: readonly EditorBranchConflict[] = Object.freeze([]);
  let flushedBaseDocument = false;
  let hasAuthoritativeBase = false;
  let pendingConflictContext: Readonly<{
    base: EditorDocumentValue;
    conflictMaterializedDoc: EditorDocumentValue;
    localHead: EditorDocumentValue;
    remoteHead: EditorDocumentValue;
  }> | null = null;
  let destroyed = false;

  let e2eeEpochs: readonly KeyEpochRecord[] = options.e2ee
    ? [...options.e2ee.initialEpochs]
    : [];
  let e2eeVerified = false;
  let e2eeGraph: VerifiedKeyEpochGraph | null = null;
  let activeEpochRecord: KeyEpochRecord | null = null;
  let activeEpochKey: CryptoKey | null = null;

  const complianceLedgerEntries: ComplianceLedgerEntry[] = [];
  let complianceLoaded = false;
  let complianceHighWaterAt = 0;
  const activeDekByEpochBucket = new Map<string, ShreddableRetentionDek>();
  const dekCacheById = new Map<string, ShreddableRetentionDek>();
  const shreddedDekIds = new Set<string>();
  const shreddedBuckets = new Set<string>();
  const shreddedEpochIds = new Set<string>();
  const shreddedDocCertificates = new Map<string, ErasureCertificate>();

  const recordErasureInMemory = (cert: ErasureCertificate): void => {
    shreddedDocCertificates.set(cert.certificateId, cert);
    for (const id of cert.shreddedDekIds) shreddedDekIds.add(id);
    const buckets = cert.target.retentionBuckets;

    if (buckets && buckets.length > 0) {
      for (const bucket of buckets) {
        if (cert.shreddedEpochIds.length > 0) {
          for (const epochId of cert.shreddedEpochIds) {
            shreddedBuckets.add(`${epochId}\u0000${bucket}`);
          }
        } else {
          shreddedBuckets.add(`*\u0000${bucket}`);
        }
      }
    } else if (cert.shreddedEpochIds.length > 0) {
      for (const epochId of cert.shreddedEpochIds) {
        shreddedEpochIds.add(epochId);
      }
    }
  };

  const loadComplianceState = async (): Promise<void> => {
    if (complianceLoaded || !storage) {
      complianceLoaded = true;

      return;
    }
    const ledgerChunks = await storage.loadRange([
      namespace,
      docId,
      'compliance',
      'ledger',
    ]);
    const loaded: Array<
      Readonly<{ entry: ComplianceLedgerEntry; seq: number }>
    > = [];

    for (const chunk of ledgerChunks) {
      const parsed = decodeJsonBytes(chunk.data);
      const seqStr = chunk.key.at(-1) ?? '0';
      const seq = Number.parseInt(seqStr, 10);

      if (isRecord(parsed) && typeof parsed.kind === 'string') {
        loaded.push({
          entry: parsed as unknown as ComplianceLedgerEntry,
          seq: Number.isFinite(seq) ? seq : 0,
        });
      }
    }
    loaded.sort((a, b) => a.seq - b.seq);
    complianceLedgerEntries.length = 0;
    for (const { entry } of loaded) {
      complianceLedgerEntries.push(entry);
      const ts = complianceEntryTimestamp(entry);

      if (ts > complianceHighWaterAt) {
        complianceHighWaterAt = ts;
      }
      if (entry.kind === 'erasure-certificate') {
        recordErasureInMemory(entry);
      }
    }
    complianceLoaded = true;
  };

  const appendComplianceEntry = async (
    entry: ComplianceLedgerEntry
  ): Promise<void> => {
    complianceLedgerEntries.push(entry);
    const ts = complianceEntryTimestamp(entry);

    if (ts > complianceHighWaterAt) {
      complianceHighWaterAt = ts;
    }
    if (entry.kind === 'erasure-certificate') {
      recordErasureInMemory(entry);
    }
    if (storage) {
      await storage.save(
        [
          namespace,
          docId,
          'compliance',
          'ledger',
          String(complianceLedgerEntries.length).padStart(10, '0'),
        ],
        encodeJsonBytes(entry)
      );
    }
  };

  const evaluateDocHolds = (now?: number, epochIds?: readonly string[]) => {
    const effectiveNow = Math.max(complianceHighWaterAt, now ?? Date.now());
    const holdStates = [
      ...materializeHoldStates(complianceLedgerEntries).values(),
    ];
    const sensitivity = readDocumentSensitivity(currentDocument, {
      lattice: sensitivityLattice,
    }).maxLabel;
    const evalOptions = {
      allowLocalComplianceExpiry,
      clientAdvisoryClock: true,
      highWaterAt: effectiveNow,
      now: effectiveNow,
      sensitivityLattice,
    };
    const baseCheck = evaluateActiveLegalHolds(
      holdStates,
      { docId, sensitivity },
      evalOptions
    );

    if (!epochIds || epochIds.length === 0) {
      return baseCheck;
    }

    const blockingHoldIds = new Set(baseCheck.blockingHoldIds);

    for (const epochId of new Set(epochIds)) {
      const epochCheck = evaluateActiveLegalHolds(
        holdStates,
        { docId, epochId, sensitivity },
        evalOptions
      );

      for (const id of epochCheck.blockingHoldIds) {
        blockingHoldIds.add(id);
      }
    }

    return Object.freeze({
      blockingHoldIds: Object.freeze([...blockingHoldIds].sort()),
      held: blockingHoldIds.size > 0,
    });
  };

  const ensureActiveRetentionDek = async (
    ctx: Readonly<{
      epochKey: CryptoKey;
      epochRecord: KeyEpochRecord;
      verifiedGraph: VerifiedKeyEpochGraph;
    }>,
    bucket: string
  ): Promise<ShreddableRetentionDek> => {
    await loadComplianceState();
    const { epochId } = ctx.epochRecord;

    if (
      shreddedEpochIds.has(epochId) ||
      shreddedBuckets.has(`${epochId}\u0000${bucket}`) ||
      shreddedBuckets.has(`*\u0000${bucket}`)
    ) {
      throw new LocalSyncError(
        'crypto-shredded',
        `Retention bucket "${bucket}" in epoch ${epochId} has been cryptographically shredded and cannot accept new writes.`
      );
    }

    const cacheKey = `${epochId}\u0000${bucket}`;
    const existing = activeDekByEpochBucket.get(cacheKey);

    if (existing && !shreddedDekIds.has(existing.dekId)) {
      return existing;
    }

    if (!options.e2ee) {
      throw new LocalSyncError('unauthorized', 'E2EE context unavailable.');
    }

    const created = await createShreddableDekSlot({
      docId,
      epochKey: ctx.epochKey,
      epochRecord: ctx.epochRecord,
      identity: options.e2ee.identity,
      retentionBucket: bucket,
      spaceId: options.e2ee.spaceId,
    });

    if (storage) {
      await storage.save(
        [
          namespace,
          docId,
          'compliance',
          'deks',
          epochId,
          bucket,
          created.dek.dekId,
        ],
        encodeJsonBytes(created.slot)
      );
    }
    activeDekByEpochBucket.set(cacheKey, created.dek);
    dekCacheById.set(
      `${epochId}\u0000${bucket}\u0000${created.dek.dekId}`,
      created.dek
    );

    return created.dek;
  };

  const resolveEnvelopeDek: ResolveEnvelopeDek = async ({
    dekId,
    epochId,
    epochKey,
    retentionBucket,
  }) => {
    await loadComplianceState();
    if (
      shreddedDekIds.has(dekId) ||
      shreddedEpochIds.has(epochId) ||
      shreddedBuckets.has(`${epochId}\u0000${retentionBucket}`) ||
      shreddedBuckets.has(`*\u0000${retentionBucket}`)
    ) {
      return 'shredded';
    }
    const idKey = `${epochId}\u0000${retentionBucket}\u0000${dekId}`;
    const cached = dekCacheById.get(idKey);

    if (cached) return cached.dekKey;
    if (!storage || !options.e2ee) return null;

    const rawBytes = await storage.load([
      namespace,
      docId,
      'compliance',
      'deks',
      epochId,
      retentionBucket,
      dekId,
    ]);

    if (!rawBytes) {
      return shreddedDocCertificates.size > 0 ? 'shredded' : null;
    }
    const parsed = decodeJsonBytes(rawBytes);

    if (!isShreddableDekSlot(parsed)) return null;
    const epochRecord =
      e2eeGraph?.epochs.find((e) => e.epochId === epochId) ??
      e2eeEpochs.find((e) => e.epochId === epochId);

    if (!epochRecord) return null;
    const unwrapped = await unwrapShreddableDekSlot({
      epochKey,
      epochRecord,
      expectedDocId: docId,
      expectedSpaceId: options.e2ee.spaceId,
      ...(e2eeGraph ? { membersOrGraph: e2eeGraph } : {}),
      slot: parsed,
    });

    if (!unwrapped.ok) return null;
    dekCacheById.set(idKey, unwrapped.dek);

    return unwrapped.dek.dekKey;
  };

  const assertAlive = (): void => {
    if (destroyed) {
      throw new LocalSyncError('destroyed', 'LocalOplog has been destroyed.');
    }
  };

  const ensureE2eeReady = async (): Promise<Readonly<{
    epochKey: CryptoKey;
    epochRecord: KeyEpochRecord;
    verifiedGraph: VerifiedKeyEpochGraph;
  }> | null> => {
    if (!options.e2ee) return null;
    if (e2eeVerified && e2eeGraph && activeEpochRecord && activeEpochKey) {
      return {
        epochKey: activeEpochKey,
        epochRecord: activeEpochRecord,
        verifiedGraph: e2eeGraph,
      };
    }

    const verified = await verifyKeyEpochGraph(e2eeEpochs, {
      docId,
      spaceId: options.e2ee.spaceId,
      trustedGenesisEpochId: options.e2ee.trustedGenesisEpochId,
    });

    if (!verified.ok) {
      throw new LocalSyncError('invalid-epoch-chain', verified.message);
    }

    e2eeGraph = verified;
    e2eeEpochs = verified.epochs;
    const writeHead = verified.safeWriteHead;

    if (!writeHead) {
      throw new LocalSyncError(
        'unauthorized',
        'Concurrent key epoch branches have conflicting revocations; merge epochs before writing.'
      );
    }

    const e2eeDeviceId = options.e2ee.identity.deviceId;
    const convergedMember = verified.convergedMembers.find(
      (m) => m.deviceId === e2eeDeviceId
    );

    if (
      !convergedMember ||
      (convergedMember.role !== 'admin' && convergedMember.role !== 'edit')
    ) {
      throw new LocalSyncError(
        'unauthorized',
        `Device "${options.e2ee.identity.deviceId}" lacks write role in converged epoch state.`
      );
    }

    const unwrapped = await unwrapEpochKey(writeHead, options.e2ee.identity, {
      verifiedGraph: verified,
    });

    if (!unwrapped.ok) {
      throw new LocalSyncError(
        'unauthorized',
        `Unable to unwrap active epoch ${writeHead.epochId}: ${unwrapped.reason}`
      );
    }

    activeEpochRecord = writeHead;
    activeEpochKey = unwrapped.epochKey;
    e2eeVerified = true;

    return {
      epochKey: activeEpochKey,
      epochRecord: activeEpochRecord,
      verifiedGraph: verified,
    };
  };

  const isDepSatisfied = (dep: OpId): boolean => {
    const key = formatOpId(dep);

    if (readyEntries.has(key)) return true;
    if (
      shallowRootState !== null &&
      shallowRootState.some((rootId) => compareOpId(rootId, dep) === 0)
    ) {
      return true;
    }

    return false;
  };

  const isEntryIncompatibleWithShallowRoot = (
    entry: OplogEntry,
    pool: ReadonlyMap<string, OplogEntry>,
    activeShallowRoot: Frontiers | null,
    activeShallowVv: VersionVector
  ): boolean => {
    if (activeShallowRoot === null || activeShallowRoot.length === 0) {
      return false;
    }
    if (entry.deps.length === 0) {
      return true;
    }

    const rootKeys = new Set(activeShallowRoot.map(formatOpId));
    let touchesRootDirectly = false;

    for (const dep of entry.deps) {
      const depKey = formatOpId(dep);

      if (pool.has(depKey)) continue;
      if (rootKeys.has(depKey)) {
        touchesRootDirectly = true;
        continue;
      }
      if (versionVectorContains(activeShallowVv, dep)) {
        return true;
      }
    }

    if (touchesRootDirectly && activeShallowRoot.length > 1) {
      const depKeys = new Set(entry.deps.map(formatOpId));
      const coversAllRootTips = [...rootKeys].every((rk) => depKeys.has(rk));

      if (!coversAllRootTips) {
        return true;
      }
    }

    return false;
  };

  const topologicalOrder = (
    subset: ReadonlyMap<string, OplogEntry>
  ): OplogEntry[] => {
    const inDegree = new Map<string, number>();
    const children = new Map<string, string[]>();

    for (const [key, entry] of subset) {
      let deg = 0;

      for (const dep of entry.deps) {
        const depKey = formatOpId(dep);

        if (subset.has(depKey)) {
          deg += 1;
          const list = children.get(depKey);

          if (list) list.push(key);
          else children.set(depKey, [key]);
        }
      }
      inDegree.set(key, deg);
    }

    const available: OplogEntry[] = [];

    for (const [key, deg] of inDegree) {
      if (deg === 0) {
        const entry = subset.get(key);

        if (entry) available.push(entry);
      }
    }

    const ordered: OplogEntry[] = [];

    while (available.length > 0) {
      available.sort(compareCanonicalEntries);
      const next = available.shift();

      if (!next) break;
      const nextKey = formatOpId(next.id);

      ordered.push(next);

      for (const childKey of children.get(nextKey) ?? []) {
        const nextDeg = (inDegree.get(childKey) ?? 1) - 1;

        inDegree.set(childKey, nextDeg);
        if (nextDeg === 0) {
          const childEntry = subset.get(childKey);

          if (childEntry) available.push(childEntry);
        }
      }
    }

    return ordered;
  };

  const collectAncestors = (
    entryKeys: readonly string[],
    pool: ReadonlyMap<string, OplogEntry>
  ): Map<string, OplogEntry> => {
    const result = new Map<string, OplogEntry>();
    const stack = [...entryKeys];

    while (stack.length > 0) {
      const key = stack.pop();

      if (key === undefined) break;

      if (result.has(key)) continue;
      const entry = pool.get(key);

      if (!entry) continue;
      result.set(key, entry);
      for (const dep of entry.deps) {
        const depKey = formatOpId(dep);

        if (!result.has(depKey) && pool.has(depKey)) {
          stack.push(depKey);
        }
      }
    }

    return result;
  };

  type AppliedEntryRecord = Readonly<{
    afterDoc: JsonEditorValue;
    appliedChange: DocumentChange;
    beforeDoc: JsonEditorValue;
    entry: OplogEntry;
  }>;

  const materializeSubset = (
    subset: ReadonlyMap<string, OplogEntry>,
    sharedStateCache?: Map<string, JsonEditorValue>,
    collectTrace = false
  ): Readonly<{
    appliedLog: readonly AppliedEntryRecord[];
    currentlyReverted: ReadonlySet<string>;
    document: EditorDocumentValue;
    recordCrdt: RecordCrdtState;
  }> => {
    const ordered = topologicalOrder(subset);
    let doc: JsonEditorValue = cloneJson(baseDocument);
    let crdt = shallowRecordCrdtState
      ? cloneJson(shallowRecordCrdtState)
      : seedRecordCrdtFromDocument(
          baseDocument,
          mutableRecordSets,
          setFieldsByRecordSet
        );
    const stateCache = sharedStateCache ?? new Map<string, JsonEditorValue>();
    type IdCreator = Readonly<{ opId: OpId | null; remintedId: string }>;
    const creatorsByOriginalId = new Map<string, IdCreator[]>();
    const collidedOriginalIds = new Set<string>();
    const vvByEntry = new Map<string, Map<string, number>>();
    const seedBaseCreators = (nodes: readonly unknown[]): void => {
      for (const item of nodes) {
        if (!item || typeof item !== 'object') continue;
        const rec = item as { children?: readonly unknown[]; id?: unknown };

        if (
          typeof rec.id === 'string' &&
          rec.id.length > 0 &&
          !creatorsByOriginalId.has(rec.id)
        ) {
          creatorsByOriginalId.set(rec.id, [
            { opId: null, remintedId: rec.id },
          ]);
        }
        if (Array.isArray(rec.children)) {
          seedBaseCreators(rec.children);
        }
      }
    };

    seedBaseCreators(doc.children);
    if (doc.roots) {
      for (const rootName of Object.keys(doc.roots)) {
        if (!Object.hasOwn(doc.roots, rootName)) continue;
        const children = doc.roots[rootName];

        if (Array.isArray(children)) seedBaseCreators(children);
      }
    }

    const registerIntroducedCreators = (
      change: DocumentChange,
      opId: OpId,
      remintMap?: ReadonlyMap<string, string>
    ): void => {
      if (remintMap && remintMap.size > 0) {
        for (const [oldId, newId] of remintMap) {
          let list = creatorsByOriginalId.get(oldId);

          if (!list) {
            list = [];
            creatorsByOriginalId.set(oldId, list);
          }
          list.push({ opId, remintedId: newId });
          collidedOriginalIds.add(oldId);
        }
      }

      const steps = getV4Steps(change);

      if (!steps) return;
      const registerTree = (node: unknown): void => {
        if (!node || typeof node !== 'object') return;
        const rec = node as { children?: readonly unknown[]; id?: unknown };

        if (
          typeof rec.id === 'string' &&
          rec.id.length > 0 &&
          !creatorsByOriginalId.has(rec.id)
        ) {
          creatorsByOriginalId.set(rec.id, [{ opId, remintedId: rec.id }]);
        }
        if (Array.isArray(rec.children)) {
          for (const child of rec.children) registerTree(child);
        }
      };

      for (const step of steps) {
        if (step.op === 'insert_node' || step.op === 'wrap_inline') {
          registerTree(step.node);
        } else if (
          step.op === 'split_node' &&
          !creatorsByOriginalId.has(step.newId)
        ) {
          creatorsByOriginalId.set(step.newId, [
            { opId, remintedId: step.newId },
          ]);
        }
      }
    };

    const hasAnyRevert = ordered.some(
      (e) => e.reverts !== undefined && e.reverts.length > 0
    );
    const trackAppliedRecords = collectTrace || hasAnyRevert;
    const revertHistory: Array<
      Readonly<{ key: string; targets: readonly string[] }>
    > = [];
    const skippedDuplicateReverts = new Set<string>();
    const computeCurrentlyReverted = (): Set<string> => {
      const reverted = new Set<string>();

      for (let i = revertHistory.length - 1; i >= 0; i -= 1) {
        const item = revertHistory[i];

        if (reverted.has(item.key)) continue;
        for (const t of item.targets) reverted.add(t);
      }

      return reverted;
    };
    const appliedByKey = new Map<string, AppliedEntryRecord>();
    const appliedOrder = new Map<string, number>();
    let nextAppliedSeq = 0;
    const appliedLog: AppliedEntryRecord[] = [];
    const depRefCount = new Map<string, number>();

    if (schemaLenses !== undefined) {
      for (const e of ordered) {
        for (const dep of e.deps) {
          const dk = formatOpId(dep);

          depRefCount.set(dk, (depRefCount.get(dk) ?? 0) + 1);
        }
      }
    }

    if (!stateCache.has('')) {
      stateCache.set('', cloneJson(doc));
    }

    const getStateAtDeps = (deps: Frontiers): JsonEditorValue => {
      if (
        deps.length === 0 ||
        (shallowRootState !== null && frontiersEqual(deps, shallowRootState))
      ) {
        return cloneJson(baseDocument);
      }
      const cacheKey = frontiersKey(deps);
      const cached = stateCache.get(cacheKey);

      if (cached) return cloneJson(cached);

      const ancMap = collectAncestors(deps.map(formatOpId), subset);
      const subResult = materializeSubset(ancMap, stateCache, false);
      const subDoc = subResult.document as JsonEditorValue;

      stateCache.set(cacheKey, cloneJson(subDoc));

      return subDoc;
    };

    // Track only the maximal frontier tips of already-applied entries (O(|frontiers|) memory).
    const appliedFrontiers = new Set<string>();
    const replayWrapperIdsBySchema = new Map<string, Map<string, string>>();

    for (const [schemaKey, map] of knownForeignWrapperIdsBySchema) {
      replayWrapperIdsBySchema.set(schemaKey, new Map(map));
    }

    for (const entry of ordered) {
      const entryKey = formatOpId(entry.id);
      const entryDepKeys = new Set<string>();
      const depVv = new Map<string, number>();

      for (const dep of entry.deps) {
        const depKey = formatOpId(dep);

        if (subset.has(depKey)) {
          entryDepKeys.add(depKey);
          const parentVv = vvByEntry.get(depKey);

          if (parentVv) {
            for (const [peer, count] of parentVv) {
              const prev = depVv.get(peer) ?? 0;

              if (count > prev) depVv.set(peer, count);
            }
          }
        }
      }
      const entryVv = new Map(depVv);

      entryVv.set(
        entry.id.peer,
        Math.max(entryVv.get(entry.id.peer) ?? 0, entry.id.counter)
      );
      vvByEntry.set(entryKey, entryVv);

      if (revokedMaskedOpKeys.has(entryKey)) {
        for (const depKey of entryDepKeys) {
          appliedFrontiers.delete(depKey);
        }
        appliedFrontiers.add(entryKey);
        appliedOrder.set(entryKey, nextAppliedSeq);
        nextAppliedSeq += 1;
        if (trackAppliedRecords) {
          const emptyRec: AppliedEntryRecord = {
            afterDoc: cloneJson(doc),
            appliedChange: DocumentChange.empty,
            beforeDoc: cloneJson(doc),
            entry,
          };

          appliedByKey.set(entryKey, emptyRec);
          if (collectTrace) appliedLog.push(emptyRec);
        }
        continue;
      }

      let rawChange = DocumentChange.fromJSON(entry.change);

      // For every collided original ID, find the earliest canonical creator
      // observed in this entry's strict causal past (`depVv`): that creator
      // held the plain ID in this entry's dependency document. If that creator
      // was reminted in the global replay, translate `oldId -> remintedId`.
      if (collidedOriginalIds.size > 0) {
        const remapIds = new Map<string, string>();

        for (const oldId of collidedOriginalIds) {
          const creators = creatorsByOriginalId.get(oldId);

          if (!creators || creators.length < 2) continue;
          let winnerInDepDoc: IdCreator | null = null;

          for (const creator of creators) {
            if (
              creator.opId === null ||
              (depVv.get(creator.opId.peer) ?? 0) >= creator.opId.counter
            ) {
              winnerInDepDoc = creator;
              break;
            }
          }
          if (winnerInDepDoc && winnerInDepDoc.remintedId !== oldId) {
            remapIds.set(oldId, winnerInDepDoc.remintedId);
          }
        }
        if (remapIds.size > 0) {
          const rawSteps = getV4Steps(rawChange);

          if (rawSteps && rawSteps.length > 0) {
            const remapped = remapV4StepsIds(rawSteps, remapIds);

            if (remapped !== rawSteps) {
              rawChange = buildV4Change(remapped, rawChange.toJSON().records);
            }
          }
        }
      }

      const localSchema = getSchemaFingerprint();

      if (entry.schema !== undefined && entry.schema !== localSchema) {
        const forwardLens =
          schemaLenses?.resolve(entry.schema, localSchema) ?? null;
        const reverseLens =
          schemaLenses?.resolve(localSchema, entry.schema) ?? null;

        if (!forwardLens || !reverseLens) {
          throw new SchemaLensError(
            'no-path',
            `No schema lens path between "${entry.schema}" and "${localSchema}".`
          );
        }

        // Reuse the running doc on linear causal chains (O(N) instead of O(N^2)).
        const matchesRunningHead =
          entryDepKeys.size === appliedFrontiers.size &&
          [...entryDepKeys].every((k) => appliedFrontiers.has(k));
        const depDocLocal = matchesRunningHead
          ? cloneJson(doc)
          : getStateAtDeps(entry.deps);
        let wrapperMap = replayWrapperIdsBySchema.get(entry.schema);

        if (!wrapperMap) {
          wrapperMap = new Map<string, string>();
          replayWrapperIdsBySchema.set(entry.schema, wrapperMap);
        }
        const depDocForeign = rewriteForeignWrapperIdsInDoc(
          translateDocumentWithSchemaLens(depDocLocal, reverseLens),
          wrapperMap
        );
        const rawForeignSteps = getV4Steps(rawChange);

        if (rawForeignSteps) {
          const emptyCustomWrappers = new Set<string>();

          for (const st of rawForeignSteps) {
            if (st.op === 'insert_node') {
              recordForeignWrapperPairs([st.node], wrapperMap);
              if (
                typeof st.node.id === 'string' &&
                st.node.id.length > 0 &&
                !isSchemaLensWrapperId(st.node.id) &&
                st.node.children.length === 0
              ) {
                emptyCustomWrappers.add(st.node.id);
              }
            } else if (
              st.op === 'move_node' &&
              'id' in st.to &&
              emptyCustomWrappers.has(st.to.id)
            ) {
              wrapperMap.set(st.id, st.to.id);
            }
          }
        }

        rawChange = translateDocumentChangeWithSchemaLens({
          base: depDocForeign,
          change: rawChange,
          lens: forwardLens,
          targetBase: depDocLocal,
        });
      }

      // Causal revert check: resolve transitive revert-chain status, skip
      // already-reverted targets (or targets of skipped duplicate reverts), and
      // recompute only the remaining targets in descending applied order.
      const entryReverts =
        entry.reverts !== undefined && entry.reverts.length > 0
          ? entry.reverts
          : null;
      const targetRevertKeys = entryReverts
        ? entryReverts.map(formatOpId)
        : null;
      const currentlyRevertedNow =
        targetRevertKeys !== null ? computeCurrentlyReverted() : null;
      const remainingRevertKeys =
        targetRevertKeys !== null && currentlyRevertedNow !== null
          ? targetRevertKeys.filter(
              (k) =>
                !currentlyRevertedNow.has(k) && !skippedDuplicateReverts.has(k)
            )
          : null;

      if (remainingRevertKeys !== null && remainingRevertKeys.length === 0) {
        skippedDuplicateReverts.add(entryKey);
        for (const depKey of entryDepKeys) {
          appliedFrontiers.delete(depKey);
        }
        appliedFrontiers.add(entryKey);
        appliedOrder.set(entryKey, nextAppliedSeq);
        nextAppliedSeq += 1;
        if (trackAppliedRecords) {
          const emptyRec: AppliedEntryRecord = {
            afterDoc: cloneJson(doc),
            appliedChange: DocumentChange.empty,
            beforeDoc: cloneJson(doc),
            entry,
          };

          appliedByKey.set(entryKey, emptyRec);
          if (collectTrace) appliedLog.push(emptyRec);
        }
        continue;
      }

      let partialRevertComputedOnLiveDoc = false;

      if (
        remainingRevertKeys !== null &&
        targetRevertKeys !== null &&
        remainingRevertKeys.length < targetRevertKeys.length
      ) {
        let workingDoc: JsonEditorValue = doc;
        const partialRecordSteps = [];
        const remainingRecords = [...remainingRevertKeys]
          .map((k) => appliedByKey.get(k))
          .filter((r): r is AppliedEntryRecord => r !== undefined)
          .sort(
            (a, b) =>
              (appliedOrder.get(formatOpId(b.entry.id)) ?? 0) -
              (appliedOrder.get(formatOpId(a.entry.id)) ?? 0)
          );

        for (const rec of remainingRecords) {
          if (rec.appliedChange.empty) continue;
          const rawInv = rec.appliedChange.invert(rec.beforeDoc);
          const filteredInv = filterConditionalRecordInverseSteps(
            rawInv,
            rec.afterDoc,
            workingDoc
          );

          if (filteredInv.empty) continue;
          const filteredInvRecordSteps = getV4RecordSteps(filteredInv);
          const filteredInvDocSteps = (getV4Steps(filteredInv) ?? []).filter(
            (s) => s.op !== 'patch_record'
          );
          const filteredInvPlainRecords = filteredInv.toJSON().records;
          const docOnlyInv = buildV4Change(
            filteredInvDocSteps,
            filteredInvPlainRecords
          );
          const bridgeSteps = extractV4Between(rec.afterDoc, workingDoc, {
            isSetValued,
          }).filter((s) => s.op !== 'patch_record');
          const bridgeChange =
            bridgeSteps.length > 0
              ? createV4DocumentChange(bridgeSteps)
              : DocumentChange.empty;
          let candidateDocPart = docOnlyInv;

          if (!docOnlyInv.empty && !bridgeChange.empty) {
            const rebased = rebaseOver(
              [bridgeChange],
              docOnlyInv,
              rec.afterDoc,
              {
                ...SYNC_REBASE,
                ...(gridSpec ? { gridSpec } : {}),
                isSetValued,
              }
            );

            if (rebased.kind !== 'rebased') continue;
            candidateDocPart = rebased.change;
          }
          const candidate = buildV4Change(
            [
              ...(getV4Steps(candidateDocPart) ?? []).filter(
                (s) => s.op !== 'patch_record'
              ),
              ...filteredInvRecordSteps,
            ],
            candidateDocPart.toJSON().records
          );
          const candSteps = getV4Steps(candidate) ?? [];
          const candRecords = candidate.toJSON().records;
          const deduped = deduplicateRestoredSteps(workingDoc, candSteps);

          if (!deduped.ok) continue;
          const liveness = evaluateStepLiveness(
            workingDoc,
            deduped.steps,
            'skip'
          );

          if (
            !liveness.ok ||
            (liveness.appliedSteps.length === 0 && !candRecords)
          ) {
            continue;
          }
          const stepChange = buildV4Change(liveness.appliedSteps, candRecords);

          if (stepChange.empty) continue;
          const nextApplied = applyChangeWithDeterministicSalvage(
            stepChange,
            workingDoc
          );

          workingDoc = nextApplied.document;
          for (const rs of getV4RecordSteps(stepChange)) {
            partialRecordSteps.push(rs);
          }
        }

        const partialDocSteps = extractV4Between(doc, workingDoc, {
          isSetValued,
        }).filter((s) => s.op !== 'patch_record');
        const partialPlainRecords = diffPlainRecords(
          doc,
          workingDoc,
          mutableRecordSets
        );
        const combinedSteps = [...partialDocSteps, ...partialRecordSteps];

        rawChange = buildV4Change(combinedSteps, partialPlainRecords);
        partialRevertComputedOnLiveDoc = true;
      }

      for (const recOp of extractRecordOpsFromChange(
        rawChange,
        entry,
        mutableRecordSets,
        setFieldsByRecordSet,
        doc
      )) {
        crdt = applyRecordCrdtOp(crdt, recOp);
      }

      let isLinear = true;

      for (const frontierKey of appliedFrontiers) {
        if (!entryDepKeys.has(frontierKey)) {
          isLinear = false;
          break;
        }
      }
      let nextChange = rawChange;
      let remintMap: ReadonlyMap<string, string> | undefined;

      if (!isLinear && !partialRevertComputedOnLiveDoc) {
        const depDoc = getStateAtDeps(entry.deps);
        const reminted = remintCollidingIdsForEntry(rawChange, doc, entryKey);

        if (reminted.idMap.size > 0) {
          remintMap = reminted.idMap;
        }

        const deltaSteps = extractV4Between(depDoc, doc, { isSetValued });
        const bridgeChange =
          deltaSteps.length > 0
            ? createV4DocumentChange(deltaSteps)
            : DocumentChange.empty;

        nextChange = reminted.change;

        if (!bridgeChange.empty && !nextChange.empty) {
          const rebased = rebaseOver([bridgeChange], reminted.change, depDoc, {
            ...SYNC_REBASE,
            ...(gridSpec ? { gridSpec } : {}),
            isSetValued,
          });

          if (rebased.kind === 'rebased') {
            nextChange = rebased.change;
          }
        }
      }

      const beforeEntryDoc = trackAppliedRecords ? cloneJson(doc) : doc;
      const applied = applyChangeWithDeterministicSalvage(nextChange, doc);

      doc = applied.document;
      registerIntroducedCreators(applied.applied, entry.id, remintMap);

      if (remainingRevertKeys !== null && remainingRevertKeys.length > 0) {
        revertHistory.push({ key: entryKey, targets: remainingRevertKeys });
      }

      for (const depKey of entryDepKeys) {
        appliedFrontiers.delete(depKey);
      }
      appliedFrontiers.add(entryKey);
      appliedOrder.set(entryKey, nextAppliedSeq);
      nextAppliedSeq += 1;
      const docWithRecords = applyMaterializedRecords(
        doc,
        crdt,
        mutableRecordSets
      );

      doc = docWithRecords;
      if (
        activeMaterializeCapLenses !== null &&
        entry.capabilityCid !== undefined
      ) {
        const capLens = activeMaterializeCapLenses.get(entry.capabilityCid);

        if (capLens) {
          try {
            verifyLensCanonicalTransition(
              authorityOwner,
              capLens,
              beforeEntryDoc,
              doc,
              applied.applied
            );
          } catch (error) {
            throw new LocalSyncError(
              'unauthorized',
              `Entry ${entryKey} violates capability scope: ${error instanceof Error ? error.message : String(error)}`
            );
          }
        }
      }
      if (
        schemaLenses !== undefined &&
        appliedFrontiers.size === 1 &&
        (depRefCount.get(entryKey) ?? 0) > 1
      ) {
        stateCache.set(entryKey, cloneJson(doc));
      }
      if (trackAppliedRecords) {
        const appliedRec: AppliedEntryRecord = {
          afterDoc: cloneJson(doc),
          appliedChange: applied.applied,
          beforeDoc: beforeEntryDoc,
          entry,
        };

        appliedByKey.set(entryKey, appliedRec);
        if (collectTrace) {
          appliedLog.push(appliedRec);
        }
      }
    }

    const finalDoc = cloneJson(doc) as EditorDocumentValue;

    validateDocument(finalDoc);

    return {
      appliedLog,
      currentlyReverted: computeCurrentlyReverted(),
      document: finalDoc,
      recordCrdt: crdt,
    };
  };

  const recomputeCoordinates = (): void => {
    // 1. Compute Frontiers: ready entries that are not cited as a dep by any other ready entry.
    const referenced = new Set<string>();

    for (const entry of readyEntries.values()) {
      for (const dep of entry.deps) {
        referenced.add(formatOpId(dep));
      }
    }

    const tips: OpId[] = [];

    for (const [key, entry] of readyEntries) {
      if (!referenced.has(key)) {
        tips.push(entry.id);
      }
    }

    if (tips.length === 0 && shallowRootState !== null) {
      currentFrontiers = shallowRootState;
    } else {
      currentFrontiers = normalizeFrontiers(tips);
    }

    // 2. Compute contiguous VersionVector (base shallowBaseVv + contiguous ready entries per peer).
    const countersByPeer = new Map<PeerId, Set<number>>();

    for (const entry of readyEntries.values()) {
      let set = countersByPeer.get(entry.id.peer);

      if (!set) {
        set = new Set();
        countersByPeer.set(entry.id.peer, set);
      }
      set.add(entry.id.counter);
    }

    const vv: Record<string, number> = {};

    for (const key of Object.keys(shallowBaseVvState)) {
      const peer = parsePeerId(key);

      if (peer) {
        vv[peer] = versionVectorGet(shallowBaseVvState, peer);
      }
    }

    for (const [peer, set] of countersByPeer) {
      let cursor = Object.hasOwn(vv, peer) ? vv[peer] : 0;

      while (set.has(cursor + 1)) {
        cursor += 1;
      }
      if (cursor >= 1) {
        vv[peer] = cursor;
      }
    }

    currentVv = normalizeVersionVector(vv);
    const knownLocalCounter = Math.max(
      versionVectorGet(shallowBaseVvState, peerId),
      versionVectorGet(currentVv, peerId)
    );

    if (knownLocalCounter > localCounter) {
      localCounter = knownLocalCounter;
    }
  };

  const drainPending = (): number => {
    let promoted = 0;
    let progress = true;

    while (progress) {
      progress = false;
      for (const [key, entry] of [...pendingEntries.entries()]) {
        if (entry.deps.every(isDepSatisfied)) {
          pendingEntries.delete(key);
          if (flushedPendingKeys.delete(key)) {
            flushedEntryKeys.add(key);
          }
          readyEntries.set(key, entry);
          if (entry.lamport > maxLamport) maxLamport = entry.lamport;
          if (entry.id.peer === peerId && entry.id.counter > localCounter) {
            localCounter = entry.id.counter;
          }
          promoted += 1;
          progress = true;
        }
      }
    }

    return promoted;
  };

  const rebuildMaterializedState = (): void => {
    recomputeCoordinates();
    const materialized = materializeSubset(readyEntries);

    currentDocument = materialized.document;
    currentRecordCrdt = materialized.recordCrdt;
  };

  const computeFrontiersToVv = (frontiers: Frontiers): VersionVector | null => {
    const normalized = normalizeFrontiers(frontiers);

    if (normalized.length === 0) {
      return shallowRootState === null ? Object.freeze({}) : null;
    }
    if (
      shallowRootState !== null &&
      frontiersEqual(normalized, shallowRootState)
    ) {
      return shallowBaseVvState;
    }

    for (const tip of normalized) {
      const key = formatOpId(tip);

      if (
        !readyEntries.has(key) &&
        (shallowRootState === null ||
          !shallowRootState.some((rootId) => compareOpId(rootId, tip) === 0))
      ) {
        return null;
      }
    }

    const anc = collectAncestors(normalized.map(formatOpId), readyEntries);
    const countersByPeer = new Map<PeerId, Set<number>>();

    for (const entry of anc.values()) {
      let set = countersByPeer.get(entry.id.peer);

      if (!set) {
        set = new Set();
        countersByPeer.set(entry.id.peer, set);
      }
      set.add(entry.id.counter);
    }

    const vv: Record<string, number> = {};

    for (const key of Object.keys(shallowBaseVvState)) {
      const peer = parsePeerId(key);

      if (peer) vv[peer] = versionVectorGet(shallowBaseVvState, peer);
    }
    for (const [peer, set] of countersByPeer) {
      let cursor = Object.hasOwn(vv, peer) ? vv[peer] : 0;

      while (set.has(cursor + 1)) cursor += 1;
      if (cursor >= 1) vv[peer] = cursor;
    }

    return normalizeVersionVector(vv);
  };

  const commitInternal = (
    changeInput: DocumentChange | DocumentChangeJson,
    commitOptions?: OplogCommitOptions
  ): OplogEntry => {
    assertAlive();
    const change =
      changeInput instanceof DocumentChange
        ? changeInput
        : DocumentChange.fromJSON(changeInput);
    const changeJson = change.toJSON();
    const effectiveSigner = commitOptions?.signer ?? defaultSigner;
    const effectiveCapability = commitOptions?.capability ?? defaultCapability;
    const rawProvenance = commitOptions?.provenance ?? defaultProvenance;
    let normalizedProvenance: CommitProvenance | undefined;

    if (rawProvenance !== undefined) {
      const checked = normalizeCommitProvenance(rawProvenance);

      if (!checked) {
        throw new LocalSyncError(
          'invalid-payload',
          'Invalid CommitProvenance passed to LocalOplog.commit.'
        );
      }
      normalizedProvenance = checked;
    }

    let signerDid: DidKey | undefined;

    if (effectiveSigner !== undefined) {
      signerDid = didKeyOf(effectiveSigner);
      if (
        effectiveCapability !== undefined &&
        effectiveCapability.audience !== signerDid
      ) {
        throw new LocalSyncError(
          'unauthorized',
          `Commit capability audience (${effectiveCapability.audience}) does not match signer (${signerDid}).`
        );
      }
      if (
        effectiveCapability?.scope.allowedActorKinds !== undefined &&
        normalizedProvenance !== undefined &&
        !effectiveCapability.scope.allowedActorKinds.includes(
          normalizedProvenance.actorKind
        )
      ) {
        throw new LocalSyncError(
          'unauthorized',
          `Commit provenance actorKind "${normalizedProvenance.actorKind}" is not permitted by capability.`
        );
      }
    } else if (effectiveCapability !== undefined) {
      throw new LocalSyncError(
        'unauthorized',
        'Cannot attach a capability without a signer.'
      );
    }

    const nextCounter = localCounter + 1;
    const nextLamport = maxLamport + 1;
    const id: OpId = Object.freeze({ counter: nextCounter, peer: peerId });
    const deps =
      commitOptions?.deps !== undefined
        ? normalizeFrontiers(commitOptions.deps)
        : currentFrontiers;
    const normalizedOnBehalfOf: OplogEntryOnBehalfOf | undefined =
      commitOptions?.onBehalfOf !== undefined
        ? Object.freeze({
            actor: commitOptions.onBehalfOf.actor,
            ...(commitOptions.onBehalfOf.capabilityCid !== undefined
              ? { capabilityCid: commitOptions.onBehalfOf.capabilityCid }
              : {}),
            ...(commitOptions.onBehalfOf.writer !== undefined
              ? { writer: commitOptions.onBehalfOf.writer }
              : {}),
          })
        : undefined;
    const normalizedReverts =
      commitOptions?.reverts && commitOptions.reverts.length > 0
        ? normalizeFrontiers(commitOptions.reverts)
        : undefined;
    const isSignedOrProvenanced =
      signerDid !== undefined || normalizedProvenance !== undefined;
    const depHashes = isSignedOrProvenanced
      ? resolveDepHashes(deps)
      : undefined;
    const entrySchema = isSignedOrProvenanced
      ? getSchemaFingerprint()
      : undefined;
    const observedBySet: Record<
      string,
      Record<
        string,
        Record<string, Record<string, Record<string, RecordStamp>>>
      >
    > = {};

    for (const step of getV4RecordSteps(change)) {
      if (
        step.action !== 'patch' ||
        !step.delta.remove ||
        !mutableRecordSets.has(step.recordSet)
      ) {
        continue;
      }
      const captured = observeRecordSetRemovals(
        currentRecordCrdt,
        step.recordSet,
        step.id,
        step.delta.remove
      );

      if (Object.keys(captured).length > 0) {
        observedBySet[step.recordSet] ??= {};
        const setBucket = observedBySet[step.recordSet];
        let perId = setBucket[step.id];

        if (!perId) {
          perId = {};
          setBucket[step.id] = perId;
        }

        for (const [field, byMember] of Object.entries(captured)) {
          let targetMembers = perId[field];

          if (!targetMembers) {
            targetMembers = {};
            perId[field] = targetMembers;
          }

          for (const [memberKey, byWriter] of Object.entries(byMember)) {
            let targetWriters = targetMembers[memberKey];

            if (!targetWriters) {
              targetWriters = {};
              targetMembers[memberKey] = targetWriters;
            }

            for (const [writer, observedStamp] of Object.entries(byWriter)) {
              const existing = targetWriters[writer];

              if (
                !existing ||
                compareRecordStamp(observedStamp, existing) > 0
              ) {
                targetWriters[writer] = observedStamp;
              }
            }
          }
        }
      }
    }

    const observedSetRemovals =
      Object.keys(observedBySet).length > 0
        ? Object.freeze(
            Object.fromEntries(
              Object.entries(observedBySet)
                .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
                .map(([setName, byId]) => [
                  setName,
                  Object.freeze(
                    Object.fromEntries(
                      Object.entries(byId).map(([idKey, byField]) => [
                        idKey,
                        Object.freeze(
                          Object.fromEntries(
                            Object.entries(byField).map(([field, byMember]) => [
                              field,
                              Object.freeze(
                                Object.fromEntries(
                                  Object.entries(byMember).map(
                                    ([memberKey, byWriter]) => [
                                      memberKey,
                                      Object.freeze(byWriter),
                                    ]
                                  )
                                )
                              ),
                            ])
                          )
                        ),
                      ])
                    )
                  ),
                ])
            )
          )
        : undefined;

    const unsigned: Omit<OplogEntry, 'contentHash'> = {
      ...(commitOptions?.author !== undefined
        ? { author: commitOptions.author }
        : {}),
      ...(effectiveCapability !== undefined
        ? { capabilityCid: effectiveCapability.cid }
        : {}),
      change: changeJson,
      ...(depHashes !== undefined ? { depHashes } : {}),
      deps,
      id,
      lamport: nextLamport,
      ...(observedSetRemovals !== undefined ? { observedSetRemovals } : {}),
      ...(normalizedOnBehalfOf !== undefined
        ? { onBehalfOf: normalizedOnBehalfOf }
        : {}),
      ...(commitOptions?.origin !== undefined
        ? { origin: commitOptions.origin }
        : {}),
      ...(normalizedProvenance !== undefined
        ? { provenance: normalizedProvenance }
        : {}),
      ...(normalizedReverts ? { reverts: normalizedReverts } : {}),
      ...(entrySchema !== undefined ? { schema: entrySchema } : {}),
      ...(signerDid !== undefined ? { signer: signerDid } : {}),
      ...(commitOptions?.timestamp !== undefined
        ? { timestamp: commitOptions.timestamp }
        : {}),
      ...(commitOptions?.txId !== undefined
        ? { txId: commitOptions.txId }
        : {}),
      ...(options.e2ee
        ? { writerDeviceId: options.e2ee.identity.deviceId }
        : {}),
    };
    const entry: OplogEntry = Object.freeze({
      ...unsigned,
      contentHash: computeOplogEntryHash(unsigned),
    });

    let nextCrdt = currentRecordCrdt;

    for (const recOp of extractRecordOpsFromChange(
      change,
      entry,
      mutableRecordSets,
      setFieldsByRecordSet
    )) {
      nextCrdt = applyRecordCrdtOp(nextCrdt, recOp);
    }
    const applied = applyChangeWithDeterministicSalvage(
      change,
      cloneJson(currentDocument)
    );
    const nextDoc = cloneJson(
      applyMaterializedRecords(applied.document, nextCrdt, mutableRecordSets)
    ) as EditorDocumentValue;

    validateDocument(nextDoc);

    const entryKey = formatOpId(id);

    localCounter = nextCounter;
    maxLamport = nextLamport;
    hasAuthoritativeBase = true;
    readyEntries.set(entryKey, entry);
    if (effectiveCapability) {
      knownCapabilities.set(effectiveCapability.cid, effectiveCapability);
    }
    if (commitOptions?.onBehalfOfCapability) {
      knownCapabilities.set(
        commitOptions.onBehalfOfCapability.cid,
        commitOptions.onBehalfOfCapability
      );
    }
    opsSinceCompact += 1;
    if (commitOptions?.deps !== undefined) {
      rebuildMaterializedState();
    } else {
      activeConflicts = Object.freeze([]);
      pendingConflictContext = null;
      currentDocument = nextDoc;
      currentRecordCrdt = nextCrdt;
      currentFrontiers = Object.freeze([id]);
      currentVv = versionVectorMerge(currentVv, { [peerId]: nextCounter });
    }

    if (effectiveSigner !== undefined && signerDid !== undefined) {
      const boundSigner = effectiveSigner;
      const boundSignerDid = signerDid;
      const boundSchema = entrySchema ?? getSchemaFingerprint();
      const boundCapCid = effectiveCapability?.cid;

      pendingSignKeys.add(entryKey);
      signingQueue = signingQueue
        .then(async () => {
          const current = readyEntries.get(entryKey);

          if (!current || current.contentHash !== entry.contentHash) {
            pendingSignKeys.delete(entryKey);

            return;
          }
          const sig = await signOplogEntryHash(boundSigner, {
            capabilityCid: boundCapCid,
            contentHash: entry.contentHash,
            docId,
            schema: boundSchema,
            signerDid: boundSignerDid,
          });
          const latest = readyEntries.get(entryKey);

          if (latest && latest.contentHash === entry.contentHash) {
            readyEntries.set(
              entryKey,
              Object.freeze({ ...latest, signature: sig })
            );
          }
          pendingSignKeys.delete(entryKey);
        })
        .catch((error: unknown) => {
          pendingSignKeys.delete(entryKey);
          lastSigningError =
            error instanceof Error
              ? error
              : new Error('Failed to sign oplog entry.');
        });
    }

    return entry;
  };

  const commitSignedInternal = async (
    changeInput: DocumentChange | DocumentChangeJson,
    commitOptions?: OplogCommitOptions
  ): Promise<OplogEntry> => {
    assertAlive();
    await drainPendingSignatures();
    const effectiveSigner = commitOptions?.signer ?? defaultSigner;

    if (!effectiveSigner) {
      throw new LocalSyncError(
        'unauthorized',
        'commitSigned requires a signer on createLocalOplog or commit options.'
      );
    }

    const savedCounter = localCounter;
    const savedLamport = maxLamport;
    const savedHasAuth = hasAuthoritativeBase;
    const savedDoc = currentDocument;
    const savedCrdt = currentRecordCrdt;
    const savedFrontiers = currentFrontiers;
    const savedVv = currentVv;
    const savedOpsSinceCompact = opsSinceCompact;
    const savedConflicts = activeConflicts;
    const savedConflictCtx = pendingConflictContext;

    const staged = commitInternal(changeInput, {
      ...commitOptions,
      signer: effectiveSigner,
    });
    const stagedKey = formatOpId(staged.id);

    try {
      await drainPendingSignatures();
    } catch (error) {
      readyEntries.delete(stagedKey);
      localCounter = savedCounter;
      maxLamport = savedLamport;
      hasAuthoritativeBase = savedHasAuth;
      currentDocument = savedDoc;
      currentRecordCrdt = savedCrdt;
      currentFrontiers = savedFrontiers;
      currentVv = savedVv;
      opsSinceCompact = savedOpsSinceCompact;
      activeConflicts = savedConflicts;
      pendingConflictContext = savedConflictCtx;
      throw error;
    }

    return readyEntries.get(stagedKey) ?? staged;
  };

  const exportPayload = async (mode: OplogExportMode): Promise<Uint8Array> => {
    assertAlive();
    await drainPendingSignatures();
    const schema = getSchemaFingerprint();

    if (mode.mode === 'snapshot') {
      const ordered = topologicalOrder(readyEntries);
      const pendingList =
        pendingEntries.size > 0
          ? [...pendingEntries.values()].sort(compareCanonicalEntries)
          : [];
      const baseAttestation = await buildBaseAttestationIfSigned({
        baseDoc: baseDocument,
        schema,
        ...(shallowRootState ? { shallowBaseVv: shallowBaseVvState } : {}),
        ...(shallowRootState && shallowRecordCrdtState
          ? { shallowRecordCrdt: shallowRecordCrdtState }
          : {}),
        ...(shallowRootHashesState
          ? { shallowRootHashes: shallowRootHashesState }
          : {}),
      });
      const capabilities = collectReferencedCapabilities(
        [...ordered, ...pendingList],
        baseAttestation?.capabilityCid
      );

      return encodeOplogPayload({
        ...(baseAttestation ? { baseAttestation } : {}),
        baseDocument: cloneJson(baseDocument),
        ...(capabilities.length > 0 ? { capabilities } : {}),
        docId,
        entries: ordered,
        ...serializeForeignProvenance(),
        mode: shallowRootState ? 'shallow-snapshot' : 'snapshot',
        ...(pendingList.length > 0 ? { pending: pendingList } : {}),
        schema,
        ...(shallowRootState ? { shallowBaseVv: shallowBaseVvState } : {}),
        ...(shallowRootState
          ? { shallowLamportFloor: shallowLamportFloorState }
          : {}),
        ...(shallowRootState && shallowRecordCrdtState
          ? { shallowRecordCrdt: cloneJson(shallowRecordCrdtState) }
          : {}),
        ...(shallowRootState ? { shallowRoot: shallowRootState } : {}),
        ...(shallowRootState && shallowRootHashesState
          ? { shallowRootHashes: shallowRootHashesState }
          : {}),
      });
    }

    if (mode.mode === 'shallow-snapshot') {
      const targetFrontiers = normalizeFrontiers(
        mode.frontiers ?? currentFrontiers
      );
      const targetVv = computeFrontiersToVv(targetFrontiers);

      if (targetVv === null) {
        throw new LocalSyncError(
          'shallow-root-mismatch',
          'Requested shallow-snapshot frontiers are unknown or predate current shallowRoot.'
        );
      }

      const ancMap = collectAncestors(
        targetFrontiers.map(formatOpId),
        readyEntries
      );
      const materializedAtRoot = materializeSubset(ancMap);
      const postRootEntries = topologicalOrder(readyEntries).filter(
        (entry) => !ancMap.has(formatOpId(entry.id))
      );
      const retainedPool = new Map<string, OplogEntry>();

      for (const entry of postRootEntries) {
        retainedPool.set(formatOpId(entry.id), entry);
      }
      for (const entry of pendingEntries.values()) {
        if (!versionVectorContains(targetVv, entry.id)) {
          retainedPool.set(formatOpId(entry.id), entry);
        }
      }
      for (const entry of retainedPool.values()) {
        if (
          isEntryIncompatibleWithShallowRoot(
            entry,
            retainedPool,
            targetFrontiers,
            targetVv
          )
        ) {
          throw new LocalSyncError(
            'shallow-root-mismatch',
            'Cannot produce a shallow snapshot while post-root or pending entries depend on pruned pre-root history.'
          );
        }
      }

      let rootLamportFloor = shallowLamportFloorState;

      for (const ancEntry of ancMap.values()) {
        if (ancEntry.lamport > rootLamportFloor) {
          rootLamportFloor = ancEntry.lamport;
        }
      }

      const computedShallowRootHashes = resolveDepHashes(targetFrontiers);
      const pendingList =
        pendingEntries.size > 0
          ? [...pendingEntries.values()].sort(compareCanonicalEntries)
          : [];
      const baseAttestation = await buildBaseAttestationIfSigned({
        baseDoc: materializedAtRoot.document,
        schema,
        shallowBaseVv: targetVv,
        ...(mutableRecordSets.size > 0
          ? { shallowRecordCrdt: materializedAtRoot.recordCrdt }
          : {}),
        ...(computedShallowRootHashes
          ? { shallowRootHashes: computedShallowRootHashes }
          : {}),
      });
      const capabilities = collectReferencedCapabilities(
        [...postRootEntries, ...pendingList],
        baseAttestation?.capabilityCid
      );

      return encodeOplogPayload({
        ...(baseAttestation ? { baseAttestation } : {}),
        baseDocument: cloneJson(materializedAtRoot.document),
        ...(capabilities.length > 0 ? { capabilities } : {}),
        docId,
        entries: postRootEntries,
        mode: 'shallow-snapshot',
        ...(pendingList.length > 0 ? { pending: pendingList } : {}),
        schema,
        shallowBaseVv: targetVv,
        shallowLamportFloor: rootLamportFloor,
        ...(mutableRecordSets.size > 0
          ? { shallowRecordCrdt: cloneJson(materializedAtRoot.recordCrdt) }
          : {}),
        shallowRoot: targetFrontiers,
        ...(computedShallowRootHashes
          ? { shallowRootHashes: computedShallowRootHashes }
          : {}),
      });
    }

    if (mode.mode === 'update') {
      const fromVv = mode.from ? normalizeVersionVector(mode.from) : null;

      if (shallowRootState !== null && fromVv !== null) {
        for (const key of Object.keys(shallowBaseVvState)) {
          const peer = parsePeerId(key);

          if (!peer) continue;
          const needed = versionVectorGet(shallowBaseVvState, peer);
          const remoteHas = versionVectorGet(fromVv, peer);

          if (remoteHas < needed) {
            throw new LocalSyncError(
              'shallow-root-mismatch',
              `Peer version vector for "${peer}" (${remoteHas}) predates shallowRoot (${needed}).`
            );
          }
        }
      }

      const ordered = topologicalOrder(readyEntries).filter((entry) => {
        if (fromVv !== null && versionVectorContains(fromVv, entry.id)) {
          return false;
        }
        if (
          mode.flushedOnly === true &&
          !flushedEntryKeys.has(formatOpId(entry.id))
        ) {
          return false;
        }

        return true;
      });
      const capabilities = collectReferencedCapabilities(ordered);

      return encodeOplogPayload({
        ...(shallowRootState === null
          ? { baseHash: computeBaseDocumentHash(baseDocument) }
          : {}),
        ...(capabilities.length > 0 ? { capabilities } : {}),
        docId,
        entries: ordered,
        mode: 'update',
        schema,
      });
    }

    const selected: OplogEntry[] = [];
    const seen = new Set<string>();

    for (const span of mode.spans) {
      if (
        !Number.isSafeInteger(span.counter) ||
        span.counter < 1 ||
        !Number.isSafeInteger(span.len) ||
        span.len < 0
      ) {
        throw new LocalSyncError(
          'invalid-payload',
          `Invalid OpSpan for peer "${span.peer}".`
        );
      }
      for (let offset = 0; offset < span.len; offset += 1) {
        const id: OpId = { counter: span.counter + offset, peer: span.peer };
        const key = formatOpId(id);

        if (seen.has(key)) continue;
        const entry = readyEntries.get(key);

        if (entry) {
          seen.add(key);
          selected.push(entry);
        } else if (
          shallowRootState !== null &&
          versionVectorContains(shallowBaseVvState, id)
        ) {
          throw new LocalSyncError(
            'shallow-root-mismatch',
            `Requested span includes pruned entry ${key} before shallowRoot.`
          );
        }
      }
    }

    selected.sort(compareCanonicalEntries);
    const capabilities = collectReferencedCapabilities(selected);

    return encodeOplogPayload({
      ...(shallowRootState === null
        ? { baseHash: computeBaseDocumentHash(baseDocument) }
        : {}),
      ...(capabilities.length > 0 ? { capabilities } : {}),
      docId,
      entries: selected,
      mode: 'updates-in-range',
      schema,
    });
  };

  const ingestDecodedPayloads = async (
    decodedPayloads: readonly OplogWirePayload[],
    importOptions: OplogImportOptions = {}
  ): Promise<OplogImportResult> => {
    await drainPendingSignatures();
    const policy = importOptions.signaturePolicy ?? defaultSignaturePolicy;
    const candidateCapabilities = new Map<string, CapabilityToken>(
      knownCapabilities
    );

    for (const payload of decodedPayloads) {
      if (payload.capabilities) {
        for (const cap of payload.capabilities) {
          candidateCapabilities.set(cap.cid, cap);
        }
      }
    }
    if (importOptions.capabilities) {
      for (const cap of importOptions.capabilities) {
        candidateCapabilities.set(cap.cid, cap);
      }
    }

    const mergedRevocations = [
      ...configuredRevocations,
      ...(importOptions.revocations ? [...importOptions.revocations] : []),
    ];
    const materializationCapLenses = new Map<string, EditorLens>();

    if (policy !== 'accept-all') {
      const incomingEntries: OplogEntry[] = [];
      let incomingShallowRoot = shallowRootState;
      let incomingShallowRootHashes = shallowRootHashesState;

      for (const payload of decodedPayloads) {
        if (payload.docId !== docId) {
          return Object.freeze({
            message: `Oplog docId mismatch: expected "${docId}", received "${payload.docId}".`,
            status: 'invalid',
          });
        }
        if (payload.shallowRoot && payload.shallowRootHashes) {
          incomingShallowRoot = payload.shallowRoot;
          incomingShallowRootHashes = payload.shallowRootHashes;
        }
        if (
          policy === 'require-valid' &&
          (payload.mode === 'snapshot' ||
            payload.mode === 'shallow-snapshot') &&
          payload.baseDocument !== undefined
        ) {
          const att = payload.baseAttestation;

          if (!att) {
            return Object.freeze({
              message:
                'Snapshot base adoption under require-valid requires a signed baseAttestation.',
              status: 'invalid',
            });
          }
          if (
            att.baseHash !== computeBaseDocumentHash(payload.baseDocument) ||
            att.schema !== payload.schema
          ) {
            return Object.freeze({
              message:
                'Snapshot baseAttestation does not match payload baseDocument or schema.',
              status: 'invalid',
            });
          }
          if (
            payload.shallowBaseVv &&
            att.shallowBaseVvHash !==
              sha256HexSync(canonicalJsonString(payload.shallowBaseVv))
          ) {
            return Object.freeze({
              message:
                'Shallow snapshot baseAttestation shallowBaseVvHash mismatch.',
              status: 'invalid',
            });
          }
          if (
            payload.shallowRecordCrdt &&
            att.shallowRecordCrdtHash !==
              sha256HexSync(canonicalJsonString(payload.shallowRecordCrdt))
          ) {
            return Object.freeze({
              message:
                'Shallow snapshot baseAttestation shallowRecordCrdtHash mismatch.',
              status: 'invalid',
            });
          }
          const attOk = await verifyBaseAttestation(docId, att);

          if (!attOk) {
            return Object.freeze({
              message: 'Invalid Ed25519 signature on snapshot baseAttestation.',
              status: 'invalid',
            });
          }
          const trustedSignerOk =
            configuredTrustedSigners?.includes(att.signer) ?? false;

          if (
            !trustedSignerOk &&
            (configuredTrustedSigners !== undefined ||
              configuredCapabilityTrustRoots !== undefined)
          ) {
            const attCap = att.capabilityCid
              ? candidateCapabilities.get(att.capabilityCid)
              : undefined;

            if (!attCap || !configuredCapabilityTrustRoots) {
              return Object.freeze({
                message: `Snapshot baseAttestation signer ${att.signer} is not authorized.`,
                status: 'invalid',
              });
            }
            const attCapRes = await verifyCapability(attCap, {
              checkExpiration: false,
              resource: capabilityResource,
              revocations: mergedRevocations,
              sensitivityLattice,
              trustRoots: configuredCapabilityTrustRoots,
            });

            if (
              !attCapRes.ok ||
              attCapRes.verified.audience !== att.signer ||
              attCapRes.verified.scope.access !== 'edit'
            ) {
              return Object.freeze({
                message:
                  'Snapshot baseAttestation capability verification failed.',
                status: 'invalid',
              });
            }
            if (
              attCapRes.verified.scope.clearance !== undefined &&
              payload.baseDocument !== undefined
            ) {
              const baseSens = readDocumentSensitivity(payload.baseDocument, {
                lattice: sensitivityLattice,
              }).maxLabel;

              if (
                !sensitivityLattice.dominates(
                  attCapRes.verified.scope.clearance,
                  baseSens
                )
              ) {
                return Object.freeze({
                  message:
                    'Snapshot baseAttestation signer clearance does not dominate baseDocument sensitivity.',
                  status: 'invalid',
                });
              }
            }
          }
        }
        for (const entry of payload.entries) {
          incomingEntries.push(
            entry.schema !== undefined
              ? entry
              : Object.freeze({ ...entry, schema: payload.schema })
          );
        }
        if (payload.pending) {
          for (const entry of payload.pending) {
            incomingEntries.push(
              entry.schema !== undefined
                ? entry
                : Object.freeze({ ...entry, schema: payload.schema })
            );
          }
        }
      }

      if (incomingEntries.length > 0) {
        const verificationPool: OplogEntry[] = [
          ...readyEntries.values(),
          ...incomingEntries,
        ];
        const provRes = await verifyOplogEntriesProvenance({
          capabilities: candidateCapabilities,
          docId,
          entries: verificationPool,
          options: {
            capabilityTrustRoots: configuredCapabilityTrustRoots,
            checkExpiration: false,
            rejectRevoked: true,
            requireSigned: policy === 'require-valid',
            resource: capabilityResource,
            revocations: mergedRevocations,
            trustedSigners: configuredTrustedSigners,
          },
          schema: getSchemaFingerprint(),
          shallowRoot: incomingShallowRoot,
          shallowRootHashes: incomingShallowRootHashes,
        });

        const incomingKeySet = new Set(
          incomingEntries.map((entry) => formatOpId(entry.id))
        );
        const incomingMaskedKeys = new Set<string>();

        for (const entryStatus of provRes.entries) {
          const entryKey = formatOpId(entryStatus.entryId);

          if (!incomingKeySet.has(entryKey)) continue;
          if (entryStatus.status === 'invalid') {
            if (
              importOptions.maskRevoked === true &&
              entryStatus.capabilityStatus === 'revoked'
            ) {
              incomingMaskedKeys.add(entryKey);
              continue;
            }

            return Object.freeze({
              message:
                entryStatus.reason ??
                `Invalid provenance or signature on ${entryKey}.`,
              status: 'invalid',
            });
          }
          if (policy === 'require-valid' && entryStatus.status === 'unsigned') {
            return Object.freeze({
              message: `Unsigned entry ${entryKey} rejected by signaturePolicy "require-valid".`,
              status: 'invalid',
            });
          }
        }

        if (mergedRevocations.length > 0) {
          for (const entry of incomingEntries) {
            const entryKey = formatOpId(entry.id);

            if (incomingMaskedKeys.has(entryKey)) continue;
            if (
              await isEntryRevokedUnder(
                entry,
                mergedRevocations,
                candidateCapabilities
              )
            ) {
              if (importOptions.maskRevoked === true) {
                incomingMaskedKeys.add(entryKey);
              } else {
                return Object.freeze({
                  message: `Entry ${entryKey} violates a verified capability revocation cutoff.`,
                  status: 'invalid',
                });
              }
            }
          }
        }

        if (incomingMaskedKeys.size > 0) {
          for (const k of incomingMaskedKeys) {
            revokedMaskedOpKeys.add(k);
          }
        }

        // Compile structural capability lenses for causal confinement during materialization.
        for (const entry of incomingEntries) {
          if (
            entry.capabilityCid === undefined ||
            materializationCapLenses.has(entry.capabilityCid)
          ) {
            continue;
          }
          const capToken = candidateCapabilities.get(entry.capabilityCid);

          if (!capToken) continue;
          if (
            capToken.scope.access === 'suggest' &&
            !hasAuthoredRuntime(authorityOwner)
          ) {
            return Object.freeze({
              message: `Capability ${capToken.cid} grants "suggest" only, which requires an authored runtime for offline verification.`,
              status: 'invalid',
            });
          }

          let namedLens: EditorLens | null = null;

          if (capToken.scope.lens !== undefined) {
            const resolved = resolveOfflineLens?.(capToken.scope.lens) ?? null;

            if (
              !resolved ||
              !isEditorLens(resolved) ||
              resolved.name !== capToken.scope.lens
            ) {
              return Object.freeze({
                message: `Capability ${capToken.cid} requires named lens "${capToken.scope.lens}", which is not configured.`,
                status: 'invalid',
              });
            }
            namedLens = resolved;
          }

          const scopeLens = capabilityScopeToLens(
            capToken.scope,
            capToken.scope.access,
            { sensitivityLattice }
          );
          const combined =
            namedLens && scopeLens
              ? composeLenses(namedLens, scopeLens)
              : (scopeLens ?? namedLens);

          if (combined) {
            materializationCapLenses.set(entry.capabilityCid, combined);
          }
        }
      }
    }

    activeMaterializeCapLenses =
      materializationCapLenses.size > 0 ? materializationCapLenses : null;
    try {
      return ingestDecodedPayloadsSync(
        decodedPayloads,
        importOptions,
        candidateCapabilities
      );
    } finally {
      activeMaterializeCapLenses = null;
    }
  };

  const ingestDecodedPayloadsSync = (
    decodedPayloads: readonly OplogWirePayload[],
    importOptions: OplogImportOptions = {},
    candidateCapabilities?: ReadonlyMap<string, CapabilityToken>
  ): OplogImportResult => {
    const expectedSchema = getSchemaFingerprint();
    const strategy = importOptions.strategy ?? 'auto';
    let lastForeignSchema: string | null = null;

    for (const payload of decodedPayloads) {
      if (payload.docId !== docId) {
        return Object.freeze({
          message: `Oplog docId mismatch: expected "${docId}", received "${payload.docId}".`,
          status: 'invalid',
        });
      }
      if (payload.schema !== expectedSchema) {
        if (!schemaLenses?.resolve(payload.schema, expectedSchema)) {
          return Object.freeze({
            actualSchema: payload.schema,
            expectedSchema,
            status: 'schema-mismatch',
          });
        }
        lastForeignSchema = payload.schema;
      }
      for (const entry of [...payload.entries, ...(payload.pending ?? [])]) {
        const entrySchema = entry.schema ?? payload.schema;

        if (entrySchema !== expectedSchema) {
          if (!schemaLenses?.resolve(entrySchema, expectedSchema)) {
            return Object.freeze({
              actualSchema: entrySchema,
              expectedSchema,
              status: 'schema-mismatch',
            });
          }
          lastForeignSchema = entrySchema;
        }
      }
    }

    const savedBaseDoc = cloneJson(baseDocument);
    const savedCurrentDoc = cloneJson(currentDocument);
    const savedRecordCrdt = currentRecordCrdt;
    const savedShallowRoot = shallowRootState;
    const savedShallowRootHashes = shallowRootHashesState;
    const savedShallowBaseVv = shallowBaseVvState;
    const savedShallowLamportFloor = shallowLamportFloorState;
    const savedShallowRecordCrdt = shallowRecordCrdtState;
    const savedBaseAttestation = lastBaseAttestation;
    const savedReadyEntries = new Map(readyEntries);
    const savedPendingEntries = new Map(pendingEntries);
    const savedRevokedMaskedOpKeys = new Set(revokedMaskedOpKeys);
    const savedKnownCapabilities = new Map(knownCapabilities);
    const savedFlushedPendingKeys = new Set(flushedPendingKeys);
    const savedKnownForeignBaseHashes = new Map(
      [...knownForeignBaseHashes.entries()].map(([k, set]) => [k, new Set(set)])
    );
    const savedKnownForeignWrapperIds = new Map(
      [...knownForeignWrapperIdsBySchema.entries()].map(([k, map]) => [
        k,
        new Map(map),
      ])
    );
    const savedForeignProvenanceDirty = foreignProvenanceDirty;
    const savedFrontiers = currentFrontiers;
    const savedVv = currentVv;
    const savedMaxLamport = maxLamport;
    const savedLocalCounter = localCounter;
    const savedConflicts = activeConflicts;
    const savedConflictContext = pendingConflictContext;
    const savedAuthoritativeBase = hasAuthoritativeBase;

    const rollbackIngest = (): void => {
      baseDocument = savedBaseDoc;
      currentDocument = savedCurrentDoc;
      currentRecordCrdt = savedRecordCrdt;
      shallowRootState = savedShallowRoot;
      shallowRootHashesState = savedShallowRootHashes;
      shallowBaseVvState = savedShallowBaseVv;
      shallowLamportFloorState = savedShallowLamportFloor;
      shallowRecordCrdtState = savedShallowRecordCrdt;
      lastBaseAttestation = savedBaseAttestation;
      readyEntries.clear();
      for (const [k, v] of savedReadyEntries) readyEntries.set(k, v);
      pendingEntries.clear();
      for (const [k, v] of savedPendingEntries) pendingEntries.set(k, v);
      revokedMaskedOpKeys.clear();
      for (const k of savedRevokedMaskedOpKeys) revokedMaskedOpKeys.add(k);
      knownCapabilities.clear();
      for (const [k, v] of savedKnownCapabilities) knownCapabilities.set(k, v);
      flushedPendingKeys.clear();
      for (const k of savedFlushedPendingKeys) flushedPendingKeys.add(k);
      knownForeignBaseHashes.clear();
      for (const [k, set] of savedKnownForeignBaseHashes) {
        knownForeignBaseHashes.set(k, set);
      }
      knownForeignWrapperIdsBySchema.clear();
      for (const [k, map] of savedKnownForeignWrapperIds) {
        knownForeignWrapperIdsBySchema.set(k, map);
      }
      foreignProvenanceDirty = savedForeignProvenanceDirty;
      currentFrontiers = savedFrontiers;
      currentVv = savedVv;
      maxLamport = savedMaxLamport;
      localCounter = savedLocalCounter;
      activeConflicts = savedConflicts;
      pendingConflictContext = savedConflictContext;
      hasAuthoritativeBase = savedAuthoritativeBase;
    };

    const beforeDoc = cloneJson(currentDocument);
    const beforeFrontiers = currentFrontiers;
    const beforeEntriesCount = readyEntries.size;
    let appliedCount = 0;
    let snapshotAdopted = false;

    // 0. Restore any persisted foreign provenance metadata and capabilities before validation and replay.
    if (candidateCapabilities) {
      for (const [cid, cap] of candidateCapabilities) {
        knownCapabilities.set(cid, cap);
      }
    }
    for (const payload of decodedPayloads) {
      if (payload.foreignBaseHashes) {
        for (const [schemaKey, hashes] of Object.entries(
          payload.foreignBaseHashes
        )) {
          let set = knownForeignBaseHashes.get(schemaKey);

          if (!set) {
            set = new Set<string>();
            knownForeignBaseHashes.set(schemaKey, set);
          }
          for (const h of hashes) set.add(h);
        }
      }
      if (payload.foreignWrapperIds) {
        for (const [schemaKey, mapping] of Object.entries(
          payload.foreignWrapperIds
        )) {
          let map = knownForeignWrapperIdsBySchema.get(schemaKey);

          if (!map) {
            map = new Map<string, string>();
            knownForeignWrapperIdsBySchema.set(schemaKey, map);
          }
          for (const [childId, wrapperId] of Object.entries(mapping)) {
            map.set(childId, wrapperId);
          }
        }
      }
    }

    // 1. Adopt snapshots (or initial baseDocument) safely, comparing against merged effective VV.
    for (const payload of decodedPayloads) {
      if (payload.baseDocument === undefined) continue;

      let incomingBaseDoc: EditorDocumentValue;
      let incomingRecordCrdt: RecordCrdtState | null;

      try {
        incomingBaseDoc = translateForeignDoc(
          payload.baseDocument,
          payload.schema,
          expectedSchema
        );
        incomingRecordCrdt = payload.shallowRecordCrdt
          ? translateForeignRecordCrdt(
              payload.shallowRecordCrdt,
              payload.schema,
              expectedSchema
            )
          : null;
      } catch (error) {
        rollbackIngest();
        if (error instanceof SchemaLensError) {
          return Object.freeze({
            actualSchema: payload.schema,
            expectedSchema,
            status: 'schema-mismatch',
          });
        }

        return Object.freeze({
          message:
            error instanceof Error
              ? error.message
              : 'Failed to translate incoming payload base document.',
          status: 'invalid',
        });
      }

      const recordAdoptedForeignBase = (): void => {
        if (payload.schema === expectedSchema || !payload.baseDocument) return;
        let hashSet = knownForeignBaseHashes.get(payload.schema);

        if (!hashSet) {
          hashSet = new Set<string>();
          knownForeignBaseHashes.set(payload.schema, hashSet);
        }
        const rawHash = computeBaseDocumentHash(payload.baseDocument);

        if (!hashSet.has(rawHash)) {
          hashSet.add(rawHash);
          foreignProvenanceDirty = true;
        }
        const prevWrapperSize =
          knownForeignWrapperIdsBySchema.get(payload.schema)?.size ?? 0;

        recordForeignWrapperPairsFromDoc(payload.baseDocument, payload.schema);
        if (
          (knownForeignWrapperIdsBySchema.get(payload.schema)?.size ?? 0) >
          prevWrapperSize
        ) {
          foreignProvenanceDirty = true;
        }
      };

      if (
        (payload.mode === 'snapshot' || payload.mode === 'shallow-snapshot') &&
        readyEntries.size === 0 &&
        shallowRootState === null &&
        !hasAuthoritativeBase &&
        !snapshotAdopted
      ) {
        baseDocument = incomingBaseDoc;
        recordAdoptedForeignBase();
        if (payload.mode === 'shallow-snapshot') {
          shallowRootState = payload.shallowRoot ?? Object.freeze([]);
          shallowRootHashesState = payload.shallowRootHashes ?? null;
          shallowBaseVvState = payload.shallowBaseVv ?? Object.freeze({});
          shallowLamportFloorState = payload.shallowLamportFloor ?? 0;
          shallowRecordCrdtState = incomingRecordCrdt;
          if (shallowLamportFloorState > maxLamport) {
            maxLamport = shallowLamportFloorState;
          }
        }
        if (payload.baseAttestation !== undefined) {
          lastBaseAttestation = payload.baseAttestation;
        }
        snapshotAdopted = true;
        hasAuthoritativeBase = true;
      } else if (
        payload.mode === 'shallow-snapshot' &&
        payload.shallowRoot &&
        payload.shallowBaseVv
      ) {
        const incomingShallowVv = payload.shallowBaseVv;
        const effectiveVv = versionVectorMerge(shallowBaseVvState, currentVv);
        const dominates = Object.keys(effectiveVv).every((key) => {
          const p = parsePeerId(key);

          if (!p) return true;

          return (
            versionVectorGet(incomingShallowVv, p) >=
            versionVectorGet(effectiveVv, p)
          );
        });
        const strictlyNewer = Object.keys(incomingShallowVv).some((key) => {
          const p = parsePeerId(key);

          if (!p) return false;

          return (
            versionVectorGet(incomingShallowVv, p) >
            versionVectorGet(effectiveVv, p)
          );
        });

        if (dominates && strictlyNewer && readyEntries.size === 0) {
          baseDocument = incomingBaseDoc;
          recordAdoptedForeignBase();
          shallowRootState = payload.shallowRoot;
          shallowRootHashesState = payload.shallowRootHashes ?? null;
          shallowBaseVvState = payload.shallowBaseVv;
          shallowLamportFloorState = payload.shallowLamportFloor ?? 0;
          shallowRecordCrdtState = incomingRecordCrdt;
          if (payload.baseAttestation !== undefined) {
            lastBaseAttestation = payload.baseAttestation;
          }
          if (shallowLamportFloorState > maxLamport) {
            maxLamport = shallowLamportFloorState;
          }
          snapshotAdopted = true;
          hasAuthoritativeBase = true;
        }
      } else if (
        payload.mode === 'update' &&
        readyEntries.size === 0 &&
        shallowRootState === null &&
        !hasAuthoritativeBase &&
        !snapshotAdopted
      ) {
        baseDocument = incomingBaseDoc;
        recordAdoptedForeignBase();
        snapshotAdopted = true;
        hasAuthoritativeBase = true;
      } else if (
        (payload.mode === 'snapshot' || payload.mode === 'update') &&
        shallowRootState === null &&
        computeBaseDocumentHash(incomingBaseDoc) !==
          computeBaseDocumentHash(baseDocument) &&
        !(
          payload.schema !== expectedSchema &&
          knownForeignBaseHashes
            .get(payload.schema)
            ?.has(computeBaseDocumentHash(payload.baseDocument))
        )
      ) {
        rollbackIngest();

        return Object.freeze({
          message:
            'Incoming payload base document does not match local base document.',
          status: 'invalid',
        });
      } else if (
        (payload.mode === 'snapshot' || payload.mode === 'update') &&
        shallowRootState === null
      ) {
        recordAdoptedForeignBase();
      }
    }

    // 1b. Verify baseHash on update payloads against local baseDocument when full history is active.
    const activeBaseHash = computeBaseDocumentHash(baseDocument);
    const foreignBaseHashCache = new Map<string, string>();

    for (const payload of decodedPayloads) {
      if (
        (payload.mode === 'update' || payload.mode === 'updates-in-range') &&
        payload.baseHash !== undefined &&
        shallowRootState === null
      ) {
        let expectedBaseHash = activeBaseHash;

        if (payload.schema !== expectedSchema) {
          const cached = foreignBaseHashCache.get(payload.schema);

          if (cached !== undefined) {
            expectedBaseHash = cached;
          } else {
            try {
              const projectedBase = translateForeignDoc(
                baseDocument,
                expectedSchema,
                payload.schema
              );

              expectedBaseHash = computeBaseDocumentHash(projectedBase);
              foreignBaseHashCache.set(payload.schema, expectedBaseHash);
            } catch (error) {
              rollbackIngest();
              if (error instanceof SchemaLensError) {
                return Object.freeze({
                  actualSchema: payload.schema,
                  expectedSchema,
                  status: 'schema-mismatch',
                });
              }

              return Object.freeze({
                message:
                  error instanceof Error
                    ? error.message
                    : 'Failed to project local base document for schema hash check.',
                status: 'invalid',
              });
            }
          }
        }
        if (
          payload.baseHash !== expectedBaseHash &&
          !(
            payload.schema !== expectedSchema &&
            knownForeignBaseHashes.get(payload.schema)?.has(payload.baseHash)
          )
        ) {
          rollbackIngest();

          return Object.freeze({
            message:
              'Incoming update base document hash does not match local base document.',
            status: 'invalid',
          });
        }
      }
    }

    // 2. Stage all entries, preserving authored change bytes and contentHash while recording
    // foreign provenance schema for causal materialization-time translation.
    const normalizeStagedEntry = (
      entry: OplogEntry,
      payloadSchema: string
    ): OplogEntry => {
      const effectiveSchema = entry.schema ?? payloadSchema;

      if (
        effectiveSchema === expectedSchema ||
        entry.schema === effectiveSchema
      ) {
        return entry;
      }

      return Object.freeze({
        ...entry,
        schema: effectiveSchema,
      });
    };
    const newlyStaged: OplogEntry[] = [];
    const readyIncomingKeys = new Set<string>();
    const stagedFromPendingKeys = new Set<string>();
    const batchSeenHashes = new Map<string, string>();
    const missingPreRoot: OpId[] = [];
    const prospectivePool = new Map(readyEntries);

    for (const payload of decodedPayloads) {
      for (const rawEntry of payload.entries) {
        readyIncomingKeys.add(formatOpId(rawEntry.id));
      }
      for (const rawEntry of [...payload.entries, ...(payload.pending ?? [])]) {
        if (
          shallowRootState !== null &&
          versionVectorContains(shallowBaseVvState, rawEntry.id)
        ) {
          continue;
        }
        const entry = normalizeStagedEntry(rawEntry, payload.schema);

        prospectivePool.set(formatOpId(entry.id), entry);
      }
    }

    for (const payload of decodedPayloads) {
      const allIncoming: Array<
        Readonly<{ entry: OplogEntry; fromPending: boolean }>
      > = [
        ...payload.entries.map((entry) => ({ entry, fromPending: false })),
        ...(payload.pending ?? []).map((entry) => ({
          entry,
          fromPending: true,
        })),
      ];

      for (const { entry: rawEntry, fromPending } of allIncoming) {
        const entry = normalizeStagedEntry(rawEntry, payload.schema);
        const key = formatOpId(entry.id);
        const batchHash = batchSeenHashes.get(key);

        if (batchHash !== undefined) {
          if (batchHash !== entry.contentHash) {
            rollbackIngest();

            return Object.freeze({
              message: `OpId collision detected inside importBatch for ${key}: conflicting content hashes.`,
              status: 'invalid',
            });
          }
          continue;
        }
        batchSeenHashes.set(key, entry.contentHash);

        const existingReady = readyEntries.get(key);

        if (existingReady) {
          if (
            existingReady.contentHash !== entry.contentHash ||
            (existingReady.signature !== undefined &&
              entry.signature !== undefined &&
              existingReady.signature !== entry.signature)
          ) {
            rollbackIngest();

            return Object.freeze({
              message: `OpId collision detected for ${key}: conflicting content hashes or signatures.`,
              status: 'invalid',
            });
          }
          continue;
        }
        const existingPending = pendingEntries.get(key);

        if (existingPending) {
          if (
            existingPending.contentHash !== entry.contentHash ||
            (existingPending.signature !== undefined &&
              entry.signature !== undefined &&
              existingPending.signature !== entry.signature)
          ) {
            rollbackIngest();

            return Object.freeze({
              message: `OpId collision detected for pending ${key}: conflicting content hashes or signatures.`,
              status: 'invalid',
            });
          }
          continue;
        }
        if (
          shallowRootState !== null &&
          versionVectorContains(shallowBaseVvState, entry.id)
        ) {
          continue;
        }

        if (
          isEntryIncompatibleWithShallowRoot(
            entry,
            prospectivePool,
            shallowRootState,
            shallowBaseVvState
          )
        ) {
          for (const dep of entry.deps) missingPreRoot.push(dep);
          if (entry.deps.length === 0 && shallowRootState) {
            for (const tip of shallowRootState) missingPreRoot.push(tip);
          }
        }
        if (fromPending && !readyIncomingKeys.has(key)) {
          stagedFromPendingKeys.add(key);
        }
        newlyStaged.push(entry);
      }
    }

    if (missingPreRoot.length > 0 && shallowRootState !== null) {
      const mismatchRoot = shallowRootState;

      rollbackIngest();

      return Object.freeze({
        missingFrontiers: normalizeFrontiers(missingPreRoot),
        shallowRoot: mismatchRoot,
        status: 'shallow-root-mismatch',
      });
    }

    try {
      // Detect concurrent keep-conflicts BEFORE mutating readyEntries if requested
      let resolvedTargetDoc: EditorDocumentValue | null = null;

      if (
        strategy === 'keep-conflicts' &&
        beforeEntriesCount > 0 &&
        newlyStaged.length > 0
      ) {
        const candidatePool = new Map(readyEntries);

        for (const e of newlyStaged) {
          candidatePool.set(formatOpId(e.id), e);
        }
        const remoteOnlyPool = new Map<string, OplogEntry>();

        for (const [k, e] of candidatePool) {
          if (!readyEntries.has(k)) remoteOnlyPool.set(k, e);
        }

        const localAnc = collectAncestors(
          beforeFrontiers.map(formatOpId),
          readyEntries
        );
        const remoteDeps = new Set<string>();

        for (const e of remoteOnlyPool.values()) {
          for (const d of e.deps) {
            const dk = formatOpId(d);

            if (localAnc.has(dk)) remoteDeps.add(dk);
          }
        }
        const lcaSubset = collectAncestors([...remoteDeps], readyEntries);
        const lcaDoc = materializeSubset(lcaSubset).document;

        if (lcaSubset.size < readyEntries.size && remoteOnlyPool.size > 0) {
          const remoteFull = new Map(lcaSubset);
          let stagedMore = true;

          while (stagedMore) {
            stagedMore = false;
            for (const [k, e] of remoteOnlyPool) {
              if (remoteFull.has(k)) continue;
              if (
                e.deps.every(
                  (d) => remoteFull.has(formatOpId(d)) || isDepSatisfied(d)
                )
              ) {
                remoteFull.set(k, e);
                stagedMore = true;
              }
            }
          }
          const remoteDoc = materializeSubset(remoteFull).document;
          const localBranchChange = documentChangeBetween(lcaDoc, beforeDoc, {
            isSetValued,
          });
          const remoteBranchChange = documentChangeBetween(lcaDoc, remoteDoc, {
            isSetValued,
          });
          const branchMerge = computeThreeWayBranchMerge({
            base: lcaDoc,
            branchChanges: [remoteBranchChange],
            branchHead: remoteDoc,
            gridSpec,
            isSetValued,
            parentChanges: [localBranchChange],
            parentHead: beforeDoc,
            resolutions: importOptions.resolutions,
            schema: compiledSchema,
            strategy: 'abort',
            validateDocument,
          });

          if (branchMerge.kind === 'conflict') {
            for (const e of newlyStaged) {
              pendingEntries.set(formatOpId(e.id), e);
            }
            drainPending();
            if (importOptions.markFlushed === true) {
              for (const entry of newlyStaged) {
                const key = formatOpId(entry.id);

                if (readyEntries.has(key)) {
                  flushedEntryKeys.add(key);
                } else if (pendingEntries.has(key)) {
                  flushedPendingKeys.add(key);
                }
              }
            }
            rebuildMaterializedState();
            activeConflicts = branchMerge.conflicts;
            pendingConflictContext = {
              base: cloneJson(lcaDoc),
              conflictMaterializedDoc: cloneJson(currentDocument),
              localHead: cloneJson(beforeDoc),
              remoteHead: cloneJson(remoteDoc),
            };

            return Object.freeze({
              conflicts: branchMerge.conflicts,
              document: cloneJson(currentDocument),
              frontiers: currentFrontiers,
              mergeBase: cloneJson(lcaDoc),
              pendingCount: pendingEntries.size,
              remoteDocument: cloneJson(remoteDoc),
              status: 'conflict',
              versionVector: currentVv,
            });
          }
          if (importOptions.resolutions) {
            resolvedTargetDoc =
              branchMerge.kind === 'merged' ? branchMerge.document : beforeDoc;
          }
        }
      }

      const deferredPendingKeys = new Set<string>([
        ...pendingEntries.keys(),
        ...stagedFromPendingKeys,
      ]);

      for (const entry of newlyStaged) {
        pendingEntries.set(formatOpId(entry.id), entry);
      }

      if (deferredPendingKeys.size === 0 || schemaLenses === undefined) {
        appliedCount = drainPending();
        if (appliedCount > 0 || snapshotAdopted) {
          rebuildMaterializedState();
        }
      } else {
        // Drain newly incoming committed entries first so a previously parked or
        // flushed untranslatable foreign pending entry cannot poison valid predecessors.
        let progress = true;

        while (progress) {
          progress = false;
          for (const [key, entry] of [...pendingEntries.entries()]) {
            if (deferredPendingKeys.has(key)) continue;
            if (entry.deps.every(isDepSatisfied)) {
              pendingEntries.delete(key);
              flushedPendingKeys.delete(key);
              readyEntries.set(key, entry);
              if (entry.lamport > maxLamport) maxLamport = entry.lamport;
              if (entry.id.peer === peerId && entry.id.counter > localCounter) {
                localCounter = entry.id.counter;
              }
              appliedCount += 1;
              progress = true;
            }
          }
        }
        if (appliedCount > 0 || snapshotAdopted) {
          rebuildMaterializedState();
        }

        // Now drain satisfiable deferred pending entries one by one; evict ONLY
        // foreign-schema entries whose translation/validation fails without
        // rolling back valid predecessors (native pending entries still throw).
        let pendingProgress = true;

        while (pendingProgress) {
          pendingProgress = false;
          const readyCandidates = [...pendingEntries.entries()]
            .filter(([, entry]) => entry.deps.every(isDepSatisfied))
            .sort(([, a], [, b]) => compareCanonicalEntries(a, b));

          for (const [key, entry] of readyCandidates) {
            if (!pendingEntries.has(key)) continue;
            pendingEntries.delete(key);
            flushedPendingKeys.delete(key);
            readyEntries.set(key, entry);
            const prevLamport = maxLamport;
            const prevCounter = localCounter;

            if (entry.lamport > maxLamport) maxLamport = entry.lamport;
            if (entry.id.peer === peerId && entry.id.counter > localCounter) {
              localCounter = entry.id.counter;
            }
            try {
              rebuildMaterializedState();
              appliedCount += 1;
              pendingProgress = true;
            } catch (pendingError) {
              readyEntries.delete(key);
              maxLamport = prevLamport;
              localCounter = prevCounter;
              const isForeignDeferred =
                deferredPendingKeys.has(key) &&
                entry.schema !== undefined &&
                entry.schema !== expectedSchema;

              if (!isForeignDeferred) {
                throw pendingError;
              }
              rebuildMaterializedState();
            }
          }
        }
      }

      if (importOptions.markFlushed === true) {
        for (const entry of newlyStaged) {
          const key = formatOpId(entry.id);

          if (readyEntries.has(key)) {
            flushedEntryKeys.add(key);
          } else if (pendingEntries.has(key)) {
            flushedPendingKeys.add(key);
          }
        }
      }

      if (appliedCount > 0 || snapshotAdopted) {
        if (resolvedTargetDoc !== null) {
          const net = documentChangeBetween(
            currentDocument,
            resolvedTargetDoc,
            {
              isSetValued,
            }
          );

          if (!net.empty) {
            commitInternal(net);
          }
        }
        if (appliedCount > 0 && importOptions.resolutions) {
          activeConflicts = Object.freeze([]);
          pendingConflictContext = null;
        }

        return Object.freeze({
          appliedCount,
          document: cloneJson(currentDocument),
          frontiers: currentFrontiers,
          pendingCount: pendingEntries.size,
          status: 'imported',
          versionVector: currentVv,
        });
      }

      if (pendingEntries.size > 0 && newlyStaged.length > 0) {
        const missing: OpId[] = [];

        for (const entry of pendingEntries.values()) {
          for (const dep of entry.deps) {
            if (!isDepSatisfied(dep)) missing.push(dep);
          }
        }

        return Object.freeze({
          document: cloneJson(currentDocument),
          frontiers: currentFrontiers,
          missingDeps: normalizeFrontiers(missing),
          pendingCount: pendingEntries.size,
          status: 'pending',
          versionVector: currentVv,
        });
      }

      return Object.freeze({
        document: cloneJson(currentDocument),
        frontiers: currentFrontiers,
        pendingCount: pendingEntries.size,
        status: 'noop',
        versionVector: currentVv,
      });
    } catch (error) {
      rollbackIngest();
      if (error instanceof SchemaLensError) {
        return Object.freeze({
          actualSchema: lastForeignSchema ?? expectedSchema,
          expectedSchema,
          status: 'schema-mismatch',
        });
      }

      return Object.freeze({
        message:
          error instanceof Error
            ? error.message
            : 'Failed to apply incoming oplog payload.',
        status: 'invalid',
      });
    }
  };

  const storagePrefix = (epochSegment: string): StorageKey => [
    namespace,
    docId,
    epochSegment,
  ];

  const writeChunkToStorage = async (
    kind: 'inc' | 'shallow' | 'snap',
    plaintext: Uint8Array,
    writeOptions?: Readonly<{ retentionBucket?: string }>
  ): Promise<StorageKey> => {
    if (!storage) {
      throw new LocalSyncError(
        'storage-error',
        'No StorageAdapter configured on LocalOplog.'
      );
    }

    if (options.e2ee) {
      const ctx = await ensureE2eeReady();

      if (!ctx) {
        throw new LocalSyncError('unauthorized', 'E2EE context unavailable.');
      }

      const dek = useShreddableDek
        ? await ensureActiveRetentionDek(
            ctx,
            writeOptions?.retentionBucket ?? configuredRetentionBucket
          )
        : undefined;
      const envelope = await encryptEnvelope({
        ...(dek ? { dek } : {}),
        docId,
        epochKey: ctx.epochKey,
        epochRecord: ctx.epochRecord,
        identity: options.e2ee.identity,
        kind,
        plaintext,
        spaceId: options.e2ee.spaceId,
      });
      const envId = await envelopeIdOf(envelope);
      const key: StorageKey = Object.freeze([
        ...storagePrefix(ctx.epochRecord.epochId),
        kind,
        envId,
      ]);

      await storage.save(key, encodeJsonBytes(envelope));

      return key;
    }

    const hash = await sha256HexBytes(plaintext);
    const key: StorageKey = Object.freeze([
      ...storagePrefix(PLAINTEXT_EPOCH_SEGMENT),
      kind,
      hash,
    ]);

    await storage.save(key, plaintext);

    return key;
  };

  const decodeStorageChunk = async (
    chunk: StorageChunk,
    verifiedGraph: VerifiedKeyEpochGraph | null
  ): Promise<
    | Readonly<{ ok: true; payload: OplogWirePayload }>
    | Readonly<{
        corrupt?: true;
        ok: false;
        reason?: string;
        unreadable?: UnreadableEnvelope;
      }>
  > => {
    if (options.e2ee) {
      const parsed = decodeJsonBytes(chunk.data);

      if (!isEncryptedEnvelopeShape(parsed)) {
        return {
          corrupt: true,
          ok: false,
          reason: `Corrupt encrypted oplog chunk "${chunk.key.join('/')}".`,
        };
      }

      const envelope = parsed;
      const envId = chunk.key.at(-1) ?? (await envelopeIdOf(envelope));
      const decrypted = await decryptEnvelope({
        allowRevokedWithCutoff: true,
        envelope,
        expectedDocId: docId,
        expectedSpaceId: options.e2ee.spaceId,
        identity: options.e2ee.identity,
        resolveDek: resolveEnvelopeDek,
        ...(verifiedGraph ? { verifiedGraph } : { epochs: e2eeEpochs }),
      });

      if (!decrypted.ok) {
        return {
          ok: false,
          unreadable: Object.freeze({
            docId,
            envelopeId: envId,
            epochId: isValidKeyEpochId(envelope.epochId)
              ? envelope.epochId
              : options.e2ee.trustedGenesisEpochId,
            reason: decrypted.reason,
            writerDeviceId:
              typeof envelope.writerDeviceId === 'string'
                ? envelope.writerDeviceId
                : '',
          }),
        };
      }

      const decoded = await decodeOplogPayload(decrypted.plaintext);

      if (!decoded.ok) {
        return {
          corrupt: true,
          ok: false,
          reason: `Corrupt decrypted oplog payload in chunk "${chunk.key.join('/')}": ${decoded.message}`,
        };
      }

      // Enforce per-peer revokedCutoff across entries, pending, and reject snapshots.
      const { revokedCutoff } = decrypted;

      if (
        revokedCutoff &&
        !isPayloadAllowedByRevokedCutoff(decoded.payload, revokedCutoff)
      ) {
        return {
          ok: false,
          unreadable: Object.freeze({
            docId,
            envelopeId: envId,
            epochId: envelope.epochId,
            reason: 'stale-epoch',
            writerDeviceId: envelope.writerDeviceId,
          }),
        };
      }

      return { ok: true, payload: decoded.payload };
    }

    const decoded = await decodeOplogPayload(chunk.data);

    return decoded.ok
      ? { ok: true, payload: decoded.payload }
      : {
          corrupt: true,
          ok: false,
          reason: `Corrupt oplog chunk "${chunk.key.join('/')}": ${decoded.message}`,
        };
  };

  /**
   * Consistent lock-free read protocol:
   * Lists `'inc'` chunks BEFORE `'snap'`/`'shallow'` chunks so a concurrent compactor
   * (which writes `'snap'` strictly BEFORE deleting covered `'inc'` keys) can never
   * hide an entry from a concurrent reader.
   */
  const scanDocChunksConsistent = async (): Promise<
    readonly StorageChunk[]
  > => {
    if (!storage) return Object.freeze([]);

    const allFirst = await storage.loadRange([namespace, docId]);
    const incChunks: StorageChunk[] = [];
    const seenKeys = new Set<string>();

    for (const chunk of allFirst) {
      const epochSeg = chunk.key[2];

      if (
        epochSeg !== PLAINTEXT_EPOCH_SEGMENT &&
        !isValidKeyEpochId(epochSeg)
      ) {
        continue;
      }
      const kind = chunk.key[3];

      if (kind === 'inc') {
        incChunks.push(chunk);
        seenKeys.add(chunk.key.join('\u0000'));
      }
    }

    // Second pass captures any snapshot written concurrently before inc deletion
    const allSecond = await storage.loadRange([namespace, docId]);
    const snapChunks: StorageChunk[] = [];

    for (const chunk of allSecond) {
      const epochSeg = chunk.key[2];

      if (
        epochSeg !== PLAINTEXT_EPOCH_SEGMENT &&
        !isValidKeyEpochId(epochSeg)
      ) {
        continue;
      }
      const kind = chunk.key[3];

      if (kind === 'snap' || kind === 'shallow') {
        snapChunks.push(chunk);
      } else if (kind === 'inc') {
        const k = chunk.key.join('\u0000');

        if (!seenKeys.has(k)) {
          incChunks.push(chunk);
          seenKeys.add(k);
        }
      }
    }

    return Object.freeze([...snapChunks, ...incChunks]);
  };

  type ValidatedFrontiers =
    | Readonly<{
        ancMap: Map<string, OplogEntry>;
        frontiers: Frontiers;
        status: 'ok';
        vv: VersionVector;
      }>
    | Readonly<{ missing: Frontiers; status: 'missing-frontiers' }>
    | Readonly<{ shallowRoot: Frontiers; status: 'before-shallow-root' }>;

  const validateCausalFrontiers = (
    rawFrontiers: Frontiers
  ): ValidatedFrontiers => {
    const normalized = normalizeFrontiers(rawFrontiers);

    if (normalized.length === 0) {
      if (shallowRootState !== null) {
        return { shallowRoot: shallowRootState, status: 'before-shallow-root' };
      }

      return {
        ancMap: new Map(),
        frontiers: normalized,
        status: 'ok',
        vv: Object.freeze({}),
      };
    }

    if (
      shallowRootState !== null &&
      frontiersEqual(normalized, shallowRootState)
    ) {
      return {
        ancMap: new Map(),
        frontiers: normalized,
        status: 'ok',
        vv: shallowBaseVvState,
      };
    }

    const missing: OpId[] = [];
    let sawPruned = false;

    for (const tip of normalized) {
      const key = formatOpId(tip);

      if (readyEntries.has(key)) continue;
      if (
        shallowRootState !== null &&
        (shallowRootState.some((r) => compareOpId(r, tip) === 0) ||
          versionVectorContains(shallowBaseVvState, tip))
      ) {
        sawPruned = true;
        continue;
      }
      missing.push(tip);
    }

    if (missing.length > 0) {
      return {
        missing: normalizeFrontiers(missing),
        status: 'missing-frontiers',
      };
    }

    const ancMap = collectAncestors(normalized.map(formatOpId), readyEntries);

    // Every shallowRoot tip must either be explicitly in `normalized` or causally
    // reached via `ancMap`'s dependency edges; otherwise the frontier predates shallowRoot.
    if (shallowRootState !== null) {
      const reachedShallowTips = new Set<string>();

      for (const tip of normalized) {
        if (shallowRootState.some((r) => compareOpId(r, tip) === 0)) {
          reachedShallowTips.add(formatOpId(tip));
        }
      }
      for (const ancEntry of ancMap.values()) {
        for (const dep of ancEntry.deps) {
          if (shallowRootState.some((r) => compareOpId(r, dep) === 0)) {
            reachedShallowTips.add(formatOpId(dep));
          }
        }
      }
      const coversShallowRoot = shallowRootState.every((rootTip) =>
        reachedShallowTips.has(formatOpId(rootTip))
      );

      if (!coversShallowRoot || (sawPruned && ancMap.size === 0)) {
        return { shallowRoot: shallowRootState, status: 'before-shallow-root' };
      }
    }

    const vv = computeFrontiersToVv(normalized) ?? shallowBaseVvState;

    return { ancMap, frontiers: normalized, status: 'ok', vv };
  };

  const maximalTipsOf = (pool: ReadonlyMap<string, OplogEntry>): Frontiers => {
    if (pool.size === 0) {
      return shallowRootState ?? Object.freeze([]);
    }
    const referenced = new Set<string>();

    for (const entry of pool.values()) {
      for (const dep of entry.deps) {
        referenced.add(formatOpId(dep));
      }
    }
    const tips: OpId[] = [];

    for (const [key, entry] of pool) {
      if (!referenced.has(key)) tips.push(entry.id);
    }

    return normalizeFrontiers(tips);
  };

  const filterConditionalRecordInverseSteps = (
    invChange: DocumentChange,
    entryAfterDoc: JsonEditorValue,
    workingDoc: JsonEditorValue
  ): DocumentChange => {
    const rawJson = invChange.toJSON();
    const recordSteps = getV4RecordSteps(invChange);
    const hasPlainRecords =
      rawJson.records !== undefined && Object.keys(rawJson.records).length > 0;
    const docSteps = getV4Steps(invChange) ?? [];
    const nonRecordSteps = docSteps.filter((s) => s.op !== 'patch_record');

    if (recordSteps.length === 0 && !hasPlainRecords) return invChange;

    const afterRecords = recordStoreToJson(getValueRecords(entryAfterDoc));
    const workingStore = getValueRecords(workingDoc);
    const currentRecords = recordStoreToJson(workingStore);
    const filteredRecordSteps = [];

    for (const recStep of recordSteps) {
      if (!mutableRecordSets.has(recStep.recordSet)) {
        filteredRecordSteps.push(recStep);
        continue;
      }
      const afterRec = afterRecords[recStep.recordSet]?.[recStep.id];
      const liveRec = currentRecords[recStep.recordSet]?.[recStep.id];

      if (recStep.action === 'patch') {
        const nextSet: Record<string, unknown> = {};
        const nextUnset: string[] = [];
        const reboundExpectedWriteIds: Record<string, string | null> = {};

        if (recStep.delta.set) {
          for (const [field, val] of Object.entries(recStep.delta.set)) {
            // Only revert field if live record still holds what the reverted entry wrote.
            const liveField = isRecord(liveRec) ? liveRec[field] : undefined;
            const afterField = isRecord(afterRec) ? afterRec[field] : undefined;

            if (jsonEqual(liveField, afterField)) {
              nextSet[field] = val;
              reboundExpectedWriteIds[field] = readRecordFieldWriteId(
                workingStore,
                recStep.recordSet,
                recStep.id,
                field
              );
            }
          }
        }
        if (recStep.delta.unset) {
          for (const field of recStep.delta.unset) {
            const liveField = isRecord(liveRec) ? liveRec[field] : undefined;
            const afterField = isRecord(afterRec) ? afterRec[field] : undefined;

            if (jsonEqual(liveField, afterField)) {
              nextUnset.push(field);
              reboundExpectedWriteIds[field] = readRecordFieldWriteId(
                workingStore,
                recStep.recordSet,
                recStep.id,
                field
              );
            }
          }
        }
        if (recStep.delta.add) {
          for (const field of Object.keys(recStep.delta.add)) {
            reboundExpectedWriteIds[field] = readRecordFieldWriteId(
              workingStore,
              recStep.recordSet,
              recStep.id,
              field
            );
          }
        }
        if (recStep.delta.remove) {
          for (const field of Object.keys(recStep.delta.remove)) {
            reboundExpectedWriteIds[field] = readRecordFieldWriteId(
              workingStore,
              recStep.recordSet,
              recStep.id,
              field
            );
          }
        }
        if (recStep.delta.increment) {
          for (const field of Object.keys(recStep.delta.increment)) {
            reboundExpectedWriteIds[field] = readRecordFieldBaseWriteId(
              workingStore,
              recStep.recordSet,
              recStep.id,
              field
            );
          }
        }
        if (
          Object.keys(nextSet).length > 0 ||
          nextUnset.length > 0 ||
          recStep.delta.add ||
          recStep.delta.remove ||
          recStep.delta.increment
        ) {
          filteredRecordSteps.push({
            ...recStep,
            delta: {
              ...(Object.keys(nextSet).length > 0 ? { set: nextSet } : {}),
              ...(nextUnset.length > 0 ? { unset: nextUnset } : {}),
              ...(recStep.delta.add ? { add: recStep.delta.add } : {}),
              ...(recStep.delta.increment
                ? { increment: recStep.delta.increment }
                : {}),
              ...(recStep.delta.remove ? { remove: recStep.delta.remove } : {}),
            },
            ...(recStep.expectedWriteIds !== undefined
              ? { expectedWriteIds: reboundExpectedWriteIds }
              : {}),
          });
        }
      } else if (recStep.action === 'drop') {
        if (jsonEqual(liveRec, afterRec)) {
          filteredRecordSteps.push({
            ...recStep,
            ...(recStep.expectedWriteId !== undefined
              ? {
                  expectedWriteId: readRecordWriteId(
                    workingStore,
                    recStep.recordSet,
                    recStep.id
                  ),
                }
              : {}),
          });
        }
      } else if (
        recStep.action === 'put' &&
        (afterRec === undefined
          ? liveRec === undefined
          : jsonEqual(liveRec, afterRec))
      ) {
        filteredRecordSteps.push({
          ...recStep,
          ...(recStep.expectedWriteId !== undefined
            ? {
                expectedWriteId: readRecordWriteId(
                  workingStore,
                  recStep.recordSet,
                  recStep.id
                ),
              }
            : {}),
        });
      }
    }

    let filteredRecords: typeof rawJson.records;

    if (rawJson.records) {
      const nextRecords: Record<string, Record<string, string | null>> = {};

      for (const [setName, entries] of Object.entries(rawJson.records)) {
        if (!mutableRecordSets.has(setName)) {
          nextRecords[setName] = entries;
          continue;
        }
        const keptEntries: Record<string, string | null> = {};

        for (const [recId, rawVal] of Object.entries(entries)) {
          const afterRec = afterRecords[setName]?.[recId];
          const liveRec = currentRecords[setName]?.[recId];

          if (
            afterRec === undefined
              ? liveRec === undefined
              : jsonEqual(liveRec, afterRec)
          ) {
            keptEntries[recId] = rawVal;
          }
        }
        if (Object.keys(keptEntries).length > 0) {
          nextRecords[setName] = keptEntries;
        }
      }
      if (Object.keys(nextRecords).length > 0) {
        filteredRecords = nextRecords;
      }
    }

    const nextSteps = [...nonRecordSteps, ...filteredRecordSteps];

    return buildV4Change(nextSteps, filteredRecords);
  };

  const oplog: LocalOplog = Object.freeze({
    applyErasureCertificate: async (certificate, applyOptions) => {
      assertAlive();
      await drainPendingSignatures();
      await loadComplianceState();

      const verified = await verifyErasureCertificate(certificate, {
        ...(applyOptions?.erasureTrustRoots !== undefined
          ? { trustRoots: applyOptions.erasureTrustRoots }
          : {}),
      });

      if (!verified.ok) {
        return Object.freeze({
          reason: verified.reason,
          status: 'invalid' as const,
        });
      }

      if (
        complianceLedgerEntries.some(
          (entry) =>
            entry.kind === 'erasure-certificate' &&
            entry.certificateId === certificate.certificateId
        )
      ) {
        return Object.freeze({ status: 'already-applied' as const });
      }

      const now = Math.max(
        complianceHighWaterAt,
        applyOptions?.now ?? Date.now()
      );
      const holdCheck = evaluateDocHolds(now);

      if (holdCheck.held) {
        const blockingHoldIds = Object.freeze([...holdCheck.blockingHoldIds]);
        const conflict: SpoliationConflict = Object.freeze({
          certificateId: certificate.certificateId,
          holdId: blockingHoldIds[0] ?? 'unknown',
          kind: 'wall-clock-spoliation' as const,
          reason: `Inbound erasure certificate "${certificate.certificateId}" blocked by active WORM legal hold(s) [${blockingHoldIds.join(', ')}].`,
        });

        return Object.freeze({
          blockingHoldIds,
          conflict,
          status: 'spoliation-conflict' as const,
        });
      }

      if (options.e2ee && storage) {
        const targetDeks = new Set(certificate.shreddedDekIds);
        const targetEpochs = new Set(certificate.shreddedEpochIds);
        const targetBuckets = new Set(certificate.target.retentionBuckets);
        const dekChunks = await storage.loadRange([
          namespace,
          docId,
          'compliance',
          'deks',
        ]);

        for (const chunk of dekChunks) {
          const parsed = decodeJsonBytes(chunk.data);

          if (!isShreddableDekSlot(parsed)) continue;
          const matchesDek = targetDeks.has(parsed.dekId);
          const matchesBucket = targetBuckets.has(parsed.retentionBucket);
          const matchesEpoch =
            targetEpochs.has(parsed.epochId) &&
            (targetBuckets.size === 0 || matchesBucket);

          if (
            matchesDek ||
            matchesEpoch ||
            (targetEpochs.size === 0 && matchesBucket)
          ) {
            await storage.remove(chunk.key);
          }
        }
      } else if (
        !options.e2ee &&
        (applyOptions?.allowPlaintextPurge ?? true) &&
        (certificate.target.scope === 'document' ||
          certificate.target.scope === 'room')
      ) {
        if (storage) {
          const allChunks = await storage.loadRange([namespace, docId]);

          for (const chunk of allChunks) {
            if (chunk.key[2] !== PLAINTEXT_EPOCH_SEGMENT) continue;
            await storage.remove(chunk.key);
          }
        }
        const emptyDoc = cloneJson(createEditor().read.value());

        baseDocument = emptyDoc;
        currentDocument = cloneJson(emptyDoc);
        readyEntries.clear();
        pendingEntries.clear();
        revokedMaskedOpKeys.clear();
        flushedEntryKeys.clear();
        flushedPendingKeys.clear();
        shallowRootState = null;
        shallowRootHashesState = null;
        shallowBaseVvState = Object.freeze({});
        shallowLamportFloorState = 0;
        shallowRecordCrdtState = null;
        flushedBaseDocument = false;
        activeConflicts = Object.freeze([]);
        pendingConflictContext = null;
        rebuildMaterializedState();
      }

      await appendComplianceEntry(certificate);

      return Object.freeze({ status: 'applied' as const });
    },
    applyHoldRecord: async (record, applyOptions) => {
      assertAlive();
      await loadComplianceState();
      const now = Math.max(
        complianceHighWaterAt,
        applyOptions?.now ?? Date.now()
      );
      const holds = materializeHoldStates(complianceLedgerEntries);
      const checked = await validateHoldTransition(
        holds.get(record.holdId),
        record,
        {
          sensitivityLattice,
          ...(configuredHoldTrustRoots
            ? { trustRoots: configuredHoldTrustRoots }
            : {}),
        }
      );

      if (!checked.ok) {
        throw new LocalSyncError('worm-violation', checked.reason);
      }
      if (now > complianceHighWaterAt) {
        complianceHighWaterAt = now;
      }
      await appendComplianceEntry(record);

      return buildComplianceLedger(
        docId,
        complianceLedgerEntries,
        defaultSigner
      );
    },
    applyRevocations: async (revocations, applyOptions) => {
      assertAlive();
      await drainPendingSignatures();

      if (applyOptions?.capabilities) {
        for (const cap of applyOptions.capabilities) {
          knownCapabilities.set(cap.cid, cap);
        }
      }

      const existingKeys = new Set(
        configuredRevocations.map(
          (r) => `${r.cid}:${r.issuer}:${r.revokedAt}:${r.signature}`
        )
      );
      let addedCount = 0;

      for (const rev of revocations) {
        const key = `${rev.cid}:${rev.issuer}:${rev.revokedAt}:${rev.signature}`;

        if (existingKeys.has(key)) continue;
        existingKeys.add(key);
        configuredRevocations.push(rev);
        addedCount += 1;
      }

      let maskChanged = false;

      if (configuredRevocations.length > 0) {
        for (const [entryKey, entry] of readyEntries) {
          if (revokedMaskedOpKeys.has(entryKey)) continue;
          if (
            await isEntryRevokedUnder(
              entry,
              configuredRevocations,
              knownCapabilities
            )
          ) {
            revokedMaskedOpKeys.add(entryKey);
            maskChanged = true;
          }
        }
      }

      if (maskChanged) {
        rebuildMaterializedState();
      }

      const maskedList = [...revokedMaskedOpKeys]
        .map((k) => readyEntries.get(k)?.id)
        .filter((id): id is OpId => id !== undefined);

      return Object.freeze({
        addedCount,
        document: cloneJson(currentDocument),
        frontiers: currentFrontiers,
        maskedOpIds: Object.freeze(maskedList),
      });
    },
    blame: (frontiers?: Frontiers): OplogBlameResult => {
      assertAlive();
      const targetFrontiers = frontiers ?? currentFrontiers;
      const validated = validateCausalFrontiers(targetFrontiers);

      if (validated.status !== 'ok') {
        return Object.freeze(validated);
      }

      const materialized = materializeSubset(validated.ancMap, undefined, true);
      const trace: Array<AppliedOpTraceEntry<OpId>> =
        materialized.appliedLog.map(
          ({ appliedChange, beforeDoc, afterDoc, entry }) => {
            let steps = getV4Steps(appliedChange);

            if ((!steps || steps.length === 0) && !appliedChange.empty) {
              try {
                steps = extractV4Between(beforeDoc, afterDoc, { isSetValued });
              } catch {
                steps = [];
              }
            }

            return {
              attribution: Object.freeze({
                ...(entry.author !== undefined ? { author: entry.author } : {}),
                opId: entry.id,
                ...(entry.origin !== undefined ? { origin: entry.origin } : {}),
                ...(entry.timestamp !== undefined
                  ? { timestamp: entry.timestamp }
                  : {}),
              }),
              steps: steps ?? [],
            };
          }
        );

      const blocks = computeDocumentBlame(
        baseDocument as JsonEditorValue,
        materialized.document as JsonEditorValue,
        trace
      );

      return Object.freeze({
        blocks,
        frontiers: validated.frontiers,
        status: 'ok',
      });
    },
    checkout: (frontiers: Frontiers): OplogCheckoutResult => {
      assertAlive();
      const validated = validateCausalFrontiers(frontiers);

      if (validated.status !== 'ok') {
        return Object.freeze(validated);
      }

      const materialized = materializeSubset(validated.ancMap);

      return Object.freeze({
        document: materialized.document,
        frontiers: validated.frontiers,
        status: 'ok',
        versionVector: validated.vv,
      });
    },
    commit: (change, commitOptions) => commitInternal(change, commitOptions),
    commitSigned: commitSignedInternal,
    diff: (from: Frontiers, to: Frontiers): OplogDiffResult => {
      assertAlive();
      const fromValidated = validateCausalFrontiers(from);

      if (fromValidated.status !== 'ok') {
        return Object.freeze(fromValidated);
      }
      const toValidated = validateCausalFrontiers(to);

      if (toValidated.status !== 'ok') {
        return Object.freeze(toValidated);
      }

      const commonPool = new Map<string, OplogEntry>();
      const addedPool = new Map<string, OplogEntry>();
      const removedPool = new Map<string, OplogEntry>();

      for (const [key, entry] of toValidated.ancMap) {
        if (fromValidated.ancMap.has(key)) {
          commonPool.set(key, entry);
        } else {
          addedPool.set(key, entry);
        }
      }
      for (const [key, entry] of fromValidated.ancMap) {
        if (!toValidated.ancMap.has(key)) {
          removedPool.set(key, entry);
        }
      }

      const sharedCache = new Map<string, JsonEditorValue>();
      const fromMat = materializeSubset(fromValidated.ancMap, sharedCache);
      const toMat = materializeSubset(toValidated.ancMap, sharedCache);
      const change = documentChangeBetween(fromMat.document, toMat.document, {
        isSetValued,
      });

      return Object.freeze({
        added: Object.freeze(topologicalOrder(addedPool)),
        change,
        commonFrontiers: maximalTipsOf(commonPool),
        fromDocument: fromMat.document,
        removed: Object.freeze(topologicalOrder(removedPool)),
        status: 'ok',
        toDocument: toMat.document,
      });
    },
    entries: (filter?: OplogEntryFilter): readonly OplogEntry[] => {
      assertAlive();
      const ordered = topologicalOrder(readyEntries);

      if (!filter) return Object.freeze(ordered);

      return Object.freeze(
        ordered.filter((entry) => {
          if (filter.author !== undefined && entry.author !== filter.author) {
            return false;
          }
          if (filter.origin !== undefined && entry.origin !== filter.origin) {
            return false;
          }
          if (filter.txId !== undefined && entry.txId !== filter.txId) {
            return false;
          }

          return true;
        })
      );
    },
    revert: (
      target: OplogRevertTarget,
      revertOptions: OplogRevertOptions = {}
    ): OplogRevertResult => {
      assertAlive();
      const missingParentPolicy = revertOptions.onMissingParent ?? 'block';
      const targetKeys = new Set<string>();
      const missing: OpId[] = [];
      let sawPruned = false;

      if (target.kind === 'opIds') {
        for (const id of target.opIds) {
          const key = formatOpId(id);

          if (readyEntries.has(key)) {
            targetKeys.add(key);
          } else if (
            shallowRootState !== null &&
            versionVectorContains(shallowBaseVvState, id)
          ) {
            sawPruned = true;
          } else {
            missing.push(id);
          }
        }
      } else if (target.kind === 'spans') {
        for (const span of target.spans) {
          for (let offset = 0; offset < span.len; offset += 1) {
            const id: OpId = {
              counter: span.counter + offset,
              peer: span.peer,
            };
            const key = formatOpId(id);

            if (readyEntries.has(key)) {
              targetKeys.add(key);
            } else if (
              shallowRootState !== null &&
              versionVectorContains(shallowBaseVvState, id)
            ) {
              sawPruned = true;
            } else {
              missing.push(id);
            }
          }
        }
      } else {
        for (const [key, entry] of readyEntries) {
          if (
            (target.kind === 'author' && entry.author === target.author) ||
            (target.kind === 'origin' && entry.origin === target.origin) ||
            (target.kind === 'txId' && entry.txId === target.txId)
          ) {
            targetKeys.add(key);
          }
        }
      }

      if (missing.length > 0) {
        return Object.freeze({
          missing: normalizeFrontiers(missing),
          status: 'missing-frontiers',
        });
      }
      if (sawPruned && shallowRootState !== null) {
        return Object.freeze({
          shallowRoot: shallowRootState,
          status: 'before-shallow-root',
        });
      }
      if (targetKeys.size === 0) {
        return Object.freeze({ status: 'empty' });
      }

      const materialized = materializeSubset(readyEntries, undefined, true);
      const targetRecords = materialized.appliedLog
        .filter((rec) => {
          const key = formatOpId(rec.entry.id);

          return (
            targetKeys.has(key) && !materialized.currentlyReverted.has(key)
          );
        })
        .reverse();

      if (targetRecords.length === 0) {
        return Object.freeze({ status: 'empty' });
      }

      let workingDoc: JsonEditorValue = currentDocument;
      const appliedRecordSteps = [];
      const revertedOps: OpId[] = [];
      const skippedOps: OpId[] = [];

      for (const rec of targetRecords) {
        if (rec.appliedChange.empty) {
          skippedOps.push(rec.entry.id);
          continue;
        }

        const rawInverse = rec.appliedChange.invert(rec.beforeDoc);
        const filteredInverse = filterConditionalRecordInverseSteps(
          rawInverse,
          rec.afterDoc,
          workingDoc
        );

        if (filteredInverse.empty) {
          skippedOps.push(rec.entry.id);
          continue;
        }

        const filteredRecordSteps = getV4RecordSteps(filteredInverse);
        const filteredDocSteps = (getV4Steps(filteredInverse) ?? []).filter(
          (s) => s.op !== 'patch_record'
        );
        const filteredPlainRecords = filteredInverse.toJSON().records;
        const docOnlyInverse = buildV4Change(
          filteredDocSteps,
          filteredPlainRecords
        );
        const bridgeSteps = extractV4Between(rec.afterDoc, workingDoc, {
          isSetValued,
        }).filter((s) => s.op !== 'patch_record');
        const bridgeChange =
          bridgeSteps.length > 0
            ? createV4DocumentChange(bridgeSteps)
            : DocumentChange.empty;

        let candidateDocPart = docOnlyInverse;

        if (!docOnlyInverse.empty && !bridgeChange.empty) {
          const rebased = rebaseOver(
            [bridgeChange],
            docOnlyInverse,
            rec.afterDoc,
            {
              ...SYNC_REBASE,
              ...(gridSpec ? { gridSpec } : {}),
              isSetValued,
            }
          );

          if (rebased.kind !== 'rebased') {
            const rawSteps = getV4Steps(docOnlyInverse) ?? [];
            const rawLiveness = evaluateStepLiveness(
              workingDoc,
              rawSteps,
              missingParentPolicy
            );

            if (!rawLiveness.ok) {
              return Object.freeze({
                missingParents: rawLiveness.missingParents,
                reason: rawLiveness.reason,
                status: 'blocked',
              });
            }
            if (
              missingParentPolicy === 'skip' &&
              rawLiveness.missingParents.length > 0
            ) {
              const rawRecords = docOnlyInverse.toJSON().records;

              if (
                rawLiveness.appliedSteps.length === 0 &&
                !rawRecords &&
                filteredRecordSteps.length === 0
              ) {
                skippedOps.push(rec.entry.id);
                continue;
              }
              if (rawLiveness.appliedSteps.length > 0 || rawRecords) {
                const survivingChange = buildV4Change(
                  rawLiveness.appliedSteps,
                  rawRecords
                );
                const reRebased = rebaseOver(
                  [bridgeChange],
                  survivingChange,
                  rec.afterDoc,
                  {
                    ...SYNC_REBASE,
                    ...(gridSpec ? { gridSpec } : {}),
                    isSetValued,
                  }
                );

                if (reRebased.kind !== 'rebased') {
                  return Object.freeze({
                    missingParents: rawLiveness.missingParents,
                    reason: 'rebase-conflict',
                    status: 'blocked',
                  });
                }
                candidateDocPart = reRebased.change;
              } else {
                candidateDocPart = DocumentChange.empty;
              }
            } else {
              return Object.freeze({
                missingParents: [],
                reason: 'rebase-conflict',
                status: 'blocked',
              });
            }
          } else {
            candidateDocPart = rebased.change;
          }
        }

        const candidateChange = buildV4Change(
          [
            ...(getV4Steps(candidateDocPart) ?? []).filter(
              (s) => s.op !== 'patch_record'
            ),
            ...filteredRecordSteps,
          ],
          candidateDocPart.toJSON().records
        );

        const candidateSteps = getV4Steps(candidateChange) ?? [];
        const deduped = deduplicateRestoredSteps(workingDoc, candidateSteps);

        if (!deduped.ok) {
          return Object.freeze({
            missingParents: deduped.conflictingIds,
            reason: deduped.reason,
            status: 'blocked',
          });
        }

        const liveness = evaluateStepLiveness(
          workingDoc,
          deduped.steps,
          missingParentPolicy
        );

        if (!liveness.ok) {
          return Object.freeze({
            missingParents: liveness.missingParents,
            reason: liveness.reason,
            status: 'blocked',
          });
        }

        const candidateRecords = candidateChange.toJSON().records;

        if (liveness.appliedSteps.length === 0 && !candidateRecords) {
          skippedOps.push(rec.entry.id);
          continue;
        }

        const stepChange = buildV4Change(
          liveness.appliedSteps,
          candidateRecords
        );

        if (stepChange.empty) {
          skippedOps.push(rec.entry.id);
          continue;
        }

        try {
          const nextWorking = stepChange.apply(workingDoc);

          validateDocument(nextWorking as EditorDocumentValue);
          workingDoc = nextWorking;
          for (const rs of getV4RecordSteps(stepChange)) {
            appliedRecordSteps.push(rs);
          }
          revertedOps.push(rec.entry.id);
        } catch {
          return Object.freeze({
            missingParents: liveness.missingParents,
            reason:
              missingParentPolicy === 'skip'
                ? 'invalid-after-skip'
                : 'deleted-parent',
            status: 'blocked',
          });
        }
      }

      const docOnlySteps = extractV4Between(currentDocument, workingDoc, {
        isSetValued,
      }).filter((s) => s.op !== 'patch_record');
      const netPlainRecords = diffPlainRecords(
        currentDocument,
        workingDoc,
        mutableRecordSets
      );
      const netSteps = [...docOnlySteps, ...appliedRecordSteps];
      const netChange =
        netSteps.length > 0 || netPlainRecords !== undefined
          ? buildV4Change(netSteps, netPlainRecords)
          : documentChangeBetween(currentDocument, workingDoc, {
              isSetValued,
            });

      if (netChange.empty) {
        return Object.freeze({ status: 'empty' });
      }

      const normalizedReverted = normalizeFrontiers(revertedOps);
      const normalizedSkipped = normalizeFrontiers(skippedOps);

      if (revertOptions.dryRun === true) {
        return Object.freeze({
          change: netChange,
          document: cloneJson(workingDoc) as EditorDocumentValue,
          frontiers: currentFrontiers,
          revertedOps: normalizedReverted,
          skippedOps: normalizedSkipped,
          status: 'preview',
        });
      }

      const entry = commitInternal(netChange, {
        ...(revertOptions.revertAuthor !== undefined
          ? { author: revertOptions.revertAuthor }
          : {}),
        origin: revertOptions.revertOrigin ?? 'undo',
        reverts: normalizedReverted,
        ...(revertOptions.timestamp !== undefined
          ? { timestamp: revertOptions.timestamp }
          : {}),
        ...(revertOptions.txId !== undefined
          ? { txId: revertOptions.txId }
          : {}),
      });

      return Object.freeze({
        change: netChange,
        document: cloneJson(currentDocument),
        entry,
        frontiers: currentFrontiers,
        revertedOps: normalizedReverted,
        skippedOps: normalizedSkipped,
        status: 'applied',
      });
    },
    compact: async (compactOptions = {}) => {
      const sink = getAttachedTelemetrySink(oplog);
      const startMs = sink ? sink.now() : 0;
      let statusByte: 0 | 1 = 0;

      try {
        assertAlive();
        await drainPendingSignatures();
        await loadComplianceState();
        const holdCheck = evaluateDocHolds();

        if (holdCheck.held) {
          throw new LocalSyncError(
            'legal-hold-active',
            `Cannot compact doc "${docId}" while active WORM legal hold(s) [${holdCheck.blockingHoldIds.join(', ')}] are in effect.`
          );
        }
        if (!storage) {
          throw new LocalSyncError(
            'storage-error',
            'Cannot compact LocalOplog without a StorageAdapter.'
          );
        }

        const shallow = compactOptions.shallow === true;

        let verifiedGraph: VerifiedKeyEpochGraph | null = null;

        if (options.e2ee) {
          const ready = await ensureE2eeReady();

          if (!ready) {
            throw new LocalSyncError(
              'invalid-epoch-chain',
              'Active E2EE key epoch is unavailable for compaction.'
            );
          }
          ({ verifiedGraph } = ready);
        }

        // 1. Scan ALL epoch prefixes for this doc so superseded old-epoch chunks are also reclaimed,
        //    while recording full entries, pending, and shallowBaseVv for exact coverage proofs.
        const existingChunks = await storage.loadRange([namespace, docId]);
        const touchedEpochIds = new Set<string>();

        for (const chunk of existingChunks) {
          const epochSeg = chunk.key[2];

          if (isValidKeyEpochId(epochSeg)) {
            touchedEpochIds.add(epochSeg);
          }
        }
        if (touchedEpochIds.size > 0) {
          const epochHoldCheck = evaluateDocHolds(undefined, [
            ...touchedEpochIds,
          ]);

          if (epochHoldCheck.held) {
            throw new LocalSyncError(
              'legal-hold-active',
              `Cannot compact doc "${docId}" while active WORM legal hold(s) [${epochHoldCheck.blockingHoldIds.join(', ')}] are in effect.`
            );
          }
        }
        const loadedEntriesByKey: Array<
          Readonly<{
            entries: readonly OplogEntry[];
            key: StorageKey;
            kind: string;
            pending: readonly OplogEntry[];
            shallowBaseVv: VersionVector | undefined;
          }>
        > = [];

        for (const chunk of existingChunks) {
          const epochSeg = chunk.key[2];

          if (
            epochSeg !== PLAINTEXT_EPOCH_SEGMENT &&
            !isValidKeyEpochId(epochSeg)
          ) {
            continue;
          }
          const kind = chunk.key[3];

          if (kind !== 'inc' && kind !== 'snap' && kind !== 'shallow') continue;
          const decoded = await decodeStorageChunk(chunk, verifiedGraph);

          if (!decoded.ok) continue;
          loadedEntriesByKey.push({
            entries: decoded.payload.entries,
            key: chunk.key,
            kind,
            pending: decoded.payload.pending ?? Object.freeze([]),
            shallowBaseVv: decoded.payload.shallowBaseVv,
          });
        }

        // 2. Capture exact coverage BEFORE any await so concurrent imports during write
        //    can never inflate coverage and delete an uncovered chunk.
        const targetFrontiers = compactOptions.frontiers
          ? normalizeFrontiers(compactOptions.frontiers)
          : currentFrontiers;
        const coveredVvBeforeWrite = versionVectorMerge(
          shallowBaseVvState,
          currentVv
        );
        const coveredPendingKeysBeforeWrite = new Set(pendingEntries.keys());
        const snapshotBytes = shallow
          ? await exportPayload({
              frontiers: targetFrontiers,
              mode: 'shallow-snapshot',
            })
          : await exportPayload({ mode: 'snapshot' });
        const snapshotKey = await writeChunkToStorage(
          shallow ? 'shallow' : 'snap',
          snapshotBytes
        );

        flushedBaseDocument = true;

        if (shallow) {
          const targetVv = computeFrontiersToVv(targetFrontiers);

          if (targetVv) {
            const ancMap = collectAncestors(
              targetFrontiers.map(formatOpId),
              readyEntries
            );
            const materializedAtRoot = materializeSubset(ancMap);
            let nextFloor = shallowLamportFloorState;

            for (const ancEntry of ancMap.values()) {
              if (ancEntry.lamport > nextFloor) {
                nextFloor = ancEntry.lamport;
              }
            }

            const nextShallowRootHashes = resolveDepHashes(targetFrontiers);

            baseDocument = cloneJson(materializedAtRoot.document);
            for (const ancKey of ancMap.keys()) {
              readyEntries.delete(ancKey);
            }
            shallowRootState = targetFrontiers;
            shallowRootHashesState = nextShallowRootHashes ?? null;
            shallowBaseVvState = versionVectorMerge(
              shallowBaseVvState,
              targetVv
            );
            shallowLamportFloorState = nextFloor;
            shallowRecordCrdtState =
              mutableRecordSets.size > 0
                ? cloneJson(materializedAtRoot.recordCrdt)
                : null;
            if (nextFloor > maxLamport) maxLamport = nextFloor;
            rebuildMaterializedState();
          }
        }

        // 3. Proof-of-coverage deletion: remove ONLY chunks whose entries, pending ops, AND
        //    shallowBaseVv are all non-vacuously proven covered by the newly written snapshot.
        const snapshotKeyStr = snapshotKey.join('\u0000');
        const removedKeys: StorageKey[] = [];

        for (const loaded of loadedEntriesByKey) {
          if (loaded.key.join('\u0000') === snapshotKeyStr) continue;
          const hasAnyContent =
            loaded.entries.length > 0 ||
            loaded.pending.length > 0 ||
            (loaded.shallowBaseVv !== undefined &&
              Object.keys(loaded.shallowBaseVv).length > 0);

          if (!hasAnyContent) continue;

          const entriesCovered = loaded.entries.every((e) =>
            versionVectorContains(coveredVvBeforeWrite, e.id)
          );
          const pendingCovered = loaded.pending.every(
            (p) =>
              versionVectorContains(coveredVvBeforeWrite, p.id) ||
              coveredPendingKeysBeforeWrite.has(formatOpId(p.id))
          );
          const loadedShallowVv = loaded.shallowBaseVv;
          const shallowCovered =
            loadedShallowVv === undefined ||
            Object.keys(loadedShallowVv).every((rawPeer) => {
              const peer = parsePeerId(rawPeer);

              if (!peer) return true;

              return (
                versionVectorGet(coveredVvBeforeWrite, peer) >=
                versionVectorGet(loadedShallowVv, peer)
              );
            });

          if (entriesCovered && pendingCovered && shallowCovered) {
            await storage.remove(loaded.key);
            removedKeys.push(loaded.key);
          }
        }

        opsSinceCompact = 0;

        return Object.freeze({
          frontiers: targetFrontiers,
          removedKeys: Object.freeze(removedKeys),
          shallow,
          snapshotKey,
        });
      } catch (error) {
        statusByte = 1;
        throw error;
      } finally {
        if (sink) {
          sink.recordSpanFast(
            TelemetryOp.SyncOplogCompact,
            startMs,
            sink.now(),
            statusByte,
            1,
            0,
            0
          );
        }
      }
    },
    conflicts: () => activeConflicts,
    cryptoShred: async (shredOptions) => {
      assertAlive();
      await drainPendingSignatures();
      await loadComplianceState();

      const now = Math.max(
        complianceHighWaterAt,
        shredOptions.now ?? Date.now()
      );
      const holdCheck = evaluateDocHolds(now, shredOptions.epochIds);

      if (holdCheck.held) {
        throw new LocalSyncError(
          'legal-hold-active',
          `Cannot erase doc "${docId}" while active WORM legal hold(s) [${holdCheck.blockingHoldIds.join(', ')}] are in effect.`
        );
      }

      const scope = shredOptions.scope ?? 'document';
      const ledgerBefore = await buildComplianceLedger(
        docId,
        complianceLedgerEntries
      );

      const buildShreddedHeaders = (
        entries: readonly OplogEntry[]
      ): readonly ShreddedEntryHeader[] =>
        Object.freeze(
          entries.map((e) =>
            Object.freeze({
              ...(e.capabilityCid !== undefined
                ? { capabilityCid: e.capabilityCid }
                : {}),
              contentHash: e.contentHash,
              ...(e.depHashes ? { depHashes: e.depHashes } : {}),
              deps: Object.freeze(e.deps.map(formatOpId)),
              id: formatOpId(e.id),
              ...(e.signature !== undefined ? { signature: e.signature } : {}),
              ...(e.signer !== undefined ? { signer: e.signer } : {}),
            })
          )
        );

      const purgeWarmState = (): void => {
        const emptyDoc = cloneJson(createEditor().read.value());

        baseDocument = emptyDoc;
        currentDocument = cloneJson(emptyDoc);
        readyEntries.clear();
        pendingEntries.clear();
        flushedEntryKeys.clear();
        flushedPendingKeys.clear();
        shallowRootState = null;
        shallowRootHashesState = null;
        shallowBaseVvState = Object.freeze({});
        shallowLamportFloorState = 0;
        shallowRecordCrdtState = null;
        flushedBaseDocument = false;
        activeConflicts = Object.freeze([]);
        pendingConflictContext = null;
        rebuildMaterializedState();
      };

      if (!options.e2ee) {
        if (shredOptions.allowPlaintextPurge !== true) {
          throw new LocalSyncError(
            'crypto-shred-requires-dek',
            `Doc "${docId}" is stored in plaintext without shreddable DEKs; pass allowPlaintextPurge: true for storage-purge.`
          );
        }
        const allEntries = topologicalOrder(readyEntries);
        const shreddedHeaders = buildShreddedHeaders(allEntries);
        const erasedEnvelopeIds: string[] = [];
        const keysToRemove: StorageKey[] = [];

        if (storage) {
          const allChunks = await storage.loadRange([namespace, docId]);

          for (const chunk of allChunks) {
            if (chunk.key[2] !== PLAINTEXT_EPOCH_SEGMENT) continue;
            const id = chunk.key.at(-1);

            if (id) erasedEnvelopeIds.push(id);
            keysToRemove.push(chunk.key);
          }
        }
        const digest = await computeDestroyedKeyDigest({
          docId,
          erasedEnvelopeIds,
          method: 'storage-purge',
        });

        const cert = await issueErasureCertificate({
          basis: shredOptions.basis ?? 'gdpr-art-17',
          coveredEnvelopeIds: erasedEnvelopeIds,
          destroyedKeyDigests: [digest],
          erasedAt: now,
          ledgerHeadHash: ledgerBefore.headHash,
          method: 'storage-purge',
          ...(shredOptions.reason !== undefined
            ? { reason: shredOptions.reason }
            : {}),
          replicaScope: 'local-replica',
          shreddedEntryHeaders: shreddedHeaders,
          signer: shredOptions.signer,
          target: { docId, scope: 'document' },
        });

        if (storage) {
          for (const key of keysToRemove) {
            await storage.remove(key);
          }
        }
        purgeWarmState();

        await appendComplianceEntry(cert);

        return cert;
      }

      if (!storage) {
        throw new LocalSyncError(
          'storage-error',
          'Cannot cryptoShred an E2EE LocalOplog without a StorageAdapter.'
        );
      }

      const targetEpochFilter = shredOptions.epochIds
        ? new Set(shredOptions.epochIds)
        : null;
      const targetBucketFilter = shredOptions.bucketIds
        ? new Set(shredOptions.bucketIds)
        : null;

      // Scan existing encrypted chunks and DEK slots before destroying keys.
      const allDocChunks = await storage.loadRange([namespace, docId]);
      const encryptedEnvelopes: Array<
        Readonly<{
          envelope: EncryptedEnvelope;
          envelopeId: string;
          key: StorageKey;
        }>
      > = [];

      for (const chunk of allDocChunks) {
        const epochSeg = chunk.key[2];

        if (!isValidKeyEpochId(epochSeg)) continue;
        const kind = chunk.key[3];

        if (kind !== 'inc' && kind !== 'snap' && kind !== 'shallow') continue;
        const parsed = decodeJsonBytes(chunk.data);

        if (isEncryptedEnvelopeShape(parsed)) {
          encryptedEnvelopes.push({
            envelope: parsed,
            envelopeId: chunk.key.at(-1) ?? (await envelopeIdOf(parsed)),
            key: chunk.key,
          });
        }
      }

      const dekChunks = await storage.loadRange([
        namespace,
        docId,
        'compliance',
        'deks',
      ]);
      const dekSlots: Array<
        Readonly<{
          key: StorageKey;
          rawBytes: Uint8Array;
          slot: ShreddableDekSlot;
        }>
      > = [];

      for (const chunk of dekChunks) {
        const parsed = decodeJsonBytes(chunk.data);

        if (isShreddableDekSlot(parsed)) {
          dekSlots.push({ key: chunk.key, rawBytes: chunk.data, slot: parsed });
        }
      }

      const hasV1Envelopes = encryptedEnvelopes.some(
        (item) => item.envelope.version === 1
      );

      if (dekSlots.length === 0) {
        if (hasV1Envelopes) {
          throw new LocalSyncError(
            'crypto-shred-requires-dek',
            `Doc "${docId}" contains version 1 epoch-key envelopes without shreddable DEKs; enable e2ee.useShreddableDek to support cryptographic erasure.`
          );
        }
        throw new LocalSyncError(
          'crypto-shred-requires-dek',
          `Doc "${docId}" has no shreddable DEK slots to destroy.`
        );
      }

      const candidateEpochIds = new Set<string>(shredOptions.epochIds);

      for (const { slot } of dekSlots) {
        if (targetEpochFilter && !targetEpochFilter.has(slot.epochId)) {
          continue;
        }
        if (
          targetBucketFilter &&
          !targetBucketFilter.has(slot.retentionBucket)
        ) {
          continue;
        }
        candidateEpochIds.add(slot.epochId);
      }
      if (candidateEpochIds.size > 0) {
        const epochHoldCheck = evaluateDocHolds(now, [...candidateEpochIds]);

        if (epochHoldCheck.held) {
          throw new LocalSyncError(
            'legal-hold-active',
            `Cannot erase doc "${docId}" while active WORM legal hold(s) [${epochHoldCheck.blockingHoldIds.join(', ')}] are in effect.`
          );
        }
      }

      let survivorDekId: string | null = null;
      let erasedEntries: readonly OplogEntry[] = topologicalOrder(readyEntries);

      if (scope === 'before-frontier') {
        const targetFrontiers = shredOptions.shallowFrontier
          ? normalizeFrontiers(shredOptions.shallowFrontier)
          : currentFrontiers;
        const targetVv = computeFrontiersToVv(targetFrontiers);

        if (!targetVv) {
          throw new LocalSyncError(
            'invalid-payload',
            'shallowFrontier is not present in this oplog.'
          );
        }
        const ancMap = collectAncestors(
          targetFrontiers.map(formatOpId),
          readyEntries
        );

        erasedEntries = topologicalOrder(ancMap);
        const postCutoverBucket = `${configuredRetentionBucket}-cutover-${now}`;
        const shallowBytes = await exportPayload({
          frontiers: targetFrontiers,
          mode: 'shallow-snapshot',
        });

        await writeChunkToStorage('shallow', shallowBytes, {
          retentionBucket: postCutoverBucket,
        });
        const activeCtx = await ensureE2eeReady();
        const postDek = activeCtx
          ? activeDekByEpochBucket.get(
              `${activeCtx.epochRecord.epochId}\u0000${postCutoverBucket}`
            )
          : undefined;

        survivorDekId = postDek?.dekId ?? null;
      }

      const matchingSlots = dekSlots.filter(({ slot }) => {
        if (survivorDekId && slot.dekId === survivorDekId) return false;
        if (targetEpochFilter && !targetEpochFilter.has(slot.epochId)) {
          return false;
        }
        if (
          targetBucketFilter &&
          !targetBucketFilter.has(slot.retentionBucket)
        ) {
          return false;
        }

        return true;
      });

      if (matchingSlots.length === 0) {
        throw new LocalSyncError(
          'crypto-shred-requires-dek',
          `No matching shreddable DEK slots found for doc "${docId}".`
        );
      }

      const targetDekIdSet = new Set(matchingSlots.map((s) => s.slot.dekId));

      // Fail closed if any surviving snapshot (v1 or another bucket/epoch) still retains erased data!
      for (const item of encryptedEnvelopes) {
        const env = item.envelope;

        if (env.version === 1) {
          throw new LocalSyncError(
            'mixed-bucket-snapshot',
            `Surviving version 1 envelope "${item.envelopeId}" in epoch ${env.epochId} is not protected by a shreddable DEK; selective erasure would leave data recoverable.`
          );
        }
        if (
          scope === 'document' &&
          (env.kind === 'snap' || env.kind === 'shallow') &&
          !targetDekIdSet.has(env.dekId)
        ) {
          throw new LocalSyncError(
            'mixed-bucket-snapshot',
            `Surviving snapshot "${item.envelopeId}" (epoch ${env.epochId}, bucket "${env.retentionBucket}") would retain erased history; shred all covering epochs/buckets or use scope: 'before-frontier'.`
          );
        }
      }

      const destroyedKeyDigests: string[] = [];
      const shreddedSlotDekIds: string[] = [];
      const shreddedSlotBuckets = new Set<string>();
      const shreddedSlotEpochs = new Set<KeyEpochId>();

      for (const entry of matchingSlots) {
        destroyedKeyDigests.push(
          await computeDestroyedKeyDigest({
            dekId: entry.slot.dekId,
            docId: entry.slot.docId,
            epochId: entry.slot.epochId,
            retentionBucket: entry.slot.retentionBucket,
            slotSig: entry.slot.sig,
            spaceId: entry.slot.spaceId,
          })
        );
        shreddedSlotDekIds.push(entry.slot.dekId);
        shreddedSlotBuckets.add(entry.slot.retentionBucket);
        shreddedSlotEpochs.add(entry.slot.epochId);
      }

      const erasedEnvelopeIds = encryptedEnvelopes
        .filter(
          (item) =>
            item.envelope.version === 2 &&
            targetDekIdSet.has(item.envelope.dekId)
        )
        .map((item) => item.envelopeId);

      const shreddedHeaders = buildShreddedHeaders(erasedEntries);
      const beforeFrontierTarget =
        scope === 'before-frontier'
          ? shredOptions.shallowFrontier
            ? normalizeFrontiers(shredOptions.shallowFrontier)
            : currentFrontiers
          : null;
      const certFrontiers =
        beforeFrontierTarget && computeFrontiersToVv(beforeFrontierTarget)
          ? beforeFrontierTarget
          : shallowRootState;

      const cert = await issueErasureCertificate({
        basis: shredOptions.basis ?? 'gdpr-art-17',
        coveredEnvelopeIds: erasedEnvelopeIds,
        destroyedKeyDigests,
        erasedAt: now,
        ...(scope === 'before-frontier' && certFrontiers
          ? { frontiers: certFrontiers }
          : {}),
        ledgerHeadHash: ledgerBefore.headHash,
        method: 'cryptographic-erasure',
        ...(shredOptions.reason !== undefined
          ? { reason: shredOptions.reason }
          : {}),
        replicaScope: 'local-replica',
        shreddedDekIds: shreddedSlotDekIds,
        shreddedEntryHeaders: shreddedHeaders,
        shreddedEpochIds: [...shreddedSlotEpochs],
        signer: shredOptions.signer,
        target: {
          docId,
          epochIds: [...shreddedSlotEpochs],
          retentionBuckets: [...shreddedSlotBuckets],
          scope,
        },
      });

      for (const entry of matchingSlots) {
        await storage.remove(entry.key);
        const epochBucketKey = `${entry.slot.epochId}\u0000${entry.slot.retentionBucket}`;
        const activeDek = activeDekByEpochBucket.get(epochBucketKey);

        if (activeDek?.dekId === entry.slot.dekId) {
          activeDekByEpochBucket.delete(epochBucketKey);
        }
        dekCacheById.delete(
          `${entry.slot.epochId}\u0000${entry.slot.retentionBucket}\u0000${entry.slot.dekId}`
        );
      }

      if (scope === 'document' && !targetEpochFilter && !targetBucketFilter) {
        purgeWarmState();
      } else if (beforeFrontierTarget) {
        const targetVv = computeFrontiersToVv(beforeFrontierTarget);

        if (targetVv) {
          const ancMap = collectAncestors(
            beforeFrontierTarget.map(formatOpId),
            readyEntries
          );
          const materializedAtRoot = materializeSubset(ancMap);
          let nextFloor = shallowLamportFloorState;

          for (const ancEntry of ancMap.values()) {
            if (ancEntry.lamport > nextFloor) nextFloor = ancEntry.lamport;
          }
          const nextShallowRootHashes = resolveDepHashes(beforeFrontierTarget);

          baseDocument = cloneJson(materializedAtRoot.document);
          for (const ancKey of ancMap.keys()) readyEntries.delete(ancKey);
          shallowRootState = beforeFrontierTarget;
          shallowRootHashesState = nextShallowRootHashes ?? null;
          shallowBaseVvState = versionVectorMerge(shallowBaseVvState, targetVv);
          shallowLamportFloorState = nextFloor;
          shallowRecordCrdtState =
            mutableRecordSets.size > 0
              ? cloneJson(materializedAtRoot.recordCrdt)
              : null;
          if (nextFloor > maxLamport) maxLamport = nextFloor;
          rebuildMaterializedState();
        }
      }

      await appendComplianceEntry(cert);

      return cert;
    },
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      if (ownsAuthorityEditor) {
        authorityOwner.destroy();
      }
    },
    docId,
    document: () => cloneJson(currentDocument),
    export: async (exportOptions) => {
      const sink = getAttachedTelemetrySink(oplog);
      const startMs = sink ? sink.now() : 0;
      let statusByte: 0 | 1 = 0;

      try {
        return await exportPayload(exportOptions);
      } catch (error) {
        statusByte = 1;
        throw error;
      } finally {
        if (sink) {
          sink.recordSpanFast(
            TelemetryOp.SyncOplogExport,
            startMs,
            sink.now(),
            statusByte,
            1,
            0,
            0
          );
        }
      }
    },
    exportAuditChain: async (exportOptions) => {
      assertAlive();
      await drainPendingSignatures();
      const ordered = topologicalOrder(readyEntries);
      const schema = getSchemaFingerprint();
      const baseAttestation = await buildBaseAttestationIfSigned({
        baseDoc: baseDocument,
        schema,
        ...(shallowRootState ? { shallowBaseVv: shallowBaseVvState } : {}),
        ...(shallowRootState && shallowRecordCrdtState
          ? { shallowRecordCrdt: shallowRecordCrdtState }
          : {}),
        ...(shallowRootHashesState
          ? { shallowRootHashes: shallowRootHashesState }
          : {}),
      });
      const capabilities = collectReferencedCapabilities(
        ordered,
        baseAttestation?.capabilityCid
      );

      return buildOplogAuditChain({
        baseAttestation,
        baseHash: computeBaseDocumentHash(baseDocument),
        capabilities,
        docId,
        documentDigest: canonicalDocumentDigest(currentDocument),
        entries: ordered,
        schema,
        shallowRoot: shallowRootState,
        shallowRootHashes: shallowRootHashesState,
        signer: exportOptions?.signer ?? defaultSigner,
      });
    },
    exportEDiscoveryManifest: async (manifestOptions) => {
      assertAlive();
      await drainPendingSignatures();
      await loadComplianceState();
      const complianceLedger = await buildComplianceLedger(
        docId,
        complianceLedgerEntries,
        manifestOptions.signer
      );
      const includeAudit = manifestOptions.includeAuditChain !== false;
      const includeDoc = manifestOptions.includeDocument !== false;
      const auditChain = includeAudit
        ? await oplog.exportAuditChain({ signer: manifestOptions.signer })
        : undefined;

      return createEDiscoveryManifest({
        ...(manifestOptions.caseRef !== undefined
          ? { caseRef: manifestOptions.caseRef }
          : {}),
        complianceLedger,
        documents: [
          {
            ...(auditChain ? { auditHeadHash: auditChain.chain.headHash } : {}),
            ...(includeDoc
              ? {
                  canonicalDocumentDigest:
                    canonicalDocumentDigest(currentDocument),
                }
              : {}),
            docId,
            maxSensitivity: readDocumentSensitivity(currentDocument, {
              lattice: sensitivityLattice,
            }).maxLabel,
          },
        ],
        ...(manifestOptions.now !== undefined
          ? { exportedAt: manifestOptions.now }
          : {}),
        matterId: manifestOptions.matterId ?? docId,
        signer: manifestOptions.signer,
      });
    },
    flush: async () => {
      const sink = getAttachedTelemetrySink(oplog);
      const startMs = sink ? sink.now() : 0;
      let statusByte: 0 | 1 = 0;

      try {
        assertAlive();
        await drainPendingSignatures();
        if (!storage) return null;

        const unflushed = topologicalOrder(readyEntries).filter(
          (entry) => !flushedEntryKeys.has(formatOpId(entry.id))
        );
        const hasUnflushedPending = [...pendingEntries.keys()].some(
          (key) => !flushedPendingKeys.has(key)
        );

        if (
          unflushed.length === 0 &&
          !hasUnflushedPending &&
          !foreignProvenanceDirty
        ) {
          return null;
        }

        const schema = getSchemaFingerprint();
        const includeBase = !flushedBaseDocument && shallowRootState === null;
        const flushedPendingList =
          pendingEntries.size > 0
            ? [...pendingEntries.values()].sort(compareCanonicalEntries)
            : [];
        const capabilities = collectReferencedCapabilities([
          ...unflushed,
          ...flushedPendingList,
        ]);
        const payload = await encodeOplogPayload({
          ...(includeBase ? { baseDocument: cloneJson(baseDocument) } : {}),
          ...(shallowRootState === null
            ? { baseHash: computeBaseDocumentHash(baseDocument) }
            : {}),
          ...(capabilities.length > 0 ? { capabilities } : {}),
          docId,
          entries: unflushed,
          ...serializeForeignProvenance(),
          mode: 'update',
          ...(flushedPendingList.length > 0
            ? { pending: flushedPendingList }
            : {}),
          schema,
        });
        const key = await writeChunkToStorage('inc', payload);

        if (includeBase) flushedBaseDocument = true;
        foreignProvenanceDirty = false;
        for (const entry of unflushed) {
          flushedEntryKeys.add(formatOpId(entry.id));
        }
        for (const entry of flushedPendingList) {
          const pendingKey = formatOpId(entry.id);

          if (pendingEntries.has(pendingKey)) {
            flushedPendingKeys.add(pendingKey);
          } else if (readyEntries.has(pendingKey)) {
            flushedEntryKeys.add(pendingKey);
          }
        }

        // Never run shallow compaction automatically from compactAfterOps (multi-tab safety)
        if (
          compactAfterOps !== undefined &&
          compactAfterOps > 0 &&
          opsSinceCompact >= compactAfterOps
        ) {
          await loadComplianceState();
          if (!evaluateDocHolds().held) {
            try {
              await oplog.compact({ shallow: false });
            } catch (error) {
              if (
                !(error instanceof LocalSyncError) ||
                error.code !== 'legal-hold-active'
              ) {
                throw error;
              }
            }
          }
        }

        return key;
      } catch (error) {
        statusByte = 1;
        throw error;
      } finally {
        if (sink) {
          sink.recordSpanFast(
            TelemetryOp.SyncOplogFlush,
            startMs,
            sink.now(),
            statusByte,
            1,
            0,
            0
          );
        }
      }
    },
    frontiers: () => currentFrontiers,
    frontiersToVersionVector: (frontiers) => computeFrontiersToVv(frontiers),
    importBatch: async (payloads, importOptions) => {
      assertAlive();
      const decoded: OplogWirePayload[] = [];

      for (const bytes of payloads) {
        const res = await decodeOplogPayload(bytes);

        if (!res.ok) {
          return Object.freeze({ message: res.message, status: 'invalid' });
        }
        decoded.push(res.payload);
      }

      return ingestDecodedPayloads(decoded, importOptions);
    },
    listComplianceLedger: async (listOptions) => {
      assertAlive();
      await loadComplianceState();

      return buildComplianceLedger(
        docId,
        complianceLedgerEntries,
        listOptions?.signer ?? defaultSigner
      );
    },
    load: async () => {
      assertAlive();
      await loadComplianceState();
      if (!storage) {
        return Object.freeze({
          appliedCount: 0,
          document: cloneJson(currentDocument),
          frontiers: currentFrontiers,
          pendingCount: pendingEntries.size,
          status: 'empty',
          unreadable: Object.freeze([]),
          versionVector: currentVv,
        });
      }

      let verifiedGraph: VerifiedKeyEpochGraph | null = null;

      if (options.e2ee) {
        const storedEpochChunks = await storage.loadRange([
          namespace,
          docId,
          'epochs',
        ]);
        const allEpochs: KeyEpochRecord[] = [...e2eeEpochs];

        for (const chunk of storedEpochChunks) {
          const parsed = decodeJsonBytes(chunk.data);

          if (!isRecord(parsed) || !isValidKeyEpochId(parsed.epochId)) {
            throw new LocalSyncError(
              'invalid-payload',
              `Corrupt key epoch record "${chunk.key.join('/')}" in local oplog storage.`
            );
          }
          allEpochs.push(parsed as unknown as KeyEpochRecord);
        }

        const verified = await verifyKeyEpochGraph(allEpochs, {
          docId,
          spaceId: options.e2ee.spaceId,
          trustedGenesisEpochId: options.e2ee.trustedGenesisEpochId,
        });

        if (!verified.ok) {
          throw new LocalSyncError('invalid-epoch-chain', verified.message);
        }

        e2eeGraph = verified;
        e2eeEpochs = verified.epochs;
        verifiedGraph = verified;
        const writeHead = verified.safeWriteHead;

        if (writeHead) {
          const unwrapped = await unwrapEpochKey(
            writeHead,
            options.e2ee.identity,
            { verifiedGraph: verified }
          );

          if (unwrapped.ok) {
            activeEpochRecord = writeHead;
            activeEpochKey = unwrapped.epochKey;
            e2eeVerified = true;
          } else {
            activeEpochRecord = null;
            activeEpochKey = null;
            e2eeVerified = false;
          }
        } else {
          activeEpochRecord = null;
          activeEpochKey = null;
          e2eeVerified = false;
        }
      }

      const chunks = await scanDocChunksConsistent();

      if (chunks.length === 0) {
        return Object.freeze({
          appliedCount: 0,
          document: cloneJson(currentDocument),
          frontiers: currentFrontiers,
          pendingCount: pendingEntries.size,
          status: 'empty',
          unreadable: Object.freeze([]),
          versionVector: currentVv,
        });
      }

      const decodedPayloads: OplogWirePayload[] = [];
      const unreadable: UnreadableEnvelope[] = [];

      for (const chunk of chunks) {
        const res = await decodeStorageChunk(chunk, verifiedGraph);

        if (res.ok) {
          decodedPayloads.push(res.payload);
        } else if (res.corrupt) {
          throw new LocalSyncError(
            'invalid-payload',
            res.reason ?? `Corrupt oplog chunk "${chunk.key.join('/')}".`
          );
        } else if (res.unreadable) {
          unreadable.push(res.unreadable);
        }
      }

      if (decodedPayloads.length === 0) {
        return Object.freeze({
          appliedCount: 0,
          document: cloneJson(currentDocument),
          frontiers: currentFrontiers,
          pendingCount: pendingEntries.size,
          status: 'empty',
          unreadable: Object.freeze(unreadable),
          versionVector: currentVv,
        });
      }

      const imported = await ingestDecodedPayloads(decodedPayloads);

      const recordLoadedFlushedState = (): void => {
        for (const payload of decodedPayloads) {
          if (payload.baseDocument !== undefined) {
            flushedBaseDocument = true;
          }
          for (const entry of payload.entries) {
            flushedEntryKeys.add(formatOpId(entry.id));
          }
          for (const entry of payload.pending ?? []) {
            const key = formatOpId(entry.id);

            if (pendingEntries.has(key)) {
              flushedPendingKeys.add(key);
            }
          }
        }
      };

      if (imported.status === 'imported' || imported.status === 'noop') {
        recordLoadedFlushedState();

        return Object.freeze({
          appliedCount:
            imported.status === 'imported' ? imported.appliedCount : 0,
          document: imported.document,
          frontiers: imported.frontiers,
          pendingCount: imported.pendingCount,
          status: 'loaded',
          unreadable: Object.freeze(unreadable),
          versionVector: imported.versionVector,
        });
      }
      if (imported.status === 'pending') {
        recordLoadedFlushedState();

        return Object.freeze({
          document: imported.document,
          frontiers: imported.frontiers,
          missingDeps: imported.missingDeps,
          pendingCount: imported.pendingCount,
          status: 'pending',
          unreadable: Object.freeze(unreadable),
          versionVector: imported.versionVector,
        });
      }
      if (imported.status === 'conflict') {
        recordLoadedFlushedState();

        return Object.freeze({
          conflicts: imported.conflicts,
          document: imported.document,
          frontiers: imported.frontiers,
          mergeBase: imported.mergeBase,
          pendingCount: imported.pendingCount,
          remoteDocument: imported.remoteDocument,
          status: 'conflict',
          unreadable: Object.freeze(unreadable),
          versionVector: imported.versionVector,
        });
      }
      if (imported.status === 'shallow-root-mismatch') {
        return Object.freeze({
          missingFrontiers: imported.missingFrontiers,
          shallowRoot: imported.shallowRoot,
          status: 'shallow-root-mismatch',
          unreadable: Object.freeze(unreadable),
        });
      }
      if (imported.status === 'schema-mismatch') {
        return Object.freeze({
          actualSchema: imported.actualSchema,
          expectedSchema: imported.expectedSchema,
          status: 'schema-mismatch',
          unreadable: Object.freeze(unreadable),
        });
      }

      throw new LocalSyncError('invalid-payload', imported.message);
    },
    mergeCold: ({
      base,
      baseSchema,
      remote,
      remoteSchema,
      resolutions,
      strategy = 'auto',
    }) => {
      assertAlive();
      if (!isRecord(base) || !isRecord(remote)) {
        throw new LocalSyncError(
          'missing-base',
          'mergeCold requires both explicit base and remote documents.'
        );
      }

      const expectedSchema = getSchemaFingerprint();
      let normalizedBase = base;
      let normalizedRemote = remote;

      if (baseSchema !== undefined) {
        const baseSchemaId = resolveSchemaIdInput(baseSchema);

        if (baseSchemaId !== expectedSchema) {
          try {
            normalizedBase = translateForeignDoc(
              base,
              baseSchemaId,
              expectedSchema
            );
          } catch (error) {
            if (error instanceof SchemaLensError) {
              return Object.freeze({
                actualSchema: baseSchemaId,
                expectedSchema,
                status: 'schema-mismatch',
              });
            }
            throw error;
          }
        }
      }

      if (remoteSchema !== undefined) {
        const remoteSchemaId = resolveSchemaIdInput(remoteSchema);

        if (remoteSchemaId !== expectedSchema) {
          try {
            normalizedRemote = translateForeignDoc(
              remote,
              remoteSchemaId,
              expectedSchema
            );
          } catch (error) {
            if (error instanceof SchemaLensError) {
              return Object.freeze({
                actualSchema: remoteSchemaId,
                expectedSchema,
                status: 'schema-mismatch',
              });
            }
            throw error;
          }
        }
      }

      validateDocument(normalizedBase);
      validateDocument(normalizedRemote);

      const localHead = cloneJson(currentDocument);
      const localChange = documentChangeBetween(normalizedBase, localHead, {
        isSetValued,
      });
      const remoteChange = documentChangeBetween(
        normalizedBase,
        normalizedRemote,
        { isSetValued }
      );

      if (strategy === 'keep-conflicts') {
        const merged = computeThreeWayBranchMerge({
          base: normalizedBase,
          branchChanges: [remoteChange],
          branchHead: normalizedRemote,
          gridSpec,
          isSetValued,
          parentChanges: [localChange],
          parentHead: localHead,
          resolutions,
          schema: compiledSchema,
          strategy: 'abort',
          validateDocument,
        });

        if (merged.kind === 'conflict') {
          activeConflicts = merged.conflicts;
          pendingConflictContext = {
            base: cloneJson(normalizedBase),
            conflictMaterializedDoc: cloneJson(currentDocument),
            localHead: cloneJson(localHead),
            remoteHead: cloneJson(normalizedRemote),
          };

          return Object.freeze({
            conflicts: merged.conflicts,
            document: cloneJson(currentDocument),
            frontiers: currentFrontiers,
            mergeBase: cloneJson(normalizedBase),
            pendingCount: pendingEntries.size,
            remoteDocument: cloneJson(normalizedRemote),
            status: 'conflict',
            versionVector: currentVv,
          });
        }
        if (merged.kind === 'unchanged') {
          return Object.freeze({
            document: cloneJson(currentDocument),
            frontiers: currentFrontiers,
            pendingCount: pendingEntries.size,
            status: 'noop',
            versionVector: currentVv,
          });
        }

        const netChange = documentChangeBetween(localHead, merged.document, {
          isSetValued,
        });

        if (netChange.empty) {
          return Object.freeze({
            document: cloneJson(currentDocument),
            frontiers: currentFrontiers,
            pendingCount: pendingEntries.size,
            status: 'noop',
            versionVector: currentVv,
          });
        }
        commitInternal(netChange);

        return Object.freeze({
          appliedCount: 1,
          document: cloneJson(currentDocument),
          frontiers: currentFrontiers,
          pendingCount: pendingEntries.size,
          status: 'imported',
          versionVector: currentVv,
        });
      }

      // 'auto': preserve both sides of concurrent same-offset inserts via v4 OT rebase
      const rebased = rebaseOver([localChange], remoteChange, normalizedBase, {
        ...SYNC_REBASE,
        ...(gridSpec ? { gridSpec } : {}),
        isSetValued,
      });

      if (rebased.kind === 'rebased' && !rebased.change.empty) {
        commitInternal(rebased.change);

        return Object.freeze({
          appliedCount: 1,
          document: cloneJson(currentDocument),
          frontiers: currentFrontiers,
          pendingCount: pendingEntries.size,
          status: 'imported',
          versionVector: currentVv,
        });
      }

      const fallback = computeThreeWayBranchMerge({
        base: normalizedBase,
        branchChanges: [remoteChange],
        branchHead: normalizedRemote,
        gridSpec,
        isSetValued,
        parentChanges: [localChange],
        parentHead: localHead,
        resolutions,
        schema: compiledSchema,
        strategy: 'parent',
        validateDocument,
      });

      if (fallback.kind === 'merged') {
        const net = documentChangeBetween(localHead, fallback.document, {
          isSetValued,
        });

        if (!net.empty) {
          commitInternal(net);

          return Object.freeze({
            appliedCount: 1,
            document: cloneJson(currentDocument),
            frontiers: currentFrontiers,
            pendingCount: pendingEntries.size,
            status: 'imported',
            versionVector: currentVv,
          });
        }
      }

      return Object.freeze({
        document: cloneJson(currentDocument),
        frontiers: currentFrontiers,
        pendingCount: pendingEntries.size,
        status: 'noop',
        versionVector: currentVv,
      });
    },
    peerId,
    pendingCount: () => pendingEntries.size,
    recordCrdtState: () => currentRecordCrdt,
    resolveConflicts: (resolutions) => {
      assertAlive();
      if (!pendingConflictContext || activeConflicts.length === 0) return null;

      const { base, conflictMaterializedDoc, localHead, remoteHead } =
        pendingConflictContext;
      const localChange = documentChangeBetween(base, localHead, {
        isSetValued,
      });
      const remoteChange = documentChangeBetween(base, remoteHead, {
        isSetValued,
      });
      const resolved = computeThreeWayBranchMerge({
        base,
        branchChanges: [remoteChange],
        branchHead: remoteHead,
        gridSpec,
        isSetValued,
        parentChanges: [localChange],
        parentHead: localHead,
        resolutions,
        schema: compiledSchema,
        strategy: 'abort',
        validateDocument,
      });

      if (resolved.kind === 'conflict') {
        activeConflicts = resolved.conflicts;

        return null;
      }

      const targetDoc =
        resolved.kind === 'merged' ? resolved.document : localHead;
      const resolutionDelta = documentChangeBetween(
        conflictMaterializedDoc,
        targetDoc,
        { isSetValued }
      );
      const laterDelta = documentChangeBetween(
        conflictMaterializedDoc,
        currentDocument,
        { isSetValued }
      );
      let net = resolutionDelta;

      if (!laterDelta.empty && !resolutionDelta.empty) {
        const rebased = rebaseOver(
          [laterDelta],
          resolutionDelta,
          conflictMaterializedDoc,
          {
            ...SYNC_REBASE,
            ...(gridSpec ? { gridSpec } : {}),
            isSetValued,
          }
        );

        net =
          rebased.kind === 'rebased'
            ? rebased.change
            : documentChangeBetween(currentDocument, targetDoc, {
                isSetValued,
              });
      }

      activeConflicts = Object.freeze([]);
      pendingConflictContext = null;

      if (net.empty) return null;

      return commitInternal(net);
    },
    rotateEpoch: async (record, rotateOptions) => {
      assertAlive();
      if (!options.e2ee) {
        throw new LocalSyncError(
          'invalid-epoch-chain',
          'Cannot rotateEpoch on a plaintext LocalOplog.'
        );
      }

      const nextEpochs = [...e2eeEpochs, record];
      const verified = await verifyKeyEpochGraph(nextEpochs, {
        docId,
        spaceId: options.e2ee.spaceId,
        trustedGenesisEpochId: options.e2ee.trustedGenesisEpochId,
      });

      if (!verified.ok) {
        throw new LocalSyncError('invalid-epoch-chain', verified.message);
      }

      e2eeGraph = verified;
      e2eeEpochs = verified.epochs;
      const writeHead = verified.safeWriteHead;
      const unwrapped = writeHead
        ? await unwrapEpochKey(writeHead, options.e2ee.identity, {
            verifiedGraph: verified,
          })
        : null;

      if (writeHead && unwrapped?.ok) {
        activeEpochRecord = writeHead;
        activeEpochKey = unwrapped.epochKey;
        e2eeVerified = true;
      } else {
        activeEpochRecord = null;
        activeEpochKey = null;
        e2eeVerified = false;
      }

      if (storage && rotateOptions?.persist !== false) {
        await storage.save(
          [
            namespace,
            docId,
            'epochs',
            String(record.depth).padStart(10, '0'),
            record.epochId,
          ],
          encodeJsonBytes(record)
        );
        // Write a fresh snapshot under the new epoch ONLY when this epoch is the safe write head
        // and the device retains write authority in converged membership.
        const e2eeDeviceId = options.e2ee.identity.deviceId;
        const convergedMember = verified.convergedMembers.find(
          (m) => m.deviceId === e2eeDeviceId
        );

        if (
          writeHead?.epochId === record.epochId &&
          activeEpochKey &&
          unwrapped?.ok &&
          (unwrapped.role === 'admin' || unwrapped.role === 'edit') &&
          convergedMember !== undefined &&
          (convergedMember.role === 'admin' || convergedMember.role === 'edit')
        ) {
          const snap = await exportPayload({ mode: 'snapshot' });

          await writeChunkToStorage('snap', snap);
        }
      }
    },
    exportCapabilities: () => Object.freeze([...knownCapabilities.values()]),
    exportEntry: async (opId: OpId) => {
      assertAlive();
      await drainPendingSignatures();
      const entry = readyEntries.get(formatOpId(opId));

      if (!entry) return null;
      const caps = collectReferencedCapabilities([entry]);

      return encodeOplogPayload({
        ...(caps.length > 0 ? { capabilities: caps } : {}),
        docId,
        entries: [entry],
        mode: 'updates-in-range',
        schema: getSchemaFingerprint(),
      });
    },
    exportRevocations: () => Object.freeze([...configuredRevocations]),
    importDekSlot: async (slot: ShreddableDekSlot) => {
      assertAlive();
      if (!options.e2ee || !storage) return false;
      await loadComplianceState();
      if (slot.docId !== docId || slot.spaceId !== options.e2ee.spaceId) {
        return false;
      }
      if (
        shreddedDekIds.has(slot.dekId) ||
        shreddedEpochIds.has(slot.epochId) ||
        shreddedBuckets.has(`${slot.epochId}\u0000${slot.retentionBucket}`) ||
        shreddedBuckets.has(`*\u0000${slot.retentionBucket}`)
      ) {
        return false;
      }
      const key: StorageKey = [
        namespace,
        docId,
        'compliance',
        'deks',
        slot.epochId,
        slot.retentionBucket,
        slot.dekId,
      ];
      const existing = await storage.load(key);

      if (existing) return false;
      const epoch = e2eeEpochs.find((ep) => ep.epochId === slot.epochId);

      if (!epoch) return false;
      const verified = await verifyKeyEpochGraph(e2eeEpochs, {
        docId,
        spaceId: options.e2ee.spaceId,
        trustedGenesisEpochId: options.e2ee.trustedGenesisEpochId,
      });

      if (!verified.ok) return false;
      const sigOk = await verifyShreddableDekSlotSignature(slot, epoch);

      if (!sigOk) return false;
      await storage.save(key, encodeJsonBytes(slot));

      return true;
    },
    importEnvelope: async (envelope: EncryptedEnvelope) => {
      assertAlive();
      if (!options.e2ee || !storage) return false;
      await loadComplianceState();
      if (
        envelope.docId !== docId ||
        envelope.spaceId !== options.e2ee.spaceId
      ) {
        return false;
      }
      if (
        shreddedEpochIds.has(envelope.epochId) ||
        (envelope.version === 2 &&
          (shreddedDekIds.has(envelope.dekId) ||
            shreddedBuckets.has(
              `${envelope.epochId}\u0000${envelope.retentionBucket}`
            ) ||
            shreddedBuckets.has(`*\u0000${envelope.retentionBucket}`)))
      ) {
        return false;
      }
      const envId = await envelopeIdOf(envelope);
      const key: StorageKey = [
        namespace,
        docId,
        envelope.epochId,
        envelope.kind,
        envId,
      ];
      const existing = await storage.load(key);

      if (existing) return false;
      const verified = await verifyKeyEpochGraph(e2eeEpochs, {
        docId,
        spaceId: options.e2ee.spaceId,
        trustedGenesisEpochId: options.e2ee.trustedGenesisEpochId,
      });

      if (!verified.ok) return false;
      const epoch = e2eeEpochs.find((ep) => ep.epochId === envelope.epochId);

      if (!epoch) return false;
      const sigOk = await verifyEnvelopeSignature(envelope, epoch);

      if (!sigOk) return false;
      await storage.save(key, encodeJsonBytes(envelope));

      return true;
    },
    listDekSlots: async () => {
      assertAlive();
      if (!options.e2ee || !storage) return Object.freeze([]);
      await loadComplianceState();
      const chunks = await storage.loadRange([
        namespace,
        docId,
        'compliance',
        'deks',
      ]);
      const out: ShreddableDekSlot[] = [];

      for (const chunk of chunks) {
        const parsed = decodeJsonBytes(chunk.data);

        if (
          isShreddableDekSlot(parsed) &&
          !shreddedDekIds.has(parsed.dekId) &&
          !shreddedEpochIds.has(parsed.epochId) &&
          !shreddedBuckets.has(
            `${parsed.epochId}\u0000${parsed.retentionBucket}`
          ) &&
          !shreddedBuckets.has(`*\u0000${parsed.retentionBucket}`)
        ) {
          out.push(parsed);
        }
      }

      return Object.freeze(out);
    },
    listEnvelopes: async () => {
      assertAlive();
      if (!options.e2ee || !storage) return Object.freeze([]);
      await loadComplianceState();
      const allChunks = await storage.loadRange([namespace, docId]);
      const out: EncryptedEnvelope[] = [];

      for (const chunk of allChunks) {
        const epochSeg = chunk.key[2];

        if (!isValidKeyEpochId(epochSeg)) continue;
        const kind = chunk.key[3];

        if (kind !== 'inc' && kind !== 'snap' && kind !== 'shallow') continue;
        const parsed = decodeJsonBytes(chunk.data);

        if (!isEncryptedEnvelopeShape(parsed)) continue;
        if (
          shreddedEpochIds.has(parsed.epochId) ||
          (parsed.version === 2 &&
            (shreddedDekIds.has(parsed.dekId) ||
              shreddedBuckets.has(
                `${parsed.epochId}\u0000${parsed.retentionBucket}`
              ) ||
              shreddedBuckets.has(`*\u0000${parsed.retentionBucket}`)))
        ) {
          continue;
        }
        out.push(parsed);
      }

      return Object.freeze(out);
    },
    listKeyEpochs: () => Object.freeze([...e2eeEpochs]),
    maskedOpIds: () =>
      Object.freeze(
        [...revokedMaskedOpKeys]
          .map((k) => readyEntries.get(k)?.id)
          .filter((id): id is OpId => id !== undefined)
      ),
    schemaFingerprint: () => Promise.resolve().then(getSchemaFingerprint),
    shallowRoot: () => shallowRootState,
    verifyProvenance: async (verifyOptions) => {
      assertAlive();
      await drainPendingSignatures();
      const ordered = topologicalOrder(readyEntries);
      const mergedRevocations = [
        ...configuredRevocations,
        ...(verifyOptions?.revocations ? [...verifyOptions.revocations] : []),
      ];

      return verifyOplogEntriesProvenance({
        capabilities: knownCapabilities,
        docId,
        entries: ordered,
        options: {
          capabilities: verifyOptions?.capabilities,
          capabilityTrustRoots:
            verifyOptions?.capabilityTrustRoots ??
            configuredCapabilityTrustRoots,
          checkExpiration: verifyOptions?.checkExpiration,
          now: verifyOptions?.now,
          rejectRevoked: verifyOptions?.rejectRevoked,
          requireSigned: verifyOptions?.requireSigned,
          resource: verifyOptions?.resource ?? capabilityResource,
          revocations: mergedRevocations,
          trustedSigners:
            verifyOptions?.trustedSigners ?? configuredTrustedSigners,
        },
        schema: getSchemaFingerprint(),
        shallowRoot: shallowRootState,
        shallowRootHashes: shallowRootHashesState,
      });
    },
    versionVector: () => currentVv,
  });

  registerSetValuedResolver(oplog, isSetValued);
  registerTelemetryHost(oplog);

  return oplog;
};
