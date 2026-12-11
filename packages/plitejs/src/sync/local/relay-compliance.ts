import {
  appendChunkedComplianceEntry,
  evaluateDualClockLegalHolds,
  loadChunkedComplianceLedger,
} from '../wire/compliance-ledger';
import {
  computeDestroyedKeyDigest,
  type ErasureBasis,
  type ErasureCertificate,
  issueErasureCertificate,
} from '../wire/crypto-shred';
import type { DidKey, SigningInput } from '../wire/did-key';
import {
  buildComplianceLedger,
  type ComplianceLedger,
  type ComplianceLedgerEntry,
  materializeHoldStates,
} from '../wire/ediscovery';
import type {
  LegalHoldExtensionRecord,
  LegalHoldRecord,
  LegalHoldReleaseRecord,
} from '../wire/legal-hold';
import { validateHoldTransition } from '../wire/legal-hold-eval';
import type { StorageAdapter, StorageKey } from '../wire/storage-adapter';
import {
  decodeJsonBytes,
  encodeJsonBytes,
  type EncryptedEnvelope,
  type EnvelopeAuditMetadata,
  isShreddableDekSlot,
  type KeyEpochId,
  type KeyEpochRecord,
  type ShreddableDekSlot,
  type VerifiedKeyEpochGraph,
  verifyShreddableDekSlotSignature,
} from './crypto';
import { LocalSyncError } from './errors';

export const RELAY_NAMESPACE = 'blind-relay';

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
        | 'crypto-shredded'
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
  /** Trusted root `did:key`s for WORM `LegalHold` placement/extension/release on this relay. */
  holdTrustRoots?: readonly DidKey[];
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

/** Result of publishing a write-once `ShreddableDekSlot` to a `BlindRelay`. */
export type BlindRelayDekPublishResult =
  | Readonly<{ dekId: string; ok: true }>
  | Readonly<{
      message: string;
      ok: false;
      reason:
        | 'crypto-shredded'
        | 'invalid-signature'
        | 'key-pending'
        | 'unauthorized'
        | 'unsupported-version';
    }>;

/** Options for `BlindRelay.cryptoShred`. */
export type BlindRelayCryptoShredOptions = Readonly<{
  basis?: ErasureBasis;
  bucketIds?: readonly string[];
  epochIds?: readonly KeyEpochId[];
  now?: number;
  reason?: string;
  signer: SigningInput;
}>;

/**
 * Content-blind zero-knowledge relay authority supporting causal BeeKEM key-epoch DAGs.
 * Verifies signed `KeyEpochRecord` graphs, writer roles, concurrent revocation safety,
 * lagging-writer depth limits, and envelope Ed25519 signatures without ever holding a DEK.
 */
export type BlindRelay = Readonly<{
  applyHoldRecord: (
    spaceId: string,
    docId: string,
    record: LegalHoldExtensionRecord | LegalHoldRecord | LegalHoldReleaseRecord,
    options?: Readonly<{ now?: number }>
  ) => Promise<ComplianceLedger>;
  cryptoShred: (
    spaceId: string,
    docId: string,
    options: BlindRelayCryptoShredOptions
  ) => Promise<ErasureCertificate>;
  listComplianceLedger: (
    spaceId: string,
    docId: string
  ) => Promise<ComplianceLedger>;
  listDekSlots: (
    spaceId: string,
    docId: string
  ) => Promise<readonly ShreddableDekSlot[]>;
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
  publishDekSlot: (
    slot: ShreddableDekSlot
  ) => Promise<BlindRelayDekPublishResult>;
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
  applyHoldRecord?: (
    record: LegalHoldExtensionRecord | LegalHoldRecord | LegalHoldReleaseRecord,
    options?: Readonly<{ now?: number }>
  ) => Promise<ComplianceLedger>;
  cryptoShred?: (
    options: BlindRelayCryptoShredOptions
  ) => Promise<ErasureCertificate>;
  listComplianceLedger?: () => Promise<ComplianceLedger>;
  listDekSlots?: () => Promise<readonly ShreddableDekSlot[]>;
  listEnvelopes: (
    options?: Readonly<{
      cursor?: string;
      limit?: number;
      maxResponseBytes?: number;
    }>
  ) => Promise<BlindRelayEnvelopePage>;
  listEpochs: () => Promise<readonly KeyEpochRecord[]>;
  publishDekSlot?: (
    slot: ShreddableDekSlot
  ) => Promise<BlindRelayDekPublishResult>;
  publishEnvelope: (
    envelope: EncryptedEnvelope
  ) => Promise<BlindRelayPublishResult>;
  publishEpoch: (record: KeyEpochRecord) => Promise<BlindRelayEpochResult>;
  subscribe: (listener: (event: BlindRelayEvent) => void) => () => void;
}>;

const relayComplianceLedgerPrefix = (
  spaceId: string,
  docId: string
): StorageKey => [RELAY_NAMESPACE, spaceId, docId, 'compliance', 'ledger'];

export const loadRelayComplianceEntries = async (
  storage: StorageAdapter,
  spaceId: string,
  docId: string
): Promise<ComplianceLedgerEntry[]> => {
  const { entries } = await loadChunkedComplianceLedger(
    storage,
    relayComplianceLedgerPrefix(spaceId, docId)
  );

  return entries;
};

export const isRelayTargetShreddedInLedger = (
  entries: readonly ComplianceLedgerEntry[],
  epochId: KeyEpochId,
  retentionBucket: string,
  dekId: string
): boolean => {
  for (const entry of entries) {
    if (entry.kind !== 'erasure-certificate') continue;
    if (entry.shreddedDekIds.includes(dekId)) return true;
    const buckets = entry.target.retentionBuckets;
    const bucketMatch =
      buckets !== undefined && buckets.includes(retentionBucket);
    const epochMatch = entry.shreddedEpochIds.includes(epochId);

    if (bucketMatch && (entry.shreddedEpochIds.length === 0 || epochMatch)) {
      return true;
    }
    if (epochMatch && (!buckets || buckets.length === 0)) return true;
  }

  return false;
};

export const createRelayComplianceMethods = (
  host: Readonly<{
    configuredHoldTrustRoots: readonly DidKey[] | undefined;
    getVerifiedGraph: (
      spaceId: string,
      docId: string
    ) => Promise<VerifiedKeyEpochGraph | null>;
    serializeDoc: <T>(
      spaceId: string,
      docId: string,
      fn: () => Promise<T>
    ) => Promise<T>;
    storage: StorageAdapter;
  }>
) => {
  const { configuredHoldTrustRoots, getVerifiedGraph, serializeDoc, storage } =
    host;

  return {
    applyHoldRecord: (
      spaceId: string,
      docId: string,
      record:
        | LegalHoldExtensionRecord
        | LegalHoldRecord
        | LegalHoldReleaseRecord
    ): Promise<ComplianceLedger> =>
      serializeDoc(spaceId, docId, async () => {
        const { entries, nextSequence } = await loadChunkedComplianceLedger(
          storage,
          relayComplianceLedgerPrefix(spaceId, docId)
        );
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
          throw new LocalSyncError('worm-violation', checked.reason);
        }
        await appendChunkedComplianceEntry(
          storage,
          relayComplianceLedgerPrefix(spaceId, docId),
          entries,
          record,
          nextSequence
        );

        return buildComplianceLedger(docId, entries);
      }),
    cryptoShred: (
      spaceId: string,
      docId: string,
      shredOptions: BlindRelayCryptoShredOptions
    ): Promise<ErasureCertificate> =>
      serializeDoc(spaceId, docId, async () => {
        const { entries, nextSequence } = await loadChunkedComplianceLedger(
          storage,
          relayComplianceLedgerPrefix(spaceId, docId)
        );
        const callerNow = shredOptions.now ?? Date.now();
        const [ledgerBefore, dekChunks] = await Promise.all([
          buildComplianceLedger(docId, entries),
          storage.loadRange([RELAY_NAMESPACE, spaceId, docId, 'deks']),
        ]);
        const targetEpochs = shredOptions.epochIds
          ? new Set(shredOptions.epochIds)
          : null;
        const targetBuckets = shredOptions.bucketIds
          ? new Set(shredOptions.bucketIds)
          : null;

        const lingeringChunks: Array<(typeof dekChunks)[number]> = [];
        const matchingChunks: Array<
          Readonly<{
            chunk: (typeof dekChunks)[number];
            slot: ShreddableDekSlot;
          }>
        > = [];
        const candidateEpochIds = new Set<string>(shredOptions.epochIds);

        for (const chunk of dekChunks) {
          const parsed = decodeJsonBytes(chunk.data);

          if (!isShreddableDekSlot(parsed)) continue;
          if (
            isRelayTargetShreddedInLedger(
              entries,
              parsed.epochId,
              parsed.retentionBucket,
              parsed.dekId
            )
          ) {
            lingeringChunks.push(chunk);
            continue;
          }
          if (targetEpochs && !targetEpochs.has(parsed.epochId)) continue;
          if (targetBuckets && !targetBuckets.has(parsed.retentionBucket)) {
            continue;
          }
          matchingChunks.push({ chunk, slot: parsed });
          candidateEpochIds.add(parsed.epochId);
        }

        const holdCheck = evaluateDualClockLegalHolds(
          entries,
          { docId, epochIds: [...candidateEpochIds], workspaceId: spaceId },
          { now: callerNow }
        );
        const now = holdCheck.effectiveNow;

        if (holdCheck.held) {
          throw new LocalSyncError(
            'legal-hold-active',
            `Cannot shred relay DEKs for doc "${docId}" while active WORM legal hold(s) [${holdCheck.blockingHoldIds.join(', ')}] are in effect.`
          );
        }

        // Sweep any lingering DEK slots already covered by a durable ErasureCertificate
        // from an earlier interrupted shred only after confirming no active legal hold blocks us.
        for (const chunk of lingeringChunks) {
          await storage.remove(chunk.key);
        }

        const destroyedKeyDigests: string[] = [];
        const shreddedDekIds: string[] = [];
        const shreddedBuckets = new Set<string>();
        const shreddedEpochs = new Set<KeyEpochId>();

        for (const { slot: parsed } of matchingChunks) {
          destroyedKeyDigests.push(
            await computeDestroyedKeyDigest({
              dekId: parsed.dekId,
              docId: parsed.docId,
              epochId: parsed.epochId,
              retentionBucket: parsed.retentionBucket,
              slotSig: parsed.sig,
              spaceId: parsed.spaceId,
            })
          );
          shreddedDekIds.push(parsed.dekId);
          shreddedBuckets.add(parsed.retentionBucket);
          shreddedEpochs.add(parsed.epochId);
        }

        if (shreddedDekIds.length === 0) {
          throw new LocalSyncError(
            'crypto-shred-requires-dek',
            `No matching shreddable DEK slots found on relay for (${spaceId}, ${docId}).`
          );
        }

        const cert = await issueErasureCertificate({
          basis: shredOptions.basis ?? 'gdpr-art-17',
          destroyedKeyDigests,
          erasedAt: now,
          ledgerHeadHash: ledgerBefore.headHash,
          method: 'cryptographic-erasure',
          ...(shredOptions.reason !== undefined
            ? { reason: shredOptions.reason }
            : {}),
          replicaScope: 'local-and-remote',
          shreddedDekIds,
          shreddedEpochIds: [...shreddedEpochs],
          signer: shredOptions.signer,
          target: {
            docId,
            epochIds: [...shreddedEpochs],
            retentionBuckets: [...shreddedBuckets],
            scope: 'document',
          },
        });

        // Persist the WORM certificate before deleting DEK slots so a crash
        // or storage failure never destroys keys without an anti-resurrection record.
        await appendChunkedComplianceEntry(
          storage,
          relayComplianceLedgerPrefix(spaceId, docId),
          entries,
          cert,
          nextSequence
        );

        for (const { chunk } of matchingChunks) {
          await storage.remove(chunk.key);
        }

        return cert;
      }),
    listComplianceLedger: (
      spaceId: string,
      docId: string
    ): Promise<ComplianceLedger> =>
      serializeDoc(spaceId, docId, async () => {
        const entries = await loadRelayComplianceEntries(
          storage,
          spaceId,
          docId
        );

        return buildComplianceLedger(docId, entries);
      }),
    listDekSlots: (
      spaceId: string,
      docId: string
    ): Promise<readonly ShreddableDekSlot[]> =>
      serializeDoc(spaceId, docId, async () => {
        const [entries, chunks] = await Promise.all([
          loadRelayComplianceEntries(storage, spaceId, docId),
          storage.loadRange([RELAY_NAMESPACE, spaceId, docId, 'deks']),
        ]);
        const slots: ShreddableDekSlot[] = [];

        for (const chunk of chunks) {
          const parsed = decodeJsonBytes(chunk.data);

          if (!isShreddableDekSlot(parsed)) continue;
          if (
            isRelayTargetShreddedInLedger(
              entries,
              parsed.epochId,
              parsed.retentionBucket,
              parsed.dekId
            )
          ) {
            continue;
          }
          slots.push(parsed);
        }

        return Object.freeze(slots);
      }),
    publishDekSlot: async (
      slot: ShreddableDekSlot
    ): Promise<BlindRelayDekPublishResult> => {
      if (!isShreddableDekSlot(slot)) {
        return Object.freeze({
          message: 'Unsupported or malformed ShreddableDekSlot.',
          ok: false,
          reason: 'unsupported-version' as const,
        });
      }

      return serializeDoc(slot.spaceId, slot.docId, async () => {
        const entries = await loadRelayComplianceEntries(
          storage,
          slot.spaceId,
          slot.docId
        );

        if (
          isRelayTargetShreddedInLedger(
            entries,
            slot.epochId,
            slot.retentionBucket,
            slot.dekId
          )
        ) {
          return Object.freeze({
            message: `DEK slot "${slot.dekId}" targets a cryptographically shredded bucket or epoch.`,
            ok: false,
            reason: 'crypto-shredded' as const,
          });
        }
        const graph = await getVerifiedGraph(slot.spaceId, slot.docId);

        if (!graph) {
          return Object.freeze({
            message: 'No KeyEpochRecord published for document.',
            ok: false,
            reason: 'key-pending' as const,
          });
        }
        const targetEpoch = graph.epochs.find(
          (e) => e.epochId === slot.epochId
        );

        if (!targetEpoch) {
          return Object.freeze({
            message: `Unknown epochId ${slot.epochId}.`,
            ok: false,
            reason: 'key-pending' as const,
          });
        }
        const sigCheck = await verifyShreddableDekSlotSignature(
          slot,
          targetEpoch,
          graph
        );

        if (!sigCheck.ok) {
          return Object.freeze({
            message: `DEK slot rejected: ${sigCheck.reason}.`,
            ok: false,
            reason: sigCheck.reason,
          });
        }
        const slotKey = [
          RELAY_NAMESPACE,
          slot.spaceId,
          slot.docId,
          'deks',
          slot.epochId,
          slot.retentionBucket,
          slot.dekId,
        ] as const;
        const encodedSlot = encodeJsonBytes(slot);
        const existing = await storage.load(slotKey);

        if (existing) {
          const identical =
            existing.byteLength === encodedSlot.byteLength &&
            existing.every((byte, idx) => byte === encodedSlot[idx]);

          if (!identical) {
            return Object.freeze({
              message: `Conflicting DEK slot already exists for "${slot.dekId}".`,
              ok: false,
              reason: 'unauthorized' as const,
            });
          }
        } else {
          await storage.save(slotKey, encodedSlot);
        }

        return Object.freeze({ dekId: slot.dekId, ok: true });
      });
    },
  };
};
