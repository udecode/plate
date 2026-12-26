import type { DocumentValue, Editor } from '../../core';
import type { E2eeMemberRole } from '../e2ee/ratchet-geometry';
import type {
  BlindRelayTransport,
  DeviceIdentity,
  E2eeMemberInput,
  KeyEpochId,
  KeyEpochRecord,
  LaggingWriterSummary,
  StorageAdapter,
  StorageKey,
  UnreadableEnvelope,
  VerifiedKeyEpochGraph,
  VersionVector,
} from '../e2ee/types';

/** A stored oplog chunk could not be decoded or admitted. */
export class LocalSyncError extends Error {
  readonly code: 'invalid-payload';

  constructor(code: 'invalid-payload', message: string) {
    super(message);
    this.code = code;
    this.name = 'LocalSyncError';
  }
}

/** Strategy for handling concurrent edits when importing offline oplog updates. */
export type ColdMergeStrategy = 'auto' | 'keep-conflicts';

/** Unique identifier for a local-first peer writing to an oplog. */
export type PeerId = string;

/** Globally unique operation identifier pairing a peer ID with a counter. */
export interface OpId {
  readonly counter: number;
  readonly peer: PeerId;
}

/** Causal frontier represented as the set of latest operation IDs. */
export type Frontiers = readonly OpId[];

/** Contiguous range of operation counters authored by a single peer. */
export interface OpSpan {
  readonly end: number;
  readonly peer: PeerId;
  readonly start: number;
}

/** Export format selector for serializing local oplog updates or snapshots. */
export type OplogExportMode =
  | Readonly<{ flushedOnly?: boolean; from?: VersionVector; mode: 'update' }>
  | Readonly<{ mode: 'updates-in-range'; spans: readonly OpSpan[] }>
  | Readonly<{ mode: 'snapshot' }>
  | Readonly<{ frontiers?: Frontiers; mode: 'shallow-snapshot' }>;

/** Policy controlling signature verification when importing local oplog payloads. */
export type OplogSignaturePolicy =
  | 'accept-all'
  | 'require-valid'
  | 'verify-if-present';

/** Options controlling merge strategy, conflict resolutions, and verification during oplog import. */
export interface OplogImportOptions {
  readonly markFlushed?: boolean;
  readonly maskRevoked?: boolean;
  readonly resolutions?: Readonly<Record<string, string>>;
  readonly signaturePolicy?: OplogSignaturePolicy;
  readonly strategy?: ColdMergeStrategy;
}

/** Outcome returned after importing a batch of local oplog payloads. */
export type OplogImportResult =
  | Readonly<{
      appliedCount: number;
      document: DocumentValue;
      frontiers: Frontiers;
      pendingCount: number;
      status: 'imported';
      versionVector: VersionVector;
    }>
  | Readonly<{
      document: DocumentValue;
      frontiers: Frontiers;
      pendingCount: number;
      status: 'noop';
      versionVector: VersionVector;
    }>
  | Readonly<{
      document: DocumentValue;
      frontiers: Frontiers;
      missingDeps: Frontiers;
      pendingCount: number;
      status: 'pending';
      versionVector: VersionVector;
    }>
  | Readonly<{
      conflicts: readonly unknown[];
      document: DocumentValue;
      frontiers: Frontiers;
      mergeBase: DocumentValue;
      pendingCount: number;
      remoteDocument: DocumentValue;
      status: 'conflict';
      versionVector: VersionVector;
    }>
  | Readonly<{ message: string; status: 'invalid' }>;

/** Options controlling full or shallow compaction of a local oplog. */
export interface OplogCompactOptions {
  readonly frontiers?: Frontiers;
  readonly shallow?: boolean;
}

/** Summary of compacted snapshot keys and pruned chunks from oplog compaction. */
export interface OplogCompactResult {
  readonly frontiers: Frontiers;
  readonly removedKeys: readonly StorageKey[];
  readonly shallow: boolean;
  readonly snapshotKey: StorageKey;
}

/** End-to-end encryption configuration for a local-first oplog or plugin. */
export interface LocalE2eeConfig {
  readonly identity: DeviceIdentity;
  readonly initialEpochs: readonly [KeyEpochRecord, ...KeyEpochRecord[]];
  readonly maxEnvelopeBytes?: number;
  readonly relay?: BlindRelayTransport;
  readonly retentionBucket?: string;
  readonly spaceId: string;
  readonly trustedGenesisEpochId: KeyEpochId;
  readonly useShreddableDek?: boolean;
}

/** Configuration options for creating a standalone `LocalOplog` instance. */
export interface CreateLocalOplogOptions {
  readonly compactAfterOps?: number;
  readonly createEditor?: (initialValue?: DocumentValue) => Editor;
  readonly docId: string;
  readonly e2ee?: LocalE2eeConfig;
  readonly editor?: Editor;
  readonly initialValue?: DocumentValue;
  readonly maxChunkBytes?: number;
  readonly mergeStrategy?: ColdMergeStrategy;
  readonly namespace?: string;
  readonly peerId?: PeerId;
  readonly signaturePolicy?: OplogSignaturePolicy;
  readonly storage?: StorageAdapter;
}

/** Local-first document oplog supporting persistence, compaction, export, and import. */
export interface LocalOplog {
  readonly compact: (
    options?: OplogCompactOptions
  ) => Promise<OplogCompactResult>;
  readonly destroy: () => void;
  readonly document: () => DocumentValue;
  readonly export: (mode: OplogExportMode) => Promise<Uint8Array>;
  readonly flush: () => Promise<void>;
  readonly frontiers: () => Frontiers;
  readonly importBatch: (
    payloads: readonly Uint8Array[],
    options?: OplogImportOptions
  ) => Promise<OplogImportResult>;
  readonly load: () => Promise<
    | { readonly document: DocumentValue; readonly status: 'loaded' }
    | { readonly status: 'empty' }
  >;
  readonly mergeCold: (options: {
    readonly base: DocumentValue;
    readonly remote: DocumentValue;
    readonly strategy?: ColdMergeStrategy;
  }) => OplogImportResult;
  readonly versionVector: () => VersionVector;
}

/** Membership and key rotation options when merging concurrent E2EE epochs. */
export interface MergeEpochsOptions {
  readonly addMembers?: readonly E2eeMemberInput[];
  readonly createdAt?: number;
  readonly revokeDeviceIds?: readonly string[];
  readonly revokedCutoff?: VersionVector;
  readonly rotateLeafKeys?: Readonly<Record<string, string>>;
  readonly updateRoles?: Readonly<Record<string, E2eeMemberRole>>;
}

/** Reactive status snapshot exposed by the local sync plugin. */
export type LocalSyncStatus = Readonly<{
  activeEpochId: KeyEpochId | null;
  conflictCount: number;
  frontiers: Frontiers;
  headEpochIds: readonly KeyEpochId[];
  laggingWriterCount: number;
  needsEpochMerge: boolean;
  pendingDepsCount: number;
  unreadableCount: number;
}> &
  (
    | Readonly<{ error?: undefined; phase: 'hydrating' | 'ready' }>
    | Readonly<{ error: Error; phase: 'error' }>
  );

/** Configuration options for `LocalSyncPlugin`. */
export interface LocalSyncPluginOptions {
  readonly autoMergeEpochs?: boolean;
  readonly compactAfterOps?: number;
  readonly docId: string;
  readonly e2ee?: LocalE2eeConfig;
  readonly mergeStrategy?: ColdMergeStrategy;
  readonly namespace?: string;
  readonly peerId?: PeerId;
  readonly signaturePolicy?: OplogSignaturePolicy;
  readonly storage: StorageAdapter;
}

/** Unresolved merge conflict recorded during offline local oplog import. */
export interface LocalSyncConflict {
  readonly base?: unknown;
  readonly id: string;
  readonly kind: 'property' | 'record' | 'root' | 'structure' | 'text-overlap';
  readonly local?: unknown;
  readonly path: readonly number[];
  readonly remote?: unknown;
  readonly summary?: string;
  readonly [key: string]: unknown;
}

/** Public editor API exposed by `LocalSyncPlugin` for local-first sync operations. */
export interface LocalSyncApi {
  readonly compact: (
    options?: OplogCompactOptions
  ) => Promise<OplogCompactResult>;
  readonly conflicts: () => readonly LocalSyncConflict[];
  readonly export: (mode: OplogExportMode) => Promise<Uint8Array>;
  readonly flush: () => Promise<void>;
  readonly frontiers: () => Frontiers;
  readonly importBatch: (
    payloads: readonly Uint8Array[],
    options?: OplogImportOptions
  ) => Promise<OplogImportResult>;
  readonly laggingWriters: () => readonly LaggingWriterSummary[];
  readonly mergeEpochs: (
    options?: MergeEpochsOptions
  ) => Promise<KeyEpochRecord | null>;
  readonly resolveConflicts: (
    resolutions: Readonly<Record<string, unknown>>
  ) => Promise<void>;
  readonly rotateEpoch: (record: KeyEpochRecord) => Promise<void>;
  readonly status: () => LocalSyncStatus;
  readonly subscribe: (listener: () => void) => () => void;
  readonly unreadable: () => readonly UnreadableEnvelope[];
  readonly versionVector: () => VersionVector;
  readonly whenReady: () => Promise<void>;
}

export type OplogState = Readonly<{
  counter: number;
  doc: DocumentValue;
  vv: VersionVector;
}>;

export type StoredFrame = Readonly<{
  doc: DocumentValue;
  frontiers: Frontiers;
  kind: 'snapshot' | 'update';
  peer: PeerId;
  seq: number;
  versionVector: VersionVector;
}>;

export interface InternalOplog extends LocalOplog {
  readonly addEpochs: (
    records: readonly KeyEpochRecord[]
  ) => Promise<VerifiedKeyEpochGraph>;
  readonly applyResolvedDocument: (nextDoc: DocumentValue) => void;
  readonly getEpochs: () => readonly KeyEpochRecord[];
  readonly hydrateFromStorage: () => Promise<boolean>;
  readonly recordSessionCommit: (nextDoc: DocumentValue) => void;
  readonly reseedInitialDocument: (nextDoc: DocumentValue) => void;
}
