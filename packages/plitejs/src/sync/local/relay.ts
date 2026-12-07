import { isRecord } from '../../core/change/json';
import { createSha256Hasher, sha256HexSync } from '../../core/sha256';
import {
  normalizeChunkBytes,
  SYNC_DEFAULT_CHUNK_BYTES,
  SYNC_DEFAULT_MAX_DOCUMENT_BYTES,
} from '../wire/chunking';
import type { StorageAdapter } from '../wire/storage-adapter';
import {
  canonicalJsonString,
  decodeJsonBytes,
  encodeJsonBytes,
  type EncryptedEnvelope,
  type EnvelopeAuditMetadata,
  envelopeIdOf,
  evaluateEnvelopeCausalAccess,
  isValidKeyEpochId,
  type KeyEpochId,
  type KeyEpochRecord,
  type VerifiedKeyEpochGraph,
  verifyEnvelopeSignature,
  verifyKeyEpochGraph,
} from './crypto';
import { memoryStorageAdapter } from './storage';

const UTF8_ENCODER = new TextEncoder();
const RELAY_NAMESPACE = 'blind-relay';
// 1 MiB accommodates 500-device genesis.
const DEFAULT_MAX_EPOCH_BYTES = 1024 * 1024;
const DEFAULT_MAX_CONCURRENT_HEADS = 16;

type ChunkedEnvelopeManifest = Readonly<{
  __chunkedEnvelope: 1;
  envId: string;
  partCount: number;
  sha256: string;
  totalBytes: number;
}>;

const isChunkedEnvelopeManifest = (
  value: unknown
): value is ChunkedEnvelopeManifest =>
  typeof value === 'object' &&
  value !== null &&
  !Array.isArray(value) &&
  (value as { __chunkedEnvelope?: unknown }).__chunkedEnvelope === 1 &&
  typeof (value as { envId?: unknown }).envId === 'string' &&
  typeof (value as { partCount?: unknown }).partCount === 'number' &&
  Number.isSafeInteger((value as { partCount: number }).partCount) &&
  (value as { partCount: number }).partCount >= 1 &&
  typeof (value as { sha256?: unknown }).sha256 === 'string' &&
  typeof (value as { totalBytes?: unknown }).totalBytes === 'number' &&
  Number.isSafeInteger((value as { totalBytes: number }).totalBytes) &&
  (value as { totalBytes: number }).totalBytes >= 0;

/** Result of publishing an encrypted envelope to a `BlindRelay`. */
export type BlindRelayPublishResult =
  | Readonly<{
      audit: EnvelopeAuditMetadata;
      envelopeId: string;
      ok: true;
    }>
  | Readonly<{
      headEpochIds?: readonly KeyEpochId[];
      message: string;
      ok: false;
      reason:
        | 'invalid-epoch-chain'
        | 'invalid-signature'
        | 'key-pending'
        | 'size'
        | 'stale-epoch'
        | 'unauthorized'
        | 'unsupported-version';
    }>;

/** Result of publishing a signed v2 `KeyEpochRecord` to a `BlindRelay`. */
export type BlindRelayEpochResult =
  | Readonly<{
      hasConcurrentHeads: boolean;
      headEpochIds: readonly KeyEpochId[];
      ok: true;
    }>
  | Readonly<{
      headDepth?: number;
      headEpochIds?: readonly KeyEpochId[];
      message: string;
      ok: false;
      reason:
        | 'epoch-conflict'
        | 'invalid-epoch-chain'
        | 'size'
        | 'stale-heads'
        | 'too-many-heads'
        | 'unauthorized';
    }>;

/** Live event pushed to `BlindRelay` subscribers. */
export type BlindRelayEvent =
  | Readonly<{ envelope: EncryptedEnvelope; id: string; type: 'envelope' }>
  | Readonly<{ record: KeyEpochRecord; type: 'epoch' }>;

/** Paginated page returned by `BlindRelay.listEnvelopes`. */
export type BlindRelayEnvelopePage = Readonly<{
  envelopes: ReadonlyArray<
    Readonly<{ envelope: EncryptedEnvelope; id: string }>
  >;
  nextCursor: string | null;
}>;

/** Options for `createBlindRelay`. */
export type BlindRelayOptions = Readonly<{
  /** Allow the first published genesis epoch to bootstrap the trust anchor when `trustedGenesisEpochId` is omitted (defaults to `true`). */
  allowBootstrapGenesis?: boolean;
  /** Cap on simultaneous unmerged concurrent DAG heads (defaults to `16`). */
  maxConcurrentHeads?: number;
  /** Maximum canonical UTF-8 byte length of one stored `EncryptedEnvelope`. */
  maxEnvelopeBytes?: number;
  /** Maximum canonical UTF-8 byte length of one stored `KeyEpochRecord` (defaults to `1 MiB`). */
  maxEpochBytes?: number;
  /**
   * Maximum allowed epoch depth lag behind the latest DAG head for still-authorized non-revoked writers.
   * Defaults to `0` (reject writes targeting superseded ancestor epochs); set to `> 0` for lagging-writer grace.
   */
  maxStaleEpochLag?: number;
  storage?: StorageAdapter;
  /** Optional pinned genesis `KeyEpochId` trust anchor. */
  trustedGenesisEpochId?: KeyEpochId;
}>;

/**
 * Content-blind zero-knowledge relay authority supporting causal BeeKEM key-epoch DAGs.
 * Verifies signed `KeyEpochRecord` graphs, writer roles, concurrent revocation safety,
 * lagging-writer depth limits, and envelope Ed25519 signatures without ever holding a DEK.
 */
export type BlindRelay = Readonly<{
  listEnvelopes: (
    spaceId: string,
    docId: string,
    options?: Readonly<{
      cursor?: string;
      limit?: number;
      maxResponseBytes?: number;
    }>
  ) => Promise<BlindRelayEnvelopePage>;
  listEpochs: (
    spaceId: string,
    docId: string
  ) => Promise<readonly KeyEpochRecord[]>;
  publishEnvelope: (
    envelope: EncryptedEnvelope
  ) => Promise<BlindRelayPublishResult>;
  publishEpoch: (record: KeyEpochRecord) => Promise<BlindRelayEpochResult>;
  subscribe: (
    spaceId: string,
    docId: string,
    listener: (event: BlindRelayEvent) => void
  ) => () => void;
}>;

/** Scoped transport binding a `LocalOplog` / `localSync` client to one `(spaceId, docId)` on a `BlindRelay`. */
export type BlindRelayTransport = Readonly<{
  listEnvelopes: (
    options?: Readonly<{
      cursor?: string;
      limit?: number;
      maxResponseBytes?: number;
    }>
  ) => Promise<BlindRelayEnvelopePage>;
  listEpochs: () => Promise<readonly KeyEpochRecord[]>;
  publishEnvelope: (
    envelope: EncryptedEnvelope
  ) => Promise<BlindRelayPublishResult>;
  publishEpoch: (record: KeyEpochRecord) => Promise<BlindRelayEpochResult>;
  subscribe: (listener: (event: BlindRelayEvent) => void) => () => void;
}>;

type CachedDocState = {
  epochs: KeyEpochRecord[];
  graph: VerifiedKeyEpochGraph | null;
  knownEnvelopeIds: Set<string> | null;
  maxEnvelopeSeq: number | null;
};

/** Creates a pure-TS zero-knowledge `BlindRelay` backed by any lock-free `StorageAdapter`. */
export const createBlindRelay = (
  options: BlindRelayOptions = {}
): BlindRelay => {
  const storage = options.storage ?? memoryStorageAdapter();
  const maxEnvelopeBytes =
    options.maxEnvelopeBytes ?? SYNC_DEFAULT_MAX_DOCUMENT_BYTES;
  const partBytes = normalizeChunkBytes(
    (options as { chunkBytes?: number }).chunkBytes,
    SYNC_DEFAULT_CHUNK_BYTES
  );
  const maxEpochBytes = options.maxEpochBytes ?? DEFAULT_MAX_EPOCH_BYTES;
  const maxConcurrentHeads =
    options.maxConcurrentHeads ?? DEFAULT_MAX_CONCURRENT_HEADS;
  const maxStaleEpochLag = options.maxStaleEpochLag ?? 0;
  const allowBootstrapGenesis = options.allowBootstrapGenesis ?? true;
  const pinnedGenesisEpochId = options.trustedGenesisEpochId;

  const docQueues = new Map<string, Promise<void>>();
  const docCache = new Map<string, CachedDocState>();
  const listeners = new Map<string, Set<(event: BlindRelayEvent) => void>>();

  const scopeKeyOf = (spaceId: string, docId: string): string =>
    `${JSON.stringify(spaceId)}:${JSON.stringify(docId)}`;

  const serializeDoc = <T>(
    spaceId: string,
    docId: string,
    fn: () => Promise<T>
  ): Promise<T> => {
    const scope = scopeKeyOf(spaceId, docId);
    const prev = docQueues.get(scope) ?? Promise.resolve();
    const next = prev.catch(() => {}).then(fn);
    const tail = next.then(
      () => undefined,
      () => undefined
    );

    docQueues.set(scope, tail);
    void tail.finally(() => {
      if (docQueues.get(scope) === tail) {
        docQueues.delete(scope);
      }
    });

    return next;
  };

  const emit = (
    spaceId: string,
    docId: string,
    event: BlindRelayEvent
  ): void => {
    const bucket = listeners.get(scopeKeyOf(spaceId, docId));

    if (!bucket) return;
    for (const listener of [...bucket]) {
      try {
        listener(event);
      } catch {
        // Isolate subscriber errors.
      }
    }
  };

  const loadEpochsFromStorage = async (
    spaceId: string,
    docId: string
  ): Promise<KeyEpochRecord[]> => {
    const chunks = await storage.loadRange([
      RELAY_NAMESPACE,
      spaceId,
      docId,
      'epochs',
    ]);
    const records: KeyEpochRecord[] = [];

    for (const chunk of chunks) {
      const parsed = decodeJsonBytes(chunk.data);

      if (
        isRecord(parsed) &&
        parsed.version === 2 &&
        isValidKeyEpochId(parsed.epochId)
      ) {
        records.push(parsed as unknown as KeyEpochRecord);
      }
    }
    records.sort((a, b) =>
      a.depth !== b.depth
        ? a.depth - b.depth
        : a.epochId < b.epochId
          ? -1
          : a.epochId > b.epochId
            ? 1
            : 0
    );

    return records;
  };

  const getVerifiedDocState = async (
    spaceId: string,
    docId: string
  ): Promise<CachedDocState> => {
    const scope = scopeKeyOf(spaceId, docId);
    let cached = docCache.get(scope);

    if (!cached) {
      const epochs = await loadEpochsFromStorage(spaceId, docId);
      let graph: VerifiedKeyEpochGraph | null = null;

      if (epochs.length > 0) {
        const genesis = epochs.find((e) => e.depth === 0) ?? epochs[0];
        const verified = await verifyKeyEpochGraph(epochs, {
          docId,
          spaceId,
          trustedGenesisEpochId: pinnedGenesisEpochId ?? genesis.epochId,
        });

        if (verified.ok) {
          graph = verified;
        }
      }
      cached = {
        epochs,
        graph,
        knownEnvelopeIds: null,
        maxEnvelopeSeq: null,
      };
      docCache.set(scope, cached);
    }

    return cached;
  };

  const ensureEnvelopeIndexLoaded = async (
    spaceId: string,
    docId: string,
    cached: CachedDocState
  ): Promise<void> => {
    if (cached.maxEnvelopeSeq !== null && cached.knownEnvelopeIds !== null) {
      return;
    }
    const existingEnvelopes = await storage.loadRange([
      RELAY_NAMESPACE,
      spaceId,
      docId,
      'envelopes',
    ]);
    let maxSeq = 0;
    const known = new Set<string>();

    for (const chunk of existingEnvelopes) {
      const parsedSeq = Number.parseInt(chunk.key[4] ?? '', 10);

      if (Number.isSafeInteger(parsedSeq) && parsedSeq > maxSeq) {
        maxSeq = parsedSeq;
      }
      const envId = chunk.key[5];

      if (envId) known.add(envId);
    }
    cached.maxEnvelopeSeq = maxSeq;
    cached.knownEnvelopeIds = known;
  };

  return Object.freeze({
    listEnvelopes: async (spaceId, docId, listOptions = {}) => {
      const chunks = await storage.loadRange([
        RELAY_NAMESPACE,
        spaceId,
        docId,
        'envelopes',
      ]);
      type RawPageItem = Readonly<{
        cursorKey: string;
        id: string;
        parsed: Record<string, unknown>;
        rawBytes: number;
      }>;
      const items: RawPageItem[] = [];

      for (const chunk of chunks) {
        const parsed = decodeJsonBytes(chunk.data);
        const seqKey = chunk.key[4];
        const envId = chunk.key[5] ?? seqKey;

        if (!seqKey || !envId || !isRecord(parsed)) continue;
        items.push(
          Object.freeze({
            cursorKey: `${seqKey}:${envId}`,
            id: envId,
            parsed,
            rawBytes: chunk.data.byteLength,
          })
        );
      }

      items.sort((a, b) =>
        a.cursorKey < b.cursorKey ? -1 : a.cursorKey > b.cursorKey ? 1 : 0
      );

      // Deduplicate by envelopeId keeping the earliest sequence so retries after partial writes never emit duplicates.
      const seenIds = new Set<string>();
      const dedupedItems = items.filter((item) => {
        if (seenIds.has(item.id)) return false;
        seenIds.add(item.id);

        return true;
      });

      let startIndex = 0;
      const { cursor } = listOptions;

      if (cursor !== undefined) {
        startIndex = dedupedItems.findIndex((item) => item.cursorKey > cursor);
        if (startIndex === -1) startIndex = dedupedItems.length;
      }

      const limit =
        listOptions.limit !== undefined && listOptions.limit > 0
          ? Math.floor(listOptions.limit)
          : dedupedItems.length;
      const maxResponseBytes =
        listOptions.maxResponseBytes !== undefined &&
        Number.isFinite(listOptions.maxResponseBytes) &&
        listOptions.maxResponseBytes > 0
          ? Math.floor(listOptions.maxResponseBytes)
          : null;
      const page: RawPageItem[] = [];
      let pageBytes = 64;

      for (
        let i = startIndex;
        i < dedupedItems.length && page.length < limit;
        i += 1
      ) {
        const item = dedupedItems[i];

        if (!item) break;
        if (maxResponseBytes !== null) {
          const envelopeBytes = isChunkedEnvelopeManifest(item.parsed)
            ? item.parsed.totalBytes
            : item.rawBytes;
          const itemBytes = envelopeBytes + item.id.length + 32;

          if (page.length > 0 && pageBytes + itemBytes > maxResponseBytes) {
            break;
          }
          pageBytes += itemBytes;
        }
        page.push(item);
      }
      const hasMore = startIndex + page.length < dedupedItems.length;

      // Page manifests before loading chunked parts so skipped pages avoid loading multi-MiB bodies.
      const resolvedPage: Array<
        Readonly<{ envelope: EncryptedEnvelope; id: string }>
      > = [];

      for (const item of page) {
        if (!isChunkedEnvelopeManifest(item.parsed)) {
          resolvedPage.push(
            Object.freeze({
              envelope: item.parsed as unknown as EncryptedEnvelope,
              id: item.id,
            })
          );
          continue;
        }
        const manifest = item.parsed;
        const partChunks = await storage.loadRange([
          RELAY_NAMESPACE,
          spaceId,
          docId,
          'envelope-parts',
          manifest.envId,
        ]);

        if (partChunks.length !== manifest.partCount) continue;
        const sortedParts = [...partChunks].sort((a, b) => {
          const ai = Number.parseInt(a.key[5] ?? '', 10);
          const bi = Number.parseInt(b.key[5] ?? '', 10);

          return ai - bi;
        });
        const assembled = new Uint8Array(manifest.totalBytes);
        const hasher = createSha256Hasher();
        let offset = 0;
        let corrupt = false;

        for (let i = 0; i < sortedParts.length; i += 1) {
          const partIdx = Number.parseInt(sortedParts[i].key[5] ?? '', 10);

          if (
            partIdx !== i ||
            offset + sortedParts[i].data.byteLength > manifest.totalBytes
          ) {
            corrupt = true;
            break;
          }
          assembled.set(sortedParts[i].data, offset);
          hasher.update(sortedParts[i].data);
          offset += sortedParts[i].data.byteLength;
        }
        if (
          corrupt ||
          offset !== manifest.totalBytes ||
          hasher.digestHex() !== manifest.sha256
        ) {
          continue;
        }
        const reassembled = decodeJsonBytes(assembled);

        if (!isRecord(reassembled)) continue;
        resolvedPage.push(
          Object.freeze({
            envelope: reassembled as unknown as EncryptedEnvelope,
            id: item.id,
          })
        );
      }

      return Object.freeze({
        envelopes: Object.freeze(resolvedPage),
        nextCursor: hasMore ? (page.at(-1)?.cursorKey ?? null) : null,
      });
    },
    listEpochs: (spaceId, docId) =>
      serializeDoc(spaceId, docId, async () => {
        const cached = await getVerifiedDocState(spaceId, docId);

        return Object.freeze([...cached.epochs]);
      }),
    publishEnvelope: async (envelope) => {
      if (
        !isRecord(envelope) ||
        envelope.version !== 1 ||
        envelope.algorithm !== 'aes-256-gcm+hkdf+ed25519' ||
        typeof envelope.spaceId !== 'string' ||
        typeof envelope.docId !== 'string' ||
        typeof envelope.epochId !== 'string' ||
        !isValidKeyEpochId(envelope.epochId) ||
        typeof envelope.writerDeviceId !== 'string' ||
        (envelope.kind !== 'inc' &&
          envelope.kind !== 'snap' &&
          envelope.kind !== 'shallow' &&
          envelope.kind !== 'snap-chunk' &&
          envelope.kind !== 'snap-manifest' &&
          envelope.kind !== 'blob') ||
        typeof envelope.salt !== 'string' ||
        typeof envelope.iv !== 'string' ||
        typeof envelope.ciphertext !== 'string' ||
        typeof envelope.sig !== 'string'
      ) {
        return Object.freeze({
          message: 'Unsupported envelope version, algorithm, or shape.',
          ok: false,
          reason: 'unsupported-version',
        });
      }

      const canonicalEnvelope: EncryptedEnvelope = Object.freeze({
        algorithm: envelope.algorithm,
        ciphertext: envelope.ciphertext,
        docId: envelope.docId,
        epochId: envelope.epochId,
        iv: envelope.iv,
        kind: envelope.kind,
        salt: envelope.salt,
        sig: envelope.sig,
        spaceId: envelope.spaceId,
        version: envelope.version,
        writerDeviceId: envelope.writerDeviceId,
      });
      const bytes = UTF8_ENCODER.encode(canonicalJsonString(canonicalEnvelope));

      if (bytes.byteLength > maxEnvelopeBytes) {
        return Object.freeze({
          message: `Envelope exceeds maxEnvelopeBytes (${maxEnvelopeBytes}).`,
          ok: false,
          reason: 'size',
        });
      }

      return serializeDoc(
        canonicalEnvelope.spaceId,
        canonicalEnvelope.docId,
        async () => {
          const cached = await getVerifiedDocState(
            canonicalEnvelope.spaceId,
            canonicalEnvelope.docId
          );
          const { graph } = cached;

          if (!graph) {
            return Object.freeze({
              message: 'No KeyEpochRecord published for document.',
              ok: false,
              reason: 'key-pending',
            });
          }

          const headEpochIds = Object.freeze(graph.heads.map((h) => h.epochId));
          const targetEpoch = graph.epochs.find(
            (e) => e.epochId === canonicalEnvelope.epochId
          );

          if (!targetEpoch) {
            return Object.freeze({
              headEpochIds,
              message: `Unknown epochId ${canonicalEnvelope.epochId}.`,
              ok: false,
              reason: 'key-pending',
            });
          }

          const sigCheck = await verifyEnvelopeSignature(
            canonicalEnvelope,
            targetEpoch,
            graph
          );

          if (!sigCheck.ok) {
            return Object.freeze({
              headEpochIds,
              message: `Envelope rejected: ${sigCheck.reason}.`,
              ok: false,
              reason: sigCheck.reason,
            });
          }

          const access = evaluateEnvelopeCausalAccess(canonicalEnvelope, graph);

          if (access.targetEpochExcluded || access.cutoffRequired) {
            return Object.freeze({
              headEpochIds,
              message: `Writer "${canonicalEnvelope.writerDeviceId}" lost write access or targeted an excluded branch.`,
              ok: false,
              reason: 'stale-epoch',
            });
          }

          // Safe write head check: refuse new writes encrypted to an epoch whose member table
          // still includes a device that has been revoked in the converged DAG!
          const convergedIds = new Set(
            graph.convergedMembers.map((m) => m.deviceId)
          );
          const targetMembers =
            graph.membersByEpochId.get(targetEpoch.epochId) ?? [];
          const targetsRevokedReader = targetMembers.some(
            (m) => !convergedIds.has(m.deviceId)
          );

          if (targetsRevokedReader) {
            return Object.freeze({
              headEpochIds,
              message: `Epoch ${targetEpoch.epochId} includes a device revoked on a concurrent branch; merge epochs before publishing.`,
              ok: false,
              reason: 'stale-epoch',
            });
          }

          const writeRefDepth =
            graph.safeWriteHead?.depth ?? graph.latestEpoch.depth;
          const writeLag = Math.max(0, writeRefDepth - targetEpoch.depth);

          if (writeLag > maxStaleEpochLag) {
            return Object.freeze({
              headEpochIds,
              message: `Envelope targets superseded epoch depth ${targetEpoch.depth} (safe write head depth ${writeRefDepth}, maxStaleEpochLag ${maxStaleEpochLag}).`,
              ok: false,
              reason: 'stale-epoch',
            });
          }

          const envId = await envelopeIdOf(canonicalEnvelope);
          const dedupKey = [
            RELAY_NAMESPACE,
            canonicalEnvelope.spaceId,
            canonicalEnvelope.docId,
            'envelope-index',
            envId,
          ] as const;
          await ensureEnvelopeIndexLoaded(
            canonicalEnvelope.spaceId,
            canonicalEnvelope.docId,
            cached
          );
          if (cached.knownEnvelopeIds?.has(envId)) {
            return Object.freeze({
              audit: access.audit,
              envelopeId: envId,
              ok: true,
            });
          }
          const alreadyStored = await storage.load(dedupKey);

          if (alreadyStored !== null) {
            cached.knownEnvelopeIds?.add(envId);

            return Object.freeze({
              audit: access.audit,
              envelopeId: envId,
              ok: true,
            });
          }

          const nextSeq = (cached.maxEnvelopeSeq ?? 0) + 1;
          const nextSeqKey = String(nextSeq).padStart(12, '0');
          const envKey = [
            RELAY_NAMESPACE,
            canonicalEnvelope.spaceId,
            canonicalEnvelope.docId,
            'envelopes',
            nextSeqKey,
            envId,
          ] as const;

          try {
            if (bytes.byteLength <= partBytes) {
              await storage.save(envKey, bytes);
            } else {
              // Persist content-addressed parts AFTER signature + causal verification,
              // then commit the small manifest last as the atomic visibility boundary.
              const partCount = Math.ceil(bytes.byteLength / partBytes);

              for (let i = 0; i < partCount; i += 1) {
                const start = i * partBytes;
                const slice = bytes.subarray(
                  start,
                  Math.min(bytes.byteLength, start + partBytes)
                );
                const partKey = [
                  RELAY_NAMESPACE,
                  canonicalEnvelope.spaceId,
                  canonicalEnvelope.docId,
                  'envelope-parts',
                  envId,
                  String(i).padStart(8, '0'),
                ] as const;

                await storage.save(partKey, slice);
              }
              const manifest: ChunkedEnvelopeManifest = {
                __chunkedEnvelope: 1,
                envId,
                partCount,
                sha256: sha256HexSync(bytes),
                totalBytes: bytes.byteLength,
              };

              await storage.save(
                envKey,
                UTF8_ENCODER.encode(canonicalJsonString(manifest))
              );
            }
          } catch (error) {
            cached.maxEnvelopeSeq = null;
            cached.knownEnvelopeIds = null;
            throw error;
          }
          cached.maxEnvelopeSeq = nextSeq;
          cached.knownEnvelopeIds?.add(envId);
          await storage.save(dedupKey, UTF8_ENCODER.encode(nextSeqKey));
          emit(canonicalEnvelope.spaceId, canonicalEnvelope.docId, {
            envelope: canonicalEnvelope,
            id: envId,
            type: 'envelope',
          });

          return Object.freeze({
            audit: access.audit,
            envelopeId: envId,
            ok: true,
          });
        }
      );
    },
    publishEpoch: (record) => {
      if (
        !isRecord(record) ||
        record.version !== 2 ||
        typeof record.spaceId !== 'string' ||
        typeof record.docId !== 'string' ||
        !isValidKeyEpochId(record.epochId)
      ) {
        return Promise.resolve(
          Object.freeze({
            message: 'Malformed v2 KeyEpochRecord.',
            ok: false,
            reason: 'invalid-epoch-chain' as const,
          })
        );
      }
      const recordBytes = encodeJsonBytes(record);

      if (recordBytes.byteLength > maxEpochBytes) {
        return Promise.resolve(
          Object.freeze({
            message: `KeyEpochRecord exceeds maxEpochBytes (${maxEpochBytes}).`,
            ok: false,
            reason: 'size' as const,
          })
        );
      }

      return serializeDoc(record.spaceId, record.docId, async () => {
        const cached = await getVerifiedDocState(record.spaceId, record.docId);
        const existing = cached.epochs;
        const currentHeads = cached.graph?.heads ?? [];
        const currentHeadIds = Object.freeze(
          currentHeads.map((h) => h.epochId)
        );
        const currentHeadDepth = cached.graph?.latestEpoch.depth;

        // Idempotent retry of identical epoch record.
        const sameId = existing.find((e) => e.epochId === record.epochId);

        if (sameId) {
          if (canonicalJsonString(sameId) === canonicalJsonString(record)) {
            return Object.freeze({
              hasConcurrentHeads: currentHeads.length > 1,
              headEpochIds: currentHeadIds,
              ok: true,
            });
          }

          return Object.freeze({
            ...(currentHeadDepth !== undefined
              ? { headDepth: currentHeadDepth }
              : {}),
            headEpochIds: currentHeadIds,
            message: `Conflicting payload for epochId ${record.epochId}.`,
            ok: false,
            reason: 'epoch-conflict' as const,
          });
        }

        // Conflicting genesis at depth 0 is always a hard conflict (`409 epoch-conflict`).
        if (record.depth === 0 && existing.length > 0) {
          return Object.freeze({
            ...(currentHeadDepth !== undefined
              ? { headDepth: currentHeadDepth }
              : {}),
            headEpochIds: currentHeadIds,
            message: 'Conflicting genesis KeyEpochRecord at depth 0.',
            ok: false,
            reason: 'epoch-conflict' as const,
          });
        }

        // Trust-anchor check on genesis bootstrap.
        if (existing.length === 0) {
          if (pinnedGenesisEpochId) {
            if (record.epochId !== pinnedGenesisEpochId) {
              return Object.freeze({
                message: `Genesis epoch ${record.epochId} does not match pinned trustedGenesisEpochId.`,
                ok: false,
                reason: 'invalid-epoch-chain' as const,
              });
            }
          } else if (!allowBootstrapGenesis) {
            return Object.freeze({
              message:
                'Genesis bootstrapping is disabled and no trustedGenesisEpochId is configured.',
              ok: false,
              reason: 'unauthorized' as const,
            });
          }
        } else if (cached.graph && record.parentEpochIds.length > 1) {
          // Optimistic merge concurrency: a multi-parent merge epoch must cover all current non-excluded heads.
          const parentSet = new Set(record.parentEpochIds);
          const activeHeadIds = cached.graph.heads
            .filter((h) => !cached.graph?.excludedEpochIds.has(h.epochId))
            .map((h) => h.epochId);

          if (activeHeadIds.some((hid) => !parentSet.has(hid))) {
            return Object.freeze({
              ...(currentHeadDepth !== undefined
                ? { headDepth: currentHeadDepth }
                : {}),
              headEpochIds: currentHeadIds,
              message:
                'Merge epoch parentEpochIds does not cover all current relay heads.',
              ok: false,
              reason: 'stale-heads' as const,
            });
          }
        }

        const genesisId =
          pinnedGenesisEpochId ??
          (existing.length > 0
            ? (existing.find((e) => e.depth === 0) ?? existing[0]).epochId
            : record.epochId);

        const candidate = [...existing, record];
        const verified = await verifyKeyEpochGraph(candidate, {
          docId: record.docId,
          spaceId: record.spaceId,
          trustedGenesisEpochId: genesisId,
        });

        if (!verified.ok) {
          return Object.freeze({
            ...(currentHeadDepth !== undefined
              ? { headDepth: currentHeadDepth }
              : {}),
            headEpochIds: currentHeadIds,
            message: verified.message,
            ok: false,
            reason: 'invalid-epoch-chain' as const,
          });
        }

        // Reject epochs that are immediately excluded by causal authority resolution (e.g., signed by
        // an admin already revoked by a higher-seniority or causally prior epoch), while still allowing
        // a higher-seniority concurrent branch to supersede an earlier-arrived junior revocation.
        if (verified.excludedEpochIds.has(record.epochId)) {
          return Object.freeze({
            ...(currentHeadDepth !== undefined
              ? { headDepth: currentHeadDepth }
              : {}),
            headEpochIds: currentHeadIds,
            message: `Epoch ${record.epochId} signed by "${record.signerDeviceId}" is excluded by causal authority.`,
            ok: false,
            reason: 'unauthorized' as const,
          });
        }

        const activeHeadCount = verified.heads.filter(
          (h) => !verified.excludedEpochIds.has(h.epochId)
        ).length;

        if (activeHeadCount > maxConcurrentHeads) {
          return Object.freeze({
            ...(currentHeadDepth !== undefined
              ? { headDepth: currentHeadDepth }
              : {}),
            headEpochIds: currentHeadIds,
            message: `Concurrent active DAG heads (${activeHeadCount}) exceed maxConcurrentHeads (${maxConcurrentHeads}); merge heads before branching further.`,
            ok: false,
            reason: 'too-many-heads' as const,
          });
        }

        await storage.save(
          [
            RELAY_NAMESPACE,
            record.spaceId,
            record.docId,
            'epochs',
            String(record.depth).padStart(10, '0'),
            record.epochId,
          ],
          recordBytes
        );
        cached.epochs = [...verified.epochs];
        cached.graph = verified;

        const nextHeadIds = Object.freeze(verified.heads.map((h) => h.epochId));

        emit(record.spaceId, record.docId, { record, type: 'epoch' });

        return Object.freeze({
          hasConcurrentHeads: verified.hasConcurrentHeads,
          headEpochIds: nextHeadIds,
          ok: true,
        });
      });
    },
    subscribe: (spaceId, docId, listener) => {
      const scope = scopeKeyOf(spaceId, docId);
      let bucket = listeners.get(scope);

      if (!bucket) {
        bucket = new Set();
        listeners.set(scope, bucket);
      }
      bucket.add(listener);

      return () => {
        const current = listeners.get(scope);

        if (!current) return;
        current.delete(listener);
        if (current.size === 0) listeners.delete(scope);
      };
    },
  });
};

/** Binds a `BlindRelay` directly in-process to one `(spaceId, docId)` as a `BlindRelayTransport`. */
export const loopbackBlindRelayTransport = (
  relay: BlindRelay,
  options: Readonly<{ docId: string; spaceId: string }>
): BlindRelayTransport =>
  Object.freeze({
    listEnvelopes: (listOptions) =>
      relay.listEnvelopes(options.spaceId, options.docId, listOptions),
    listEpochs: () => relay.listEpochs(options.spaceId, options.docId),
    publishEnvelope: (envelope) => relay.publishEnvelope(envelope),
    publishEpoch: (record) => relay.publishEpoch(record),
    subscribe: (listener) =>
      relay.subscribe(options.spaceId, options.docId, listener),
  });
