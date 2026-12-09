import {
  buildComplianceLedger,
  type ComplianceLedger,
  type ComplianceLedgerEntry,
  computeDestroyedKeyDigest,
  decryptEnvelope,
  type EncryptedEnvelope,
  type ErasureCertificate,
  evaluateActiveLegalHolds,
  issueErasureCertificate,
  type KeyEpochId,
  type KeyEpochRecord,
  type VerifiedKeyEpochGraph,
} from '../../sync/local';
import {
  complianceEntryTimestamp,
  materializeHoldStates,
} from '../../sync/wire/ediscovery';
import { isPlainObject } from '../../sync/wire/json';
import { validateHoldTransition } from '../../sync/wire/legal-hold-eval';
import { createSha256Hasher } from '../../sync/wire/sha256';
import type { StorageKey } from '../../sync/wire/storage-adapter';
import {
  decryptBlobChunk,
  deriveBlobSlotId,
  EMPTY_SHA256_HEX,
  type EncryptedBlobSlotPayload,
  encryptBlobChunk,
  generateObjectCrypto,
  generateObjectId,
  isValidObjectId,
  openBlobSlotEnvelope,
  type OpenedBlobSlot,
  resolveBlobEpochKey,
  sealBlobSlotEnvelope,
  sha256BytesFast,
  toBase64Url,
  verifyBlobAncestorGraph,
  verifyBlobEpochGraph,
} from './crypto';
import {
  type BlobByteRange,
  type BlobE2eeConfig,
  type BlobGcReport,
  type BlobHash,
  type BlobManifest,
  type BlobPushResult,
  type BlobStore,
  BlobStoreError,
  type BlobSyncFailure,
  type BlobUri,
  type BlobWriteOptions,
  type BlobWriteStream,
  type CreateBlobStoreOptions,
  DEFAULT_BLOB_CHUNK_BYTES,
  MAX_BLOB_CHUNK_BYTES,
  MAX_BLOB_CHUNK_INDEX,
  MIN_BLOB_CHUNK_BYTES,
} from './types';
import { blobHashFromUri, formatBlobUri, isBlobHash, isBlobUri } from './uri';

const UTF8_ENCODER = new TextEncoder();
const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true });
const DEFAULT_MAX_READ_BYTES = 64 * 1024 * 1024;
const DEFAULT_GC_GRACE_MS = 60_000;
const INDEX_PAGE_ENTRIES = 1024;
const HASH_BYTES = 32;
const LEASE_REFRESH_CHUNK_INTERVAL = 8;
const LEASE_REFRESH_INTERVAL_MS = 15_000;
const STORE_GC_COMMIT_LOCK = 'gc-or-commit';

type PlaintextSlotPayload = Readonly<{
  chunkCount: number;
  chunkSize: number;
  hash: BlobHash;
  objectId: string;
  size: number;
  version: 1;
}>;

type BlobHeadRecord = Readonly<{
  chunkCount?: number;
  chunkSize: number;
  encrypted: boolean;
  epochId?: KeyEpochId;
  /** Stored only in plaintext mode; omitted in E2EE mode so local head records carry no plaintext hashes. */
  hash?: BlobHash;
  leaseAt: number;
  objectId: string;
  /** True when a local reencrypt() must overwrite an existing remote slot on retry. */
  overwriteRemote?: boolean;
  pendingPush?: boolean;
  size?: number;
  slotId?: BlobHash;
  /** All local slot IDs (across rewraps) pointing to this objectId so GC deletes every alias. */
  slotIds?: readonly BlobHash[];
  state: 'committed' | 'writing';
  version: 1;
}>;

type ResolvedSlot =
  | Readonly<{
      encrypted: false;
      payload: PlaintextSlotPayload;
      slotBytes: Uint8Array;
      slotId: BlobHash;
    }>
  | Readonly<{
      encrypted: true;
      opened: OpenedBlobSlot;
      slotBytes: Uint8Array;
      slotId: BlobHash;
    }>;

type SinglePageCache = {
  data: Uint8Array | null;
  pageIndex: number;
} | null;

const padHex8 = (value: number): string =>
  (value >>> 0).toString(16).padStart(8, '0');

const throwIfAborted = (signal?: AbortSignal): void => {
  if (signal?.aborted) {
    throw new BlobStoreError('aborted', 'Blob store operation was aborted.', {
      cause: signal.reason,
    });
  }
};

const bytesEqual = (a: Uint8Array, b: Uint8Array): boolean => {
  if (a.byteLength !== b.byteLength) return false;
  let diff = 0;

  for (let i = 0; i < a.byteLength; i += 1) {
    diff |= a[i] ^ b[i];
  }

  return diff === 0;
};

const uniqueSlotIds = (
  existing: readonly BlobHash[] | undefined,
  ...extra: Array<BlobHash | undefined>
): readonly BlobHash[] => {
  const out = new Set<BlobHash>(existing);

  for (const id of extra) {
    if (id !== undefined) out.add(id);
  }

  return Object.freeze([...out]);
};

const parsePlaintextSlot = (
  bytes: Uint8Array,
  expectedHash: BlobHash
): PlaintextSlotPayload => {
  let raw: unknown;

  try {
    raw = JSON.parse(UTF8_DECODER.decode(bytes));
  } catch (error) {
    throw new BlobStoreError(
      'corrupt-manifest',
      'Plaintext blob manifest is not valid UTF-8 JSON.',
      { cause: error }
    );
  }

  if (
    !isPlainObject(raw) ||
    raw.version !== 1 ||
    !isBlobHash(raw.hash) ||
    raw.hash !== expectedHash ||
    !isValidObjectId(raw.objectId) ||
    typeof raw.size !== 'number' ||
    !Number.isSafeInteger(raw.size) ||
    raw.size < 0 ||
    typeof raw.chunkSize !== 'number' ||
    !Number.isInteger(raw.chunkSize) ||
    raw.chunkSize < MIN_BLOB_CHUNK_BYTES ||
    raw.chunkSize > MAX_BLOB_CHUNK_BYTES ||
    typeof raw.chunkCount !== 'number' ||
    !Number.isInteger(raw.chunkCount) ||
    raw.chunkCount < 0
  ) {
    throw new BlobStoreError(
      'corrupt-manifest',
      'Plaintext blob manifest failed schema or hash validation.'
    );
  }

  const expectedChunks =
    raw.size === 0 ? 0 : Math.ceil(raw.size / raw.chunkSize);

  if (
    raw.chunkCount !== expectedChunks ||
    (raw.size === 0 && raw.hash !== EMPTY_SHA256_HEX) ||
    (raw.size > 0 && raw.hash === EMPTY_SHA256_HEX)
  ) {
    throw new BlobStoreError(
      'corrupt-manifest',
      'Plaintext blob manifest size, hash, and chunkCount are inconsistent.'
    );
  }

  return Object.freeze({
    chunkCount: raw.chunkCount,
    chunkSize: raw.chunkSize,
    hash: raw.hash,
    objectId: raw.objectId,
    size: raw.size,
    version: 1,
  });
};

const parseHeadRecord = (bytes: Uint8Array): BlobHeadRecord | null => {
  try {
    const raw: unknown = JSON.parse(UTF8_DECODER.decode(bytes));

    if (
      !isPlainObject(raw) ||
      raw.version !== 1 ||
      (raw.state !== 'writing' && raw.state !== 'committed') ||
      !isValidObjectId(raw.objectId) ||
      typeof raw.chunkSize !== 'number' ||
      typeof raw.leaseAt !== 'number' ||
      typeof raw.encrypted !== 'boolean'
    ) {
      return null;
    }

    return raw as BlobHeadRecord;
  } catch {
    return null;
  }
};

const toManifest = (resolved: ResolvedSlot): BlobManifest => {
  if (resolved.encrypted) {
    const { payload } = resolved.opened;

    return Object.freeze({
      chunkCount: payload.chunkCount,
      chunkSize: payload.chunkSize,
      encrypted: true,
      epochId: resolved.opened.epochId,
      hash: payload.hash,
      size: payload.size,
      uri: formatBlobUri(payload.hash),
      version: 1,
    });
  }

  return Object.freeze({
    chunkCount: resolved.payload.chunkCount,
    chunkSize: resolved.payload.chunkSize,
    encrypted: false,
    hash: resolved.payload.hash,
    size: resolved.payload.size,
    uri: formatBlobUri(resolved.payload.hash),
    version: 1,
  });
};

const validateRangeBounds = (
  range: BlobByteRange
): Readonly<{ end?: number; start: number }> => {
  if (
    typeof range.start !== 'number' ||
    !Number.isSafeInteger(range.start) ||
    range.start < 0
  ) {
    throw new BlobStoreError(
      'invalid-range',
      `Range start must be a non-negative safe integer; received ${String(range.start)}.`
    );
  }
  if (
    range.end !== undefined &&
    (typeof range.end !== 'number' ||
      !Number.isSafeInteger(range.end) ||
      range.end < range.start)
  ) {
    throw new BlobStoreError(
      'invalid-range',
      `Range end must be a safe integer >= start (${range.start}); received ${String(range.end)}.`
    );
  }

  return range;
};

const isReadableStreamLike = (
  source: AsyncIterable<Uint8Array> | ReadableStream<Uint8Array>
): source is ReadableStream<Uint8Array> =>
  'getReader' in source && typeof source.getReader === 'function';

const toAsyncIterable = (
  source: AsyncIterable<Uint8Array> | ReadableStream<Uint8Array> | Uint8Array
): AsyncIterable<Uint8Array> => {
  if (source instanceof Uint8Array) {
    return {
      [Symbol.asyncIterator]() {
        let done = source.byteLength === 0;

        return {
          next: () => {
            if (done) {
              return Promise.resolve({ done: true as const, value: undefined });
            }
            done = true;

            return Promise.resolve({ done: false as const, value: source });
          },
        };
      },
    };
  }
  if (isReadableStreamLike(source)) {
    const reader = source.getReader();

    return {
      async *[Symbol.asyncIterator]() {
        try {
          while (true) {
            const next = await reader.read();

            if (next.done) break;
            if (next.value.byteLength > 0) yield next.value;
          }
        } finally {
          reader.releaseLock();
        }
      },
    };
  }

  return source;
};

/** Creates a content-addressed chunked `BlobStore` over `#7` `StorageAdapter`. */
export const createBlobStore = (options: CreateBlobStoreOptions): BlobStore => {
  const { authorizeEgress, e2ee, locks, maxBlobBytes, remote, storage } =
    options;
  const namespace = options.namespace ?? 'blobs';
  const chunkSize = options.chunkSize ?? DEFAULT_BLOB_CHUNK_BYTES;
  const now = options.now ?? (() => Date.now());

  if (typeof namespace !== 'string' || namespace.length === 0) {
    throw new BlobStoreError(
      'invalid-argument',
      'BlobStore namespace must be a non-empty string.'
    );
  }
  if (
    !Number.isInteger(chunkSize) ||
    chunkSize < MIN_BLOB_CHUNK_BYTES ||
    chunkSize > MAX_BLOB_CHUNK_BYTES
  ) {
    throw new BlobStoreError(
      'invalid-argument',
      `chunkSize must be an integer in [${MIN_BLOB_CHUNK_BYTES}, ${MAX_BLOB_CHUNK_BYTES}].`
    );
  }
  if (
    maxBlobBytes !== undefined &&
    (!Number.isSafeInteger(maxBlobBytes) || maxBlobBytes < 0)
  ) {
    throw new BlobStoreError(
      'invalid-argument',
      'maxBlobBytes must be a non-negative safe integer.'
    );
  }

  let destroyed = false;

  const assertAlive = (): void => {
    if (destroyed) {
      throw new BlobStoreError('destroyed', 'BlobStore has been destroyed.');
    }
  };

  const assertValidUri = (uri: BlobUri): BlobHash => {
    if (!isBlobUri(uri)) {
      throw new BlobStoreError(
        'invalid-argument',
        `Expected canonical blob:<64-hex> URI; received ${JSON.stringify(uri)}.`
      );
    }

    return blobHashFromUri(uri);
  };

  const headKey = (objectId: string): StorageKey => [
    namespace,
    'heads',
    objectId,
  ];
  const headsPrefix = (): StorageKey => [namespace, 'heads'];
  const objectPrefix = (objectId: string): StorageKey => [
    namespace,
    'obj',
    objectId,
  ];
  const chunkKey = (objectId: string, chunkIndex: number): StorageKey => [
    namespace,
    'obj',
    objectId,
    'c',
    padHex8(chunkIndex),
  ];
  const indexPageKey = (objectId: string, pageIndex: number): StorageKey => [
    namespace,
    'obj',
    objectId,
    'i',
    padHex8(pageIndex),
  ];
  const slotKey = (slotId: BlobHash): StorageKey => [namespace, 'slot', slotId];
  const complianceLedgerPrefix = (): StorageKey => [
    namespace,
    'compliance',
    'ledger',
  ];
  const complianceLedgerKey = (seq: number): StorageKey => [
    namespace,
    'compliance',
    'ledger',
    String(seq).padStart(10, '0'),
  ];
  const shreddedUriKey = (hash: BlobHash): StorageKey => [
    namespace,
    'compliance',
    'shredded-uri',
    hash,
  ];
  const shreddedSlotKey = (slotId: BlobHash): StorageKey => [
    namespace,
    'compliance',
    'shredded-slot',
    slotId,
  ];

  const configuredHoldTrustRoots = options.holdTrustRoots
    ? [...options.holdTrustRoots]
    : undefined;
  const allowLocalComplianceExpiry =
    options.allowLocalComplianceExpiry ?? false;

  const loadComplianceEntries = async (): Promise<ComplianceLedgerEntry[]> => {
    const chunks = await storage.loadRange(complianceLedgerPrefix());
    const loaded: Array<
      Readonly<{ entry: ComplianceLedgerEntry; seq: number }>
    > = [];

    for (const chunk of chunks) {
      try {
        const parsed: unknown = JSON.parse(UTF8_DECODER.decode(chunk.data));
        const seq = Number.parseInt(chunk.key.at(-1) ?? '0', 10);

        if (isPlainObject(parsed) && typeof parsed.kind === 'string') {
          loaded.push({
            entry: parsed as unknown as ComplianceLedgerEntry,
            seq: Number.isFinite(seq) ? seq : 0,
          });
        }
      } catch {
        // Ignore corrupt compliance entries.
      }
    }
    loaded.sort((a, b) => a.seq - b.seq);

    return loaded.map((item) => item.entry);
  };

  const isUriOrSlotShredded = async (
    hash: BlobHash,
    slotId?: BlobHash
  ): Promise<boolean> => {
    if ((await storage.load(shreddedUriKey(hash))) !== null) return true;
    if (
      slotId !== undefined &&
      (await storage.load(shreddedSlotKey(slotId))) !== null
    ) {
      return true;
    }

    return false;
  };

  const assertNotShredded = async (
    uri: BlobUri,
    hash: BlobHash,
    slotId?: BlobHash
  ): Promise<void> => {
    if (await isUriOrSlotShredded(hash, slotId)) {
      throw new BlobStoreError(
        'crypto-shredded',
        `Blob ${uri} has been cryptographically shredded and cannot be read or resurrected.`
      );
    }
  };

  const writeHead = async (head: BlobHeadRecord): Promise<void> => {
    await storage.save(
      headKey(head.objectId),
      UTF8_ENCODER.encode(JSON.stringify(head))
    );
  };

  const readHead = async (objectId: string): Promise<BlobHeadRecord | null> => {
    const bytes = await storage.load(headKey(objectId));

    return bytes ? parseHeadRecord(bytes) : null;
  };

  const bumpCommittedHeadLease = async (objectId: string): Promise<boolean> => {
    const head = await readHead(objectId);

    if (!head || head.state !== 'committed') return false;
    await writeHead({ ...head, leaseAt: now() });

    return true;
  };

  const localLockTails = new Map<string, Promise<void>>();

  const withLocalLock = async <T>(
    lockName: string,
    signal: AbortSignal | undefined,
    fn: () => Promise<T>
  ): Promise<T> => {
    throwIfAborted(signal);
    const prev = localLockTails.get(lockName);
    let releaseCurrent: (() => void) | undefined;
    const current = new Promise<void>((resolve) => {
      releaseCurrent = resolve;
    });
    const tail = prev ? prev.then(() => current) : current;

    localLockTails.set(lockName, tail);

    const releaseAndClean = (): void => {
      releaseCurrent?.();
      if (localLockTails.get(lockName) === tail) {
        localLockTails.delete(lockName);
      }
    };

    if (prev) {
      try {
        if (signal) {
          await new Promise<void>((resolve, reject) => {
            if (signal.aborted) {
              reject(
                new BlobStoreError(
                  'aborted',
                  'Blob store operation was aborted.'
                )
              );

              return;
            }
            const onAbort = (): void => {
              reject(
                new BlobStoreError(
                  'aborted',
                  'Blob store operation was aborted.'
                )
              );
            };

            signal.addEventListener('abort', onAbort, { once: true });
            void prev.then(() => {
              signal.removeEventListener('abort', onAbort);
              resolve();
            });
          });
        } else {
          await prev;
        }
      } catch (error) {
        releaseAndClean();
        throw error;
      }
    }

    try {
      throwIfAborted(signal);

      return await fn();
    } finally {
      releaseAndClean();
    }
  };

  const withLock = async <T>(
    lockName: string,
    signal: AbortSignal | undefined,
    fn: () => Promise<T>
  ): Promise<T> =>
    withLocalLock(lockName, signal, async () => {
      if (!locks) return fn();
      const controller = new AbortController();
      const onAbort = () => controller.abort(signal?.reason);

      if (signal) {
        if (signal.aborted) {
          throwIfAborted(signal);
        }
        signal.addEventListener('abort', onAbort, { once: true });
      }
      const release = await locks.hold(
        `workspace-blobs:${namespace}:${lockName}`,
        controller.signal
      );

      if (signal) {
        signal.removeEventListener('abort', onAbort);
      }
      if (!release) {
        throwIfAborted(signal);

        return fn();
      }
      try {
        return await fn();
      } finally {
        release();
      }
    });

  const assertEgressAllowed = async (uri: BlobUri): Promise<void> => {
    if (!authorizeEgress) return;
    const allowed = await authorizeEgress(uri);

    if (!allowed) {
      throw new BlobStoreError(
        'egress-denied',
        `Egress denied for blob ${uri} by authorizeEgress policy.`
      );
    }
  };

  const requireWriteRole = (
    config: BlobE2eeConfig,
    verifiedGraph: VerifiedKeyEpochGraph,
    epochRecord: KeyEpochRecord
  ): void => {
    if (verifiedGraph.excludedEpochIds.has(epochRecord.epochId)) {
      throw new BlobStoreError(
        'unauthorized-writer',
        `Epoch ${epochRecord.epochId} is excluded by causal authority.`
      );
    }

    const convergedWriter = verifiedGraph.convergedMembers.find(
      (m) => m.deviceId === config.identity.deviceId
    );

    if (
      !convergedWriter ||
      (convergedWriter.role !== 'admin' && convergedWriter.role !== 'edit')
    ) {
      throw new BlobStoreError(
        'unauthorized-writer',
        `Device ${config.identity.deviceId} lacks write role in the converged key epoch graph.`
      );
    }

    const members = verifiedGraph.membersByEpochId.get(epochRecord.epochId);
    const member = members?.find(
      (m) => m.deviceId === config.identity.deviceId
    );

    if (!member || (member.role !== 'admin' && member.role !== 'edit')) {
      throw new BlobStoreError(
        'unauthorized-writer',
        `Device ${config.identity.deviceId} lacks write role in epoch ${epochRecord.epochId}.`
      );
    }

    const convergedIds = new Set(
      verifiedGraph.convergedMembers.map((m) => m.deviceId)
    );

    if (members?.some((m) => !convergedIds.has(m.deviceId))) {
      throw new BlobStoreError(
        'unauthorized-writer',
        `Epoch ${epochRecord.epochId} includes a device revoked in the converged key epoch graph; merge epochs before sealing new blobs.`
      );
    }
  };

  const resolveActiveEpochWithKey = async (
    config: BlobE2eeConfig,
    targetEpochId?: KeyEpochId
  ): Promise<
    Readonly<{
      epochKey: CryptoKey;
      epochRecord: KeyEpochRecord;
      verifiedGraph: VerifiedKeyEpochGraph;
    }>
  > => {
    const verifiedGraph = await verifyBlobEpochGraph(config);
    const desiredId = targetEpochId ?? config.activeEpoch().epochId;
    const epochRecord = verifiedGraph.epochs.find(
      (e) => e.epochId === desiredId
    );

    if (!epochRecord) {
      throw new BlobStoreError(
        'key-unavailable',
        `Key epoch ${desiredId} is not part of the verified graph for (${config.spaceId}, ${config.domainId}).`
      );
    }
    if (verifiedGraph.excludedEpochIds.has(epochRecord.epochId)) {
      throw new BlobStoreError(
        'unauthorized-writer',
        `Key epoch ${desiredId} is excluded by causal authority.`
      );
    }
    const epochKey = await resolveBlobEpochKey(
      config,
      epochRecord,
      verifiedGraph
    );

    if (!epochKey) {
      throw new BlobStoreError(
        'key-unavailable',
        `Epoch key for ${epochRecord.epochId} is unavailable on this device.`
      );
    }

    return Object.freeze({ epochKey, epochRecord, verifiedGraph });
  };

  /** Resolves a verified slot from local storage first, optionally falling back to remote. */
  const resolveSlot = async (
    uri: BlobUri,
    opts: Readonly<{
      fetchRemote: boolean;
      signal?: AbortSignal;
      targetEpochId?: KeyEpochId;
    }>
  ): Promise<ResolvedSlot | null> => {
    throwIfAborted(opts.signal);
    const hash = assertValidUri(uri);

    await assertNotShredded(uri, hash);

    if (!e2ee) {
      const localBytes = await storage.load(slotKey(hash));

      if (localBytes) {
        const payload = parsePlaintextSlot(localBytes, hash);

        return Object.freeze({
          encrypted: false,
          payload,
          slotBytes: localBytes,
          slotId: hash,
        });
      }
      if (!opts.fetchRemote || !remote) return null;
      await assertEgressAllowed(uri);
      throwIfAborted(opts.signal);
      const remoteBytes = await remote.getManifest(hash, {
        signal: opts.signal,
      });

      if (!remoteBytes) return null;
      const payload = parsePlaintextSlot(remoteBytes, hash);

      return Object.freeze({
        encrypted: false,
        payload,
        slotBytes: remoteBytes,
        slotId: hash,
      });
    }

    const verifiedGraph = await verifyBlobEpochGraph(e2ee);
    const orderedEpochs = verifiedGraph.epochs.filter(
      (e) => !verifiedGraph.excludedEpochIds.has(e.epochId)
    );
    const searchOrder: KeyEpochRecord[] = [];

    if (opts.targetEpochId !== undefined) {
      const exact = orderedEpochs.find((e) => e.epochId === opts.targetEpochId);

      if (exact) searchOrder.push(exact);
    } else {
      const active = e2ee.activeEpoch();
      const activeRecord = orderedEpochs.find(
        (e) => e.epochId === active.epochId
      );

      if (activeRecord) searchOrder.push(activeRecord);
      for (let i = orderedEpochs.length - 1; i >= 0; i -= 1) {
        if (orderedEpochs[i].epochId !== activeRecord?.epochId) {
          searchOrder.push(orderedEpochs[i]);
        }
      }
    }

    let sawMissingKey = false;
    const derivedCandidates: Array<{
      epochRecord: KeyEpochRecord;
      slotId: BlobHash;
    }> = [];

    for (const epochRecord of searchOrder) {
      throwIfAborted(opts.signal);
      const epochKey = await resolveBlobEpochKey(
        e2ee,
        epochRecord,
        verifiedGraph
      );

      if (!epochKey) {
        sawMissingKey = true;
        continue;
      }
      const slotId = await deriveBlobSlotId(epochKey, {
        domainId: e2ee.domainId,
        epochId: epochRecord.epochId,
        hash,
        spaceId: e2ee.spaceId,
      });

      const localBytes = await storage.load(slotKey(slotId));

      if (localBytes) {
        const opened = await openBlobSlotEnvelope({
          bytes: localBytes,
          domainId: e2ee.domainId,
          epochRecord,
          expectedHash: hash,
          identity: e2ee.identity,
          spaceId: e2ee.spaceId,
          verifiedGraph,
        });

        return Object.freeze({
          encrypted: true,
          opened,
          slotBytes: localBytes,
          slotId,
        });
      }

      derivedCandidates.push({ epochRecord, slotId });
    }

    if (opts.fetchRemote && remote && derivedCandidates.length > 0) {
      await assertEgressAllowed(uri);
      for (const candidate of derivedCandidates) {
        throwIfAborted(opts.signal);
        const remoteBytes = await remote.getManifest(candidate.slotId, {
          signal: opts.signal,
        });

        if (!remoteBytes) continue;
        const opened = await openBlobSlotEnvelope({
          bytes: remoteBytes,
          domainId: e2ee.domainId,
          epochRecord: candidate.epochRecord,
          expectedHash: hash,
          identity: e2ee.identity,
          spaceId: e2ee.spaceId,
          verifiedGraph,
        });

        return Object.freeze({
          encrypted: true,
          opened,
          slotBytes: remoteBytes,
          slotId: candidate.slotId,
        });
      }
    }

    // Only surface key-unavailable when a full (including remote) lookup could not
    // resolve any accessible epoch; local-only checks return null so sync/pull can
    // fetch a newer accessible epoch from remote cleanly.
    if (sawMissingKey && opts.fetchRemote) {
      throw new BlobStoreError(
        'key-unavailable',
        `Cannot locate or decrypt blob ${uri}: one or more key epochs are unavailable on this device.`
      );
    }

    return null;
  };

  const loadExpectedChunkHash = async (
    objectId: string,
    chunkIndex: number,
    pageRef: { current: SinglePageCache }
  ): Promise<Uint8Array | null> => {
    const pageIndex = Math.floor(chunkIndex / INDEX_PAGE_ENTRIES);
    const entryOffset = (chunkIndex % INDEX_PAGE_ENTRIES) * HASH_BYTES;

    if (pageRef.current === null || pageRef.current.pageIndex !== pageIndex) {
      const loaded = await storage.load(indexPageKey(objectId, pageIndex));

      pageRef.current = { data: loaded, pageIndex };
    }
    const page = pageRef.current.data;

    if (!page || entryOffset + HASH_BYTES > page.byteLength) return null;

    return page.subarray(entryOffset, entryOffset + HASH_BYTES);
  };

  const ensureLazyCacheHead = async (
    resolved: ResolvedSlot,
    objectId: string
  ): Promise<void> => {
    const existingHead = await readHead(objectId);

    if (existingHead) return;
    const manifest = toManifest(resolved);

    await writeHead({
      chunkCount: manifest.chunkCount,
      chunkSize: manifest.chunkSize,
      encrypted: manifest.encrypted,
      ...(manifest.epochId ? { epochId: manifest.epochId } : {}),
      ...(manifest.encrypted ? {} : { hash: manifest.hash }),
      leaseAt: now(),
      objectId,
      pendingPush: false,
      size: manifest.size,
      slotId: resolved.slotId,
      slotIds: [resolved.slotId],
      state: 'committed',
      version: 1,
    });
  };

  const fetchAndVerifyChunk = async (
    resolved: ResolvedSlot,
    uri: BlobUri,
    chunkIndex: number,
    pageRef: { current: SinglePageCache },
    opts: Readonly<{ fetchRemote: boolean; signal?: AbortSignal }>
  ): Promise<Uint8Array> => {
    throwIfAborted(opts.signal);
    const manifest = toManifest(resolved);
    const objectId = resolved.encrypted
      ? resolved.opened.payload.objectId
      : resolved.payload.objectId;
    const expectedPlainLen =
      chunkIndex < manifest.chunkCount - 1
        ? manifest.chunkSize
        : manifest.size - chunkIndex * manifest.chunkSize;

    let rawStored = await storage.load(chunkKey(objectId, chunkIndex));
    let fetchedFromRemote = false;

    if (!rawStored) {
      if (!opts.fetchRemote || !remote) {
        throw new BlobStoreError(
          'corrupt-chunk',
          `Chunk ${chunkIndex} of blob ${uri} is missing from local storage.`
        );
      }
      await assertEgressAllowed(uri);
      rawStored = await remote.getChunk(objectId, chunkIndex, {
        signal: opts.signal,
      });
      if (!rawStored) {
        throw new BlobStoreError(
          'corrupt-chunk',
          `Chunk ${chunkIndex} of blob ${uri} is missing from remote storage.`
        );
      }
      fetchedFromRemote = true;
    }

    const expectedHash = await loadExpectedChunkHash(
      objectId,
      chunkIndex,
      pageRef
    );

    if (expectedHash) {
      const actualHash = await sha256BytesFast(rawStored);

      if (!bytesEqual(actualHash, expectedHash)) {
        throw new BlobStoreError(
          'corrupt-chunk',
          `Stored chunk ${chunkIndex} of blob ${uri} failed SHA-256 integrity check.`
        );
      }
    }

    let plaintext: Uint8Array;

    if (resolved.encrypted) {
      if (!e2ee) {
        throw new BlobStoreError(
          'key-unavailable',
          'Cannot decrypt encrypted blob without E2EE configuration.'
        );
      }
      plaintext = await decryptBlobChunk(resolved.opened.contentKey, {
        chunkIndex,
        ciphertext: rawStored,
        domainId: e2ee.domainId,
        ivPrefix: resolved.opened.ivPrefix,
        objectId,
        spaceId: e2ee.spaceId,
      });
    } else {
      plaintext = rawStored;
    }

    if (plaintext.byteLength !== expectedPlainLen) {
      throw new BlobStoreError(
        'corrupt-chunk',
        `Chunk ${chunkIndex} of blob ${uri} has unexpected plaintext length (${plaintext.byteLength} !== ${expectedPlainLen}).`
      );
    }

    // Cache remotely fetched chunks ONLY when cryptographically authenticated (E2EE AEAD
    // or matching verified local index), and ensure a GC-visible head exists for the object.
    if (fetchedFromRemote && (resolved.encrypted || expectedHash !== null)) {
      await ensureLazyCacheHead(resolved, objectId);
      await storage.save(chunkKey(objectId, chunkIndex), rawStored);
    }

    return plaintext;
  };

  async function* streamResolved(
    resolved: ResolvedSlot,
    uri: BlobUri,
    start: number,
    effectiveEnd: number,
    opts: Readonly<{ fetchRemote: boolean; signal?: AbortSignal }>
  ): AsyncIterable<Uint8Array> {
    if (start === effectiveEnd) return;

    const manifest = toManifest(resolved);
    const isFullRead = start === 0 && effectiveEnd === manifest.size;
    const fullHasher = isFullRead ? createSha256Hasher() : null;
    const firstChunk = Math.floor(start / manifest.chunkSize);
    const lastChunk = Math.floor((effectiveEnd - 1) / manifest.chunkSize);
    const pageRef: { current: SinglePageCache } = { current: null };

    for (let idx = firstChunk; idx <= lastChunk; idx += 1) {
      throwIfAborted(opts.signal);
      const plainChunk = await fetchAndVerifyChunk(
        resolved,
        uri,
        idx,
        pageRef,
        opts
      );
      const chunkStartByte = idx * manifest.chunkSize;
      const sliceStart = Math.max(0, start - chunkStartByte);
      const sliceEnd = Math.min(
        plainChunk.byteLength,
        effectiveEnd - chunkStartByte
      );
      const piece =
        sliceStart === 0 && sliceEnd === plainChunk.byteLength
          ? plainChunk
          : plainChunk.subarray(sliceStart, sliceEnd);

      if (fullHasher) {
        fullHasher.update(piece);
        if (idx === lastChunk) {
          const actualDigest = fullHasher.digestHex();

          if (actualDigest !== manifest.hash) {
            throw new BlobStoreError(
              'corrupt-chunk',
              `Reassembled blob ${uri} failed whole-blob SHA-256 verification.`
            );
          }
        }
      }
      yield piece;
    }
  }

  const openWriteInternal = async (
    writeOptions: BlobWriteOptions = {},
    overrideTargetEpochId?: KeyEpochId,
    overwriteRemote = false
  ): Promise<BlobWriteStream> => {
    assertAlive();
    throwIfAborted(writeOptions.signal);

    const effectiveMaxBytes =
      writeOptions.maxBytes !== undefined && maxBlobBytes !== undefined
        ? Math.min(writeOptions.maxBytes, maxBlobBytes)
        : (writeOptions.maxBytes ?? maxBlobBytes);

    if (
      effectiveMaxBytes !== undefined &&
      (!Number.isSafeInteger(effectiveMaxBytes) || effectiveMaxBytes < 0)
    ) {
      throw new BlobStoreError(
        'invalid-argument',
        'maxBytes must be a non-negative safe integer.'
      );
    }

    let e2eeSession: Readonly<{
      contentKey: CryptoKey;
      contentKeyRaw: Uint8Array;
      epochKey: CryptoKey;
      epochRecord: KeyEpochRecord;
      ivPrefix: Uint8Array;
      objectId: string;
      verifiedGraph: VerifiedKeyEpochGraph;
    }> | null = null;
    let objectId: string;

    if (e2ee) {
      const { epochKey, epochRecord, verifiedGraph } =
        await resolveActiveEpochWithKey(e2ee, overrideTargetEpochId);

      requireWriteRole(e2ee, verifiedGraph, epochRecord);
      const mat = await generateObjectCrypto();

      ({ objectId } = mat);
      e2eeSession = Object.freeze({
        contentKey: mat.contentKey,
        contentKeyRaw: mat.contentKeyRaw,
        epochKey,
        epochRecord,
        ivPrefix: mat.ivPrefix,
        objectId: mat.objectId,
        verifiedGraph,
      });
    } else {
      objectId = generateObjectId();
    }

    let lastLeaseRefreshAt = now();
    let lastLeaseRefreshChunk = 0;

    await writeHead({
      chunkSize,
      encrypted: e2ee !== undefined,
      ...(e2eeSession ? { epochId: e2eeSession.epochRecord.epochId } : {}),
      leaseAt: lastLeaseRefreshAt,
      objectId,
      state: 'writing',
      version: 1,
    });

    const hasher = createSha256Hasher();
    const pendingBuf = new Uint8Array(chunkSize);
    let pendingLen = 0;
    let bytesWritten = 0;
    let chunksWritten = 0;
    let state: 'busy' | 'closed' | 'open' | 'poisoned' = 'open';
    let abortRequested = false;
    let activeOp: Promise<void> | null = null;
    let currentPageIndex = 0;
    let currentPageBytes = new Uint8Array(INDEX_PAGE_ENTRIES * HASH_BYTES);
    let currentPageCount = 0;

    const cleanupObject = async (): Promise<void> => {
      await storage.removeRange(objectPrefix(objectId));
      await storage.remove(headKey(objectId));
    };

    const refreshWritingLeaseIfDue = async (force = false): Promise<void> => {
      const currentTime = now();

      if (
        !force &&
        chunksWritten - lastLeaseRefreshChunk < LEASE_REFRESH_CHUNK_INTERVAL &&
        currentTime - lastLeaseRefreshAt < LEASE_REFRESH_INTERVAL_MS
      ) {
        return;
      }
      await withLock(STORE_GC_COMMIT_LOCK, writeOptions.signal, async () => {
        const liveHead = await readHead(objectId);

        if (!liveHead || liveHead.state !== 'writing') {
          await cleanupObject();
          throw new BlobStoreError(
            'aborted',
            'Blob write lease expired; reopen and retry write.'
          );
        }
        lastLeaseRefreshAt = now();
        lastLeaseRefreshChunk = chunksWritten;
        await writeHead({
          chunkSize,
          encrypted: e2ee !== undefined,
          ...(e2eeSession ? { epochId: e2eeSession.epochRecord.epochId } : {}),
          leaseAt: lastLeaseRefreshAt,
          objectId,
          state: 'writing',
          version: 1,
        });
      });
    };

    const flushIndexPage = async (): Promise<void> => {
      if (currentPageCount === 0) return;
      const slice = currentPageBytes.subarray(0, currentPageCount * HASH_BYTES);

      await storage.save(indexPageKey(objectId, currentPageIndex), slice);
      currentPageIndex += 1;
      currentPageBytes = new Uint8Array(INDEX_PAGE_ENTRIES * HASH_BYTES);
      currentPageCount = 0;
    };

    const flushChunk = async (plainChunk: Uint8Array): Promise<void> => {
      if (abortRequested) {
        throw new BlobStoreError('aborted', 'Blob write stream was aborted.');
      }
      if (chunksWritten > MAX_BLOB_CHUNK_INDEX) {
        throw new BlobStoreError(
          'max-bytes-exceeded',
          'Blob chunk count exceeds 32-bit counter limit.'
        );
      }

      const chunkIndex = chunksWritten;
      let storedBytes = plainChunk;

      if (e2ee && e2eeSession) {
        storedBytes = await encryptBlobChunk(e2eeSession.contentKey, {
          chunkIndex,
          domainId: e2ee.domainId,
          ivPrefix: e2eeSession.ivPrefix,
          objectId,
          plaintext: plainChunk,
          spaceId: e2ee.spaceId,
        });
      }

      const storedHash = await sha256BytesFast(storedBytes);

      if (abortRequested) {
        throw new BlobStoreError('aborted', 'Blob write stream was aborted.');
      }
      await storage.save(chunkKey(objectId, chunkIndex), storedBytes);

      currentPageBytes.set(storedHash, currentPageCount * HASH_BYTES);
      currentPageCount += 1;
      if (currentPageCount === INDEX_PAGE_ENTRIES) {
        await flushIndexPage();
      }

      chunksWritten += 1;
      await refreshWritingLeaseIfDue();
      writeOptions.onProgress?.(Object.freeze({ bytesWritten, chunksWritten }));
    };

    const assertWritable = (): void => {
      assertAlive();
      if (state === 'closed' || abortRequested) {
        throw new BlobStoreError(
          'already-closed',
          'BlobWriteStream is already closed.'
        );
      }
      if (state === 'poisoned') {
        throw new BlobStoreError(
          'already-closed',
          'BlobWriteStream was poisoned by a previous error; call abort() and open a new write.'
        );
      }
      if (state === 'busy') {
        throw new BlobStoreError(
          'invalid-argument',
          'Concurrent un-awaited write() or commit() calls on one BlobWriteStream are forbidden.'
        );
      }
    };

    const write = async (chunk: Uint8Array): Promise<void> => {
      assertWritable();
      if (!(chunk instanceof Uint8Array)) {
        throw new BlobStoreError(
          'invalid-argument',
          'BlobWriteStream.write() requires a Uint8Array.'
        );
      }
      state = 'busy';
      const op = (async () => {
        try {
          throwIfAborted(writeOptions.signal);
          if (abortRequested) {
            throw new BlobStoreError(
              'aborted',
              'Blob write stream was aborted.'
            );
          }
          if (chunk.byteLength === 0) {
            await refreshWritingLeaseIfDue();

            return;
          }
          if (
            effectiveMaxBytes !== undefined &&
            bytesWritten + chunk.byteLength > effectiveMaxBytes
          ) {
            throw new BlobStoreError(
              'max-bytes-exceeded',
              `Blob write (${bytesWritten + chunk.byteLength} bytes) exceeds limit (${effectiveMaxBytes} bytes).`
            );
          }

          hasher.update(chunk);
          bytesWritten += chunk.byteLength;

          let offset = 0;

          while (offset < chunk.byteLength) {
            throwIfAborted(writeOptions.signal);
            if (abortRequested) {
              throw new BlobStoreError(
                'aborted',
                'Blob write stream was aborted.'
              );
            }
            const space = chunkSize - pendingLen;
            const take = Math.min(space, chunk.byteLength - offset);

            pendingBuf.set(chunk.subarray(offset, offset + take), pendingLen);
            pendingLen += take;
            offset += take;

            if (pendingLen === chunkSize) {
              const fullChunk = pendingBuf.slice(0, chunkSize);

              pendingLen = 0;
              await flushChunk(fullChunk);
            }
          }
          await refreshWritingLeaseIfDue();
        } catch (error) {
          state = 'poisoned';
          throw error;
        } finally {
          if (state === 'busy' && !abortRequested) {
            state = 'open';
          }
        }
      })();

      activeOp = op.then(
        () => undefined,
        () => undefined
      );
      await op;
    };

    const isClosed = (): boolean => state === 'closed';

    const abort = async (): Promise<void> => {
      if (isClosed()) return;
      abortRequested = true;
      if (activeOp) {
        await activeOp;
      }
      if (isClosed()) return;
      state = 'closed';
      if (e2eeSession) {
        e2eeSession.contentKeyRaw.fill(0);
      }
      await cleanupObject();
    };

    const commit = async (): Promise<BlobManifest> => {
      assertWritable();
      state = 'busy';

      const op = (async (): Promise<BlobManifest> => {
        try {
          if (e2ee && e2eeSession) {
            const freshGraph = await verifyBlobEpochGraph(e2ee);

            requireWriteRole(e2ee, freshGraph, e2eeSession.epochRecord);
          }
          throwIfAborted(writeOptions.signal);
          if (abortRequested) {
            throw new BlobStoreError(
              'aborted',
              'Blob write stream was aborted.'
            );
          }
          if (pendingLen > 0) {
            const finalChunk = pendingBuf.slice(0, pendingLen);

            pendingLen = 0;
            await flushChunk(finalChunk);
          }
          await flushIndexPage();

          const hash = hasher.digestHex() as BlobHash;
          const uri = formatBlobUri(hash);

          const manifest = await withLock(
            STORE_GC_COMMIT_LOCK,
            writeOptions.signal,
            async () => {
              throwIfAborted(writeOptions.signal);
              if (abortRequested) {
                throw new BlobStoreError(
                  'aborted',
                  'Blob write stream was aborted before commit.'
                );
              }
              // Confirm our writing head survived GC before publishing the slot.
              const liveHead = await readHead(objectId);

              if (!liveHead || liveHead.state !== 'writing') {
                throw new BlobStoreError(
                  'aborted',
                  'Blob write lease expired before commit; reopen and retry write.'
                );
              }

              if (!e2ee) {
                const existingBytes = await storage.load(slotKey(hash));
                let parsedExisting: PlaintextSlotPayload | null = null;

                if (existingBytes) {
                  try {
                    parsedExisting = parsePlaintextSlot(existingBytes, hash);
                  } catch {
                    parsedExisting = null;
                  }
                }
                if (parsedExisting) {
                  const headAlive = await bumpCommittedHeadLease(
                    parsedExisting.objectId
                  );

                  if (headAlive) {
                    await cleanupObject();

                    return Object.freeze({
                      chunkCount: parsedExisting.chunkCount,
                      chunkSize: parsedExisting.chunkSize,
                      encrypted: false,
                      hash: parsedExisting.hash,
                      size: parsedExisting.size,
                      uri,
                      version: 1 as const,
                    });
                  }
                }

                const slotPayload: PlaintextSlotPayload = Object.freeze({
                  chunkCount: chunksWritten,
                  chunkSize,
                  hash,
                  objectId,
                  size: bytesWritten,
                  version: 1,
                });
                const slotBytes = UTF8_ENCODER.encode(
                  JSON.stringify(slotPayload)
                );

                // Crash-safe order: committed head (with pendingPush) BEFORE slot becomes visible.
                if (await isUriOrSlotShredded(hash, hash)) {
                  await cleanupObject();
                  throw new BlobStoreError(
                    'crypto-shredded',
                    `Blob ${uri} has been cryptographically shredded and cannot be resurrected.`
                  );
                }
                await writeHead({
                  chunkCount: chunksWritten,
                  chunkSize,
                  encrypted: false,
                  hash,
                  leaseAt: now(),
                  objectId,
                  pendingPush: true,
                  size: bytesWritten,
                  slotId: hash,
                  slotIds: [hash],
                  state: 'committed',
                  version: 1,
                });
                await storage.save(slotKey(hash), slotBytes);

                return Object.freeze({
                  chunkCount: chunksWritten,
                  chunkSize,
                  encrypted: false,
                  hash,
                  size: bytesWritten,
                  uri,
                  version: 1 as const,
                });
              }

              if (!e2eeSession) {
                throw new BlobStoreError(
                  'key-unavailable',
                  'Missing active E2EE write session.'
                );
              }
              const slotId = await deriveBlobSlotId(e2eeSession.epochKey, {
                domainId: e2ee.domainId,
                epochId: e2eeSession.epochRecord.epochId,
                hash,
                spaceId: e2ee.spaceId,
              });
              if (await isUriOrSlotShredded(hash, slotId)) {
                await cleanupObject();
                throw new BlobStoreError(
                  'crypto-shredded',
                  `Blob ${uri} has been cryptographically shredded and cannot be resurrected.`
                );
              }
              const existingBytes = await storage.load(slotKey(slotId));
              let openedExisting: OpenedBlobSlot | null = null;

              if (existingBytes && overrideTargetEpochId === undefined) {
                try {
                  openedExisting = await openBlobSlotEnvelope({
                    bytes: existingBytes,
                    domainId: e2ee.domainId,
                    epochRecord: e2eeSession.epochRecord,
                    expectedHash: hash,
                    identity: e2ee.identity,
                    spaceId: e2ee.spaceId,
                    verifiedGraph: e2eeSession.verifiedGraph,
                  });
                } catch {
                  openedExisting = null;
                }
              }
              if (openedExisting) {
                const headAlive = await bumpCommittedHeadLease(
                  openedExisting.payload.objectId
                );

                if (headAlive) {
                  await cleanupObject();

                  return Object.freeze({
                    chunkCount: openedExisting.payload.chunkCount,
                    chunkSize: openedExisting.payload.chunkSize,
                    encrypted: true,
                    epochId: openedExisting.epochId,
                    hash: openedExisting.payload.hash,
                    size: openedExisting.payload.size,
                    uri,
                    version: 1 as const,
                  });
                }
              }

              const slotPayload: EncryptedBlobSlotPayload = Object.freeze({
                chunkCount: chunksWritten,
                chunkSize,
                contentKey: toBase64Url(e2eeSession.contentKeyRaw),
                hash,
                ivPrefix: toBase64Url(e2eeSession.ivPrefix),
                objectId,
                size: bytesWritten,
                version: 1,
              });
              const envelopeBytes = await sealBlobSlotEnvelope({
                domainId: e2ee.domainId,
                epochKey: e2eeSession.epochKey,
                epochRecord: e2eeSession.epochRecord,
                identity: e2ee.identity,
                payload: slotPayload,
                spaceId: e2ee.spaceId,
              });

              await writeHead({
                chunkCount: chunksWritten,
                chunkSize,
                encrypted: true,
                epochId: e2eeSession.epochRecord.epochId,
                leaseAt: now(),
                objectId,
                ...(overwriteRemote ? { overwriteRemote: true } : {}),
                pendingPush: true,
                size: bytesWritten,
                slotId,
                slotIds: [slotId],
                state: 'committed',
                version: 1,
              });
              await storage.save(slotKey(slotId), envelopeBytes);

              return Object.freeze({
                chunkCount: chunksWritten,
                chunkSize,
                encrypted: true,
                epochId: e2eeSession.epochRecord.epochId,
                hash,
                size: bytesWritten,
                uri,
                version: 1 as const,
              });
            }
          );

          state = 'closed';
          if (e2eeSession) {
            e2eeSession.contentKeyRaw.fill(0);
          }

          return manifest;
        } catch (error) {
          state = 'poisoned';
          if (e2eeSession) {
            e2eeSession.contentKeyRaw.fill(0);
          }
          throw error;
        }
      })();

      activeOp = op.then(
        () => undefined,
        () => undefined
      );

      return await op;
    };

    return Object.freeze({
      abort,
      get bytesWritten() {
        return bytesWritten;
      },
      get chunksWritten() {
        return chunksWritten;
      },
      get closed() {
        return state === 'closed' || state === 'poisoned';
      },
      commit,
      write,
    });
  };

  const openWrite = (
    writeOptions?: BlobWriteOptions
  ): Promise<BlobWriteStream> => openWriteInternal(writeOptions);

  const put: BlobStore['put'] = async (source, writeOptions) => {
    const stream = await openWriteInternal(writeOptions);

    try {
      for await (const chunk of toAsyncIterable(source)) {
        await stream.write(chunk);
      }

      return await stream.commit();
    } catch (error) {
      await stream.abort();
      throw error;
    }
  };

  const stat: BlobStore['stat'] = async (uri, readOptions) => {
    assertAlive();
    const resolved = await resolveSlot(uri, {
      fetchRemote: readOptions?.fetchRemote ?? true,
      signal: readOptions?.signal,
    });

    return resolved ? toManifest(resolved) : null;
  };

  const openRead: BlobStore['openRead'] = (uri, readOptions) => {
    assertAlive();
    assertValidUri(uri);
    const validatedRange =
      readOptions?.range !== undefined
        ? validateRangeBounds(readOptions.range)
        : undefined;

    return {
      async *[Symbol.asyncIterator]() {
        assertAlive();
        throwIfAborted(readOptions?.signal);

        const fetchRemote = readOptions?.fetchRemote ?? true;
        const resolved = await resolveSlot(uri, {
          fetchRemote,
          signal: readOptions?.signal,
        });

        if (!resolved) {
          throw new BlobStoreError(
            'not-found',
            `Blob ${uri} was not found in local or remote storage.`
          );
        }

        const manifest = toManifest(resolved);
        const start = validatedRange?.start ?? 0;

        if (start > manifest.size) {
          throw new BlobStoreError(
            'invalid-range',
            `Range start ${start} exceeds blob size ${manifest.size}.`
          );
        }

        const effectiveEnd =
          validatedRange?.end === undefined
            ? manifest.size
            : Math.min(validatedRange.end, manifest.size);

        yield* streamResolved(resolved, uri, start, effectiveEnd, {
          fetchRemote,
          signal: readOptions?.signal,
        });
      },
    };
  };

  const read: BlobStore['read'] = async (uri, readOptions) => {
    assertAlive();
    assertValidUri(uri);
    const validatedRange =
      readOptions?.range !== undefined
        ? validateRangeBounds(readOptions.range)
        : undefined;
    const maxRead =
      readOptions?.maxBytes ?? maxBlobBytes ?? DEFAULT_MAX_READ_BYTES;

    if (!Number.isSafeInteger(maxRead) || maxRead < 0) {
      throw new BlobStoreError(
        'invalid-argument',
        'read() maxBytes must be a non-negative safe integer.'
      );
    }

    const fetchRemote = readOptions?.fetchRemote ?? true;
    const resolved = await resolveSlot(uri, {
      fetchRemote,
      signal: readOptions?.signal,
    });

    if (!resolved) return null;

    const manifest = toManifest(resolved);
    const start = validatedRange?.start ?? 0;

    if (start > manifest.size) {
      throw new BlobStoreError(
        'invalid-range',
        `Range start ${start} exceeds blob size ${manifest.size}.`
      );
    }

    const effectiveEnd =
      validatedRange?.end === undefined
        ? manifest.size
        : Math.min(validatedRange.end, manifest.size);
    const outLen = effectiveEnd - start;

    if (outLen > maxRead) {
      throw new BlobStoreError(
        'max-bytes-exceeded',
        `Requested read (${outLen} bytes) exceeds maxBytes (${maxRead} bytes); use openRead() for streaming.`
      );
    }
    if (outLen === 0) {
      return new Uint8Array(0);
    }

    const out = new Uint8Array(outLen);
    let cursor = 0;

    for await (const chunk of streamResolved(
      resolved,
      uri,
      start,
      effectiveEnd,
      {
        fetchRemote,
        signal: readOptions?.signal,
      }
    )) {
      out.set(chunk, cursor);
      cursor += chunk.byteLength;
    }

    if (cursor !== outLen) {
      throw new BlobStoreError(
        'corrupt-chunk',
        `Blob ${uri} read truncated (${cursor} !== ${outLen} bytes).`
      );
    }

    return out;
  };

  const pull: BlobStore['pull'] = async (uri, pullOptions) => {
    assertAlive();
    const hash = assertValidUri(uri);
    const signal = pullOptions?.signal;
    const mode = pullOptions?.mode ?? 'full';

    throwIfAborted(signal);
    if (!remote) {
      throw new BlobStoreError(
        'remote-unavailable',
        'Cannot pull blob without a configured BlobRemote.'
      );
    }

    const resolved = await resolveSlot(uri, { fetchRemote: true, signal });

    if (!resolved) return null;

    const manifest = toManifest(resolved);
    const objectId = resolved.encrypted
      ? resolved.opened.payload.objectId
      : resolved.payload.objectId;

    if (mode === 'manifest') {
      return manifest;
    }

    return withLock(`pull:${objectId}`, signal, async () => {
      let wasCommitted = false;
      let lastLeaseRefreshAt = now();
      let lastLeaseRefreshChunk = 0;

      // Register or renew a writing head inside STORE_GC_COMMIT_LOCK before saving chunks.
      await withLock(STORE_GC_COMMIT_LOCK, signal, async () => {
        const existingHead = await readHead(objectId);

        wasCommitted = existingHead?.state === 'committed';
        if (!wasCommitted) {
          lastLeaseRefreshAt = now();
          await writeHead({
            chunkCount: manifest.chunkCount,
            chunkSize: manifest.chunkSize,
            encrypted: manifest.encrypted,
            ...(manifest.epochId ? { epochId: manifest.epochId } : {}),
            ...(manifest.encrypted ? {} : { hash }),
            leaseAt: lastLeaseRefreshAt,
            objectId,
            pendingPush: false,
            size: manifest.size,
            slotId: resolved.slotId,
            slotIds: [resolved.slotId],
            state: 'writing',
            version: 1,
          });
        }
      });

      const refreshPullLeaseIfDue = async (chunkIdx: number): Promise<void> => {
        if (wasCommitted) return;
        const currentTime = now();

        if (
          chunkIdx - lastLeaseRefreshChunk < LEASE_REFRESH_CHUNK_INTERVAL &&
          currentTime - lastLeaseRefreshAt < LEASE_REFRESH_INTERVAL_MS
        ) {
          return;
        }
        await withLock(STORE_GC_COMMIT_LOCK, signal, async () => {
          if (await isUriOrSlotShredded(hash, resolved.slotId)) {
            await storage.removeRange(objectPrefix(objectId));
            if (!wasCommitted) {
              await storage.remove(headKey(objectId));
            }
            throw new BlobStoreError(
              'crypto-shredded',
              `Blob ${uri} was cryptographically shredded during pull; refusing slot resurrection.`
            );
          }
          const liveHead = await readHead(objectId);

          if (!liveHead || liveHead.state !== 'writing') {
            await storage.removeRange(objectPrefix(objectId));
            throw new BlobStoreError(
              'aborted',
              'Blob pull lease expired before completion; retry pull.'
            );
          }
          lastLeaseRefreshAt = now();
          lastLeaseRefreshChunk = chunkIdx;
          await writeHead({ ...liveHead, leaseAt: lastLeaseRefreshAt });
        });
      };

      const fullHasher = createSha256Hasher();
      let currentPageIndex = 0;
      let currentPageBytes = new Uint8Array(INDEX_PAGE_ENTRIES * HASH_BYTES);
      let currentPageCount = 0;

      const flushPage = async (): Promise<void> => {
        if (currentPageCount === 0) return;
        await storage.save(
          indexPageKey(objectId, currentPageIndex),
          currentPageBytes.subarray(0, currentPageCount * HASH_BYTES)
        );
        currentPageIndex += 1;
        currentPageBytes = new Uint8Array(INDEX_PAGE_ENTRIES * HASH_BYTES);
        currentPageCount = 0;
      };

      try {
        for (let idx = 0; idx < manifest.chunkCount; idx += 1) {
          throwIfAborted(signal);
          let rawStored = await storage.load(chunkKey(objectId, idx));

          if (!rawStored) {
            await assertEgressAllowed(uri);
            rawStored = await remote.getChunk(objectId, idx, { signal });
            if (!rawStored) {
              throw new BlobStoreError(
                'corrupt-chunk',
                `Remote chunk ${idx} of blob ${uri} is missing during pull.`
              );
            }
          }

          let plaintext: Uint8Array;

          if (resolved.encrypted) {
            if (!e2ee) {
              throw new BlobStoreError(
                'key-unavailable',
                'Missing E2EE config during pull.'
              );
            }
            plaintext = await decryptBlobChunk(resolved.opened.contentKey, {
              chunkIndex: idx,
              ciphertext: rawStored,
              domainId: e2ee.domainId,
              ivPrefix: resolved.opened.ivPrefix,
              objectId,
              spaceId: e2ee.spaceId,
            });
          } else {
            plaintext = rawStored;
          }

          const expectedLen =
            idx < manifest.chunkCount - 1
              ? manifest.chunkSize
              : manifest.size - idx * manifest.chunkSize;

          if (plaintext.byteLength !== expectedLen) {
            throw new BlobStoreError(
              'corrupt-chunk',
              `Pulled chunk ${idx} of blob ${uri} has unexpected byte length.`
            );
          }

          fullHasher.update(plaintext);
          const storedHash = await sha256BytesFast(rawStored);

          await storage.save(chunkKey(objectId, idx), rawStored);
          currentPageBytes.set(storedHash, currentPageCount * HASH_BYTES);
          currentPageCount += 1;
          if (currentPageCount === INDEX_PAGE_ENTRIES) {
            await flushPage();
          }
          await refreshPullLeaseIfDue(idx + 1);
        }

        if (fullHasher.digestHex() !== hash) {
          throw new BlobStoreError(
            'corrupt-chunk',
            `Pulled blob ${uri} failed whole-blob SHA-256 verification.`
          );
        }

        await flushPage();

        await withLock(STORE_GC_COMMIT_LOCK, signal, async () => {
          if (await isUriOrSlotShredded(hash, resolved.slotId)) {
            await storage.removeRange(objectPrefix(objectId));
            if (!wasCommitted) {
              await storage.remove(headKey(objectId));
            }
            throw new BlobStoreError(
              'crypto-shredded',
              `Blob ${uri} was cryptographically shredded during pull; refusing slot resurrection.`
            );
          }
          const liveHead = await readHead(objectId);

          if (!wasCommitted && (!liveHead || liveHead.state !== 'writing')) {
            await storage.removeRange(objectPrefix(objectId));
            throw new BlobStoreError(
              'aborted',
              'Blob pull lease expired before commit; retry pull.'
            );
          }

          await writeHead({
            chunkCount: manifest.chunkCount,
            chunkSize: manifest.chunkSize,
            encrypted: manifest.encrypted,
            ...(manifest.epochId ? { epochId: manifest.epochId } : {}),
            ...(manifest.encrypted ? {} : { hash }),
            leaseAt: now(),
            objectId,
            ...(liveHead?.overwriteRemote ? { overwriteRemote: true } : {}),
            // Preserve pendingPush if this object was already a local pending commit!
            pendingPush: wasCommitted ? Boolean(liveHead?.pendingPush) : false,
            size: manifest.size,
            slotId: resolved.slotId,
            slotIds: uniqueSlotIds(
              liveHead?.slotIds,
              liveHead?.slotId,
              resolved.slotId
            ),
            state: 'committed',
            version: 1,
          });
          await storage.save(slotKey(resolved.slotId), resolved.slotBytes);
        });

        return manifest;
      } catch (error) {
        if (!wasCommitted) {
          await withLock(STORE_GC_COMMIT_LOCK, undefined, async () => {
            const latestHead = await readHead(objectId);

            if (!latestHead || latestHead.state !== 'committed') {
              await storage.removeRange(objectPrefix(objectId));
              await storage.remove(headKey(objectId));
            }
          });
        }
        throw error;
      }
    });
  };

  const verifyExistingRemoteSlot = async (
    uri: BlobUri,
    slotId: BlobHash,
    expectedHash: BlobHash,
    encrypted: boolean,
    epochId: KeyEpochId | undefined,
    signal: AbortSignal | undefined
  ): Promise<void> => {
    if (!remote) return;
    const remoteSlotBytes = await remote.getManifest(slotId, { signal });

    if (!remoteSlotBytes) {
      throw new BlobStoreError(
        'corrupt-manifest',
        `Remote refused create-only manifest for ${uri} but returned no existing slot.`
      );
    }
    let remoteObjectId: string;
    let remoteChunkCount: number;

    if (encrypted && e2ee) {
      const verifiedGraph = await verifyBlobEpochGraph(e2ee);
      const epochRecord = verifiedGraph.epochs.find(
        (e) => e.epochId === epochId
      );

      if (!epochRecord) {
        throw new BlobStoreError(
          'key-unavailable',
          'Missing epoch record while verifying existing remote slot.'
        );
      }
      const openedRemote = await openBlobSlotEnvelope({
        bytes: remoteSlotBytes,
        domainId: e2ee.domainId,
        epochRecord,
        expectedHash,
        identity: e2ee.identity,
        spaceId: e2ee.spaceId,
        verifiedGraph,
      });

      remoteObjectId = openedRemote.payload.objectId;
      remoteChunkCount = openedRemote.payload.chunkCount;
    } else {
      const parsedRemote = parsePlaintextSlot(remoteSlotBytes, expectedHash);

      remoteObjectId = parsedRemote.objectId;
      remoteChunkCount = parsedRemote.chunkCount;
    }

    if (remoteChunkCount > 0 && remote.hasChunk) {
      const chunk0Exists = await remote.hasChunk(remoteObjectId, 0, {
        signal,
      });

      if (!chunk0Exists) {
        throw new BlobStoreError(
          'corrupt-chunk',
          `Existing remote slot for ${uri} references missing chunk 0.`
        );
      }
    }
  };

  const pushResolved = async (
    uri: BlobUri,
    resolved: ResolvedSlot,
    opts: Readonly<{ ifAbsent: boolean; signal?: AbortSignal }>
  ): Promise<BlobPushResult> => {
    if (!remote) {
      throw new BlobStoreError(
        'remote-unavailable',
        'Cannot push blob without a configured BlobRemote.'
      );
    }

    const manifest = toManifest(resolved);
    const objectId = resolved.encrypted
      ? resolved.opened.payload.objectId
      : resolved.payload.objectId;

    let chunksUploaded = 0;
    let chunksSkipped = 0;

    for (let idx = 0; idx < manifest.chunkCount; idx += 1) {
      throwIfAborted(opts.signal);
      const alreadyRemote = remote.hasChunk
        ? await remote.hasChunk(objectId, idx, { signal: opts.signal })
        : false;

      if (alreadyRemote) {
        chunksSkipped += 1;
        continue;
      }

      const storedBytes = await storage.load(chunkKey(objectId, idx));

      if (!storedBytes) {
        throw new BlobStoreError(
          'corrupt-chunk',
          `Local chunk ${idx} of blob ${uri} is missing during push.`
        );
      }
      await remote.putChunk(objectId, idx, storedBytes, {
        signal: opts.signal,
      });
      chunksUploaded += 1;
    }

    throwIfAborted(opts.signal);
    const [manifestUploaded, head] = await Promise.all([
      remote.putManifest(resolved.slotId, resolved.slotBytes, {
        ifAbsent: opts.ifAbsent,
        signal: opts.signal,
      }),
      readHead(objectId),
    ]);

    if (!manifestUploaded && opts.ifAbsent) {
      await verifyExistingRemoteSlot(
        uri,
        resolved.slotId,
        manifest.hash,
        resolved.encrypted,
        resolved.encrypted ? resolved.opened.epochId : undefined,
        opts.signal
      );
    }

    // Only clear pendingPush/overwriteRemote when the remote actually accepted the write
    // (or verified an existing create-only slot). Never drop retry state when an overwrite failed.
    if (head && head.pendingPush && (manifestUploaded || opts.ifAbsent)) {
      const { overwriteRemote: _cleared, ...restHead } = head;

      await writeHead({ ...restHead, leaseAt: now(), pendingPush: false });
    }

    return Object.freeze({
      chunksSkipped,
      chunksUploaded,
      manifestUploaded,
      slotId: resolved.slotId,
      uri,
    });
  };

  const push: BlobStore['push'] = async (uri, pushOptions) => {
    assertAlive();
    assertValidUri(uri);
    const signal = pushOptions?.signal;

    throwIfAborted(signal);
    if (!remote) {
      throw new BlobStoreError(
        'remote-unavailable',
        'Cannot push blob without a configured BlobRemote.'
      );
    }

    await assertEgressAllowed(uri);

    const resolved = await resolveSlot(uri, { fetchRemote: false, signal });

    if (!resolved) {
      throw new BlobStoreError(
        'not-found',
        `Blob ${uri} does not exist in local storage to push.`
      );
    }

    if (resolved.encrypted && e2ee) {
      const freshGraph = await verifyBlobEpochGraph(e2ee);
      const targetEpoch = freshGraph.epochs.find(
        (ep) => ep.epochId === resolved.opened.epochId
      );

      if (!targetEpoch) {
        throw new BlobStoreError(
          'unauthorized-writer',
          `Epoch ${resolved.opened.epochId} is absent from the verified key epoch graph.`
        );
      }
      requireWriteRole(e2ee, freshGraph, targetEpoch);
    }

    const resolvedObjectId = resolved.encrypted
      ? resolved.opened.payload.objectId
      : resolved.payload.objectId;
    const localHead = await readHead(resolvedObjectId);

    return pushResolved(uri, resolved, {
      ifAbsent: !localHead?.overwriteRemote,
      signal,
    });
  };

  const sync: BlobStore['sync'] = async (syncOptions = {}) => {
    assertAlive();
    const { signal } = syncOptions;

    throwIfAborted(signal);
    if (!remote) {
      throw new BlobStoreError(
        'remote-unavailable',
        'Cannot sync blobs without a configured BlobRemote.'
      );
    }

    const pushed: BlobPushResult[] = [];
    const pulled: BlobUri[] = [];
    const failed: BlobSyncFailure[] = [];

    const pushSet = new Set<BlobUri>();

    if (syncOptions.pushRefs !== undefined) {
      for (const ref of syncOptions.pushRefs) {
        assertValidUri(ref);
        pushSet.add(ref);
      }
    } else {
      const headChunks = await storage.loadRange(headsPrefix());

      for (const chunk of headChunks) {
        const head = parseHeadRecord(chunk.data);

        if (!head || head.state !== 'committed' || !head.pendingPush) continue;
        if (!head.encrypted && head.hash) {
          pushSet.add(formatBlobUri(head.hash));
        } else if (head.encrypted && head.slotId && e2ee) {
          const slotBytes = await storage.load(slotKey(head.slotId));

          if (!slotBytes) continue;
          try {
            const verifiedGraph = await verifyBlobEpochGraph(e2ee);

            if (
              head.epochId &&
              verifiedGraph.excludedEpochIds.has(head.epochId)
            ) {
              continue;
            }
            const ancestorGraph = head.epochId
              ? await verifyBlobAncestorGraph(
                  verifiedGraph,
                  head.epochId,
                  e2ee.spaceId,
                  e2ee.domainId
                )
              : verifiedGraph;
            const envelope: unknown = JSON.parse(
              UTF8_DECODER.decode(slotBytes)
            );

            if (!isPlainObject(envelope)) continue;
            const opened = await decryptEnvelope({
              envelope: envelope as EncryptedEnvelope,
              expectedDocId: e2ee.domainId,
              expectedSpaceId: e2ee.spaceId,
              identity: e2ee.identity,
              verifiedGraph: ancestorGraph,
            });

            if (!opened.ok) continue;
            const payload: unknown = JSON.parse(
              UTF8_DECODER.decode(opened.plaintext)
            );

            if (isPlainObject(payload) && isBlobHash(payload.hash)) {
              pushSet.add(formatBlobUri(payload.hash));
            }
          } catch {
            // Skip unreadable heads in automatic pending discovery.
          }
        }
      }
    }

    for (const uri of pushSet) {
      throwIfAborted(signal);
      try {
        if (syncOptions.skipSynced) {
          const local = await resolveSlot(uri, { fetchRemote: false, signal });

          if (local) {
            const objectId = local.encrypted
              ? local.opened.payload.objectId
              : local.payload.objectId;
            const head = await readHead(objectId);

            if (head && head.state === 'committed' && !head.pendingPush) {
              continue;
            }
          }
        }
        pushed.push(await push(uri, { signal }));
      } catch (error) {
        if (error instanceof BlobStoreError && error.code === 'aborted') {
          throw error;
        }
        failed.push(
          Object.freeze({
            code:
              error instanceof BlobStoreError
                ? error.code
                : 'remote-unavailable',
            message: error instanceof Error ? error.message : String(error),
            operation: 'push',
            uri,
          })
        );
      }
    }

    if (syncOptions.pullRefs !== undefined) {
      const seenPull = new Set<BlobUri>();

      for (const uri of syncOptions.pullRefs) {
        assertValidUri(uri);
        if (seenPull.has(uri)) continue;
        seenPull.add(uri);
        throwIfAborted(signal);
        try {
          const local = await resolveSlot(uri, { fetchRemote: false, signal });

          if (local) continue;
          const result = await pull(uri, { mode: 'full', signal });

          if (result) pulled.push(uri);
        } catch (error) {
          if (error instanceof BlobStoreError && error.code === 'aborted') {
            throw error;
          }
          failed.push(
            Object.freeze({
              code:
                error instanceof BlobStoreError
                  ? error.code
                  : 'remote-unavailable',
              message: error instanceof Error ? error.message : String(error),
              operation: 'pull',
              uri,
            })
          );
        }
      }
    }

    return Object.freeze({
      failed: Object.freeze(failed),
      pulled: Object.freeze(pulled),
      pushed: Object.freeze(pushed),
    });
  };

  const rewrap: BlobStore['rewrap'] = async (uri, targetEpochId, opts) => {
    assertAlive();
    const hash = assertValidUri(uri);
    const signal = opts?.signal;

    throwIfAborted(signal);
    if (!e2ee) {
      throw new BlobStoreError(
        'invalid-argument',
        'rewrap() is only available when E2EE is configured.'
      );
    }
    const {
      epochKey: targetKey,
      epochRecord: targetEpoch,
      verifiedGraph,
    } = await resolveActiveEpochWithKey(e2ee, targetEpochId);

    requireWriteRole(e2ee, verifiedGraph, targetEpoch);

    const existing = await resolveSlot(uri, { fetchRemote: true, signal });

    if (!existing || !existing.encrypted) {
      throw new BlobStoreError(
        'not-found',
        `Blob ${uri} was not found for epoch rewrap.`
      );
    }

    const [newSlotId, newEnvelopeBytes] = await Promise.all([
      deriveBlobSlotId(targetKey, {
        domainId: e2ee.domainId,
        epochId: targetEpoch.epochId,
        hash,
        spaceId: e2ee.spaceId,
      }),
      sealBlobSlotEnvelope({
        domainId: e2ee.domainId,
        epochKey: targetKey,
        epochRecord: targetEpoch,
        identity: e2ee.identity,
        payload: existing.opened.payload,
        spaceId: e2ee.spaceId,
      }),
    ]);

    if (remote) {
      await assertEgressAllowed(uri);
    }

    const { objectId } = existing.opened.payload;
    const prevHead = await readHead(objectId);
    const hasLocalObject = prevHead?.state === 'committed';

    if (remote) {
      // Only upload chunks when a local object is still pendingPush; already-pushed local
      // objects and remote-only objects perform O(1) slot-only rewrap with zero chunk round trips.
      if (hasLocalObject && prevHead.pendingPush) {
        for (let idx = 0; idx < existing.opened.payload.chunkCount; idx += 1) {
          throwIfAborted(signal);
          const alreadyRemote = remote.hasChunk
            ? await remote.hasChunk(objectId, idx, { signal })
            : false;

          if (alreadyRemote) continue;
          const localChunk = await storage.load(chunkKey(objectId, idx));

          if (!localChunk) {
            throw new BlobStoreError(
              'corrupt-chunk',
              `Cannot rewrap blob ${uri}: chunk ${idx} is missing locally and on remote.`
            );
          }
          await remote.putChunk(objectId, idx, localChunk, { signal });
        }
      }
      const manifestUploaded = await remote.putManifest(
        newSlotId,
        newEnvelopeBytes,
        {
          ifAbsent: true,
          signal,
        }
      );

      if (!manifestUploaded) {
        await verifyExistingRemoteSlot(
          uri,
          newSlotId,
          hash,
          true,
          targetEpoch.epochId,
          signal
        );
      }
    } else if (!hasLocalObject) {
      throw new BlobStoreError(
        'corrupt-chunk',
        `Cannot rewrap blob ${uri} without local object chunks or a configured BlobRemote.`
      );
    }

    // Only persist a local slot and head when the object actually resides locally; never
    // fabricate a chunkless local slot for a remote-only rewrap.
    if (hasLocalObject) {
      const mergedSlotIds = uniqueSlotIds(
        prevHead.slotIds,
        prevHead.slotId,
        existing.slotId,
        newSlotId
      );

      await writeHead({
        chunkCount: existing.opened.payload.chunkCount,
        chunkSize: existing.opened.payload.chunkSize,
        encrypted: true,
        epochId: targetEpoch.epochId,
        leaseAt: now(),
        objectId,
        pendingPush: !remote,
        size: existing.opened.payload.size,
        slotId: newSlotId,
        slotIds: mergedSlotIds,
        state: 'committed',
        version: 1,
      });
      await storage.save(slotKey(newSlotId), newEnvelopeBytes);
    }

    return Object.freeze({
      chunkCount: existing.opened.payload.chunkCount,
      chunkSize: existing.opened.payload.chunkSize,
      encrypted: true,
      epochId: targetEpoch.epochId,
      hash,
      size: existing.opened.payload.size,
      uri,
      version: 1,
    });
  };

  const reencrypt: BlobStore['reencrypt'] = async (
    uri,
    targetEpochId,
    opts
  ) => {
    assertAlive();
    assertValidUri(uri);
    const signal = opts?.signal;

    throwIfAborted(signal);
    if (!e2ee) {
      throw new BlobStoreError(
        'invalid-argument',
        'reencrypt() is only available when E2EE is configured.'
      );
    }

    const existing = await resolveSlot(uri, { fetchRemote: true, signal });

    if (!existing || !existing.encrypted) {
      throw new BlobStoreError(
        'not-found',
        `Blob ${uri} was not found for reencryption.`
      );
    }

    if (remote) {
      await assertEgressAllowed(uri);
    }

    const oldObjectId = existing.opened.payload.objectId;
    const oldHead = await readHead(oldObjectId);
    const oldSlotIds = uniqueSlotIds(
      oldHead?.slotIds,
      oldHead?.slotId,
      existing.slotId
    );

    // Stream plaintext chunks into a brand-new objectId + contentKey + ivPrefix under targetEpochId.
    const stream = await openWriteInternal({ signal }, targetEpochId, true);

    try {
      for await (const chunk of streamResolved(
        existing,
        uri,
        0,
        existing.opened.payload.size,
        { fetchRemote: true, signal }
      )) {
        await stream.write(chunk);
      }
      const nextManifest = await stream.commit();

      const targetSlot = await resolveSlot(uri, {
        fetchRemote: false,
        signal,
        targetEpochId,
      });

      if (!targetSlot) {
        throw new BlobStoreError(
          'corrupt-manifest',
          `Reencrypted slot for ${uri} under epoch ${targetEpochId} could not be read back.`
        );
      }

      if (remote) {
        // Intentional re-key replaces any existing remote slot at targetSlotId.
        const pushRes = await pushResolved(uri, targetSlot, {
          ifAbsent: false,
          signal,
        });

        if (!pushRes.manifestUploaded) {
          throw new BlobStoreError(
            'remote-unavailable',
            `Remote refused manifest update while reencrypting ${uri}.`
          );
        }
      }

      // Remove old local slots FIRST (except targetSlotId), then chunks, then old head.
      for (const oldSlotId of oldSlotIds) {
        if (oldSlotId !== targetSlot.slotId) {
          await storage.remove(slotKey(oldSlotId));
        }
      }
      await storage.removeRange(objectPrefix(oldObjectId));
      await storage.remove(headKey(oldObjectId));

      return nextManifest;
    } catch (error) {
      await stream.abort();
      throw error;
    }
  };

  const collectGarbage: BlobStore['collectGarbage'] = async (gcOptions) => {
    assertAlive();
    const gracePeriodMs = gcOptions.gracePeriodMs ?? DEFAULT_GC_GRACE_MS;

    if (!Number.isFinite(gracePeriodMs) || gracePeriodMs < 0) {
      throw new BlobStoreError(
        'invalid-argument',
        'gracePeriodMs must be a non-negative finite number.'
      );
    }

    const liveSet = new Set<BlobUri>();

    for (const ref of gcOptions.liveRefs) {
      assertValidUri(ref);
      liveSet.add(ref);
    }

    const gcNow = (gcOptions.now ?? now)();

    return withLock(
      STORE_GC_COMMIT_LOCK,
      undefined,
      async (): Promise<BlobGcReport> => {
        const complianceEntries = await loadComplianceEntries();
        const complianceHighWater = complianceEntries.reduce(
          (max, e) => Math.max(max, complianceEntryTimestamp(e)),
          0
        );
        const holdEvalNow = Math.max(complianceHighWater, gcNow);
        const holdStates = materializeHoldStates(complianceEntries);
        const activeHolds = [...holdStates.values()]
          .filter((state) => {
            if (state.release) return false;
            if (state.latest.retainUntil !== 'indefinite') {
              const canExpire =
                state.latest.mode !== 'compliance' ||
                allowLocalComplianceExpiry;

              if (canExpire && holdEvalNow >= state.latest.retainUntil) {
                return false;
              }
            }

            return true;
          })
          .map((state) => state.latest);
        const failClosedHoldAll = activeHolds.some(
          (hold) =>
            hold.scope.workspaceId !== undefined ||
            (hold.scope.docIds !== undefined &&
              hold.scope.docIds.length > 0 &&
              gcOptions.docHoldBlobUris === undefined)
        );
        const heldBlobUris = new Set<BlobUri>();

        for (const hold of activeHolds) {
          if (hold.scope.blobUris) {
            for (const u of hold.scope.blobUris) {
              if (isBlobUri(u)) heldBlobUris.add(u);
            }
          }
          if (hold.scope.docIds && gcOptions.docHoldBlobUris) {
            for (const docId of hold.scope.docIds) {
              const uris = gcOptions.docHoldBlobUris.get(docId);

              if (uris) {
                for (const u of uris) heldBlobUris.add(u);
              }
            }
          }
        }

        const headEntries = await storage.loadRange(headsPrefix());
        let deletedObjects = 0;
        let deletedChunks = 0;
        let keptObjects = 0;
        let skippedLegalHold = 0;
        let skippedUnreadable = 0;

        let verifiedGraph: VerifiedKeyEpochGraph | null = null;
        let orderedEpochs: readonly KeyEpochRecord[] = [];
        const liveSlotIds = new Set<BlobHash>();
        const heldSlotIds = new Set<BlobHash>();
        const epochKeyCache = new Map<KeyEpochId, CryptoKey | null>();

        if (e2ee) {
          verifiedGraph = await verifyBlobEpochGraph(e2ee);
          orderedEpochs = verifiedGraph.epochs.filter(
            (ep) => !verifiedGraph?.excludedEpochIds.has(ep.epochId)
          );
          for (const ep of orderedEpochs) {
            epochKeyCache.set(
              ep.epochId,
              await resolveBlobEpochKey(e2ee, ep, verifiedGraph)
            );
          }
          for (const uri of liveSet) {
            const hash = blobHashFromUri(uri);

            for (const ep of orderedEpochs) {
              const key = epochKeyCache.get(ep.epochId);

              if (!key) continue;
              liveSlotIds.add(
                await deriveBlobSlotId(key, {
                  domainId: e2ee.domainId,
                  epochId: ep.epochId,
                  hash,
                  spaceId: e2ee.spaceId,
                })
              );
            }
          }
          for (const uri of heldBlobUris) {
            const hash = blobHashFromUri(uri);

            for (const ep of orderedEpochs) {
              const key = epochKeyCache.get(ep.epochId);

              if (!key) continue;
              heldSlotIds.add(
                await deriveBlobSlotId(key, {
                  domainId: e2ee.domainId,
                  epochId: ep.epochId,
                  hash,
                  spaceId: e2ee.spaceId,
                })
              );
            }
          }
        }

        const verifyE2eeSlotPointsToObject = async (
          slotId: BlobHash,
          objectId: string
        ): Promise<'live' | 'match' | 'other' | 'unreadable'> => {
          if (!e2ee || !verifiedGraph) return 'unreadable';
          const slotBytes = await storage.load(slotKey(slotId));

          if (!slotBytes) return 'other';
          try {
            const envelope: unknown = JSON.parse(
              UTF8_DECODER.decode(slotBytes)
            );

            if (
              !isPlainObject(envelope) ||
              envelope.kind !== 'blob' ||
              typeof envelope.epochId !== 'string'
            ) {
              return 'unreadable';
            }
            if (
              verifiedGraph.excludedEpochIds.has(envelope.epochId as KeyEpochId)
            ) {
              return 'other';
            }
            const ancestorGraph = await verifyBlobAncestorGraph(
              verifiedGraph,
              envelope.epochId as KeyEpochId,
              e2ee.spaceId,
              e2ee.domainId
            );
            const dec = await decryptEnvelope({
              envelope: envelope as EncryptedEnvelope,
              expectedDocId: e2ee.domainId,
              expectedSpaceId: e2ee.spaceId,
              identity: e2ee.identity,
              verifiedGraph: ancestorGraph,
            });

            if (!dec.ok) return 'unreadable';
            const parsed: unknown = JSON.parse(
              UTF8_DECODER.decode(dec.plaintext)
            );

            if (!isPlainObject(parsed) || !isBlobHash(parsed.hash)) {
              return 'unreadable';
            }
            if (liveSet.has(formatBlobUri(parsed.hash))) {
              return 'live';
            }
            if (heldBlobUris.has(formatBlobUri(parsed.hash))) {
              return 'live';
            }

            return parsed.objectId === objectId ? 'match' : 'other';
          } catch {
            return 'unreadable';
          }
        };

        for (const entry of headEntries) {
          const head = parseHeadRecord(entry.data);

          if (!head) continue;

          const age = gcNow - head.leaseAt;

          if (age < gracePeriodMs) {
            keptObjects += 1;
            continue;
          }

          if (head.state === 'writing') {
            // Delete chunks BEFORE head so an interrupted GC can always reap remaining chunks.
            await storage.removeRange(objectPrefix(head.objectId));
            await storage.remove(headKey(head.objectId));
            deletedObjects += 1;
            deletedChunks += head.chunkCount ?? 0;
            continue;
          }

          if (failClosedHoldAll) {
            skippedLegalHold += 1;
            keptObjects += 1;
            continue;
          }

          const headSlotIds = uniqueSlotIds(head.slotIds, head.slotId);

          if (head.encrypted) {
            if (!e2ee || !head.epochId || headSlotIds.length === 0) {
              skippedUnreadable += 1;
              keptObjects += 1;
              continue;
            }
            const epochKey = epochKeyCache.get(head.epochId) ?? null;

            if (!epochKey) {
              skippedUnreadable += 1;
              keptObjects += 1;
              continue;
            }
            if (headSlotIds.some((id) => heldSlotIds.has(id))) {
              skippedLegalHold += 1;
              keptObjects += 1;
              continue;
            }
            if (headSlotIds.some((id) => liveSlotIds.has(id))) {
              keptObjects += 1;
              continue;
            }
            // Verify slot readability and liveness BEFORE deleting any chunks or slots (fail-closed!).
            const slotsToDelete: BlobHash[] = [];
            let unreadable = false;
            let liveByPayload = false;

            for (const candidateSlotId of headSlotIds) {
              const check = await verifyE2eeSlotPointsToObject(
                candidateSlotId,
                head.objectId
              );

              if (check === 'live') {
                liveByPayload = true;
                break;
              }
              if (check === 'unreadable') {
                unreadable = true;
                break;
              }
              if (check === 'match') {
                slotsToDelete.push(candidateSlotId);
              }
            }
            if (liveByPayload) {
              keptObjects += 1;
              continue;
            }
            if (unreadable) {
              skippedUnreadable += 1;
              keptObjects += 1;
              continue;
            }
            // Delete slots FIRST, then chunks, then head (crash-safe against both dangling slots and orphaned chunks).
            for (const deadSlotId of slotsToDelete) {
              await storage.remove(slotKey(deadSlotId));
            }
            await storage.removeRange(objectPrefix(head.objectId));
            await storage.remove(headKey(head.objectId));
            deletedObjects += 1;
            deletedChunks += head.chunkCount ?? 0;
            continue;
          }

          if (head.hash && heldBlobUris.has(formatBlobUri(head.hash))) {
            skippedLegalHold += 1;
            keptObjects += 1;
            continue;
          }
          if (head.hash && liveSet.has(formatBlobUri(head.hash))) {
            keptObjects += 1;
            continue;
          }

          // Delete slots FIRST (only if still pointing to this objectId), then chunks, then head.
          for (const candidateSlotId of headSlotIds) {
            const slotBytes = await storage.load(slotKey(candidateSlotId));

            if (slotBytes && head.hash) {
              try {
                const parsed = parsePlaintextSlot(slotBytes, head.hash);

                if (parsed.objectId === head.objectId) {
                  await storage.remove(slotKey(candidateSlotId));
                }
              } catch {
                // Corrupt plaintext slot is safe to skip here.
              }
            }
          }
          await storage.removeRange(objectPrefix(head.objectId));
          await storage.remove(headKey(head.objectId));
          deletedObjects += 1;
          deletedChunks += head.chunkCount ?? 0;
        }

        return Object.freeze({
          deletedChunks,
          deletedObjects,
          keptObjects,
          ...(skippedLegalHold > 0 ? { skippedLegalHold } : {}),
          skippedUnreadable,
        });
      }
    );
  };

  const applyHoldRecord: BlobStore['applyHoldRecord'] = async (
    record,
    _applyOptions
  ) => {
    assertAlive();

    return withLock(STORE_GC_COMMIT_LOCK, undefined, async () => {
      const entries = await loadComplianceEntries();
      const holds = materializeHoldStates(entries);
      const checked = await validateHoldTransition(
        holds.get(record.holdId),
        record,
        {
          ...(configuredHoldTrustRoots
            ? { trustRoots: configuredHoldTrustRoots }
            : {}),
        }
      );

      if (!checked.ok) {
        throw new BlobStoreError('worm-violation', checked.reason);
      }
      const sequence = entries.length + 1;

      await storage.save(
        complianceLedgerKey(sequence),
        UTF8_ENCODER.encode(JSON.stringify(record))
      );
      entries.push(record);

      return buildComplianceLedger(e2ee?.domainId ?? namespace, entries);
    });
  };

  const listComplianceLedger: BlobStore['listComplianceLedger'] = async (
    listOptions
  ): Promise<ComplianceLedger> => {
    assertAlive();
    const entries = await loadComplianceEntries();

    return buildComplianceLedger(
      e2ee?.domainId ?? namespace,
      entries,
      listOptions?.signer
    );
  };

  const cryptoShred: BlobStore['cryptoShred'] = async (
    uri,
    shredOptions
  ): Promise<ErasureCertificate> => {
    assertAlive();
    throwIfAborted(shredOptions.signal);
    const hash = assertValidUri(uri);

    return withLock(STORE_GC_COMMIT_LOCK, shredOptions.signal, async () => {
      const entries = await loadComplianceEntries();
      const highWater = entries.reduce(
        (max, e) => Math.max(max, complianceEntryTimestamp(e)),
        0
      );
      const erasedAt = Math.max(highWater, shredOptions.now ?? now());
      const holdStates = materializeHoldStates(entries);
      let resolvedDocHoldBlobUris: Set<string> | undefined;

      if (shredOptions.docHoldBlobUris) {
        resolvedDocHoldBlobUris = new Set<string>();
        for (const state of holdStates.values()) {
          if (state.release || !state.latest.scope.docIds) continue;
          for (const docId of state.latest.scope.docIds) {
            const uris = shredOptions.docHoldBlobUris.get(docId);

            if (uris) {
              for (const u of uris) resolvedDocHoldBlobUris.add(u);
            }
          }
        }
      }
      const holdCheck = evaluateActiveLegalHolds(
        holdStates.values(),
        {
          blobUri: uri,
          ...(resolvedDocHoldBlobUris !== undefined
            ? { docHoldBlobUris: resolvedDocHoldBlobUris }
            : {}),
        },
        {
          allowLocalComplianceExpiry,
          clientAdvisoryClock: true,
          highWaterAt: erasedAt,
          now: erasedAt,
        }
      );

      if (holdCheck.held) {
        throw new BlobStoreError(
          'legal-hold-active',
          `Cannot shred blob ${uri} while active WORM legal hold(s) [${holdCheck.blockingHoldIds.join(', ')}] are in effect.`
        );
      }

      const ledgerBefore = await buildComplianceLedger(
        e2ee?.domainId ?? namespace,
        entries
      );

      if (!e2ee) {
        if (shredOptions.allowPlaintextPurge !== true) {
          throw new BlobStoreError(
            'crypto-shred-requires-dek',
            `Blob ${uri} is stored in plaintext without per-blob encryption; pass allowPlaintextPurge: true for storage-purge.`
          );
        }
        const localSlotBytes = await storage.load(slotKey(hash));
        const objectIds = new Set<string>();

        if (localSlotBytes) {
          try {
            const parsed = parsePlaintextSlot(localSlotBytes, hash);

            objectIds.add(parsed.objectId);
          } catch {
            // Best-effort parse.
          }
          await storage.remove(slotKey(hash));
        }
        for (const objId of objectIds) {
          await storage.removeRange(objectPrefix(objId));
          await storage.remove(headKey(objId));
        }
        let replicaScope: 'local-and-remote' | 'local-replica' =
          'local-replica';

        if (remote && !shredOptions.localOnly) {
          if (!remote.deleteManifest) {
            throw new BlobStoreError(
              'remote-unavailable',
              'BlobRemote does not implement deleteManifest; pass localOnly: true for a local-replica erasure attestation.'
            );
          }
          await remote.deleteManifest(hash, { signal: shredOptions.signal });
          replicaScope = 'local-and-remote';
        }
        await storage.save(
          shreddedUriKey(hash),
          UTF8_ENCODER.encode(JSON.stringify({ erasedAt, uri }))
        );
        await storage.save(
          shreddedSlotKey(hash),
          UTF8_ENCODER.encode(JSON.stringify({ erasedAt, slotId: hash }))
        );
        const digest = await computeDestroyedKeyDigest({
          hash,
          method: 'storage-purge',
          namespace,
          uri,
        });
        const cert = await issueErasureCertificate({
          basis: 'gdpr-art-17',
          destroyedKeyDigests: [digest],
          erasedAt,
          ledgerHeadHash: ledgerBefore.headHash,
          method: 'storage-purge',
          ...(shredOptions.reason !== undefined
            ? { reason: shredOptions.reason }
            : {}),
          replicaScope,
          shreddedBlobUris: [uri],
          signer: shredOptions.signer,
          target: { blobUri: uri, scope: 'blob' },
        });

        await storage.save(
          complianceLedgerKey(entries.length + 1),
          UTF8_ENCODER.encode(JSON.stringify(cert))
        );

        return cert;
      }

      if (remote && !shredOptions.localOnly && !remote.deleteManifest) {
        throw new BlobStoreError(
          'remote-unavailable',
          'BlobRemote does not implement deleteManifest; pass localOnly: true for a local-replica erasure attestation.'
        );
      }

      const verifiedGraph = await verifyBlobEpochGraph(e2ee);
      const orderedEpochs = verifiedGraph.epochs.filter(
        (ep) => !verifiedGraph.excludedEpochIds.has(ep.epochId)
      );
      const candidateSlotIds = new Set<BlobHash>();
      const shreddedEpochIds = new Set<KeyEpochId>();

      for (const ep of orderedEpochs) {
        const key = await resolveBlobEpochKey(e2ee, ep, verifiedGraph);

        if (!key) continue;
        const derivedSlotId = await deriveBlobSlotId(key, {
          domainId: e2ee.domainId,
          epochId: ep.epochId,
          hash,
          spaceId: e2ee.spaceId,
        });

        candidateSlotIds.add(derivedSlotId);
        shreddedEpochIds.add(ep.epochId);
      }

      const destroyedKeyDigests: string[] = [];
      const destroyedSlotIds: BlobHash[] = [];

      for (const candidateSlotId of candidateSlotIds) {
        const localSlotBytes = await storage.load(slotKey(candidateSlotId));

        if (localSlotBytes) {
          destroyedKeyDigests.push(
            await computeDestroyedKeyDigest({
              domainId: e2ee.domainId,
              slotId: candidateSlotId,
              spaceId: e2ee.spaceId,
              uri,
            })
          );
          destroyedSlotIds.push(candidateSlotId);
          await storage.remove(slotKey(candidateSlotId));
        }
        if (remote && !shredOptions.localOnly && remote.deleteManifest) {
          const deletedRemote = await remote.deleteManifest(candidateSlotId, {
            signal: shredOptions.signal,
          });

          if (deletedRemote && !destroyedSlotIds.includes(candidateSlotId)) {
            destroyedKeyDigests.push(
              await computeDestroyedKeyDigest({
                domainId: e2ee.domainId,
                remote: true,
                slotId: candidateSlotId,
                spaceId: e2ee.spaceId,
                uri,
              })
            );
            destroyedSlotIds.push(candidateSlotId);
          }
        }
        await storage.save(
          shreddedSlotKey(candidateSlotId),
          UTF8_ENCODER.encode(
            JSON.stringify({ erasedAt, slotId: candidateSlotId, uri })
          )
        );
      }

      await storage.save(
        shreddedUriKey(hash),
        UTF8_ENCODER.encode(JSON.stringify({ erasedAt, uri }))
      );

      if (destroyedKeyDigests.length === 0) {
        destroyedKeyDigests.push(
          await computeDestroyedKeyDigest({
            erasedAt,
            tombstone: true,
            uri,
          })
        );
      }

      const replicaScope: 'local-and-remote' | 'local-replica' =
        remote && !shredOptions.localOnly
          ? 'local-and-remote'
          : 'local-replica';

      const cert = await issueErasureCertificate({
        basis: 'gdpr-art-17',
        destroyedKeyDigests,
        erasedAt,
        ledgerHeadHash: ledgerBefore.headHash,
        method: 'cryptographic-erasure',
        ...(shredOptions.reason !== undefined
          ? { reason: shredOptions.reason }
          : {}),
        replicaScope,
        shreddedBlobUris: [uri],
        shreddedDekIds: destroyedSlotIds,
        shreddedEpochIds: [...shreddedEpochIds],
        signer: shredOptions.signer,
        target: {
          blobUri: uri,
          docId: e2ee.domainId,
          epochIds: [...shreddedEpochIds],
          scope: 'blob',
        },
      });

      await storage.save(
        complianceLedgerKey(entries.length + 1),
        UTF8_ENCODER.encode(JSON.stringify(cert))
      );

      return cert;
    });
  };

  const destroy = (): void => {
    destroyed = true;
  };

  return Object.freeze({
    applyHoldRecord,
    collectGarbage,
    cryptoShred,
    destroy,
    listComplianceLedger,
    openRead,
    openWrite,
    pull,
    push,
    put,
    read,
    reencrypt,
    rewrap,
    stat,
    sync,
  });
};
