import { canonicalJsonString } from '../../core/canonical-digest';
import { documentChangeBetween } from '../../core/change/document-change';
import type { JsonEditorValue } from '../../core/change/tokens';
import { collectAllValueElementIds } from '../../core/change/v4/ids';
import { cloneValue } from '../../core/clone';
import { getEditorRuntimeOwner } from '../../core/editor-runtime';
import { getCompiledEditorSchema } from '../../core/plugin-registry';
import { getValueRecords, withValueRecords } from '../../core/record-store';
import { schemaSetValuedResolver } from '../../core/schema-compiler';
import type { AnyEditor } from '../../interfaces/editor';
import { utf8ByteLength } from '../wire/chunking';
import {
  computeDestroyedKeyDigest,
  type ErasureCertificate,
  issueErasureCertificate,
  verifyErasureCertificate,
} from '../wire/crypto-shred';
import type { DidKey, SigningInput } from '../wire/did-key';
import {
  buildComplianceLedger,
  type ComplianceLedger,
  complianceEntryTimestamp,
  createEDiscoveryManifest,
  type EDiscoveryManifest,
  type SpoliationConflict,
} from '../wire/ediscovery';
import type {
  LegalHoldExtensionRecord,
  LegalHoldRecord,
  LegalHoldReleaseRecord,
} from '../wire/legal-hold';
import { documentDigestOf, documentOf, sameDocument } from '../wire/protocol';
import { sha256HexSync } from '../wire/sha256';
import { seedOwnersOf } from './owners';
import { withUncertainStorageWrite } from './room-slot';
import {
  type LoadedRoom,
  type Peer,
  type Slot,
  SYNC_FEDERATION_ORIGIN,
  type SyncServerApplyFederatedErasureOptions,
  type SyncServerApplyFederatedErasureResult,
  type SyncServerApplyFederatedInput,
  type SyncServerApplyFederatedResult,
  type SyncServerCryptoShredOptions,
  type SyncServerEDiscoveryOptions,
  type SyncSettledEvent,
} from './server-types';
import type {
  Checkpoint,
  StoredEntry,
  StoredRoom,
  SyncStorage,
  SyncStorageExpected,
} from './storage';
import { evaluateComplianceHoldsForRoom } from './storage-policy';

export type ServerComplianceApiDeps = Readonly<{
  configuredHoldTrustRoots?: readonly DidKey[];
  emitSettled: (event: SyncSettledEvent) => void;
  enqueueSlotTurn: <T>(
    name: string,
    slot: Slot,
    fn: () => Promise<T> | T,
    options?: Readonly<{
      checkUnload?: boolean;
      nestedKind?: 'control' | 'none' | 'write';
      touchIdle?: boolean;
    }>
  ) => Promise<T>;
  nowMs: () => number;
  renewEditor: (room: LoadedRoom) => void;
  replayEntries: (
    name: string,
    checkpoint: Checkpoint,
    entries: readonly StoredEntry[],
    version: number
  ) => Readonly<{ baseValue: JsonEditorValue }>;
  resetEpochInTurn: (
    name: string,
    slot: Slot,
    options?: Readonly<{
      at?: number;
      complianceEntry?: ErasureCertificate;
      expected?: SyncStorageExpected;
      holdEvalAt?: number;
    }>
  ) => Promise<Readonly<{ alreadyApplied?: true; room: StoredRoom }>>;
  slotOf: (name: string) => Slot;
  storage: SyncStorage;
  writeTurn: <T>(
    name: string,
    fn: (room: LoadedRoom, slot: Slot) => Promise<T>,
    options?: Readonly<{
      excludePeer?: Peer;
      nestedKind?: 'control' | 'none' | 'write';
    }>
  ) => Promise<T>;
}>;

export const createServerComplianceApi = (deps: ServerComplianceApiDeps) => {
  const {
    configuredHoldTrustRoots,
    emitSettled,
    enqueueSlotTurn,
    nowMs,
    renewEditor,
    replayEntries,
    resetEpochInTurn,
    slotOf,
    storage,
    writeTurn,
  } = deps;

  const applyHoldRecord = async (
    name: string,
    record: LegalHoldExtensionRecord | LegalHoldRecord | LegalHoldReleaseRecord,
    _options?: Readonly<{ now?: number }>
  ): Promise<ComplianceLedger> => {
    const { appendComplianceEntry, listComplianceEntries } = storage;

    if (!appendComplianceEntry || !listComplianceEntries) {
      throw new Error(
        'SyncStorage does not support WORM compliance ledger operations (appendComplianceEntry/listComplianceEntries).'
      );
    }
    const slot = slotOf(name);

    return enqueueSlotTurn(
      name,
      slot,
      async () => {
        const appended = await appendComplianceEntry(name, record, {
          ...(configuredHoldTrustRoots
            ? { trustRoots: configuredHoldTrustRoots }
            : {}),
        });

        if (!appended.ok) {
          throw new Error(
            `WORM legal hold rejected for room "${name}": ${appended.message}`
          );
        }
        const entries = await listComplianceEntries(name);

        return buildComplianceLedger(name, entries);
      },
      { checkUnload: false, nestedKind: 'write' }
    );
  };

  const listComplianceLedger = async (
    name: string,
    options?: Readonly<{ signer?: SigningInput }>
  ): Promise<ComplianceLedger> => {
    const entries = storage.listComplianceEntries
      ? await storage.listComplianceEntries(name)
      : [];

    return buildComplianceLedger(name, entries, options?.signer);
  };

  const cryptoShred = async (
    name: string,
    options: SyncServerCryptoShredOptions
  ): Promise<ErasureCertificate> => {
    if (options.allowPlaintextPurge !== true) {
      throw new Error(
        `SyncServer room "${name}" stores plaintext checkpoints without shreddable DEKs; pass allowPlaintextPurge: true for storage-purge or use E2EE BlindRelay cryptographic erasure.`
      );
    }
    const { appendComplianceEntry, listComplianceEntries } = storage;

    if (!appendComplianceEntry || !listComplianceEntries) {
      throw new Error(
        'SyncStorage does not support WORM compliance ledger operations.'
      );
    }
    const slot = slotOf(name);

    return enqueueSlotTurn(
      name,
      slot,
      async () => {
        const [entriesBefore, priorRoom] = await Promise.all([
          listComplianceEntries(name),
          storage.peek(name),
        ]);
        const callerNow = options.now ?? nowMs();
        const highWater = entriesBefore.reduce(
          (max, e) => Math.max(max, complianceEntryTimestamp(e)),
          0
        );
        const effectiveNow = Math.max(highWater, callerNow);
        const holdCheck = evaluateComplianceHoldsForRoom(
          entriesBefore,
          name,
          priorRoom?.epoch,
          callerNow
        );

        if (holdCheck.held) {
          throw new Error(
            `Cannot erase room "${name}" while active WORM legal hold(s) [${holdCheck.blockingHoldIds.join(', ')}] are in effect.`
          );
        }

        const [ledgerBefore, destroyedDigest] = await Promise.all([
          buildComplianceLedger(name, entriesBefore),
          computeDestroyedKeyDigest({
            epoch: priorRoom?.epoch ?? null,
            head: priorRoom?.head ?? 0,
            method: 'storage-purge',
            room: name,
          }),
        ]);

        const cert = await issueErasureCertificate({
          basis: options.basis ?? 'gdpr-art-17',
          destroyedKeyDigests: [destroyedDigest],
          erasedAt: effectiveNow,
          ledgerHeadHash: ledgerBefore.headHash,
          method: 'storage-purge',
          ...(options.reason !== undefined ? { reason: options.reason } : {}),
          replicaScope: 'local-replica',
          ...(priorRoom ? { shreddedEpochIds: [priorRoom.epoch] } : {}),
          signer: options.signer,
          target: {
            docId: name,
            ...(priorRoom ? { epochIds: [priorRoom.epoch] } : {}),
            room: name,
            scope: 'room',
          },
        });

        await resetEpochInTurn(name, slot, {
          at: effectiveNow,
          complianceEntry: cert,
          holdEvalAt: callerNow,
          ...(priorRoom
            ? {
                expected: {
                  epoch: priorRoom.epoch,
                  head: priorRoom.head,
                  revision: priorRoom.revision,
                },
              }
            : {}),
        });

        const entriesAfter = await listComplianceEntries(name);
        const alreadyRecorded = entriesAfter.some(
          (entry) =>
            entry.kind === 'erasure-certificate' &&
            entry.certificateId === cert.certificateId
        );

        if (!alreadyRecorded) {
          const appended = await appendComplianceEntry(name, cert);

          if (!appended.ok) {
            throw new Error(
              `Failed to record erasure certificate for room "${name}": ${appended.message}`
            );
          }
        }

        return cert;
      },
      { checkUnload: true, nestedKind: 'write' }
    );
  };

  const exportEDiscoveryManifest = async (
    name: string,
    options: SyncServerEDiscoveryOptions
  ): Promise<EDiscoveryManifest> => {
    const entries = storage.listComplianceEntries
      ? await storage.listComplianceEntries(name)
      : [];
    const complianceLedger = await buildComplianceLedger(
      name,
      entries,
      options.signer
    );
    let canonicalDocumentDigest: string | undefined;
    let roomVersion: number | undefined;

    if (options.includeDocument !== false) {
      const snap = await storage.readSnapshot(name);

      if (snap) {
        const replayed = replayEntries(
          name,
          snap.checkpoint,
          snap.entries,
          snap.room.head
        );

        canonicalDocumentDigest = await documentDigestOf(
          documentOf(replayed.baseValue)
        );
        roomVersion = snap.room.head;
      }
    }

    return createEDiscoveryManifest({
      ...(options.caseRef !== undefined ? { caseRef: options.caseRef } : {}),
      complianceLedger,
      documents: [
        {
          ...(options.auditChainHeadHash !== undefined
            ? { auditHeadHash: options.auditChainHeadHash }
            : {}),
          ...(canonicalDocumentDigest !== undefined
            ? { canonicalDocumentDigest }
            : {}),
          docId: name,
          ...(roomVersion !== undefined ? { roomVersion } : {}),
        },
      ],
      ...(options.now !== undefined ? { exportedAt: options.now } : {}),
      matterId: options.matterId ?? name,
      signer: options.signer,
    });
  };

  const applyFederated = (
    name: string,
    input: SyncServerApplyFederatedInput
  ): Promise<SyncServerApplyFederatedResult> =>
    writeTurn(
      name,
      async (room, slot): Promise<SyncServerApplyFederatedResult> => {
        if (
          room.epoch !== input.expected.epoch ||
          room.head !== input.expected.version
        ) {
          return Object.freeze({
            epoch: room.epoch,
            status: 'stale' as const,
            version: room.head,
          });
        }

        const priorTurn = await storage.turnReceipt(
          room.name,
          room.epoch,
          SYNC_FEDERATION_ORIGIN,
          input.idempotencyKey
        );

        if (priorTurn) {
          return Object.freeze({
            epoch: room.epoch,
            status: 'duplicate' as const,
            version: room.head,
          });
        }

        const targetDoc = cloneValue(documentOf(input.document));
        const roomEditor: AnyEditor = room.editor;

        roomEditor.read.schema.assertDocument(targetDoc);

        const currentDoc = documentOf(room.value);

        if (sameDocument(currentDoc, targetDoc)) {
          return Object.freeze({
            epoch: room.epoch,
            status: 'noop' as const,
            version: room.head,
          });
        }

        const isSetValued = schemaSetValuedResolver(
          getCompiledEditorSchema(getEditorRuntimeOwner(room.editor))
        );
        const change = documentChangeBetween(
          currentDoc,
          withValueRecords({ ...targetDoc }, getValueRecords(targetDoc)),
          {
            isSetValued,
            preserveElementIds: true,
          }
        );
        const published = change.toJSON();
        const bytes = utf8ByteLength(JSON.stringify(published));
        const writer = `federation:${input.regionId}`;
        const version = room.head + 1;
        const seq = version;
        const at = nowMs();
        const digest = sha256HexSync(
          canonicalJsonString({
            change: published,
            epoch: room.epoch,
            idempotencyKey: input.idempotencyKey,
            version,
            writer,
          })
        );
        const owners = seedOwnersOf(
          room.authored.claimsIn(targetDoc),
          room.authored.decidedIn(targetDoc)
        );
        const targetIds = collectAllValueElementIds(targetDoc);
        const currentIds = collectAllValueElementIds(currentDoc);
        const restoredIds: string[] = [];

        for (const id of targetIds) {
          if (!currentIds.has(id)) restoredIds.push(id);
        }

        const settleResult = await withUncertainStorageWrite(slot, () =>
          storage.settle(room.name, {
            checkpoint: { document: targetDoc },
            entry: {
              at,
              bytes,
              change: published,
              hopDepth: 0,
              origin: SYNC_FEDERATION_ORIGIN,
              principal: SYNC_FEDERATION_ORIGIN,
              seq,
              version,
              writer,
            },
            expected: {
              epoch: room.epoch,
              head: room.head,
              revision: room.revision,
            },
            mark: { actor: SYNC_FEDERATION_ORIGIN, writer },
            owners,
            receipt: {
              digest,
              key: { epoch: room.epoch, seq, writer },
              status: 'accepted',
              version,
            },
            ...(restoredIds.length > 0 ? { restoredIds } : {}),
            ...(input.scopes && input.scopes.length > 0
              ? { scopes: input.scopes }
              : {}),
            turnIdempotencyKey: {
              actor: SYNC_FEDERATION_ORIGIN,
              key: input.idempotencyKey,
            },
          })
        );

        if (!settleResult.ok) {
          if (settleResult.reason === 'duplicate') {
            return Object.freeze({
              epoch: room.epoch,
              status: 'duplicate' as const,
              version: room.head,
            });
          }
          slot.room = null;
          const actual =
            settleResult.reason === 'conflict' ? settleResult.actual : null;

          return Object.freeze({
            epoch: actual?.epoch ?? room.epoch,
            status: 'stale' as const,
            version: actual?.head ?? room.head,
          });
        }

        room.floor = settleResult.floor;
        room.revision = settleResult.revision;
        room.head = version;
        room.headEntry = { change: published, seq, version, writer };
        room.value = targetDoc;
        room.checkpointed = version;
        room.logged = 0;
        renewEditor(room);

        emitSettled({
          actor: SYNC_FEDERATION_ORIGIN,
          at,
          change: published,
          epoch: room.epoch,
          hopDepth: 0,
          origin: SYNC_FEDERATION_ORIGIN,
          principal: SYNC_FEDERATION_ORIGIN,
          revision: room.revision,
          room: room.name,
          seq,
          source: 'server',
          status: 'accepted',
          version,
          writer,
        });

        return Object.freeze({
          epoch: room.epoch,
          revision: room.revision,
          status: 'applied' as const,
          version,
        });
      },
      { nestedKind: 'write' }
    );

  const applyFederatedErasure = async (
    name: string,
    certificate: ErasureCertificate,
    erasureOptions?: SyncServerApplyFederatedErasureOptions
  ): Promise<SyncServerApplyFederatedErasureResult> => {
    if (!storage.appendComplianceEntry || !storage.listComplianceEntries) {
      return Object.freeze({
        reason:
          'SyncStorage does not support WORM compliance ledger operations.',
        status: 'invalid' as const,
      });
    }
    if (
      (certificate.target.room === undefined &&
        certificate.target.docId === undefined) ||
      (certificate.target.room !== undefined &&
        certificate.target.room !== name) ||
      (certificate.target.docId !== undefined &&
        certificate.target.docId !== name)
    ) {
      return Object.freeze({
        reason: `ErasureCertificate "${certificate.certificateId}" does not target room "${name}".`,
        status: 'invalid' as const,
      });
    }
    const trustRoots =
      erasureOptions?.erasureTrustRoots !== undefined
        ? [...erasureOptions.erasureTrustRoots]
        : undefined;

    if (
      (!trustRoots || trustRoots.length === 0) &&
      erasureOptions?.allowUntrustedErasure !== true
    ) {
      return Object.freeze({
        reason:
          'applyFederatedErasure requires non-empty erasureTrustRoots or explicit allowUntrustedErasure: true.',
        status: 'invalid' as const,
      });
    }
    const verified = await verifyErasureCertificate(certificate, {
      ...(trustRoots && trustRoots.length > 0 ? { trustRoots } : {}),
    });

    if (!verified.ok) {
      return Object.freeze({
        reason: verified.reason,
        status: 'invalid' as const,
      });
    }

    const listComplianceEntries = storage.listComplianceEntries?.bind(storage);
    const appendComplianceEntry = storage.appendComplianceEntry?.bind(storage);

    if (!listComplianceEntries || !appendComplianceEntry) {
      return Object.freeze({
        reason:
          'SyncStorage does not support WORM compliance ledger operations for federated erasure.',
        status: 'invalid' as const,
      });
    }

    const slot = slotOf(name);

    return enqueueSlotTurn(
      name,
      slot,
      async (): Promise<SyncServerApplyFederatedErasureResult> => {
        const entriesBefore = await listComplianceEntries(name);

        if (
          entriesBefore.some(
            (entry) =>
              entry.kind === 'erasure-certificate' &&
              entry.certificateId === certificate.certificateId
          )
        ) {
          return Object.freeze({ status: 'already-applied' as const });
        }
        const callerNow = erasureOptions?.now ?? nowMs();
        const highWater = entriesBefore.reduce(
          (max, entry) => Math.max(max, complianceEntryTimestamp(entry)),
          0
        );
        const effectiveNow = Math.max(highWater, callerNow);
        const priorRoom = await storage.peek(name);
        const targetEpochIds = [
          ...new Set([
            ...certificate.shreddedEpochIds,
            ...(certificate.target.epochIds ?? []),
          ]),
        ];
        const holdCheck = evaluateComplianceHoldsForRoom(
          entriesBefore,
          name,
          priorRoom?.epoch,
          callerNow,
          0,
          targetEpochIds
        );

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

        if (
          certificate.target.scope !== undefined &&
          certificate.target.scope !== 'room' &&
          certificate.target.scope !== 'document'
        ) {
          return Object.freeze({
            reason: `ErasureCertificate "${certificate.certificateId}" has scope "${certificate.target.scope}" which cannot erase room "${name}".`,
            status: 'invalid' as const,
          });
        }

        const resetOutcome = await resetEpochInTurn(name, slot, {
          at: effectiveNow,
          complianceEntry: certificate,
          holdEvalAt: callerNow,
          ...(priorRoom
            ? {
                expected: {
                  epoch: priorRoom.epoch,
                  head: priorRoom.head,
                  revision: priorRoom.revision,
                },
              }
            : {}),
        });

        if (resetOutcome.alreadyApplied) {
          return Object.freeze({ status: 'already-applied' as const });
        }

        const entriesAfter = await listComplianceEntries(name);
        const alreadyRecorded = entriesAfter.some(
          (entry) =>
            entry.kind === 'erasure-certificate' &&
            entry.certificateId === certificate.certificateId
        );

        if (!alreadyRecorded) {
          const appended = await appendComplianceEntry(name, certificate);

          if (!appended.ok) {
            return Object.freeze({
              reason: appended.message,
              status: 'invalid' as const,
            });
          }
        }

        return Object.freeze({ status: 'applied' as const });
      },
      { checkUnload: true, nestedKind: 'write' }
    );
  };

  return {
    applyFederated,
    applyFederatedErasure,
    applyHoldRecord,
    cryptoShred,
    exportEDiscoveryManifest,
    listComplianceLedger,
  };
};
