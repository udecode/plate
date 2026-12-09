import {
  buildComplianceLedger,
  type ComplianceLedger,
  type ComplianceLedgerEntry,
  computeDestroyedKeyDigest,
  decryptEnvelope,
  type EncryptedEnvelope,
  type ErasureCertificate,
  issueErasureCertificate,
  type KeyEpochId,
  type KeyEpochRecord,
  type VerifiedKeyEpochGraph,
} from '../../sync/local';
import {
  appendChunkedComplianceEntry,
  evaluateDualClockLegalHolds,
  loadChunkedComplianceLedger,
} from '../../sync/wire/compliance-ledger';
import type { DidKey } from '../../sync/wire/did-key';
import { materializeHoldStates } from '../../sync/wire/ediscovery';
import { isPlainObject } from '../../sync/wire/json';
import { validateHoldTransition } from '../../sync/wire/legal-hold-eval';
import type {
  StorageAdapter,
  StorageKey,
} from '../../sync/wire/storage-adapter';
import {
  deriveBlobSlotId,
  resolveBlobEpochKey,
  verifyBlobAncestorGraph,
  verifyBlobEpochGraph,
} from './crypto';
import {
  DEFAULT_GC_GRACE_MS,
  parseHeadRecord,
  parsePlaintextSlot,
  STORE_GC_COMMIT_LOCK,
  throwIfAborted,
  uniqueSlotIds,
  UTF8_DECODER,
  UTF8_ENCODER,
} from './store-helpers';
import {
  type BlobE2eeConfig,
  type BlobGcReport,
  type BlobHash,
  type BlobStore,
  BlobStoreError,
  type BlobUri,
  type CreateBlobStoreOptions,
} from './types';
import { blobHashFromUri, formatBlobUri, isBlobHash, isBlobUri } from './uri';

export type BlobStoreComplianceDeps = Readonly<{
  allowLocalComplianceExpiry: boolean;
  assertAlive: () => void;
  assertValidUri: (uri: BlobUri) => BlobHash;
  complianceLedgerPrefix: () => StorageKey;
  configuredHoldTrustRoots: readonly DidKey[] | undefined;
  e2ee: BlobE2eeConfig | undefined;
  headKey: (objectId: string) => StorageKey;
  headsPrefix: () => StorageKey;
  loadComplianceEntries: () => Promise<ComplianceLedgerEntry[]>;
  namespace: string;
  now: () => number;
  objectPrefix: (objectId: string) => StorageKey;
  remote: CreateBlobStoreOptions['remote'];
  shreddedSlotKey: (slotId: BlobHash) => StorageKey;
  shreddedUriKey: (hash: BlobHash) => StorageKey;
  slotKey: (slotId: BlobHash) => StorageKey;
  storage: StorageAdapter;
  withLock: <T>(
    lockName: string,
    signal: AbortSignal | undefined,
    fn: () => Promise<T>
  ) => Promise<T>;
}>;

export const createBlobStoreCompliance = (
  deps: BlobStoreComplianceDeps
): Pick<
  BlobStore,
  'applyHoldRecord' | 'collectGarbage' | 'cryptoShred' | 'listComplianceLedger'
> => {
  const {
    allowLocalComplianceExpiry,
    assertAlive,
    assertValidUri,
    complianceLedgerPrefix,
    configuredHoldTrustRoots,
    e2ee,
    headKey,
    headsPrefix,
    loadComplianceEntries,
    namespace,
    now,
    objectPrefix,
    remote,
    shreddedSlotKey,
    shreddedUriKey,
    slotKey,
    storage,
    withLock,
  } = deps;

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
        const holdStates = materializeHoldStates(complianceEntries);
        const candidateBlobUris = new Set<BlobUri>();

        for (const state of holdStates.values()) {
          if (state.release) continue;
          if (state.latest.scope.blobUris) {
            for (const u of state.latest.scope.blobUris) {
              if (isBlobUri(u)) candidateBlobUris.add(u);
            }
          }
          if (state.latest.scope.docIds && gcOptions.docHoldBlobUris) {
            for (const docId of state.latest.scope.docIds) {
              const uris = gcOptions.docHoldBlobUris.get(docId);

              if (uris) {
                for (const u of uris) {
                  if (isBlobUri(u)) candidateBlobUris.add(u);
                }
              }
            }
          }
        }
        const failClosedHoldAll = evaluateDualClockLegalHolds(
          complianceEntries,
          {
            blobUri: '__gc_probe__',
            ...(gcOptions.docHoldBlobUris !== undefined
              ? { docHoldBlobUris: new Set<string>() }
              : {}),
          },
          {
            allowLocalComplianceExpiry,
            clientAdvisoryClock: true,
            now: gcNow,
          }
        ).held;
        const heldBlobUris = new Set<BlobUri>();

        for (const uri of candidateBlobUris) {
          if (
            evaluateDualClockLegalHolds(
              complianceEntries,
              {
                blobUri: uri,
                ...(gcOptions.docHoldBlobUris !== undefined
                  ? { docHoldBlobUrisByDocId: gcOptions.docHoldBlobUris }
                  : {}),
              },
              {
                allowLocalComplianceExpiry,
                clientAdvisoryClock: true,
                now: gcNow,
              }
            ).held
          ) {
            heldBlobUris.add(uri);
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
      const { entries, nextSequence } = await loadChunkedComplianceLedger(
        storage,
        complianceLedgerPrefix()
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
        throw new BlobStoreError('worm-violation', checked.reason);
      }
      await appendChunkedComplianceEntry(
        storage,
        complianceLedgerPrefix(),
        entries,
        record,
        nextSequence
      );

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
      const { entries, nextSequence } = await loadChunkedComplianceLedger(
        storage,
        complianceLedgerPrefix()
      );
      const callerNow = shredOptions.now ?? now();
      const holdCheck = evaluateDualClockLegalHolds(
        entries,
        {
          blobUri: uri,
          ...(shredOptions.docHoldBlobUris !== undefined
            ? { docHoldBlobUrisByDocId: shredOptions.docHoldBlobUris }
            : {}),
        },
        {
          allowLocalComplianceExpiry,
          clientAdvisoryClock: true,
          now: callerNow,
        }
      );
      const erasedAt = holdCheck.effectiveNow;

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
        if (remote && !shredOptions.localOnly && !remote.deleteManifest) {
          throw new BlobStoreError(
            'remote-unavailable',
            'BlobRemote does not implement deleteManifest; pass localOnly: true for a local-replica erasure attestation.'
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
        }
        const replicaScope: 'local-and-remote' | 'local-replica' =
          remote && !shredOptions.localOnly
            ? 'local-and-remote'
            : 'local-replica';
        const digest = await computeDestroyedKeyDigest({
          hash,
          method: 'storage-purge',
          namespace,
          uri,
        });
        // Issue the signed certificate first so signer failures never touch local or remote state.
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

        // For local-and-remote attestations, confirm remote deletion before persisting
        // the WORM certificate so a remote outage never records a false remote-erasure claim.
        if (remote && !shredOptions.localOnly && remote.deleteManifest) {
          await remote.deleteManifest(hash, { signal: shredOptions.signal });
        }

        // Persist the WORM certificate before deleting local slots/chunks so a local
        // compliance storage failure leaves local data intact for retry.
        await appendChunkedComplianceEntry(
          storage,
          complianceLedgerPrefix(),
          entries,
          cert,
          nextSequence
        );

        await storage.save(
          shreddedUriKey(hash),
          UTF8_ENCODER.encode(JSON.stringify({ erasedAt, uri }))
        );
        await storage.save(
          shreddedSlotKey(hash),
          UTF8_ENCODER.encode(JSON.stringify({ erasedAt, slotId: hash }))
        );
        if (localSlotBytes) {
          await storage.remove(slotKey(hash));
        }
        for (const objId of objectIds) {
          await storage.removeRange(objectPrefix(objId));
          await storage.remove(headKey(objId));
        }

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
      const localSlotExists = new Set<BlobHash>();

      for (const candidateSlotId of candidateSlotIds) {
        const localSlotBytes = await storage.load(slotKey(candidateSlotId));

        if (localSlotBytes) {
          localSlotExists.add(candidateSlotId);
          destroyedKeyDigests.push(
            await computeDestroyedKeyDigest({
              domainId: e2ee.domainId,
              slotId: candidateSlotId,
              spaceId: e2ee.spaceId,
              uri,
            })
          );
          destroyedSlotIds.push(candidateSlotId);
        } else if (remote && !shredOptions.localOnly) {
          const remoteExists = remote.hasManifest
            ? await remote.hasManifest(candidateSlotId, {
                signal: shredOptions.signal,
              })
            : (await remote.getManifest(candidateSlotId, {
                signal: shredOptions.signal,
              })) !== null;

          if (remoteExists) {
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
      }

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

      // Issue the signed certificate first so signer failures never touch local or remote state.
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

      // Confirm remote deletion before persisting a local-and-remote WORM certificate
      // so a remote outage never records a false remote-erasure attestation.
      if (remote && !shredOptions.localOnly && remote.deleteManifest) {
        for (const candidateSlotId of candidateSlotIds) {
          await remote.deleteManifest(candidateSlotId, {
            signal: shredOptions.signal,
          });
        }
      }

      // Persist the WORM certificate before deleting local slots so a local storage
      // failure leaves local slots intact while anti-resurrection checks also read the ledger.
      await appendChunkedComplianceEntry(
        storage,
        complianceLedgerPrefix(),
        entries,
        cert,
        nextSequence
      );

      for (const candidateSlotId of candidateSlotIds) {
        await storage.save(
          shreddedSlotKey(candidateSlotId),
          UTF8_ENCODER.encode(
            JSON.stringify({ erasedAt, slotId: candidateSlotId, uri })
          )
        );
        if (localSlotExists.has(candidateSlotId)) {
          await storage.remove(slotKey(candidateSlotId));
        }
      }

      await storage.save(
        shreddedUriKey(hash),
        UTF8_ENCODER.encode(JSON.stringify({ erasedAt, uri }))
      );

      return cert;
    });
  };

  return {
    applyHoldRecord,
    collectGarbage,
    cryptoShred,
    listComplianceLedger,
  };
};
