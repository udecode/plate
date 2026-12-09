import { canonicalJsonString } from '../../core/canonical-digest';
import {
  DEFAULT_SENSITIVITY_LATTICE,
  type SensitivityLattice,
} from '../../core/sensitivity';
import { readDocumentSensitivity } from '../../core/sensitivity-document';
import {
  formatOpId,
  parseOpId,
  versionVectorContains,
} from '../local/coordinates';
import {
  type EncryptedEnvelope,
  envelopeIdOf,
  type KeyEpochRecord,
  type ShreddableDekSlot,
} from '../local/crypto';
import type { LocalOplog } from '../local/oplog';
import {
  type CapabilityRevocation,
  type CapabilityToken,
  verifyCapability,
} from '../wire/capability';
import type { ErasureCertificate } from '../wire/crypto-shred';
import type { DidKey } from '../wire/did-key';
import {
  type ComplianceLedgerEntry,
  complianceEntryTimestamp,
  materializeHoldStates,
} from '../wire/ediscovery';
import type { HoldLedgerRecord } from '../wire/legal-hold';
import { sha256HexSync } from '../wire/sha256';
import type {
  LengthyAuthorisedEntry,
  MeshCommitOutcome,
  MeshEntryGateDecision,
  MeshRemotePeerContext,
  MeshSource,
} from './willow-wire';

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

const encodeCanonicalJsonBytes = (value: unknown): Uint8Array =>
  textEncoder.encode(canonicalJsonString(value));

const decodeJsonBytes = <T>(bytes: Uint8Array): T =>
  JSON.parse(textDecoder.decode(bytes)) as T;

/**
 * Minimal structural `#11` `BlobStore` interface so mesh sync can transfer
 * content-addressed blobs without pulling workspace blob storage into its bundle.
 */
export type MeshBlobStoreLike = Readonly<{
  isErased?: (uri: string) => Promise<boolean> | boolean;
  list?: () => Promise<
    ReadonlyArray<Readonly<{ hash: string; size: number; uri: string }>>
  >;
  put: (
    bytes: Uint8Array
  ) => Promise<Readonly<{ hash: string; size: number; uri: string }>>;
  read: (
    uri: string,
    range?: Readonly<{ end?: number; start?: number }>
  ) => Promise<Uint8Array | null>;
  stat: (
    uri: string
  ) => Promise<Readonly<{ hash: string; size: number; uri: string }> | null>;
}>;

/** Options for `createOplogMeshSource`. */
export type CreateOplogMeshSourceOptions = Readonly<{
  /**
   * Explicitly permits inbound legal-hold and erasure records without configured trust roots.
   * Fail-closed by default: inbound holds require `holdTrustRoots` and inbound erasures require `erasureTrustRoots`.
   */
  allowUntrustedCompliance?: boolean;
  /** Optional `#11` `BlobStore` (structural contract) for resumable content-addressed blob sync. */
  blobs?: MeshBlobStoreLike;
  /** Optional `#30` trust roots for verifying inbound capabilities & revocations. */
  capabilityTrustRoots?: readonly DidKey[];
  /** Optional `#41` trust roots for verifying inbound `ErasureCertificate` records (separate from hold roots). */
  erasureTrustRoots?: readonly DidKey[];
  /** Optional `#41` trust roots for verifying inbound WORM `HoldLedgerRecord` chains. */
  holdTrustRoots?: readonly DidKey[];
  /**
   * How revoked `oplog-entry` items are handled during metadata gating:
   * - `'skip-payload'` (default): refuses payload transfer (`revokedSkipped += 1`, 0 payload bytes moved).
   * - `'mask-causal'`: permits causal DAG transfer into `LocalOplog` masked tombstones so honest downstream commits never stall in `pending`.
   */
  revocationMode?: 'mask-causal' | 'skip-payload';
  /** Optional sensitivity lattice for whole-document clearance enforcement. */
  sensitivityLattice?: SensitivityLattice;
  /** Optional list of blob URIs to advertise when `blobs.list` is not implemented. */
  trackedBlobUris?: () => readonly string[];
}>;

const holdSequenceOf = (rec: HoldLedgerRecord): number =>
  rec.kind === 'legal-hold-release' ? Number.MAX_SAFE_INTEGER : rec.sequence;

const complianceSignerOf = (rec: ComplianceLedgerEntry): DidKey =>
  rec.kind === 'erasure-certificate' || rec.kind === 'legal-hold-release'
    ? rec.signer
    : rec.issuer;

const rootIssuerOf = (token: CapabilityToken): DidKey => {
  let cur: CapabilityToken = token;

  while (cur.proof) cur = cur.proof;

  return cur.issuer;
};

const MAX_PAYLOAD_CACHE_ENTRIES = 1024;
const MAX_PAYLOAD_CACHE_BYTES = 16 * 1024 * 1024;

type AuthEvalSnapshot = Readonly<{
  allCaps: ReadonlyMap<string, CapabilityToken>;
  compliance: readonly ComplianceLedgerEntry[];
  revocationCache: Map<
    string,
    Readonly<{
      cutoffs: ReadonlyArray<
        Readonly<{
          cutoff: ReturnType<LocalOplog['versionVector']>;
        }>
      >;
      revoked: boolean;
    }>
  >;
  revocations: readonly CapabilityRevocation[];
}>;

/**
 * Adapts a `#7` `LocalOplog` (plaintext or `#25` E2EE) plus optional `#11` `BlobStore`
 * into a `MeshSource` for `syncMeshPeer` using only public `LocalOplog` APIs.
 */
export const createOplogMeshSource = (
  oplog: LocalOplog,
  options?: CreateOplogMeshSourceOptions
): MeshSource => {
  const lattice = options?.sensitivityLattice ?? DEFAULT_SENSITIVITY_LATTICE;
  const payloadCache = new Map<string, Uint8Array>();
  let payloadCacheBytes = 0;
  const rejectedErasureIds = new Set<string>();
  const extraCapabilities = new Map<string, CapabilityToken>();

  const cacheKey = (
    entry: Pick<LengthyAuthorisedEntry, 'entryId' | 'kind' | 'payloadDigest'>
  ): string =>
    `${entry.kind}\u0000${entry.entryId}\u0000${entry.payloadDigest}`;

  const setCachedPayload = (key: string, bytes: Uint8Array): void => {
    const existing = payloadCache.get(key);

    if (existing) {
      payloadCacheBytes -= existing.byteLength;
      payloadCache.delete(key);
    }
    if (bytes.byteLength > MAX_PAYLOAD_CACHE_BYTES) return;
    while (
      payloadCache.size >= MAX_PAYLOAD_CACHE_ENTRIES ||
      payloadCacheBytes + bytes.byteLength > MAX_PAYLOAD_CACHE_BYTES
    ) {
      const oldestKey = payloadCache.keys().next().value;

      if (oldestKey === undefined) break;
      const oldest = payloadCache.get(oldestKey);

      payloadCache.delete(oldestKey);
      if (oldest) payloadCacheBytes -= oldest.byteLength;
    }
    payloadCache.set(key, bytes);
    payloadCacheBytes += bytes.byteLength;
  };

  const purgeCachedDataPayloads = (): void => {
    for (const [key, bytes] of payloadCache) {
      if (
        key.startsWith('oplog-entry\u0000') ||
        key.startsWith('envelope\u0000') ||
        key.startsWith('dek-slot\u0000')
      ) {
        payloadCache.delete(key);
        payloadCacheBytes -= bytes.byteLength;
      }
    }
  };

  const getComplianceEntries = async (): Promise<
    readonly ComplianceLedgerEntry[]
  > => {
    const ledger = await oplog.listComplianceLedger();

    return ledger.links.map((link) => link.payload);
  };

  const buildAuthSnapshot = async (): Promise<AuthEvalSnapshot> => {
    const compliance = await getComplianceEntries();
    const revocations = oplog.exportRevocations();
    const allCaps = new Map<string, CapabilityToken>(extraCapabilities);

    for (const cap of oplog.exportCapabilities()) {
      allCaps.set(cap.cid, cap);
    }

    return {
      allCaps,
      compliance,
      revocationCache: new Map(),
      revocations,
    };
  };

  const isTargetErased = async (
    entry: LengthyAuthorisedEntry,
    complianceOverride?: readonly ComplianceLedgerEntry[]
  ): Promise<boolean> => {
    const compliance = complianceOverride ?? (await getComplianceEntries());

    for (const rec of compliance) {
      if (rec.kind !== 'erasure-certificate') continue;
      if (
        (rec.target.scope === 'document' || rec.target.scope === 'room') &&
        (rec.target.docId === undefined || rec.target.docId === oplog.docId) &&
        entry.kind === 'oplog-entry' &&
        rec.method === 'storage-purge'
      ) {
        return true;
      }
      if (
        entry.dekId !== undefined &&
        rec.shreddedDekIds.includes(entry.dekId)
      ) {
        return true;
      }
      if (
        entry.epochId !== undefined &&
        rec.shreddedEpochIds.includes(entry.epochId)
      ) {
        const buckets = rec.target.retentionBuckets;

        if (
          !buckets ||
          buckets.length === 0 ||
          (entry.retentionBucket !== undefined &&
            buckets.includes(entry.retentionBucket))
        ) {
          return true;
        }
      }
      if (
        entry.kind === 'blob' &&
        (rec.shreddedBlobUris.includes(entry.entryId) ||
          (await options?.blobs?.isErased?.(entry.entryId)) === true)
      ) {
        return true;
      }
    }

    if (
      entry.kind === 'blob' &&
      (await options?.blobs?.isErased?.(entry.entryId)) === true
    ) {
      return true;
    }

    return false;
  };

  const isEntryRevoked = async (
    entry: LengthyAuthorisedEntry,
    snapshot?: AuthEvalSnapshot
  ): Promise<boolean> => {
    if (!entry.capabilityCid) return false;
    const revocations = snapshot?.revocations ?? oplog.exportRevocations();

    if (revocations.length === 0) return false;

    let cached = snapshot?.revocationCache.get(entry.capabilityCid);

    if (!cached) {
      const allCaps =
        snapshot?.allCaps ??
        (() => {
          const map = new Map<string, CapabilityToken>(extraCapabilities);

          for (const cap of oplog.exportCapabilities()) {
            map.set(cap.cid, cap);
          }

          return map;
        })();
      const token = allCaps.get(entry.capabilityCid);

      if (!token) {
        const revoked = revocations.some(
          (rev) =>
            rev.cid === entry.capabilityCid && rev.revokedCutoff === undefined
        );

        cached = { cutoffs: [], revoked };
      } else {
        const trustRoots = options?.capabilityTrustRoots ?? [
          rootIssuerOf(token),
        ];
        const verified = await verifyCapability(token, {
          checkExpiration: false,
          resource: token.scope.resource,
          revocations,
          sensitivityLattice: lattice,
          trustRoots,
        });

        cached =
          !verified.ok && verified.code === 'revoked'
            ? { cutoffs: [], revoked: true }
            : verified.ok
              ? {
                  cutoffs: verified.verified.revocationCutoffs,
                  revoked: false,
                }
              : { cutoffs: [], revoked: false };
      }
      snapshot?.revocationCache.set(entry.capabilityCid, cached);
    }

    if (cached.revoked) return true;
    if (cached.cutoffs.length > 0 && entry.kind === 'oplog-entry') {
      const parsedId = parseOpId(entry.entryId);

      if (parsedId) {
        for (const rc of cached.cutoffs) {
          if (!versionVectorContains(rc.cutoff, parsedId)) {
            return true;
          }
        }
      }
    }

    return false;
  };

  const authorizeEntryWithSnapshot = async (
    entry: LengthyAuthorisedEntry,
    direction: 'inbound' | 'outbound',
    remotePeer: MeshRemotePeerContext,
    snapshot?: AuthEvalSnapshot
  ): Promise<MeshEntryGateDecision> => {
    // Control records always reconcile in Phase 1 (subject to crypto verification in commitEntry).
    if (
      entry.kind === 'legal-hold' ||
      entry.kind === 'revocation' ||
      entry.kind === 'capability' ||
      entry.kind === 'key-epoch' ||
      entry.kind === 'erasure'
    ) {
      if (entry.kind === 'erasure' && rejectedErasureIds.has(entry.entryId)) {
        return { allow: false, reason: 'legal-hold-conflict' };
      }

      return { allow: true };
    }

    // Never permit plaintext oplog-entry transfer on an E2EE-configured oplog.
    if (entry.kind === 'oplog-entry' && oplog.e2eeEnabled) {
      return { allow: false, reason: 'unauthorized' };
    }

    // Whole-document sensitivity clearance check for plaintext outbound/inbound data.
    if (
      direction === 'outbound' &&
      remotePeer.clearance !== undefined &&
      entry.kind === 'oplog-entry'
    ) {
      const docMax = readDocumentSensitivity(oplog.document(), {
        lattice,
      }).maxLabel;

      if (!lattice.dominates(remotePeer.clearance, docMax)) {
        return { allow: false, reason: 'clearance-exceeded' };
      }
    }

    // #41 Erasure tombstone check BEFORE any payload bytes cross the wire.
    if (await isTargetErased(entry, snapshot?.compliance)) {
      return { allow: false, reason: 'erased' };
    }

    // #30 revocation check before payload transfer. In 'mask-causal' mode (used by
    // multi-region SyncServer federation), oplog-entry causal headers still transfer so
    // downstream honest edits can converge while revoked changes are deterministically masked.
    if (
      !(
        entry.kind === 'oplog-entry' &&
        options?.revocationMode === 'mask-causal'
      ) &&
      (await isEntryRevoked(entry, snapshot))
    ) {
      return { allow: false, reason: 'revoked' };
    }

    return { allow: true };
  };

  const authorizeEntry = (
    entry: LengthyAuthorisedEntry,
    direction: 'inbound' | 'outbound',
    remotePeer: MeshRemotePeerContext
  ): Promise<MeshEntryGateDecision> =>
    authorizeEntryWithSnapshot(entry, direction, remotePeer);

  const listEntries = async (
    phase: 'control' | 'data',
    remotePeer: MeshRemotePeerContext
  ): Promise<readonly LengthyAuthorisedEntry[]> => {
    const out: LengthyAuthorisedEntry[] = [];

    if (phase === 'control') {
      const compliance = await getComplianceEntries();

      for (const rec of compliance) {
        const bytes = encodeCanonicalJsonBytes(rec);
        const digest = sha256HexSync(bytes);
        const isErasure = rec.kind === 'erasure-certificate';
        const entry: LengthyAuthorisedEntry = Object.freeze({
          available: bytes.byteLength,
          docId: oplog.docId,
          entryId: isErasure
            ? rec.certificateId
            : `${rec.holdId}:${holdSequenceOf(rec)}:${rec.kind}`,
          kind: isErasure ? 'erasure' : 'legal-hold',
          payloadDigest: digest,
          payloadLength: bytes.byteLength,
          signer: complianceSignerOf(rec),
          timestamp: Math.max(0, Math.floor(complianceEntryTimestamp(rec))),
        });

        setCachedPayload(cacheKey(entry), bytes);
        out.push(entry);
      }

      for (const cap of oplog.exportCapabilities()) {
        const bytes = encodeCanonicalJsonBytes(cap);
        const digest = sha256HexSync(bytes);
        const entry: LengthyAuthorisedEntry = Object.freeze({
          available: bytes.byteLength,
          capabilityCid: cap.cid,
          docId: oplog.docId,
          entryId: cap.cid,
          kind: 'capability',
          payloadDigest: digest,
          payloadLength: bytes.byteLength,
          signer: cap.issuer,
          timestamp: Math.max(0, Math.floor(cap.issuedAt)),
        });

        setCachedPayload(cacheKey(entry), bytes);
        out.push(entry);
      }

      for (const rev of oplog.exportRevocations()) {
        const bytes = encodeCanonicalJsonBytes(rev);
        const digest = sha256HexSync(bytes);
        const entry: LengthyAuthorisedEntry = Object.freeze({
          available: bytes.byteLength,
          capabilityCid: rev.cid,
          docId: oplog.docId,
          entryId: `${rev.cid}:${rev.revokedAt}:${digest.slice(0, 16)}`,
          kind: 'revocation',
          payloadDigest: digest,
          payloadLength: bytes.byteLength,
          signer: rev.issuer,
          timestamp: Math.max(0, Math.floor(rev.revokedAt)),
        });

        setCachedPayload(cacheKey(entry), bytes);
        out.push(entry);
      }

      for (const epoch of oplog.listKeyEpochs()) {
        const bytes = encodeCanonicalJsonBytes(epoch);
        const digest = sha256HexSync(bytes);
        const entry: LengthyAuthorisedEntry = Object.freeze({
          available: bytes.byteLength,
          docId: oplog.docId,
          entryId: epoch.epochId,
          epochId: epoch.epochId,
          kind: 'key-epoch',
          payloadDigest: digest,
          payloadLength: bytes.byteLength,
          timestamp: Math.max(0, Math.floor(epoch.depth)),
        });

        setCachedPayload(cacheKey(entry), bytes);
        out.push(entry);
      }

      for (const slot of await oplog.listDekSlots()) {
        const bytes = encodeCanonicalJsonBytes(slot);
        const digest = sha256HexSync(bytes);
        const entry: LengthyAuthorisedEntry = Object.freeze({
          available: bytes.byteLength,
          dekId: slot.dekId,
          docId: oplog.docId,
          entryId: `${slot.epochId}:${slot.retentionBucket}:${slot.dekId}`,
          epochId: slot.epochId,
          kind: 'dek-slot',
          payloadDigest: digest,
          payloadLength: bytes.byteLength,
          retentionBucket: slot.retentionBucket,
          timestamp: 0,
        });

        setCachedPayload(cacheKey(entry), bytes);
        out.push(entry);
      }

      return out;
    }

    // Phase 2 (Data): hoist compliance & revocation snapshot once per inventory pass.
    const snapshot = await buildAuthSnapshot();

    if (!oplog.e2eeEnabled) {
      let docClearsPeer = true;

      if (remotePeer.clearance !== undefined) {
        const docMax = readDocumentSensitivity(oplog.document(), {
          lattice,
        }).maxLabel;

        docClearsPeer = lattice.dominates(remotePeer.clearance, docMax);
      }

      if (docClearsPeer) {
        for (const entryObj of oplog.entries()) {
          const payload = await oplog.exportEntry(entryObj.id);

          if (!payload) continue;
          const digest = sha256HexSync(payload);
          const capCid =
            entryObj.onBehalfOf?.capabilityCid ?? entryObj.capabilityCid;
          const meta: LengthyAuthorisedEntry = Object.freeze({
            available: payload.byteLength,
            ...(capCid !== undefined ? { capabilityCid: capCid } : {}),
            docId: oplog.docId,
            entryId: formatOpId(entryObj.id),
            kind: 'oplog-entry',
            payloadDigest: digest,
            payloadLength: payload.byteLength,
            ...(entryObj.signer !== undefined
              ? { signer: entryObj.signer }
              : {}),
            timestamp: Math.max(
              0,
              Math.floor(entryObj.timestamp ?? entryObj.lamport)
            ),
          });

          const gate = await authorizeEntryWithSnapshot(
            meta,
            'outbound',
            remotePeer,
            snapshot
          );

          if (gate.allow) {
            setCachedPayload(cacheKey(meta), payload);
            out.push(meta);
          }
        }
      }
    }

    // E2EE envelopes (opaque ciphertexts gated by erasure tombstones and key epochs).
    for (const env of await oplog.listEnvelopes()) {
      const bytes = encodeCanonicalJsonBytes(env);
      const digest = sha256HexSync(bytes);
      const envId = await envelopeIdOf(env);
      const meta: LengthyAuthorisedEntry = Object.freeze({
        available: bytes.byteLength,
        ...(env.version === 2 ? { dekId: env.dekId } : {}),
        docId: oplog.docId,
        entryId: envId,
        epochId: env.epochId,
        kind: 'envelope',
        payloadDigest: digest,
        payloadLength: bytes.byteLength,
        ...(env.version === 2 ? { retentionBucket: env.retentionBucket } : {}),
        timestamp: 0,
      });

      const gate = await authorizeEntryWithSnapshot(
        meta,
        'outbound',
        remotePeer,
        snapshot
      );

      if (gate.allow) {
        setCachedPayload(cacheKey(meta), bytes);
        out.push(meta);
      }
    }

    // Optional #11 content-addressed blobs.
    if (options?.blobs) {
      const blobsStore = options.blobs;
      const blobMetas = blobsStore.list
        ? await blobsStore.list()
        : await (async () => {
            const uris = options.trackedBlobUris?.() ?? [];
            const res: Array<
              Readonly<{ hash: string; size: number; uri: string }>
            > = [];

            for (const uri of uris) {
              const st = await blobsStore.stat(uri);

              if (st) res.push(st);
            }

            return res;
          })();

      for (const bm of blobMetas) {
        const meta: LengthyAuthorisedEntry = Object.freeze({
          available: bm.size,
          docId: oplog.docId,
          entryId: bm.uri,
          kind: 'blob',
          payloadDigest: bm.hash,
          payloadLength: bm.size,
          timestamp: 0,
        });

        const gate = await authorizeEntryWithSnapshot(
          meta,
          'outbound',
          remotePeer,
          snapshot
        );

        if (gate.allow) {
          out.push(meta);
        }
      }
    }

    return out;
  };

  const readPayloadSlice = async (
    entry: LengthyAuthorisedEntry,
    offset: number,
    length: number
  ): Promise<Uint8Array | null> => {
    if (entry.kind === 'oplog-entry' && oplog.e2eeEnabled) {
      return null;
    }
    if (entry.kind === 'blob' && options?.blobs) {
      return options.blobs.read(entry.entryId, {
        end: offset + length,
        start: offset,
      });
    }
    const cached = payloadCache.get(cacheKey(entry));

    if (cached) {
      return cached.subarray(
        offset,
        Math.min(offset + length, cached.byteLength)
      );
    }
    let bytes: Uint8Array | null = null;

    if (entry.kind === 'oplog-entry') {
      const parsedId = parseOpId(entry.entryId);

      if (!parsedId) return null;
      bytes = await oplog.exportEntry(parsedId);
    } else if (entry.kind === 'legal-hold' || entry.kind === 'erasure') {
      const compliance = await getComplianceEntries();

      for (const rec of compliance) {
        if (entry.kind === 'erasure') {
          if (
            rec.kind === 'erasure-certificate' &&
            rec.certificateId === entry.entryId
          ) {
            bytes = encodeCanonicalJsonBytes(rec);
            break;
          }
        } else if (
          rec.kind !== 'erasure-certificate' &&
          `${rec.holdId}:${holdSequenceOf(rec)}:${rec.kind}` === entry.entryId
        ) {
          bytes = encodeCanonicalJsonBytes(rec);
          break;
        }
      }
    } else if (entry.kind === 'capability') {
      const cap =
        oplog.exportCapabilities().find((c) => c.cid === entry.entryId) ??
        extraCapabilities.get(entry.entryId);

      if (cap) {
        bytes = encodeCanonicalJsonBytes(cap);
      }
    } else if (entry.kind === 'revocation') {
      for (const rev of oplog.exportRevocations()) {
        const candidate = encodeCanonicalJsonBytes(rev);
        const digest = sha256HexSync(candidate);

        if (
          `${rev.cid}:${rev.revokedAt}:${digest.slice(0, 16)}` === entry.entryId
        ) {
          bytes = candidate;
          break;
        }
      }
    } else if (entry.kind === 'key-epoch') {
      const epoch = oplog
        .listKeyEpochs()
        .find((e) => e.epochId === entry.entryId);

      if (epoch) {
        bytes = encodeCanonicalJsonBytes(epoch);
      }
    } else if (entry.kind === 'dek-slot') {
      const slots = await oplog.listDekSlots();
      const slot = slots.find(
        (s) => `${s.epochId}:${s.retentionBucket}:${s.dekId}` === entry.entryId
      );

      if (slot) {
        bytes = encodeCanonicalJsonBytes(slot);
      }
    } else if (entry.kind === 'envelope') {
      const envelopes = await oplog.listEnvelopes();

      for (const env of envelopes) {
        if ((await envelopeIdOf(env)) === entry.entryId) {
          bytes = encodeCanonicalJsonBytes(env);
          break;
        }
      }
    }

    if (!bytes) return null;
    if (sha256HexSync(bytes) !== entry.payloadDigest) {
      return null;
    }

    return bytes.subarray(offset, Math.min(offset + length, bytes.byteLength));
  };

  const commitEntry = async (
    entry: LengthyAuthorisedEntry,
    payload: Uint8Array
  ): Promise<MeshCommitOutcome> => {
    if (entry.kind === 'legal-hold') {
      if (
        (!options?.holdTrustRoots || options.holdTrustRoots.length === 0) &&
        options?.allowUntrustedCompliance !== true
      ) {
        return {
          reason:
            'Inbound legal-hold requires non-empty holdTrustRoots or explicit allowUntrustedCompliance: true.',
          status: 'rejected',
        };
      }
      const record = decodeJsonBytes<HoldLedgerRecord>(payload);
      const existing = await getComplianceEntries();
      const holds = materializeHoldStates(existing);
      const existingState = holds.get(record.holdId);

      if (
        existingState &&
        (existingState.release !== undefined ||
          (record.kind !== 'legal-hold-release' &&
            existingState.latest.sequence >= record.sequence))
      ) {
        return { status: 'already-present' };
      }
      try {
        await oplog.applyHoldRecord(record, {
          ...(options?.holdTrustRoots && options.holdTrustRoots.length > 0
            ? { trustRoots: options.holdTrustRoots }
            : {}),
        });

        return { status: 'committed' };
      } catch (error) {
        return {
          reason: error instanceof Error ? error.message : String(error),
          status: 'rejected',
        };
      }
    }

    if (entry.kind === 'capability') {
      const token = decodeJsonBytes<CapabilityToken>(payload);

      if (extraCapabilities.has(token.cid)) {
        return { status: 'already-present' };
      }
      extraCapabilities.set(token.cid, token);
      await oplog.applyRevocations([], { capabilities: [token] });

      return { status: 'committed' };
    }

    if (entry.kind === 'revocation') {
      const rev = decodeJsonBytes<CapabilityRevocation>(payload);
      const res = await oplog.applyRevocations([rev], {
        capabilities: extraCapabilities.values(),
      });

      return res.addedCount > 0
        ? { status: 'committed' }
        : { status: 'already-present' };
    }

    if (entry.kind === 'key-epoch') {
      const epoch = decodeJsonBytes<KeyEpochRecord>(payload);

      if (oplog.listKeyEpochs().some((e) => e.epochId === epoch.epochId)) {
        return { status: 'already-present' };
      }
      try {
        await oplog.rotateEpoch(epoch);

        return { status: 'committed' };
      } catch (error) {
        return {
          reason: error instanceof Error ? error.message : String(error),
          status: 'rejected',
        };
      }
    }

    if (entry.kind === 'dek-slot') {
      const slot = decodeJsonBytes<ShreddableDekSlot>(payload);
      const ok = await oplog.importDekSlot(slot);

      return ok ? { status: 'committed' } : { status: 'already-present' };
    }

    if (entry.kind === 'erasure') {
      if (
        (!options?.erasureTrustRoots ||
          options.erasureTrustRoots.length === 0) &&
        options?.allowUntrustedCompliance !== true
      ) {
        return {
          reason:
            'Inbound erasure certificate requires non-empty erasureTrustRoots or explicit allowUntrustedCompliance: true.',
          status: 'rejected',
        };
      }
      const cert = decodeJsonBytes<ErasureCertificate>(payload);
      const res = await oplog.applyErasureCertificate(cert, {
        allowPlaintextPurge: true,
        ...(options?.erasureTrustRoots && options.erasureTrustRoots.length > 0
          ? { erasureTrustRoots: options.erasureTrustRoots }
          : {}),
      });

      if (res.status === 'applied') {
        purgeCachedDataPayloads();

        return { status: 'committed' };
      }
      if (res.status === 'already-applied') {
        purgeCachedDataPayloads();

        return { status: 'already-present' };
      }
      if (res.status === 'spoliation-conflict') {
        rejectedErasureIds.add(cert.certificateId);

        return {
          conflict: res.conflict,
          status: 'spoliation-conflict',
        };
      }

      return { reason: res.reason, status: 'rejected' };
    }

    if (entry.kind === 'oplog-entry') {
      if (oplog.e2eeEnabled) {
        return {
          reason: 'Plaintext oplog-entry rejected on E2EE-configured oplog.',
          status: 'rejected',
        };
      }
      const res = await oplog.importBatch([payload], {
        capabilities: extraCapabilities.values(),
        maskRevoked: true,
      });

      if (res.status === 'imported' || res.status === 'pending') {
        return { status: 'committed' };
      }
      if (res.status === 'noop') return { status: 'already-present' };

      return {
        reason: 'message' in res ? res.message : res.status,
        status: 'rejected',
      };
    }

    if (entry.kind === 'envelope') {
      const env = decodeJsonBytes<EncryptedEnvelope>(payload);
      const ok = await oplog.importEnvelope(env);

      return ok ? { status: 'committed' } : { status: 'already-present' };
    }

    if (entry.kind === 'blob') {
      if (!options?.blobs) {
        return { reason: 'No BlobStore configured.', status: 'rejected' };
      }
      const existing = await options.blobs.stat(entry.entryId);

      if (existing) return { status: 'already-present' };
      const stored = await options.blobs.put(payload);

      if (stored.hash !== entry.payloadDigest) {
        return {
          reason: 'Stored blob hash mismatch.',
          status: 'rejected',
        };
      }

      return { status: 'committed' };
    }

    return { reason: 'Unsupported entry kind.', status: 'rejected' };
  };

  const policyGeneration = async (): Promise<string> => {
    const compliance = await getComplianceEntries();
    const revocations = oplog.exportRevocations();

    return sha256HexSync(
      canonicalJsonString({
        complianceCount: compliance.length,
        revocationCount: revocations.length,
      })
    ).slice(0, 16);
  };

  return Object.freeze({
    authorizeEntry,
    commitEntry,
    docId: oplog.docId,
    listEntries,
    peerId: oplog.peerId,
    policyGeneration,
    readPayloadSlice,
  });
};
