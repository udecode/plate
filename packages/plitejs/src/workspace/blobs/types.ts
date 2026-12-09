import type {
  ComplianceLedger,
  DeviceIdentity,
  DidKey,
  ErasureCertificate,
  KeyEpochId,
  KeyEpochRecord,
  LegalHoldExtensionRecord,
  LegalHoldRecord,
  LegalHoldReleaseRecord,
  SigningInput,
  StorageAdapter,
} from '../../sync/local';

declare const blobHashBrand: unique symbol;
declare const blobUriBrand: unique symbol;

/** Branded 64-character lowercase hex SHA-256 digest of plaintext blob bytes. */
export type BlobHash = string & { readonly [blobHashBrand]: true };

/** Branded canonical content-addressed URI (`blob:<sha256>`), disjoint from browser object URLs. */
export type BlobUri = `blob:${BlobHash}` & { readonly [blobUriBrand]: true };

/** Threshold above which binary assets stay outside CRDT documents (`64 KiB`). */
export const BLOB_INLINE_THRESHOLD_BYTES = 65_536;

/** Default fixed chunk size for streaming writes and range reads (`256 KiB`). */
export const DEFAULT_BLOB_CHUNK_BYTES = 262_144;

/** Minimum allowed chunk size (`4 KiB`). */
export const MIN_BLOB_CHUNK_BYTES = 4096;

/** Maximum allowed chunk size (`4 MiB`, aligned with `SYNC_MAX_MESSAGE_BYTES`). */
export const MAX_BLOB_CHUNK_BYTES = 4_194_304;

/** Maximum chunk index representable by the 32-bit chunk IV counter. */
export const MAX_BLOB_CHUNK_INDEX = 0xff_ff_ff_ff;

/** Error codes thrown by workspace blob store operations. */
export type BlobStoreErrorCode =
  | 'aborted'
  | 'already-closed'
  | 'corrupt-chunk'
  | 'corrupt-manifest'
  | 'crypto-shred-requires-dek'
  | 'crypto-shredded'
  | 'destroyed'
  | 'egress-denied'
  | 'incomplete-coverage'
  | 'invalid-argument'
  | 'invalid-range'
  | 'key-unavailable'
  | 'legal-hold-active'
  | 'max-bytes-exceeded'
  | 'not-found'
  | 'remote-unavailable'
  | 'unauthorized-writer'
  | 'unsupported-crypto'
  | 'worm-violation';

/** Structured error thrown by `BlobStore` and blob adapters. */
export class BlobStoreError extends Error {
  readonly code: BlobStoreErrorCode;

  constructor(
    code: BlobStoreErrorCode,
    message: string,
    options?: ErrorOptions
  ) {
    super(message, options);
    this.name = 'BlobStoreError';
    this.code = code;
  }
}

/** O(1) pure-content metadata for one committed blob (no per-chunk array or mutable metadata). */
export type BlobManifest = Readonly<{
  chunkCount: number;
  chunkSize: number;
  encrypted: boolean;
  epochId?: KeyEpochId;
  hash: BlobHash;
  size: number;
  uri: BlobUri;
  version: 1;
}>;

/**
 * Workspace- or authorization-domain-scoped remote blob object port (R2, S3, HTTP, blind relay).
 * Implementations must authorize callers by workspace/domain membership and never share one global bucket across tenants.
 */
export type BlobRemote = Readonly<{
  /** Optional slot/manifest deletion capability required for remote cryptographic erasure. */
  deleteManifest?: (
    slotId: BlobHash,
    options?: Readonly<{ signal?: AbortSignal }>
  ) => Promise<boolean>;
  getChunk: (
    objectId: string,
    chunkIndex: number,
    options?: Readonly<{ signal?: AbortSignal }>
  ) => Promise<Uint8Array | null>;
  getManifest: (
    slotId: BlobHash,
    options?: Readonly<{ signal?: AbortSignal }>
  ) => Promise<Uint8Array | null>;
  hasChunk?: (
    objectId: string,
    chunkIndex: number,
    options?: Readonly<{ signal?: AbortSignal }>
  ) => Promise<boolean>;
  hasManifest?: (
    slotId: BlobHash,
    options?: Readonly<{ signal?: AbortSignal }>
  ) => Promise<boolean>;
  putChunk: (
    objectId: string,
    chunkIndex: number,
    bytes: Uint8Array,
    options?: Readonly<{ signal?: AbortSignal }>
  ) => Promise<void>;
  /**
   * Stores a manifest/slot at `slotId`. When `ifAbsent` is `true` (default for create-only writes),
   * returns `true` if newly stored or `false` if `slotId` already existed without overwriting it.
   */
  putManifest: (
    slotId: BlobHash,
    bytes: Uint8Array,
    options?: Readonly<{ ifAbsent?: boolean; signal?: AbortSignal }>
  ) => Promise<boolean>;
}>;

/**
 * Authorization-domain E2EE configuration composing `#7` `KeyEpochRecord` chains and signed `EncryptedEnvelope` (`kind: 'blob'`).
 * Deduplication and decryption are strictly scoped to `(spaceId, domainId)` so blob keys never cross document permission boundaries.
 */
export type BlobE2eeConfig = Readonly<{
  /** Returns the current active `KeyEpochRecord` for writes. */
  activeEpoch: () => KeyEpochRecord;
  /** Authorization domain ID matching `KeyEpochRecord.docId` (one document or one shared-membership vault domain). */
  domainId: string;
  /** Returns all known `KeyEpochRecord`s in this chain for verification and historical lookup. */
  epochs: () => readonly KeyEpochRecord[];
  /** Device cryptographic identity used to unwrap epoch keys and Ed25519-sign writes, rewraps, and re-encrypts. */
  identity: DeviceIdentity;
  /** Optional epoch key cache/resolver; defaults to unwrapping from `epochs()` using `identity`. */
  resolveEpochKey?: (
    epochId: KeyEpochId
  ) => CryptoKey | null | Promise<CryptoKey | null>;
  spaceId: string;
  /** Pinned genesis `KeyEpochId` anchoring `verifyKeyEpochGraph`. */
  trustedGenesisEpochId: KeyEpochId;
}>;

/** Structural multi-tab lock port compatible with `SyncLocks`. */
export type BlobLocks = Readonly<{
  hold: (name: string, signal: AbortSignal) => Promise<(() => void) | null>;
  holdIfFree: (name: string) => Promise<(() => void) | null>;
}>;

/** Progress snapshot emitted while streaming bytes into `openWrite()` or `put()`. */
export type BlobWriteProgress = Readonly<{
  bytesWritten: number;
  chunksWritten: number;
}>;

/** Options for streaming a new blob into a `BlobStore`. */
export type BlobWriteOptions = Readonly<{
  maxBytes?: number;
  onProgress?: (progress: BlobWriteProgress) => void;
  signal?: AbortSignal;
}>;

/** Constant-memory chunked write stream returned by `store.openWrite()`. */
export type BlobWriteStream = Readonly<{
  abort: () => Promise<void>;
  readonly bytesWritten: number;
  readonly chunksWritten: number;
  readonly closed: boolean;
  commit: () => Promise<BlobManifest>;
  write: (chunk: Uint8Array) => Promise<void>;
}>;

/** Half-open byte range `[start, end)` for partial reads. */
export type BlobByteRange = Readonly<{
  /** Exclusive upper byte bound (clamped to `size` when larger than `size`). */
  end?: number;
  /** Inclusive lower byte bound (`0 <= start <= size`). */
  start: number;
}>;

/** Options for `openRead()` and `read()`. */
export type BlobReadOptions = Readonly<{
  fetchRemote?: boolean;
  /** Hard byte ceiling for `read()` buffer allocation (defaults to store `maxBlobBytes` or `64 MiB`). */
  maxBytes?: number;
  /**
   * Half-open byte range. E2EE chunks are individually AES-256-GCM authenticated; plaintext
   * remote range reads without a local verified index defer whole-blob SHA-256 verification
   * to `pull()` or a full `read()`.
   */
  range?: BlobByteRange;
  signal?: AbortSignal;
}>;

/** Options for `pull()`. */
export type BlobPullOptions = Readonly<{
  /** `'full'` (default) pulls and SHA-256-verifies every chunk locally; `'manifest'` pulls only the manifest. */
  mode?: 'full' | 'manifest';
  signal?: AbortSignal;
}>;

/** Result of pushing one local blob to `BlobRemote`. */
export type BlobPushResult = Readonly<{
  chunksSkipped: number;
  chunksUploaded: number;
  manifestUploaded: boolean;
  slotId: BlobHash;
  uri: BlobUri;
}>;

/** Per-blob failure captured during `sync()` without head-of-line blocking remaining refs. */
export type BlobSyncFailure = Readonly<{
  code: BlobStoreErrorCode;
  message: string;
  operation: 'pull' | 'push';
  uri: BlobUri;
}>;

/** Options for ref-driven `sync()`. */
export type BlobSyncOptions = Readonly<{
  pullRefs?: Iterable<BlobUri>;
  pushRefs?: Iterable<BlobUri>;
  signal?: AbortSignal;
  /** Skip pushing refs whose local committed head already cleared `pendingPush`. */
  skipSynced?: boolean;
}>;

/** Summary returned by `sync()` and `syncWorkspaceBlobs()`. */
export type BlobSyncReport = Readonly<{
  failed: readonly BlobSyncFailure[];
  pulled: readonly BlobUri[];
  pushed: readonly BlobPushResult[];
}>;

/** Options for local-only fail-closed garbage collection. */
export type BlobGcOptions = Readonly<{
  /** Optional expansion of held document IDs to their referenced blob URIs (enables precise doc-hold GC protection). */
  docHoldBlobUris?: ReadonlyMap<string, ReadonlySet<BlobUri>>;
  /** Protects in-flight writes and recently touched objects younger than this window (default `60_000` ms). */
  gracePeriodMs?: number;
  liveRefs: Iterable<BlobUri>;
  now?: () => number;
}>;

/** Summary returned by `collectGarbage()` and `collectWorkspaceBlobGarbage()`. */
export type BlobGcReport = Readonly<{
  deletedChunks: number;
  deletedObjects: number;
  keptObjects: number;
  skippedLegalHold?: number;
  skippedUnreadable: number;
}>;

/** Options for `BlobStore.cryptoShred`. */
export type BlobCryptoShredOptions = Readonly<{
  /** Must be `true` to purge a plaintext blob (`method: 'storage-purge'`). */
  allowPlaintextPurge?: boolean;
  /** Optional expansion of held document IDs to their referenced blob URIs (required to shred when doc-scoped holds exist). */
  docHoldBlobUris?: ReadonlyMap<string, ReadonlySet<BlobUri>>;
  /** When `true`, shreds only local replica slots even if `remote` is configured (emits `replicaScope: 'local-replica'`). */
  localOnly?: boolean;
  /** Explicit wall-clock override (ms). */
  now?: number;
  /** Optional reason string attested in the `ErasureCertificate`. */
  reason?: string;
  signal?: AbortSignal;
  /** Ed25519 signer attesting the `ErasureCertificate`. */
  signer: SigningInput;
}>;

/** Configuration for `createBlobStore()`. */
export type CreateBlobStoreOptions = Readonly<{
  /** Allow local wall-clock expiry of `'compliance'` holds (defaults to `false`). */
  allowLocalComplianceExpiry?: boolean;
  /** Fail-closed egress policy invoked before any remote read/write that discloses a blob slot ID. */
  authorizeEgress?: (uri: BlobUri) => boolean | Promise<boolean>;
  /** Fixed chunk size for this store (`4 KiB..4 MiB`, default `256 KiB`). */
  chunkSize?: number;
  e2ee?: BlobE2eeConfig;
  /** Trusted root `did:key`s authorized to place, extend, and release WORM legal holds. */
  holdTrustRoots?: readonly DidKey[];
  locks?: BlobLocks;
  maxBlobBytes?: number;
  namespace?: string;
  now?: () => number;
  remote?: BlobRemote;
  storage: StorageAdapter;
}>;

/** Content-addressed chunked blob store backed by a `#7` lock-free `StorageAdapter`. */
export type BlobStore = Readonly<{
  applyHoldRecord: (
    record: LegalHoldExtensionRecord | LegalHoldRecord | LegalHoldReleaseRecord,
    options?: Readonly<{ now?: number }>
  ) => Promise<ComplianceLedger>;
  collectGarbage: (options: BlobGcOptions) => Promise<BlobGcReport>;
  cryptoShred: (
    uri: BlobUri,
    options: BlobCryptoShredOptions
  ) => Promise<ErasureCertificate>;
  destroy: () => void;
  listComplianceLedger: (
    options?: Readonly<{ signer?: SigningInput }>
  ) => Promise<ComplianceLedger>;
  openRead: (
    uri: BlobUri,
    options?: BlobReadOptions
  ) => AsyncIterable<Uint8Array>;
  openWrite: (options?: BlobWriteOptions) => Promise<BlobWriteStream>;
  pull: (
    uri: BlobUri,
    options?: BlobPullOptions
  ) => Promise<BlobManifest | null>;
  push: (
    uri: BlobUri,
    options?: Readonly<{ signal?: AbortSignal }>
  ) => Promise<BlobPushResult>;
  put: (
    source: AsyncIterable<Uint8Array> | ReadableStream<Uint8Array> | Uint8Array,
    options?: BlobWriteOptions
  ) => Promise<BlobManifest>;
  read: (uri: BlobUri, options?: BlobReadOptions) => Promise<Uint8Array | null>;
  /** Full streaming re-key into a new object under `targetEpochId` (for post-revocation forward secrecy). */
  reencrypt: (
    uri: BlobUri,
    targetEpochId: KeyEpochId,
    options?: Readonly<{ signal?: AbortSignal }>
  ) => Promise<BlobManifest>;
  /** O(1) ~300-byte slot rewrap under `targetEpochId` without re-uploading chunks (for member joins). */
  rewrap: (
    uri: BlobUri,
    targetEpochId: KeyEpochId,
    options?: Readonly<{ signal?: AbortSignal }>
  ) => Promise<BlobManifest>;
  stat: (
    uri: BlobUri,
    options?: Readonly<{ fetchRemote?: boolean; signal?: AbortSignal }>
  ) => Promise<BlobManifest | null>;
  sync: (options?: BlobSyncOptions) => Promise<BlobSyncReport>;
}>;

/** Structural DOM `URL` subset keeping headless `.d.ts` declarations free of DOM globals. */
export type BlobUrlApiLike = Readonly<{
  createObjectURL: (blob: Blob) => string;
  revokeObjectURL: (url: string) => void;
}>;

/** Refcounted object-URL lease returned by `BlobUrlCache.acquire()`. */
export type BlobUrlHandle = Readonly<{
  mimeType: string;
  release: () => void;
  uri: BlobUri;
  url: string;
}>;

/** Refcounted, promise-coalesced browser object-URL cache with sniffed non-script MIME safety. */
export type BlobUrlCache = Readonly<{
  acquire: (
    uri: BlobUri,
    options?: Readonly<{
      fetchRemote?: boolean;
      maxBytes?: number;
      signal?: AbortSignal;
    }>
  ) => Promise<BlobUrlHandle | null>;
  dispose: () => void;
  size: () => number;
}>;

/** In-memory content-addressed `BlobRemote` for local sync, tests, and formal invariant verification. */
export type MemoryBlobRemote = BlobRemote &
  Readonly<{
    chunkCount: () => number;
    clear: () => void;
    deleteManifest: NonNullable<BlobRemote['deleteManifest']>;
    hasChunk: NonNullable<BlobRemote['hasChunk']>;
    hasManifest: NonNullable<BlobRemote['hasManifest']>;
    manifestCount: () => number;
    stats: () => Readonly<{
      chunkGets: number;
      chunkPuts: number;
      manifestGets: number;
      manifestPuts: number;
    }>;
  }>;
