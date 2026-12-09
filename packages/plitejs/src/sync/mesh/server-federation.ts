import {
  canonicalDocumentDigest,
  canonicalJsonString,
} from '../../core/canonical-digest';
import { DocumentChange, getV4Steps } from '../../core/change/document-change';
import { parseScopedElementId } from '../../core/reserved-element-id';
import type { SensitivityLattice } from '../../core/sensitivity';
import type { AnyEditor, EditorDocumentValue } from '../../interfaces/editor';
import {
  type Frontiers,
  parsePeerId,
  type VersionVector,
} from '../local/coordinates';
import { createLocalOplog, type LocalOplog } from '../local/oplog';
import type { CapabilityAuthorizer } from '../server/capability-auth';
import {
  SYNC_FEDERATION_ORIGIN,
  type SyncServer,
  type SyncServerCryptoShredOptions,
} from '../server/server';
import type { ScopeRecord, StoredEntry } from '../server/storage';
import type { CapabilityRevocation, CapabilityToken } from '../wire/capability';
import type { ErasureCertificate } from '../wire/crypto-shred';
import type { DidKey, SigningInput } from '../wire/did-key';
import type { SpoliationConflict } from '../wire/ediscovery';
import type { HoldLedgerRecord } from '../wire/legal-hold';
import { sha256HexSync } from '../wire/sha256';
import type { StorageAdapter } from '../wire/storage-adapter';
import { createOplogMeshSource } from './oplog-source';
import type { MeshTransport } from './transport';
import { syncMeshPeer } from './willow';
import {
  MeshSyncError,
  type MeshSyncOptions,
  type MeshSyncStats,
} from './willow-wire';

const MAX_PROJECT_RETRIES = 8;

/** Options for `createRoomFederationPeer`. */
export type CreateRoomFederationPeerOptions = Readonly<{
  /**
   * Explicitly permits inbound legal-hold and erasure records without configured trust roots.
   * Fail-closed by default: inbound holds require `holdTrustRoots` and inbound erasures require `erasureTrustRoots`.
   */
  allowUntrustedCompliance?: boolean;
  /** Optional `#30` `CapabilityAuthorizer` used to retrieve verified client capability chains by CID. */
  authorizer?: CapabilityAuthorizer;
  /** Optional `#30` trust roots for verifying client & regional capabilities/revocations. */
  capabilityTrustRoots?: readonly DidKey[];
  /** Optional editor factory matching the `SyncServer` room's plugins and schema. */
  createEditor?: (initialValue?: EditorDocumentValue) => AnyEditor;
  /** Optional `#41` trust roots for verifying inbound `ErasureCertificate` records. */
  erasureTrustRoots?: readonly DidKey[];
  /** Durable `StorageAdapter` storing this region's causal federation oplog and compliance state. */
  federationStorage: StorageAdapter;
  /** Optional `#41` trust roots for verifying inbound WORM `HoldLedgerRecord` chains. */
  holdTrustRoots?: readonly DidKey[];
  /** Optional initial room value matching `SyncServer` room genesis. */
  initialValue?: EditorDocumentValue;
  /** Optional callback invoked when new `#30` revocations arrive from peer regions (wire to your authorizer's revocation store). */
  onRevocations?: (
    revocations: readonly CapabilityRevocation[]
  ) => Promise<void> | void;
  /** Unique region/replica identifier (valid `PeerId`, e.g. `'us-east'`, `'eu-west'`). */
  regionId: string;
  /** Optional initial `#30` revocations. */
  revocations?: readonly CapabilityRevocation[];
  /** Logical room name hosted on `server`. */
  room: string;
  /** Optional sensitivity lattice matching `SyncServer`. */
  sensitivityLattice?: SensitivityLattice;
  /** Regional `SyncServer` instance to peer. */
  server: SyncServer;
  /** Optional Ed25519 signer attesting regional federation oplog entries. */
  signer?: SigningInput;
  /** Trusted peer-region `did:key` signers authorized to originate federated oplog entries. */
  trustedRegionSigners?: readonly DidKey[];
}>;

/** Status snapshot returned by `RoomFederationPeer.status()`. */
export type RoomFederationStatus = Readonly<{
  documentDigest: string;
  epoch: string | null;
  frontiers: Frontiers;
  regionId: string;
  room: string;
  version: number;
  versionVector: VersionVector;
}>;

/** Multi-region active-active `SyncServer` room peering controller over `MeshTransport`. */
export type RoomFederationPeer = Readonly<{
  /** Applies a signed `#41` WORM hold/extension/release to both the regional `SyncServer` and federation oplog. */
  applyHoldRecord: (record: HoldLedgerRecord) => Promise<void>;
  /** Purges both the regional `SyncServer` room and federation oplog when no WORM hold is active. */
  cryptoShred: (
    options: SyncServerCryptoShredOptions
  ) => Promise<ErasureCertificate>;
  destroy: () => void;
  /**
   * Captures local `SyncServer` commits to head, installs `revocation` into the federation oplog
   * (masking post-cutoff entries deterministically), notifies `onRevocations`, and projects the
   * converged post-revocation state into `SyncServer`.
   */
  revokeCapability: (
    revocation: CapabilityRevocation,
    capabilities?: Iterable<CapabilityToken>
  ) => Promise<Readonly<{ maskedCount: number; version: number }>>;
  /** Captures local commits and returns current converged digest, frontiers, and version vector. */
  status: () => Promise<RoomFederationStatus>;
  /**
   * Executes one complete multi-region peering cycle over `transport`:
   * 1. Captures local `SyncServer` commits & compliance records.
   * 2. Runs Negentropy V1 RBSR + Willow control-before-data sync via `syncMeshPeer`.
   * 3. Replicates newly received `#30` revocations & `#41` holds/erasures into `SyncServer`.
   * 4. Projects converged CRDT state into `SyncServer` via `applyFederated` (retrying on concurrent local writes).
   */
  syncWith: (
    transport: MeshTransport,
    options: MeshSyncOptions
  ) => Promise<MeshSyncStats>;
}>;

const extractScopesFromEntry = (
  entry: StoredEntry,
  scopeMap: Map<string, ScopeRecord>
): void => {
  try {
    const change = DocumentChange.fromJSON(entry.change);
    const steps = getV4Steps(change);

    if (!steps) return;
    const visitNode = (node: unknown): void => {
      if (!node || typeof node !== 'object') return;
      const rec = node as { children?: readonly unknown[]; id?: unknown };

      if (typeof rec.id === 'string') {
        const parsed = parseScopedElementId(rec.id);

        if (parsed) {
          const prev = scopeMap.get(parsed.scope);

          if (!prev || parsed.counter > prev.maxCounter) {
            scopeMap.set(parsed.scope, {
              maxCounter: Math.max(prev?.maxCounter ?? 0, parsed.counter),
              scope: parsed.scope,
              writer: prev?.writer ?? entry.writer,
            });
          }
        }
      }
      if (Array.isArray(rec.children)) {
        for (const child of rec.children) visitNode(child);
      }
    };

    for (const step of steps) {
      if (step.op === 'insert_node' || step.op === 'wrap_inline') {
        visitNode(step.node);
      } else if (step.op === 'split_node') {
        const parsed = parseScopedElementId(step.newId);

        if (parsed) {
          const prev = scopeMap.get(parsed.scope);

          if (!prev || parsed.counter > prev.maxCounter) {
            scopeMap.set(parsed.scope, {
              maxCounter: Math.max(prev?.maxCounter ?? 0, parsed.counter),
              scope: parsed.scope,
              writer: prev?.writer ?? entry.writer,
            });
          }
        }
      }
    }
  } catch {
    // Non-V4 or malformed step ignored for scope hint extraction.
  }
};

const holdSequenceOf = (rec: HoldLedgerRecord): number =>
  rec.kind === 'legal-hold-release' ? Number.MAX_SAFE_INTEGER : rec.sequence;

/**
 * Creates a multi-region active-active `SyncServer` room peering controller backed by
 * Negentropy V1 RBSR + Willow metadata-before-payload sync and `SyncServer.applyFederated`.
 */
export const createRoomFederationPeer = async (
  options: CreateRoomFederationPeerOptions
): Promise<RoomFederationPeer> => {
  const peerId = parsePeerId(options.regionId);

  if (!peerId) {
    throw new TypeError(
      `Invalid regionId "${options.regionId}": must be a valid PeerId.`
    );
  }
  const consumerId = `federation:${options.regionId}`;
  const seenScopes = new Map<string, ScopeRecord>();

  const oplog: LocalOplog = createLocalOplog({
    ...(options.capabilityTrustRoots !== undefined
      ? { capabilityTrustRoots: options.capabilityTrustRoots }
      : {}),
    ...(options.createEditor !== undefined
      ? { createEditor: options.createEditor }
      : {}),
    docId: options.room,
    ...(options.holdTrustRoots !== undefined
      ? { holdTrustRoots: options.holdTrustRoots }
      : {}),
    ...(options.initialValue !== undefined
      ? { initialValue: options.initialValue }
      : {}),
    peerId,
    ...(options.revocations !== undefined
      ? { revocations: options.revocations }
      : {}),
    ...(options.sensitivityLattice !== undefined
      ? { sensitivityLattice: options.sensitivityLattice }
      : {}),
    ...(options.signer !== undefined ? { signer: options.signer } : {}),
    storage: options.federationStorage,
    ...(options.trustedRegionSigners !== undefined
      ? { trustedSigners: options.trustedRegionSigners }
      : {}),
  });

  await oplog.load();

  let capturedEpoch: string | null = null;
  let capturedVersion = 0;

  const syncComplianceFromServerToOplog = async (): Promise<void> => {
    const [serverLedger, oplogLedger] = await Promise.all([
      options.server.listComplianceLedger(options.room),
      oplog.listComplianceLedger(),
    ]);
    const oplogHoldSeq = new Map<string, number>();
    const oplogErasureIds = new Set<string>();

    for (const link of oplogLedger.links) {
      const rec = link.payload;

      if (rec.kind === 'erasure-certificate') {
        oplogErasureIds.add(rec.certificateId);
      } else {
        const seq = holdSequenceOf(rec);
        const prev = oplogHoldSeq.get(rec.holdId) ?? 0;

        if (seq > prev) oplogHoldSeq.set(rec.holdId, seq);
      }
    }

    for (const link of serverLedger.links) {
      const rec = link.payload;

      if (rec.kind === 'erasure-certificate') {
        if (!oplogErasureIds.has(rec.certificateId)) {
          await oplog.applyErasureCertificate(rec, {
            allowPlaintextPurge: true,
            ...(options.erasureTrustRoots !== undefined
              ? { erasureTrustRoots: options.erasureTrustRoots }
              : {}),
          });
          oplogErasureIds.add(rec.certificateId);
        }
      } else {
        const seq = holdSequenceOf(rec);
        const prev = oplogHoldSeq.get(rec.holdId) ?? 0;

        if (seq > prev) {
          await oplog.applyHoldRecord(rec);
          oplogHoldSeq.set(rec.holdId, seq);
        }
      }
    }
  };

  const syncComplianceFromOplogToServer = async (): Promise<
    readonly SpoliationConflict[]
  > => {
    const conflicts: SpoliationConflict[] = [];
    const [oplogLedger, serverLedger] = await Promise.all([
      oplog.listComplianceLedger(),
      options.server.listComplianceLedger(options.room),
    ]);
    const serverHoldSeq = new Map<string, number>();
    const serverErasureIds = new Set<string>();

    for (const link of serverLedger.links) {
      const rec = link.payload;

      if (rec.kind === 'erasure-certificate') {
        serverErasureIds.add(rec.certificateId);
      } else {
        const seq = holdSequenceOf(rec);
        const prev = serverHoldSeq.get(rec.holdId) ?? 0;

        if (seq > prev) serverHoldSeq.set(rec.holdId, seq);
      }
    }

    // Apply holds strictly before erasures on SyncServer.
    const holds: HoldLedgerRecord[] = [];
    const erasures: ErasureCertificate[] = [];

    for (const link of oplogLedger.links) {
      if (link.payload.kind === 'erasure-certificate') {
        erasures.push(link.payload);
      } else {
        holds.push(link.payload);
      }
    }
    holds.sort((a, b) =>
      a.holdId !== b.holdId
        ? a.holdId.localeCompare(b.holdId)
        : holdSequenceOf(a) - holdSequenceOf(b)
    );

    for (const hold of holds) {
      const seq = holdSequenceOf(hold);
      const prev = serverHoldSeq.get(hold.holdId) ?? 0;

      if (seq <= prev) continue;
      try {
        await options.server.applyHoldRecord(options.room, hold);
        serverHoldSeq.set(hold.holdId, seq);
      } catch {
        // Ignore already-superseded concurrent extension.
      }
    }

    for (const cert of erasures) {
      if (serverErasureIds.has(cert.certificateId)) continue;
      const res = await options.server.applyFederatedErasure(
        options.room,
        cert,
        {
          ...(options.allowUntrustedCompliance !== undefined
            ? { allowUntrustedErasure: options.allowUntrustedCompliance }
            : {}),
          ...(options.erasureTrustRoots !== undefined
            ? { erasureTrustRoots: options.erasureTrustRoots }
            : {}),
        }
      );

      if (res.status === 'spoliation-conflict') {
        conflicts.push(res.conflict);
      } else if (res.status === 'applied') {
        serverErasureIds.add(cert.certificateId);
      }
    }

    return conflicts;
  };

  const captureLocal = async (): Promise<void> => {
    await syncComplianceFromServerToOplog();

    const docSnap = await options.server.getDocument(options.room);

    if (!docSnap) {
      capturedEpoch = null;
      capturedVersion = 0;

      return;
    }

    let hadPriorCursor =
      (await options.server.getProjectionCursor(options.room, consumerId)) !==
      null;

    while (true) {
      const delta = await options.server.readProjectionDelta(
        options.room,
        consumerId,
        { limit: 128 }
      );

      if (delta === null) {
        capturedEpoch = null;
        capturedVersion = 0;

        return;
      }

      if (delta.kind === 'up-to-date') {
        capturedEpoch = delta.epoch;
        capturedVersion = delta.version;

        return;
      }

      if (delta.kind === 'snapshot') {
        const hasPriorFederationState =
          hadPriorCursor ||
          capturedEpoch !== null ||
          Object.keys(oplog.versionVector()).length > 0;

        // First capture on an uncompacted room: seed cursor at v0 so the next loop
        // reads full per-commit deltas (v1..vN) with intact provenance and capabilityCid.
        if (!hasPriorFederationState && delta.floor === 0) {
          await options.server.commitProjectionCursor(
            options.room,
            consumerId,
            {
              epoch: delta.epoch,
              version: 0,
            }
          );
          hadPriorCursor = true;
          capturedEpoch = delta.epoch;
          capturedVersion = 0;
          if (delta.version === 0) return;
          continue;
        }
        if (
          delta.version > 0 ||
          (capturedEpoch !== null && capturedEpoch !== delta.epoch)
        ) {
          const serverLedger = await options.server.listComplianceLedger(
            options.room
          );
          const hasErasure = serverLedger.links.some(
            (l) => l.payload.kind === 'erasure-certificate'
          );

          if (!hasErasure) {
            throw new MeshSyncError(
              'federation-snapshot-gap',
              `SyncServer room "${options.room}" fell back to snapshot at v${delta.version} without an erasure certificate; refusing to launder attribution.`
            );
          }
        }
        await options.server.commitProjectionCursor(options.room, consumerId, {
          epoch: delta.epoch,
          ...(delta.cursor
            ? {
                expectedEpoch: delta.cursor.epoch,
                expectedVersion: delta.cursor.version,
              }
            : {}),
          version: delta.version,
        });
        capturedEpoch = delta.epoch;
        capturedVersion = delta.version;

        return;
      }

      // delta.kind === 'delta'
      for (const entry of delta.entries) {
        extractScopesFromEntry(entry, seenScopes);
        if (entry.origin === SYNC_FEDERATION_ORIGIN) {
          continue;
        }
        const capCid =
          entry.entryMeta && typeof entry.entryMeta.capabilityCid === 'string'
            ? entry.entryMeta.capabilityCid
            : undefined;
        const capToken =
          capCid !== undefined
            ? options.authorizer?.getToken(capCid)
            : undefined;
        const actor = entry.principal ?? entry.writer;

        await oplog.commitSigned(entry.change, {
          author: actor,
          onBehalfOf: {
            actor,
            ...(capCid !== undefined ? { capabilityCid: capCid } : {}),
            writer: entry.writer,
          },
          ...(capToken !== undefined ? { onBehalfOfCapability: capToken } : {}),
          ...(entry.origin !== undefined ? { origin: entry.origin } : {}),
          ...(options.signer !== undefined ? { signer: options.signer } : {}),
          timestamp: entry.at,
          ...(entry.txId !== undefined ? { txId: entry.txId } : {}),
        });
      }

      const lastVersion = delta.toVersion;
      const committed = await options.server.commitProjectionCursor(
        options.room,
        consumerId,
        {
          epoch: delta.epoch,
          expectedEpoch: delta.cursor.epoch,
          expectedVersion: delta.cursor.version,
          version: lastVersion,
        }
      );

      if (!committed.ok) {
        // Retry read on cursor CAS contention.
        continue;
      }
      capturedEpoch = delta.epoch;
      capturedVersion = lastVersion;

      if (!delta.hasMore) {
        return;
      }
    }
  };

  const projectToServer = async (): Promise<number> => {
    for (let attempt = 0; attempt < MAX_PROJECT_RETRIES; attempt += 1) {
      await captureLocal();

      // Ensure room exists before applying federated state.
      let snap = await options.server.getDocument(options.room);

      if (!snap) {
        // Initialize room at genesis by running a no-op read/apply via applyFederated after check.
        const initialSnap = await options.server.getDocument(options.room);

        snap = initialSnap;
      }

      const targetDoc = oplog.document();
      const targetDigest = canonicalDocumentDigest(targetDoc);

      if (!snap) {
        // Room has not been created on this server yet; materialize genesis by applying via a dummy epoch-0 check?
        // Actually `applyFederated` loads/creates room via `reloadSlotFromStorage` if needed!
        // Let's initialize cleanly by reading the freshly created room via `resetEpoch` only if empty:
        const created = await options.server.resetEpoch(options.room);

        capturedEpoch = created.epoch;
        capturedVersion = created.head;
        snap = await options.server.getDocument(options.room);
      }

      if (!snap || capturedEpoch === null) {
        return 0;
      }

      const idempotencyKey = sha256HexSync(
        canonicalJsonString({
          baseVersion: capturedVersion,
          epoch: capturedEpoch,
          targetDigest,
        })
      );

      const res = await options.server.applyFederated(options.room, {
        document: targetDoc,
        expected: { epoch: capturedEpoch, version: capturedVersion },
        idempotencyKey,
        regionId: options.regionId,
        scopes: [...seenScopes.values()],
      });

      if (res.status === 'stale') {
        continue;
      }

      // Advance projection cursor past our own federation-origin settlement so next captureLocal is up-to-date.
      if (res.status === 'applied') {
        const cursor = await options.server.getProjectionCursor(
          options.room,
          consumerId
        );

        await options.server.commitProjectionCursor(options.room, consumerId, {
          epoch: res.epoch,
          ...(cursor
            ? { expectedEpoch: cursor.epoch, expectedVersion: cursor.version }
            : {}),
          version: res.version,
        });
        capturedEpoch = res.epoch;
        capturedVersion = res.version;
      }

      return res.version;
    }

    throw new MeshSyncError(
      'limit-exceeded',
      `RoomFederationPeer exceeded ${MAX_PROJECT_RETRIES} retries projecting onto busy room "${options.room}".`
    );
  };

  const source = createOplogMeshSource(oplog, {
    ...(options.allowUntrustedCompliance !== undefined
      ? { allowUntrustedCompliance: options.allowUntrustedCompliance }
      : {}),
    ...(options.capabilityTrustRoots !== undefined
      ? { capabilityTrustRoots: options.capabilityTrustRoots }
      : {}),
    ...(options.erasureTrustRoots !== undefined
      ? { erasureTrustRoots: options.erasureTrustRoots }
      : {}),
    ...(options.holdTrustRoots !== undefined
      ? { holdTrustRoots: options.holdTrustRoots }
      : {}),
    revocationMode: 'mask-causal',
    ...(options.sensitivityLattice !== undefined
      ? { sensitivityLattice: options.sensitivityLattice }
      : {}),
  });

  const syncWith = async (
    transport: MeshTransport,
    syncOptions: MeshSyncOptions
  ): Promise<MeshSyncStats> => {
    await captureLocal();
    const revocationsBeforeCount = oplog.exportRevocations().length;

    const stats = await syncMeshPeer(source, transport, syncOptions);

    // Propagate any newly arrived #30 revocations to regional CapabilityAuthorizer immediately.
    const allRevocations = oplog.exportRevocations();

    if (
      allRevocations.length > revocationsBeforeCount &&
      options.onRevocations
    ) {
      await options.onRevocations(allRevocations);
    }

    // Re-evaluate masks across all entries with full capability/revocation set.
    if (allRevocations.length > 0) {
      await oplog.applyRevocations(allRevocations);
    }

    // Propagate holds and erasures from federation oplog to regional SyncServer, then inspect ledger.
    const [serverConflicts, oplogLedger] = await Promise.all([
      syncComplianceFromOplogToServer(),
      oplog.listComplianceLedger(),
    ]);
    const wasPurged = oplogLedger.links.some(
      (l) =>
        l.payload.kind === 'erasure-certificate' &&
        (l.payload.target.scope === 'room' ||
          l.payload.target.scope === 'document') &&
        serverConflicts.length === 0
    );

    if (!wasPurged) {
      await projectToServer();
    }

    if (serverConflicts.length === 0) {
      return stats;
    }

    return Object.freeze({
      ...stats,
      spoliationConflicts: Object.freeze([
        ...stats.spoliationConflicts,
        ...serverConflicts,
      ]),
    });
  };

  return Object.freeze({
    applyHoldRecord: async (record: HoldLedgerRecord) => {
      await options.server.applyHoldRecord(options.room, record);
      await oplog.applyHoldRecord(record);
    },
    cryptoShred: async (shredOptions: SyncServerCryptoShredOptions) => {
      await captureLocal();
      const cert = await options.server.cryptoShred(options.room, {
        ...shredOptions,
        allowPlaintextPurge: true,
      });

      await oplog.applyErasureCertificate(cert, {
        allowPlaintextPurge: true,
        ...(options.erasureTrustRoots !== undefined
          ? { erasureTrustRoots: options.erasureTrustRoots }
          : {}),
      });
      await oplog.flush();

      return cert;
    },
    destroy: () => {
      oplog.destroy();
    },
    revokeCapability: async (
      revocation: CapabilityRevocation,
      capabilities?: Iterable<CapabilityToken>
    ) => {
      await captureLocal();
      const res = await oplog.applyRevocations([revocation], {
        ...(capabilities !== undefined ? { capabilities } : {}),
      });

      if (options.onRevocations) {
        await options.onRevocations(oplog.exportRevocations());
      }
      const version = await projectToServer();

      return Object.freeze({
        maskedCount: res.maskedOpIds.length,
        version,
      });
    },
    status: async (): Promise<RoomFederationStatus> => {
      await captureLocal();

      return Object.freeze({
        documentDigest: canonicalDocumentDigest(oplog.document()),
        epoch: capturedEpoch,
        frontiers: oplog.frontiers(),
        regionId: options.regionId,
        room: options.room,
        version: capturedVersion,
        versionVector: oplog.versionVector(),
      });
    },
    syncWith,
  });
};
