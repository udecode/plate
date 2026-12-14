import {
  createV4DocumentChange,
  hasAuthoritativeV4Source,
  documentChangeBetween,
  getInternalDocumentChangeRecords,
  getV4Steps,
  withDocumentChangeRecords,
} from '../../core/change/document-change';
import { cloneJson, isRecord, jsonEqual } from '../../core/change/json';
import { readRecordMeta } from '../../core/change/v4/record-steps';
import {
  subtractV4SetValues,
  type V4RecordPropDelta,
  type V4RecordStep,
} from '../../core/change/v4/types';
import { getEditorRuntimeOwner } from '../../core/editor-runtime';
import { notifyObservers } from '../../core/lifecycle-error';
import { subscribe } from '../../core/listener-state';
import { getCompiledEditorSchema } from '../../core/plugin-registry';
import { definePlugin } from '../../core/public-plugin';
import { registerEditorAdmissionCheck } from '../../core/record-commit-enforcement';
import { withRecordConstraintReplayExempt } from '../../core/record-constraints';
import {
  getRecordIds,
  getRecordSetVersion,
  getValueRecords,
  readRecord,
} from '../../core/record-store';
import { EditorRefusalError } from '../../core/refusal';
import { schemaSetValuedResolver } from '../../core/schema-compiler';
import { applyDocumentChange } from '../../core/transaction-step';
import {
  REMOTE_SNAPSHOT_UPDATE,
  REMOTE_UPDATE,
} from '../../core/update-policy';
import {
  getOwnerCompositionScope,
  isOwnerComposing,
  subscribeOwnerComposition,
  notifyEditorAdmissionChange,
  notifyOwnerReadOnlyContributors,
  registerOwnerReadOnlyContributor,
} from '../../core/view-state';
import type {
  EditorBranchConflict,
  EditorBranchConflictChoice,
} from '../../interfaces/branch';
import type { EditorDocumentValue } from '../../interfaces/editor';
import type { EditorLens } from '../../interfaces/lens';
import type { CapabilityRevocation, CapabilityToken } from '../wire/capability';
import { doesChangeIntersectComposition } from '../wire/composing-scope';
import type { DidKey, SigningInput } from '../wire/did-key';
import {
  getMultiTabHostInternal,
  type MultiTabCoordinator,
} from '../wire/multi-tab-types';
import type { CommitProvenance } from '../wire/provenance';
import type { StorageAdapter, StorageKey } from '../wire/storage-adapter';
import { type SyncClock, systemClock } from '../wire/transport';
import type {
  ExportOplogAuditChainOptions,
  OplogAuditChain,
  OplogProvenanceVerification,
  VerifyOplogProvenanceOptions,
} from './audit';
import {
  createChunkedSnapshotAssembler,
  maxSnapshotPlaintextChunkBytes,
  sealChunkedEncryptedSnapshot,
} from './chunked-envelope';
import { getCoordinatedStorageIdentity } from './coordinated-storage';
import {
  type Frontiers,
  parsePeerId,
  type PeerId,
  type VersionVector,
  versionVectorGet,
  versionVectorMerge,
} from './coordinates';
import {
  decodeJsonBytes,
  decryptEnvelope,
  type E2eeMemberInput,
  type E2eeMemberRole,
  encodeJsonBytes,
  encryptEnvelope,
  type EncryptedEnvelope,
  type EnvelopeAuditMetadata,
  envelopeIdOf,
  evaluateEnvelopeCausalAccess,
  isValidKeyEpochId,
  type KeyEpochId,
  type KeyEpochRecord,
  type LaggingWriterSummary,
  rotateKeyEpoch,
  type UnreadableEnvelope,
  type UnreadableEnvelopeReason,
  unwrapEpochKey,
  type VerifiedKeyEpochGraph,
  verifyKeyEpochGraph,
} from './crypto';
import { LocalSyncError } from './errors';
import {
  type ColdMergeStrategy,
  createLocalOplog,
  isPayloadAllowedByRevokedCutoff,
  type LocalE2eeConfig,
  type LocalOplog,
  type OplogCompactOptions,
  type OplogCompactResult,
  type OplogExportMode,
  type OplogImportOptions,
  type OplogImportResult,
  type OplogSignaturePolicy,
} from './oplog';
import { decodeOplogPayload, type OplogWirePayload } from './oplog-format';

const UTF8_ENCODER = new TextEncoder();
const DEFAULT_PLUGIN_NAMESPACE = 'oplog';
const MAX_PENDING_EPOCHS = 256;
const MAX_PENDING_ENVELOPES = 1024;
const MAX_HELD_COMPOSITION_PAYLOADS = 256;
const MAX_HELD_COMPOSITION_BYTES = 4 * 1024 * 1024;

const payloadVersionVector = (payload: OplogWirePayload): VersionVector => {
  const vv: Record<string, number> = {};

  if (payload.shallowBaseVv) {
    for (const [peer, counter] of Object.entries(payload.shallowBaseVv)) {
      vv[peer] = counter;
    }
  }
  for (const entry of payload.entries) {
    const prev = Object.hasOwn(vv, entry.id.peer) ? vv[entry.id.peer] : 0;

    if (entry.id.counter > prev) vv[entry.id.peer] = entry.id.counter;
  }

  return Object.freeze(vv);
};

const hasLocalOpsAheadOf = (
  localVv: VersionVector,
  remoteVv: VersionVector
): boolean => {
  for (const rawPeer of Object.keys(localVv)) {
    const peer = parsePeerId(rawPeer);

    if (!peer) continue;
    if (versionVectorGet(localVv, peer) > versionVectorGet(remoteVv, peer)) {
      return true;
    }
  }

  return false;
};

/** Optional membership deltas applied alongside `localSync.mergeEpochs()`. */
export type MergeEpochsOptions = Readonly<{
  addMembers?: readonly E2eeMemberInput[];
  createdAt?: number;
  revokedCutoff?: VersionVector;
  revokeDeviceIds?: readonly string[];
  rotateLeafKeys?: Readonly<Record<string, string>>;
  updateRoles?: Readonly<Record<string, E2eeMemberRole>>;
}>;

/** Discriminated status snapshot exposed by `editor.api.localSync.status()`. */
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

/** Options for the headless `localSync()` plugin. */
export type LocalSyncPluginOptions = Readonly<{
  /** When `true` and this device is an active admin (and multi-tab leader when coordinated), automatically merges concurrent epoch heads. */
  autoMergeEpochs?: boolean;
  /** Default `CapabilityToken` attached to commits signed by `signer`. */
  capability?: CapabilityToken;
  /** Trusted root `did:key`s for offline capability chain verification. */
  capabilityTrustRoots?: readonly DidKey[];
  /** Optional deterministic clock for virtual-time simulation and testing. */
  clock?: SyncClock;
  compactAfterOps?: number;
  /** Optional multi-tab coordinator relaying flushed oplog deltas and epoch rotations across tabs. */
  coordinator?: MultiTabCoordinator;
  /** Default C2PA-shaped provenance assertion attached to local commits. */
  defaultProvenance?: CommitProvenance;
  docId: string;
  e2ee?: LocalE2eeConfig;
  mergeStrategy?: ColdMergeStrategy;
  namespace?: string;
  peerId?: PeerId;
  /** Optional named-lens resolver for offline `CapabilityScope.lens` enforcement. */
  resolveLens?: (lensName: string) => EditorLens | null;
  /** Optional resource identifier used for capability matching (defaults to `docId`). */
  resource?: string;
  /** Optional convergent G-Set capability revocations. */
  revocations?: readonly CapabilityRevocation[];
  /** Signature verification policy on `importBatch` (defaults to `'verify-if-present'`). */
  signaturePolicy?: OplogSignaturePolicy;
  /** Optional default Ed25519 signer signing local commits before flush/export. */
  signer?: SigningInput;
  storage: StorageAdapter;
  /** Optional direct trusted signer allowlist. */
  trustedSigners?: readonly DidKey[];
}>;

/** Public local-first sync API mounted at `editor.api.localSync`. */
export type LocalSyncApi = Readonly<{
  compact: (options?: OplogCompactOptions) => Promise<OplogCompactResult>;
  conflicts: () => readonly EditorBranchConflict[];
  export: (mode: OplogExportMode) => Promise<Uint8Array>;
  exportAuditChain: (
    options?: ExportOplogAuditChainOptions
  ) => Promise<OplogAuditChain>;
  flush: () => Promise<void>;
  frontiers: () => Frontiers;
  importBatch: (
    payloads: readonly Uint8Array[],
    options?: OplogImportOptions
  ) => Promise<OplogImportResult>;
  laggingWriters: () => readonly LaggingWriterSummary[];
  mergeEpochs: (options?: MergeEpochsOptions) => Promise<KeyEpochRecord | null>;
  resolveConflicts: (
    resolutions: Readonly<Record<string, EditorBranchConflictChoice>>
  ) => Promise<void>;
  rotateEpoch: (record: KeyEpochRecord) => Promise<void>;
  status: () => LocalSyncStatus;
  subscribe: (listener: () => void) => () => void;
  unreadable: () => readonly UnreadableEnvelope[];
  verifyProvenance: (
    options?: VerifyOplogProvenanceOptions
  ) => Promise<OplogProvenanceVerification>;
  versionVector: () => VersionVector;
  whenReady: () => Promise<void>;
}>;

const sameStatus = (a: LocalSyncStatus, b: LocalSyncStatus): boolean =>
  a.phase === b.phase &&
  a.activeEpochId === b.activeEpochId &&
  a.conflictCount === b.conflictCount &&
  a.needsEpochMerge === b.needsEpochMerge &&
  a.laggingWriterCount === b.laggingWriterCount &&
  a.pendingDepsCount === b.pendingDepsCount &&
  a.unreadableCount === b.unreadableCount &&
  a.headEpochIds.length === b.headEpochIds.length &&
  a.headEpochIds.every((id, i) => id === b.headEpochIds[i]) &&
  a.frontiers.length === b.frontiers.length &&
  a.frontiers.every(
    (id, i) =>
      id.peer === b.frontiers[i]?.peer && id.counter === b.frontiers[i]?.counter
  ) &&
  a.error === b.error;

/**
 * Headless editor plugin binding an `Editor` to a durable lock-free `LocalOplog`
 * and optional zero-knowledge `BlindRelayTransport`.
 * Keeps the editor read-only while hydrating so pre-hydration writes never collide
 * with persisted snapshots.
 */
export const localSync = (options: LocalSyncPluginOptions) => {
  const activeApis = new WeakMap<object, LocalSyncApi>();

  return definePlugin('localSync', {
    api: ({ editor }) => {
      const owner = getEditorRuntimeOwner(editor);
      const existing = activeApis.get(owner);

      if (existing) return existing;
      const compiledSchema = getCompiledEditorSchema(owner);
      const isSetValued = schemaSetValuedResolver(compiledSchema);

      let oplog: LocalOplog | null = null;
      let phase: 'error' | 'hydrating' | 'ready' = 'hydrating';
      let lastError: Error | undefined;
      const unreadableMap = new Map<string, UnreadableEnvelope>();
      let unreadableItems: readonly UnreadableEnvelope[] = Object.freeze([]);
      const laggingWriterMap = new Map<string, LaggingWriterSummary>();
      let laggingWritersSnapshot: readonly LaggingWriterSummary[] =
        Object.freeze([]);
      let verifiedGraph: VerifiedKeyEpochGraph | null = null;
      let verifiedEpochs: readonly KeyEpochRecord[] = options.e2ee
        ? [...options.e2ee.initialEpochs]
        : [];
      const pendingEpochs = new Map<KeyEpochId, KeyEpochRecord>();
      const pendingEnvelopes = new Map<string, EncryptedEnvelope>();
      const recheckableRejectedEnvelopes = new Map<string, EncryptedEnvelope>();
      const appliedRelayEnvelopes = new Map<
        string,
        Readonly<{
          envelope: EncryptedEnvelope;
          payload: OplogWirePayload;
          plaintext: Uint8Array;
        }>
      >();
      let applyingRemote = false;
      let baseInitialValue: EditorDocumentValue | null = null;
      const getBaseInitialValue = (): EditorDocumentValue => {
        baseInitialValue ??= owner.read.value();

        return baseInitialValue;
      };
      const localClock =
        options.clock ??
        (options.coordinator
          ? getMultiTabHostInternal(options.coordinator).clock
          : systemClock);
      const heldDraftInstanceId = `${localClock.now().toString(36)}-${localClock.random().toString(36).slice(2, 10)}`;
      const restoredHeldDraftKeys: StorageKey[] = [];
      let savedOwnHeldDraft = false;
      let resumeHeldFlush: (() => void) | null = null;
      let markLocalFlushDirty: (() => void) | null = null;
      let isLocalFlushDirty = (): boolean => false;
      let autoMergeInFlight = false;
      let cachedHeldDraftKeyPromise: Promise<CryptoKey> | null = null;
      const MAX_SEEN_RELAY_ENVELOPES = 4096;
      const seenRelayEnvelopeIds = new Set<string>();
      const markRelayEnvelopeSeen = (id: string): void => {
        if (seenRelayEnvelopeIds.has(id)) return;
        if (seenRelayEnvelopeIds.size >= MAX_SEEN_RELAY_ENVELOPES) {
          const oldest = seenRelayEnvelopeIds.values().next().value;

          if (oldest !== undefined) {
            seenRelayEnvelopeIds.delete(oldest);
          }
        }
        seenRelayEnvelopeIds.add(id);
      };
      const listeners = new Set<() => void>();
      const initialEpochId = options.e2ee
        ? (options.e2ee.initialEpochs.at(-1)?.epochId ?? null)
        : null;
      let cachedStatus: LocalSyncStatus = Object.freeze({
        activeEpochId: initialEpochId,
        conflictCount: 0,
        frontiers: Object.freeze([]),
        headEpochIds: initialEpochId
          ? Object.freeze([initialEpochId])
          : Object.freeze([]),
        laggingWriterCount: 0,
        needsEpochMerge: false,
        pendingDepsCount: 0,
        phase: 'hydrating',
        unreadableCount: 0,
      });

      let resolveReady!: () => void;
      let rejectReady!: (error: unknown) => void;
      let readySettled = false;
      const readyPromise = new Promise<void>((resolve, reject) => {
        resolveReady = () => {
          if (readySettled) return;
          readySettled = true;
          resolve();
        };
        rejectReady = (err) => {
          if (readySettled) return;
          readySettled = true;
          reject(err instanceof Error ? err : new Error(String(err)));
        };
      });

      // Prevent unhandledRejection when a caller observes `status().phase === 'error'`
      // without explicitly awaiting `whenReady()`; `whenReady()` still rejects for callers.
      void readyPromise.catch(() => {});

      const syncUnreadableSnapshot = (): void => {
        unreadableItems = Object.freeze([...unreadableMap.values()]);
      };

      const recordUnreadable = (item: UnreadableEnvelope): void => {
        unreadableMap.set(item.envelopeId, item);
        syncUnreadableSnapshot();
      };

      const clearUnreadable = (envelopeId: string): void => {
        if (unreadableMap.delete(envelopeId)) {
          syncUnreadableSnapshot();
        }
      };

      const recordLaggingWriter = (
        envelopeId: string,
        audit: EnvelopeAuditMetadata,
        outcome: 'accepted' | 'rejected',
        reason?:
          | UnreadableEnvelopeReason
          | 'delivery-failed'
          | 'rotation-check-failed'
      ): void => {
        if (audit.status === 'current' && outcome === 'accepted') return;
        const key = `${audit.writerDeviceId}\u0000${audit.epochId}`;
        const prev = laggingWriterMap.get(key);
        const now = localClock.now();

        laggingWriterMap.set(
          key,
          Object.freeze({
            ...audit,
            count: (prev?.count ?? 0) + 1,
            docId: options.docId,
            firstRecordedAt: prev?.firstRecordedAt ?? now,
            lastRecordedAt: now,
            latestEnvelopeId: envelopeId,
            outcome,
            ...(reason !== undefined ? { reason } : {}),
          })
        );
        laggingWritersSnapshot = Object.freeze([...laggingWriterMap.values()]);
      };

      const refreshStatus = (): void => {
        const lastVerifiedEpoch = verifiedEpochs.at(-1);
        const headEpochIds: readonly KeyEpochId[] = verifiedGraph
          ? Object.freeze(verifiedGraph.heads.map((h) => h.epochId))
          : lastVerifiedEpoch
            ? Object.freeze([lastVerifiedEpoch.epochId])
            : Object.freeze([]);
        const activeEpochId = verifiedGraph
          ? (verifiedGraph.safeWriteHead?.epochId ??
            verifiedGraph.latestEpoch.epochId)
          : (lastVerifiedEpoch?.epochId ?? null);
        const base = {
          activeEpochId,
          conflictCount: oplog ? oplog.conflicts().length : 0,
          frontiers: oplog ? oplog.frontiers() : Object.freeze([]),
          headEpochIds,
          laggingWriterCount: laggingWritersSnapshot.length,
          needsEpochMerge:
            verifiedGraph !== null && verifiedGraph.hasConcurrentHeads,
          pendingDepsCount: oplog ? oplog.pendingCount() : 0,
          unreadableCount: unreadableItems.length,
        };
        const next: LocalSyncStatus =
          phase === 'error'
            ? Object.freeze({
                ...base,
                error: lastError ?? new Error('LocalSync failed.'),
                phase: 'error',
              })
            : Object.freeze({
                ...base,
                phase,
              });

        if (!sameStatus(cachedStatus, next)) {
          cachedStatus = next;
          notifyObservers(owner, listeners, 'snapshot-listener', (fn) => fn());
        }
      };

      const installDocumentOnEditor = (
        nextDoc: EditorDocumentValue,
        snapshot: boolean
      ): void => {
        const curDoc = owner.read.value();
        const compiled = getCompiledEditorSchema(owner);
        const mutableSetNames = new Set<string>();

        for (const [setName, spec] of compiled.recordSets) {
          if (spec.mutable) mutableSetNames.add(setName);
        }

        const rawDelta = documentChangeBetween(curDoc, nextDoc, {
          isSetValued,
        });
        const mutableSteps: V4RecordStep[] = [];

        if (mutableSetNames.size > 0) {
          const beforeStore = getValueRecords(curDoc);
          const afterStore = getValueRecords(nextDoc);

          for (const setName of [...mutableSetNames].sort()) {
            const beforeVer = getRecordSetVersion(beforeStore, setName);
            const afterVer = getRecordSetVersion(afterStore, setName);
            const ids = new Set([
              ...getRecordIds(beforeStore, setName),
              ...getRecordIds(afterStore, setName),
            ]);

            for (const id of [...ids].sort()) {
              const beforeRec = readRecord(beforeVer, id) ?? null;
              const afterRec = readRecord(afterVer, id) ?? null;

              if (jsonEqual(beforeRec, afterRec)) continue;
              if (afterRec === null) {
                mutableSteps.push({
                  action: 'drop',
                  id,
                  op: 'patch_record',
                  recordSet: setName,
                  writeId: compiled.elementIdMint.next(),
                });
              } else if (
                beforeRec === null ||
                !isRecord(beforeRec) ||
                !isRecord(afterRec)
              ) {
                const nextMeta = readRecordMeta(afterStore, setName, id);

                mutableSteps.push({
                  action: 'put',
                  ...(nextMeta?.fields &&
                  Object.keys(nextMeta.fields).length > 0
                    ? { fieldWriteIds: { ...nextMeta.fields } }
                    : {}),
                  id,
                  op: 'patch_record',
                  record: cloneJson(
                    isRecord(afterRec) ? afterRec : { value: afterRec }
                  ),
                  recordSet: setName,
                  writeId:
                    nextMeta?.baseWriteId ?? compiled.elementIdMint.next(),
                });
              } else {
                const spec = compiled.recordSets.get(setName);
                const fieldKind = (field: string): string | undefined => {
                  const direct = spec?.fields?.get(field)?.descriptor.kind;

                  if (direct) return direct;
                  if (spec?.mixins) {
                    for (const mixinFields of spec.mixins.values()) {
                      const k = mixinFields.get(field)?.descriptor.kind;

                      if (k) return k;
                    }
                  }

                  return undefined;
                };
                const setObj: Record<string, unknown> = {};
                const unsetKeys: string[] = [];
                const addObj: Record<string, unknown[]> = {};
                const removeObj: Record<string, unknown[]> = {};
                const incObj: Record<string, number> = {};
                const fieldKeys = new Set([
                  ...Object.keys(beforeRec),
                  ...Object.keys(afterRec),
                ]);

                for (const fk of [...fieldKeys].sort()) {
                  const had = Object.hasOwn(beforeRec, fk);
                  const has = Object.hasOwn(afterRec, fk);

                  if (!has) {
                    if (had) unsetKeys.push(fk);
                    continue;
                  }
                  const bVal = beforeRec[fk];
                  const aVal = afterRec[fk];

                  if (had && jsonEqual(bVal, aVal)) continue;

                  const kind = fieldKind(fk);

                  if (
                    kind === 'set' &&
                    Array.isArray(aVal) &&
                    (!had || Array.isArray(bVal))
                  ) {
                    const prevArr = Array.isArray(bVal) ? bVal : [];
                    const added = subtractV4SetValues(aVal, prevArr);
                    const removed = subtractV4SetValues(prevArr, aVal);

                    if (added.length > 0 || (!had && aVal.length === 0)) {
                      addObj[fk] = added;
                    }
                    if (removed.length > 0) removeObj[fk] = removed;
                    continue;
                  }

                  if (
                    kind === 'counter' &&
                    typeof aVal === 'number' &&
                    Number.isSafeInteger(aVal) &&
                    (!had ||
                      (typeof bVal === 'number' && Number.isSafeInteger(bVal)))
                  ) {
                    const baseNum = typeof bVal === 'number' ? bVal : 0;
                    const diffBig = BigInt(aVal) - BigInt(baseNum);

                    if (
                      diffBig !== 0n &&
                      diffBig <= BigInt(Number.MAX_SAFE_INTEGER) &&
                      diffBig >= BigInt(Number.MIN_SAFE_INTEGER)
                    ) {
                      incObj[fk] = Number(diffBig);
                      continue;
                    }
                  }

                  setObj[fk] = cloneJson(aVal);
                }

                const patchDelta: V4RecordPropDelta = {
                  ...(Object.keys(addObj).length > 0 ? { add: addObj } : {}),
                  ...(Object.keys(incObj).length > 0
                    ? { increment: incObj }
                    : {}),
                  ...(Object.keys(removeObj).length > 0
                    ? { remove: removeObj }
                    : {}),
                  ...(Object.keys(setObj).length > 0 ? { set: setObj } : {}),
                  ...(unsetKeys.length > 0 ? { unset: unsetKeys } : {}),
                };

                if (Object.keys(patchDelta).length > 0) {
                  mutableSteps.push({
                    action: 'patch',
                    delta: patchDelta,
                    id,
                    op: 'patch_record',
                    recordSet: setName,
                    writeId: compiled.elementIdMint.next(),
                  });
                }
              }
            }
          }
        }

        const rawRecs = getInternalDocumentChangeRecords(rawDelta);
        const filteredRecs = new Map(
          [...rawRecs.entries()].filter(
            ([setName]) => !mutableSetNames.has(setName)
          )
        );
        const rawV4 = getV4Steps(rawDelta);

        if (rawV4 !== null && mutableSetNames.size > 0) {
          const nonMutableSteps = rawV4.filter(
            (s) => s.op !== 'patch_record' || !mutableSetNames.has(s.recordSet)
          );
          const combined = createV4DocumentChange(
            [...nonMutableSteps, ...mutableSteps],
            {
              authoritative:
                mutableSteps.length === 0 && hasAuthoritativeV4Source(rawDelta),
              ...(filteredRecs.size > 0 ? { records: filteredRecs } : {}),
            }
          );

          if (combined.empty) return;
          applyingRemote = true;
          try {
            withRecordConstraintReplayExempt(() => {
              owner.update(
                snapshot ? REMOTE_SNAPSHOT_UPDATE : REMOTE_UPDATE,
                () => {
                  applyDocumentChange(owner, combined);
                }
              );
            });
          } finally {
            applyingRemote = false;
          }

          return;
        }

        const baseDelta =
          filteredRecs.size !== rawRecs.size
            ? withDocumentChangeRecords(rawDelta, filteredRecs)
            : rawDelta;
        const mutableDelta =
          mutableSteps.length > 0
            ? createV4DocumentChange(mutableSteps, { authoritative: false })
            : null;

        if (baseDelta.empty && !mutableDelta) return;
        applyingRemote = true;
        try {
          withRecordConstraintReplayExempt(() => {
            owner.update(
              snapshot ? REMOTE_SNAPSHOT_UPDATE : REMOTE_UPDATE,
              () => {
                if (!baseDelta.empty) applyDocumentChange(owner, baseDelta);
                if (mutableDelta) applyDocumentChange(owner, mutableDelta);
              }
            );
          });
        } finally {
          applyingRemote = false;
        }
      };

      let writeChain = Promise.resolve();
      const enqueueTask = <T>(fn: () => Promise<T>): Promise<T> => {
        const next = writeChain.catch(() => {}).then(fn);

        writeChain = next.then(
          () => undefined,
          () => undefined
        );

        return next;
      };

      type HeldCompositionItem =
        | Readonly<{
            bytes: number;
            envelope: EncryptedEnvelope;
            id: string;
            kind: 'relay';
          }>
        | Readonly<{
            bytes: number;
            kind: 'coordinator-delta';
            payloadBytes: Uint8Array;
            sameSharedStorage: boolean;
          }>;
      const heldCompositionItems: HeldCompositionItem[] = [];
      let heldCompositionBytes = 0;
      let heldCompositionOverflowed = false;
      let deferredSharedReload = false;
      let deferredEditorInstall = false;
      let triggerDrainHeldComposition: (() => void) | null = null;

      const safeInstallDocumentOnEditor = (
        doc: EditorDocumentValue,
        isInitial: boolean,
        verifiedDisjointDuringComposition = false
      ): void => {
        if (
          !isInitial &&
          !verifiedDisjointDuringComposition &&
          isOwnerComposing(owner)
        ) {
          deferredEditorInstall = true;

          return;
        }
        installDocumentOnEditor(doc, isInitial);
      };

      const payloadTouchesComposition = (
        payload: OplogWirePayload,
        activeOplog: LocalOplog
      ): boolean => {
        if (activeOplog.pendingCount() > 0) {
          return true;
        }
        const scope = getOwnerCompositionScope(owner);

        if (!scope) return true;
        if (
          payload.baseDocument !== undefined ||
          payload.shallowRoot !== undefined
        ) {
          return true;
        }

        const doc = owner.read.value();

        for (const entry of payload.entries) {
          if (doesChangeIntersectComposition(doc, entry.change, scope)) {
            return true;
          }
        }

        return false;
      };

      const enqueueHeldCompositionItem = (item: HeldCompositionItem): void => {
        if (heldCompositionOverflowed) return;
        if (
          heldCompositionItems.length >= MAX_HELD_COMPOSITION_PAYLOADS ||
          heldCompositionBytes + item.bytes > MAX_HELD_COMPOSITION_BYTES
        ) {
          heldCompositionItems.splice(0);
          heldCompositionBytes = 0;
          heldCompositionOverflowed = true;

          return;
        }
        heldCompositionItems.push(item);
        heldCompositionBytes += item.bytes;
      };

      const seenEpochIds = new Set<KeyEpochId>(
        options.e2ee ? options.e2ee.initialEpochs.map((e) => e.epochId) : []
      );
      const pendingRelayQueue: Array<{
        kind: 'inc' | 'snap';
        plaintext: Uint8Array;
        sealed?: {
          envelopes: readonly EncryptedEnvelope[];
          epochId: KeyEpochId;
          publishedIndex: number;
        };
        vv?: VersionVector;
      }> = [];
      let relayPublishChain = Promise.resolve();
      let relayKnownVv: VersionVector = Object.freeze({});
      let relayInitialSyncDone = false;

      const heldDraftsPrefix = (): readonly string[] => [
        options.namespace ?? DEFAULT_PLUGIN_NAMESPACE,
        options.docId,
        'held-local-drafts',
        options.e2ee?.identity.deviceId ?? 'default',
      ];

      const heldDraftStorageKey = (): StorageKey => [
        ...heldDraftsPrefix(),
        heldDraftInstanceId,
      ];

      const heldDraftAad = (instanceId: string): Uint8Array<ArrayBuffer> => {
        const encoded = UTF8_ENCODER.encode(
          `local-sync-held-draft-v1:${options.e2ee?.spaceId ?? ''}:${options.docId}:${options.e2ee?.identity.deviceId ?? ''}:${instanceId}`
        );
        const buf = new ArrayBuffer(encoded.byteLength);
        const view = new Uint8Array(buf);

        view.set(encoded);

        return view;
      };

      const getHeldDraftSubtle = (): SubtleCrypto => {
        const subtle = globalThis.crypto?.subtle;

        if (!subtle) {
          throw new LocalSyncError(
            'unsupported-crypto',
            'WebCrypto (globalThis.crypto.subtle) is unavailable in this runtime.'
          );
        }

        return subtle;
      };

      const getHeldDraftKey = (): Promise<CryptoKey> | null => {
        const e2eeConfig = options.e2ee;

        if (!e2eeConfig) return null;
        if (!cachedHeldDraftKeyPromise) {
          cachedHeldDraftKeyPromise = (async () => {
            const subtle = getHeldDraftSubtle();
            const sharedBits = await subtle.deriveBits(
              {
                name: 'X25519',
                public: e2eeConfig.identity.agreementKeyPair.publicKey,
              },
              e2eeConfig.identity.agreementKeyPair.privateKey,
              256
            );
            const hkdfKey = await subtle.importKey(
              'raw',
              sharedBits,
              'HKDF',
              false,
              ['deriveKey']
            );

            return subtle.deriveKey(
              {
                hash: 'SHA-256',
                info: UTF8_ENCODER.encode(
                  `local-sync-held-draft-v1:${e2eeConfig.spaceId}:${options.docId}:${e2eeConfig.identity.deviceId}`
                ),
                name: 'HKDF',
                salt: new Uint8Array(32),
              },
              hkdfKey,
              { length: 256, name: 'AES-GCM' },
              false,
              ['decrypt', 'encrypt']
            );
          })();
        }

        return cachedHeldDraftKeyPromise;
      };

      const saveHeldLocalDraft = async (
        activeOplog: LocalOplog
      ): Promise<void> => {
        const keyPromise = getHeldDraftKey();

        if (!keyPromise) return;
        const [key, snapshotBytes] = await Promise.all([
          keyPromise,
          activeOplog.export({ mode: 'snapshot' }),
        ]);
        const iv = new Uint8Array(new ArrayBuffer(12));

        globalThis.crypto.getRandomValues(iv);
        const plainBuf = new ArrayBuffer(snapshotBytes.byteLength);

        new Uint8Array(plainBuf).set(snapshotBytes);
        const subtle = getHeldDraftSubtle();
        const ct = new Uint8Array(
          await subtle.encrypt(
            {
              additionalData: heldDraftAad(heldDraftInstanceId),
              iv,
              name: 'AES-GCM',
            },
            key,
            plainBuf
          )
        );
        const out = new Uint8Array(12 + ct.byteLength);

        out.set(iv, 0);
        out.set(ct, 12);
        await options.storage.save(heldDraftStorageKey(), out);
        savedOwnHeldDraft = true;
      };

      const loadHeldLocalDrafts = async (): Promise<readonly Uint8Array[]> => {
        const keyPromise = getHeldDraftKey();

        if (!keyPromise) return [];
        const chunks = await options.storage.loadRange(heldDraftsPrefix());

        if (chunks.length === 0) return [];
        const key = await keyPromise;
        const decryptedDrafts: Uint8Array[] = [];

        for (const chunk of chunks) {
          const raw = chunk.data;
          const instanceId = chunk.key[4];

          if (!instanceId || raw.byteLength <= 12) continue;
          try {
            const ivBuf = new ArrayBuffer(12);

            new Uint8Array(ivBuf).set(raw.subarray(0, 12));
            const ctBuf = new ArrayBuffer(raw.byteLength - 12);

            new Uint8Array(ctBuf).set(raw.subarray(12));
            const plain = await getHeldDraftSubtle().decrypt(
              {
                additionalData: heldDraftAad(instanceId),
                iv: new Uint8Array(ivBuf),
                name: 'AES-GCM',
              },
              key,
              ctBuf
            );

            decryptedDrafts.push(new Uint8Array(plain));
            restoredHeldDraftKeys.push(chunk.key);
          } catch {
            // Skip undecryptable drafts from corrupted or mismatched records.
          }
        }

        return decryptedDrafts;
      };

      const clearHeldLocalDraft = async (): Promise<void> => {
        if (!options.e2ee) return;
        const keysToClear: StorageKey[] = restoredHeldDraftKeys.splice(0);

        if (savedOwnHeldDraft) {
          keysToClear.push(heldDraftStorageKey());
          savedOwnHeldDraft = false;
        }
        for (const key of keysToClear) {
          try {
            await options.storage.remove(key);
          } catch {
            // Append-only storage adapters refuse remove; draft import is idempotent via VV.
          }
        }
      };

      const persistEpochRecord = async (
        record: KeyEpochRecord
      ): Promise<void> => {
        const ns = options.namespace ?? DEFAULT_PLUGIN_NAMESPACE;

        await options.storage.save(
          [
            ns,
            options.docId,
            'epochs',
            String(record.depth).padStart(10, '0'),
            record.epochId,
          ],
          encodeJsonBytes(record)
        );
      };

      /**
       * Admits valid signed epochs into the causal DAG while filtering untrusted relay junk
       * and buffering out-of-order epochs whose causal parents have not arrived yet.
       */
      const admitVerifiedEpochs = async (
        candidates: readonly KeyEpochRecord[]
      ): Promise<
        Readonly<{
          added: readonly KeyEpochRecord[];
          graph: VerifiedKeyEpochGraph | null;
        }>
      > => {
        if (!options.e2ee) {
          return { added: Object.freeze([]), graph: null };
        }

        const existingIds = new Set<KeyEpochId>(
          verifiedEpochs.map((e) => e.epochId)
        );
        const pool = new Map<KeyEpochId, KeyEpochRecord>(pendingEpochs);

        for (const rec of candidates) {
          if (
            !rec ||
            typeof rec !== 'object' ||
            !isValidKeyEpochId(rec.epochId) ||
            existingIds.has(rec.epochId)
          ) {
            continue;
          }
          pool.set(rec.epochId, rec);
        }

        // Fast path: try verifying the full union of verified epochs + all new candidates at once.
        if (pool.size > 0 || verifiedGraph === null) {
          const fullCheck = await verifyKeyEpochGraph(
            [...verifiedEpochs, ...pool.values()],
            {
              docId: options.docId,
              spaceId: options.e2ee.spaceId,
              trustedGenesisEpochId: options.e2ee.trustedGenesisEpochId,
            }
          );

          if (fullCheck.ok) {
            const added = fullCheck.epochs.filter(
              (e) => !existingIds.has(e.epochId)
            );

            verifiedGraph = fullCheck;
            verifiedEpochs = fullCheck.epochs;
            pendingEpochs.clear();

            return { added: Object.freeze(added), graph: fullCheck };
          }
        }

        // Slow path: untrusted relay may contain invalid candidates or out-of-order epochs
        // missing a causal parent. Admit depth-by-depth in a fixed-point loop.
        const accepted: KeyEpochRecord[] = [...verifiedEpochs];
        const acceptedIds = new Set<KeyEpochId>(existingIds);
        const added: KeyEpochRecord[] = [];
        let baseGraph = verifiedGraph;

        if (!baseGraph && accepted.length > 0) {
          const initialCheck = await verifyKeyEpochGraph(accepted, {
            docId: options.docId,
            spaceId: options.e2ee.spaceId,
            trustedGenesisEpochId: options.e2ee.trustedGenesisEpochId,
          });

          if (initialCheck.ok) {
            baseGraph = initialCheck;
          }
        }

        let progressed = true;

        while (progressed) {
          progressed = false;
          const remaining = [...pool.values()].sort(
            (a, b) =>
              (typeof a.depth === 'number' ? a.depth : 0) -
                (typeof b.depth === 'number' ? b.depth : 0) ||
              a.epochId.localeCompare(b.epochId)
          );

          for (const candidate of remaining) {
            if (acceptedIds.has(candidate.epochId)) {
              pool.delete(candidate.epochId);
              continue;
            }
            if (!Array.isArray(candidate.parentEpochIds)) {
              pool.delete(candidate.epochId);
              continue;
            }
            const parentsReady = candidate.parentEpochIds.every((pid) =>
              acceptedIds.has(pid)
            );

            if (!parentsReady) continue;

            const singleCheck = await verifyKeyEpochGraph(
              [...accepted, candidate],
              {
                docId: options.docId,
                spaceId: options.e2ee.spaceId,
                trustedGenesisEpochId: options.e2ee.trustedGenesisEpochId,
              }
            );

            pool.delete(candidate.epochId);
            if (singleCheck.ok) {
              accepted.push(candidate);
              acceptedIds.add(candidate.epochId);
              added.push(candidate);
              baseGraph = singleCheck;
              progressed = true;
            }
          }
        }

        // Buffer only out-of-order epochs whose parents are still missing (bounded).
        pendingEpochs.clear();
        for (const [id, rec] of pool) {
          if (pendingEpochs.size >= MAX_PENDING_EPOCHS) break;
          if (
            Array.isArray(rec.parentEpochIds) &&
            rec.parentEpochIds.some((pid) => !acceptedIds.has(pid))
          ) {
            pendingEpochs.set(id, rec);
          }
        }

        if (baseGraph) {
          verifiedGraph = baseGraph;
          verifiedEpochs = baseGraph.epochs;
        }

        return { added: Object.freeze(added), graph: verifiedGraph };
      };

      const canSafelyWriteToCurrentGraph = (): boolean => {
        const e2eeConfig = options.e2ee;

        if (!e2eeConfig) return true;
        if (!verifiedGraph || !verifiedGraph.safeWriteHead) return false;
        const convergedMember = verifiedGraph.convergedMembers.find(
          (m) => m.deviceId === e2eeConfig.identity.deviceId
        );

        if (
          !convergedMember ||
          (convergedMember.role !== 'admin' && convergedMember.role !== 'edit')
        ) {
          return false;
        }
        const headMember = (
          verifiedGraph.membersByEpochId.get(
            verifiedGraph.safeWriteHead.epochId
          ) ?? []
        ).find((m) => m.deviceId === e2eeConfig.identity.deviceId);

        return (
          headMember !== undefined &&
          (headMember.role === 'admin' || headMember.role === 'edit')
        );
      };

      const chunkedSnapshotAssembler = createChunkedSnapshotAssembler();
      const relayMaxEnvelopeBytes =
        options.e2ee?.maxEnvelopeBytes ?? 256 * 1024;
      const relayMaxPlaintextBytes = maxSnapshotPlaintextChunkBytes(
        relayMaxEnvelopeBytes
      );

      const drainRelayPublishQueue = (): Promise<void> => {
        const next = relayPublishChain
          .catch(() => {})
          .then(async () => {
            const e2eeConfig = options.e2ee;
            const relay = e2eeConfig?.relay;

            if (!e2eeConfig || !relay) return;
            while (pendingRelayQueue.length > 0) {
              const item = pendingRelayQueue[0];

              if (!item) break;
              if (
                !canSafelyWriteToCurrentGraph() ||
                !verifiedGraph?.safeWriteHead
              ) {
                return;
              }
              const targetHead = verifiedGraph.safeWriteHead;
              const unwrapped = await unwrapEpochKey(
                targetHead,
                e2eeConfig.identity,
                { verifiedGraph }
              );

              if (!unwrapped.ok) return;
              if (unwrapped.role !== 'admin' && unwrapped.role !== 'edit') {
                pendingRelayQueue.shift();
                continue;
              }

              // Reuse already-sealed envelopes on retry within the same epoch so partial
              // failures resume from the next unpublished chunk instead of re-sealing.
              if (!item.sealed || item.sealed.epochId !== targetHead.epochId) {
                let envelopes: readonly EncryptedEnvelope[];

                try {
                  envelopes =
                    item.plaintext.byteLength > relayMaxPlaintextBytes
                      ? await sealChunkedEncryptedSnapshot({
                          docId: options.docId,
                          epochKey: unwrapped.epochKey,
                          epochRecord: targetHead,
                          identity: e2eeConfig.identity,
                          maxEnvelopeBytes: relayMaxEnvelopeBytes,
                          mode: 'snapshot',
                          payload: item.plaintext,
                          spaceId: e2eeConfig.spaceId,
                        })
                      : [
                          await encryptEnvelope({
                            docId: options.docId,
                            epochKey: unwrapped.epochKey,
                            epochRecord: targetHead,
                            identity: e2eeConfig.identity,
                            kind: item.kind,
                            plaintext: item.plaintext,
                            spaceId: e2eeConfig.spaceId,
                          }),
                        ];
                } catch {
                  pendingRelayQueue.shift();
                  continue;
                }
                item.sealed = {
                  envelopes,
                  epochId: targetHead.epochId,
                  publishedIndex: 0,
                };
              }

              const envelopesToPublish = item.sealed.envelopes;
              let publishFailed = false;
              let permanentFailure = false;

              for (
                let idx = item.sealed.publishedIndex;
                idx < envelopesToPublish.length;
                idx += 1
              ) {
                const envelope = envelopesToPublish[idx];

                if (!envelope) continue;
                const id = await envelopeIdOf(envelope);
                let result: Readonly<{ ok: boolean; reason?: string }>;

                try {
                  result = await relay.publishEnvelope(envelope);
                } catch {
                  publishFailed = true;
                  break;
                }

                if (!result.ok) {
                  if (
                    result.reason === 'size' ||
                    result.reason === 'invalid-signature' ||
                    result.reason === 'invalid-epoch-chain' ||
                    result.reason === 'unsupported-version' ||
                    result.reason === 'unauthorized'
                  ) {
                    permanentFailure = true;
                    recordUnreadable(
                      Object.freeze({
                        docId: options.docId,
                        envelopeId: id,
                        epochId: envelope.epochId,
                        reason:
                          result.reason === 'unauthorized'
                            ? 'unauthorized'
                            : 'invalid-ciphertext',
                        writerDeviceId: envelope.writerDeviceId,
                      })
                    );
                    refreshStatus();
                    break;
                  }
                  publishFailed = true;
                  break;
                }
                markRelayEnvelopeSeen(id);
                item.sealed.publishedIndex = idx + 1;
              }

              if (permanentFailure) {
                pendingRelayQueue.shift();
                continue;
              }
              if (publishFailed) return;
              if (item.vv) {
                relayKnownVv = versionVectorMerge(relayKnownVv, item.vv);
              }
              pendingRelayQueue.shift();
            }
          });

        relayPublishChain = next.then(
          () => undefined,
          () => undefined
        );

        return next;
      };

      const enqueueRelayPublish = (
        kind: 'inc' | 'snap',
        plaintext: Uint8Array,
        vv?: VersionVector
      ): void => {
        if (!options.e2ee?.relay) return;
        pendingRelayQueue.push({ kind, plaintext, ...(vv ? { vv } : {}) });
        void drainRelayPublishQueue();
      };

      const ingestRelayEnvelope = async (
        id: string,
        envelope: EncryptedEnvelope
      ): Promise<void> => {
        if (!options.e2ee || !oplog) return;
        if (seenRelayEnvelopeIds.has(id)) return;

        const decrypted = await decryptEnvelope({
          allowRevokedWithCutoff: true,
          envelope,
          expectedDocId: options.docId,
          expectedSpaceId: options.e2ee.spaceId,
          identity: options.e2ee.identity,
          ...(verifiedGraph ? { verifiedGraph } : { epochs: verifiedEpochs }),
        });

        if (!decrypted.ok) {
          if (decrypted.reason === 'key-pending') {
            // Buffer out-of-order envelopes without marking them seen so they decrypt
            // cleanly as soon as the missing epoch arrives.
            if (
              !pendingEnvelopes.has(id) &&
              pendingEnvelopes.size < MAX_PENDING_ENVELOPES
            ) {
              pendingEnvelopes.set(id, envelope);
            }
            recordUnreadable(
              Object.freeze({
                docId: options.docId,
                envelopeId: id,
                epochId: envelope.epochId,
                reason: 'key-pending',
                writerDeviceId: envelope.writerDeviceId,
              })
            );
            refreshStatus();

            return;
          }

          markRelayEnvelopeSeen(id);
          pendingEnvelopes.delete(id);
          if (
            (decrypted.reason === 'stale-epoch' ||
              decrypted.reason === 'unauthorized') &&
            recheckableRejectedEnvelopes.size < MAX_PENDING_ENVELOPES
          ) {
            recheckableRejectedEnvelopes.set(id, envelope);
          }
          if (decrypted.audit) {
            recordLaggingWriter(
              id,
              decrypted.audit,
              'rejected',
              decrypted.reason
            );
          }
          recordUnreadable(
            Object.freeze({
              docId: options.docId,
              envelopeId: id,
              epochId: envelope.epochId,
              reason: decrypted.reason,
              writerDeviceId: envelope.writerDeviceId,
            })
          );
          refreshStatus();

          return;
        }

        markRelayEnvelopeSeen(id);
        pendingEnvelopes.delete(id);
        clearUnreadable(id);

        let payloadBytes = decrypted.plaintext;

        if (
          envelope.kind === 'snap-chunk' ||
          envelope.kind === 'snap-manifest'
        ) {
          if (decrypted.revokedCutoff) {
            recordLaggingWriter(id, decrypted.audit, 'rejected', 'stale-epoch');
            recordUnreadable(
              Object.freeze({
                docId: options.docId,
                envelopeId: id,
                epochId: envelope.epochId,
                reason: 'stale-epoch',
                writerDeviceId: envelope.writerDeviceId,
              })
            );
            refreshStatus();

            return;
          }
          const assembled = chunkedSnapshotAssembler.ingestDecrypted(
            envelope,
            decrypted.plaintext
          );

          if (!assembled) return;
          payloadBytes = assembled.payload;
        }

        const decoded = await decodeOplogPayload(payloadBytes);

        if (!decoded.ok) {
          recordUnreadable(
            Object.freeze({
              docId: options.docId,
              envelopeId: id,
              epochId: envelope.epochId,
              reason: 'invalid-ciphertext',
              writerDeviceId: envelope.writerDeviceId,
            })
          );
          refreshStatus();

          return;
        }

        if (
          decrypted.revokedCutoff &&
          !isPayloadAllowedByRevokedCutoff(
            decoded.payload,
            decrypted.revokedCutoff
          )
        ) {
          if (recheckableRejectedEnvelopes.size < MAX_PENDING_ENVELOPES) {
            recheckableRejectedEnvelopes.set(id, envelope);
          }
          recordLaggingWriter(id, decrypted.audit, 'rejected', 'stale-epoch');
          recordUnreadable(
            Object.freeze({
              docId: options.docId,
              envelopeId: id,
              epochId: envelope.epochId,
              reason: 'stale-epoch',
              writerDeviceId: envelope.writerDeviceId,
            })
          );
          refreshStatus();

          return;
        }

        const composingBeforeImport = isOwnerComposing(owner);
        const scopeBeforeImport = composingBeforeImport
          ? getOwnerCompositionScope(owner)
          : null;
        let verifiedDisjointDuringComposition = false;

        if (composingBeforeImport) {
          if (
            heldCompositionItems.length > 0 ||
            heldCompositionOverflowed ||
            deferredEditorInstall ||
            payloadTouchesComposition(decoded.payload, oplog)
          ) {
            seenRelayEnvelopeIds.delete(id);
            enqueueHeldCompositionItem({
              bytes: decrypted.plaintext.byteLength,
              envelope,
              id,
              kind: 'relay',
            });
            if (!isOwnerComposing(owner)) {
              triggerDrainHeldComposition?.();
            }

            return;
          }
          verifiedDisjointDuringComposition = true;
        }

        recordLaggingWriter(id, decrypted.audit, 'accepted');

        const imported = await oplog.importBatch([payloadBytes], {
          strategy: options.mergeStrategy ?? 'auto',
        });

        if (
          imported.status === 'invalid' ||
          imported.status === 'schema-mismatch' ||
          imported.status === 'shallow-root-mismatch'
        ) {
          recordUnreadable(
            Object.freeze({
              docId: options.docId,
              envelopeId: id,
              epochId: envelope.epochId,
              reason: 'invalid-ciphertext',
              writerDeviceId: envelope.writerDeviceId,
            })
          );
        } else {
          if (appliedRelayEnvelopes.size >= MAX_PENDING_ENVELOPES) {
            const oldestKey = appliedRelayEnvelopes.keys().next().value;

            if (oldestKey !== undefined) {
              appliedRelayEnvelopes.delete(oldestKey);
            }
          }
          appliedRelayEnvelopes.set(
            id,
            Object.freeze({
              envelope,
              payload: decoded.payload,
              plaintext: payloadBytes,
            })
          );
          relayKnownVv = versionVectorMerge(
            relayKnownVv,
            payloadVersionVector(decoded.payload)
          );
          if (
            imported.status === 'imported' ||
            imported.status === 'conflict'
          ) {
            const stillDisjoint =
              verifiedDisjointDuringComposition &&
              getOwnerCompositionScope(owner) === scopeBeforeImport;

            safeInstallDocumentOnEditor(
              imported.document,
              false,
              stillDisjoint
            );
          }
        }
        refreshStatus();
      };

      const drainPendingEnvelopes = async (): Promise<void> => {
        if (!verifiedGraph || pendingEnvelopes.size === 0) return;
        const readyIds: Array<readonly [string, EncryptedEnvelope]> = [];

        for (const [id, env] of pendingEnvelopes) {
          if (seenEpochIds.has(env.epochId)) {
            readyIds.push([id, env]);
          }
        }
        for (const [id, env] of readyIds) {
          await ingestRelayEnvelope(id, env);
        }
      };

      const unregisterReadOnly = registerOwnerReadOnlyContributor(
        owner,
        () => phase !== 'ready'
      );
      const unregisterAdmission = registerEditorAdmissionCheck(owner, () => {
        if (phase !== 'ready' && !applyingRemote) {
          throw new EditorRefusalError(
            {
              reason:
                phase === 'hydrating'
                  ? 'local-sync-hydrating'
                  : 'local-sync-error',
            },
            phase === 'hydrating'
              ? 'Cannot mutate editor while localSync is hydrating.'
              : 'Cannot mutate editor while localSync is in error state.'
          );
        }
      });

      const createFreshOplog = (
        initialEpochs: readonly KeyEpochRecord[]
      ): LocalOplog =>
        createLocalOplog({
          ...(options.capability !== undefined
            ? { capability: options.capability }
            : {}),
          ...(options.capabilityTrustRoots !== undefined
            ? { capabilityTrustRoots: options.capabilityTrustRoots }
            : {}),
          ...(options.compactAfterOps !== undefined
            ? { compactAfterOps: options.compactAfterOps }
            : {}),
          ...(options.defaultProvenance !== undefined
            ? { defaultProvenance: options.defaultProvenance }
            : {}),
          docId: options.docId,
          ...(options.e2ee !== undefined
            ? {
                e2ee: {
                  ...options.e2ee,
                  initialEpochs:
                    initialEpochs.length > 0
                      ? ([initialEpochs[0], ...initialEpochs.slice(1)] as const)
                      : options.e2ee.initialEpochs,
                },
              }
            : {}),
          editor: owner,
          initialValue: getBaseInitialValue(),
          ...(options.namespace !== undefined
            ? { namespace: options.namespace }
            : {}),
          ...(options.peerId !== undefined ? { peerId: options.peerId } : {}),
          ...(options.resolveLens !== undefined
            ? { resolveLens: options.resolveLens }
            : {}),
          ...(options.resource !== undefined
            ? { resource: options.resource }
            : {}),
          ...(options.revocations !== undefined
            ? { revocations: options.revocations }
            : {}),
          ...(options.signaturePolicy !== undefined
            ? { signaturePolicy: options.signaturePolicy }
            : {}),
          ...(options.signer !== undefined ? { signer: options.signer } : {}),
          storage: options.storage,
          ...(options.trustedSigners !== undefined
            ? { trustedSigners: options.trustedSigners }
            : {}),
        });

      const ensureOplog = (): LocalOplog => {
        if (oplog) return oplog;
        oplog = createFreshOplog(verifiedEpochs);

        return oplog;
      };

      let stopRelaySub: (() => void) | null = null;
      let stopCommitSub: (() => void) | null = null;
      let stopComposingSub: (() => void) | null = null;
      let destroyed = false;

      stopComposingSub = subscribeOwnerComposition(owner, () => {
        if (!destroyed && !isOwnerComposing(owner)) {
          triggerDrainHeldComposition?.();
        }
      });

      const bufferedRelayEvents: Array<
        | Readonly<{
            envelope: EncryptedEnvelope;
            id: string;
            type: 'envelope';
          }>
        | Readonly<{ record: KeyEpochRecord; type: 'epoch' }>
      > = [];

      const maybeTriggerAutoMerge = (): void => {
        if (
          !options.autoMergeEpochs ||
          !options.e2ee ||
          !verifiedGraph ||
          canSafelyWriteToCurrentGraph() ||
          !verifiedGraph.hasConcurrentHeads ||
          autoMergeInFlight ||
          destroyed
        ) {
          return;
        }
        const isLeader =
          !options.coordinator ||
          options.coordinator.status().role === 'leader';

        if (!isLeader) return;
        const selfMember = verifiedGraph.convergedMembers.find(
          (m) => m.deviceId === options.e2ee?.identity.deviceId
        );

        if (selfMember?.role !== 'admin') return;
        autoMergeInFlight = true;
        void api
          .mergeEpochs()
          .catch(() => {})
          .finally(() => {
            autoMergeInFlight = false;
          });
      };

      const reconcileAppliedEnvelopesOnAuthorityChange = async (
        activeOplog: LocalOplog
      ): Promise<LocalOplog> => {
        if (!verifiedGraph) return activeOplog;

        // 1. Retry tentative rejections whose authority may have flipped on newer epochs.
        if (recheckableRejectedEnvelopes.size > 0) {
          const candidates = [...recheckableRejectedEnvelopes.entries()];

          recheckableRejectedEnvelopes.clear();
          for (const [id, env] of candidates) {
            seenRelayEnvelopeIds.delete(id);
            await ingestRelayEnvelope(id, env);
          }
        }

        // 2. Re-evaluate previously accepted remote envelopes against late revocations/exclusions.
        if (appliedRelayEnvelopes.size === 0) return activeOplog;
        let invalidatedAny = false;

        for (const [id, entry] of [...appliedRelayEnvelopes.entries()]) {
          const access = evaluateEnvelopeCausalAccess(
            entry.envelope,
            verifiedGraph
          );
          const stillAllowed =
            !access.targetEpochExcluded &&
            (!access.cutoffRequired ||
              (!access.missingCutoff &&
                access.revokedCutoff !== undefined &&
                isPayloadAllowedByRevokedCutoff(
                  entry.payload,
                  access.revokedCutoff
                )));

          if (!stillAllowed) {
            invalidatedAny = true;
            appliedRelayEnvelopes.delete(id);
            recordLaggingWriter(id, access.audit, 'rejected', 'stale-epoch');
            recordUnreadable(
              Object.freeze({
                docId: options.docId,
                envelopeId: id,
                epochId: entry.envelope.epochId,
                reason: 'stale-epoch',
                writerDeviceId: entry.envelope.writerDeviceId,
              })
            );
          }
        }

        if (!invalidatedAny) return activeOplog;

        // Rebuild a clean LocalOplog from `baseInitialValue` + verified durable storage
        // + surviving authorized remote envelopes so revoked ops are purged before any snapshot.
        const freshOplog = createFreshOplog(verifiedEpochs);
        const reloaded = await freshOplog.load();
        const validPayloads = [...appliedRelayEnvelopes.values()].map(
          (e) => e.plaintext
        );

        if (validPayloads.length > 0) {
          const replayed = await freshOplog.importBatch(validPayloads, {
            strategy: options.mergeStrategy ?? 'auto',
          });

          if (
            replayed.status === 'imported' ||
            replayed.status === 'conflict'
          ) {
            safeInstallDocumentOnEditor(replayed.document, false);
          } else {
            safeInstallDocumentOnEditor(freshOplog.document(), false);
          }
        } else if (
          reloaded.status === 'loaded' ||
          reloaded.status === 'conflict' ||
          reloaded.status === 'pending'
        ) {
          safeInstallDocumentOnEditor(reloaded.document, false);
        } else {
          safeInstallDocumentOnEditor(freshOplog.document(), false);
        }

        activeOplog.destroy();
        oplog = freshOplog;
        refreshStatus();

        return freshOplog;
      };

      const applyNewlyAdmittedEpochs = async (
        activeOplog: LocalOplog,
        added: readonly KeyEpochRecord[],
        persist: boolean
      ): Promise<void> => {
        if (added.length === 0) return;

        // Reconcile applied envelopes BEFORE `rotateEpoch` persists any new snapshot so
        // invalidated ops from a newly revoked writer are never baked into local storage.
        const reconciledOplog =
          await reconcileAppliedEnvelopesOnAuthorityChange(activeOplog);

        for (const ep of added) {
          if (seenEpochIds.has(ep.epochId)) continue;
          await reconciledOplog.rotateEpoch(ep, { persist });
          seenEpochIds.add(ep.epochId);
        }
        await drainPendingEnvelopes();
        if (canSafelyWriteToCurrentGraph()) {
          resumeHeldFlush?.();
          void drainRelayPublishQueue();
        } else {
          maybeTriggerAutoMerge();
        }
      };

      const handleRelayEvent = async (
        event:
          | Readonly<{
              envelope: EncryptedEnvelope;
              id: string;
              type: 'envelope';
            }>
          | Readonly<{ record: KeyEpochRecord; type: 'epoch' }>
      ): Promise<void> => {
        if (destroyed || !options.e2ee) return;
        const activeOplog = ensureOplog();

        if (event.type === 'epoch') {
          if (seenEpochIds.has(event.record.epochId)) return;
          const { added } = await admitVerifiedEpochs([event.record]);

          await applyNewlyAdmittedEpochs(activeOplog, added, true);
          refreshStatus();

          return;
        }
        await ingestRelayEnvelope(event.id, event.envelope);
      };

      const ensureRelaySubscription = (): void => {
        if (!options.e2ee?.relay || stopRelaySub !== null) return;
        try {
          stopRelaySub = options.e2ee.relay.subscribe((event) => {
            if (!relayInitialSyncDone) {
              bufferedRelayEvents.push(event);

              return;
            }
            void enqueueTask(() => handleRelayEvent(event));
          });
        } catch {
          // Relay offline at startup; retried when syncWithRelay runs on flush.
        }
      };

      const syncWithRelay = async (
        activeOplog: LocalOplog
      ): Promise<boolean> => {
        const relay = options.e2ee?.relay;

        if (!options.e2ee || !relay) return true;

        ensureRelaySubscription();

        try {
          const relayEpochs = await relay.listEpochs();
          const { added } = await admitVerifiedEpochs(relayEpochs);

          await applyNewlyAdmittedEpochs(activeOplog, added, true);

          let cursor: string | undefined;

          for (;;) {
            const page = await relay.listEnvelopes({
              ...(cursor ? { cursor } : {}),
              maxResponseBytes: 1024 * 1024,
            });

            for (const item of page.envelopes) {
              await ingestRelayEnvelope(item.id, item.envelope);
            }
            if (!page.nextCursor) break;
            cursor = page.nextCursor;
          }

          relayInitialSyncDone = true;
          const queued = bufferedRelayEvents.splice(0);

          for (const buffered of queued) {
            await handleRelayEvent(buffered);
          }

          // Republish any durable local edits that are not yet present on the relay
          // (e.g. edits made offline before a restart).
          const localVv = activeOplog.versionVector();

          if (hasLocalOpsAheadOf(localVv, relayKnownVv)) {
            try {
              const delta = await activeOplog.export({
                from: relayKnownVv,
                mode: 'update',
              });

              enqueueRelayPublish('inc', delta, localVv);
            } catch {
              const snap = await activeOplog.export({ mode: 'snapshot' });

              enqueueRelayPublish('snap', snap, localVv);
            }
          }

          return true;
        } catch {
          // Relay unavailable: remain operational in offline local-first mode.
          return false;
        }
      };

      let stopCoordinatorSub: (() => void) | null = null;
      // Bind #21 multi-tab coordinator topic to `(namespace, spaceId, docId, trustedGenesisEpochId)` in E2EE mode.
      const coordinatorTopic = options.e2ee
        ? `local-sync:${options.namespace ?? DEFAULT_PLUGIN_NAMESPACE}:${options.e2ee.spaceId}:${options.docId}:${options.e2ee.trustedGenesisEpochId}`
        : `local-sync:${options.namespace ?? DEFAULT_PLUGIN_NAMESPACE}:${options.docId}`;

      const failHydration = (err: Error): void => {
        phase = 'error';
        lastError = err;
        notifyOwnerReadOnlyContributors(owner);
        notifyEditorAdmissionChange(owner);
        refreshStatus();
        rejectReady(err);
      };

      // Hydrate from local storage (and optional relay) before opening writes.
      void enqueueTask(async () => {
        try {
          if (destroyed) return;
          const relay = options.e2ee?.relay;
          const newlyDiscoveredRelayEpochs: KeyEpochRecord[] = [];

          if (options.e2ee) {
            // Load locally persisted epochs first so verifiedGraph matches local storage.
            const ns = options.namespace ?? DEFAULT_PLUGIN_NAMESPACE;
            const storedEpochChunks = await options.storage.loadRange([
              ns,
              options.docId,
              'epochs',
            ]);
            const storedEpochs: KeyEpochRecord[] = [];

            for (const chunk of storedEpochChunks) {
              const parsed = decodeJsonBytes(chunk.data);

              if (
                !parsed ||
                typeof parsed !== 'object' ||
                !isValidKeyEpochId((parsed as { epochId?: unknown }).epochId)
              ) {
                throw new LocalSyncError(
                  'invalid-payload',
                  `Corrupt key epoch record "${chunk.key.join('/')}" in local storage.`
                );
              }
              storedEpochs.push(parsed as KeyEpochRecord);
            }

            const baseCheck = await verifyKeyEpochGraph(
              [...options.e2ee.initialEpochs, ...storedEpochs],
              {
                docId: options.docId,
                spaceId: options.e2ee.spaceId,
                trustedGenesisEpochId: options.e2ee.trustedGenesisEpochId,
              }
            );

            if (!baseCheck.ok) {
              failHydration(
                new LocalSyncError('invalid-epoch-chain', baseCheck.message)
              );

              return;
            }
            verifiedGraph = baseCheck;
            verifiedEpochs = baseCheck.epochs;
            for (const ep of baseCheck.epochs) {
              seenEpochIds.add(ep.epochId);
            }
          }

          // 1. Subscribe BEFORE listing relay epochs or loading storage so no concurrent
          //    relay epoch rotation or envelope published during load() is missed.
          if (options.e2ee && relay) {
            ensureRelaySubscription();
            try {
              const relayEpochs = await relay.listEpochs();
              const { added } = await admitVerifiedEpochs(relayEpochs);

              for (const ep of added) {
                newlyDiscoveredRelayEpochs.push(ep);
              }
            } catch {
              // Offline startup: proceed using local storage and initialEpochs.
            }
          }

          const sharedStorageId = getCoordinatedStorageIdentity(
            options.storage
          );
          type CoordinatorPeerEvent =
            | Readonly<{
                kind: 'delta';
                payload: Uint8Array;
                sharedStorageId?: string | null;
              }>
            | Readonly<{
                kind: 'epoch';
                record: KeyEpochRecord;
                sharedStorageId?: string | null;
              }>
            | Readonly<{
                from?: VersionVector;
                kind: 'resync-request';
              }>;
          const bufferedCoordinatorEvents: CoordinatorPeerEvent[] = [];
          let coordinatorReady = false;
          let reloadFromSharedInFlight = false;

          const reloadFromSharedStorage = (activeOplog: LocalOplog): void => {
            if (
              destroyed ||
              options.storage === undefined ||
              reloadFromSharedInFlight
            ) {
              return;
            }
            if (isOwnerComposing(owner)) {
              deferredSharedReload = true;

              return;
            }
            reloadFromSharedInFlight = true;
            void enqueueTask(async () => {
              try {
                if (destroyed) return;
                const reloaded = await activeOplog.load();

                if (destroyed) return;
                unreadableMap.clear();
                for (const item of reloaded.unreadable) {
                  unreadableMap.set(item.envelopeId, item);
                }
                syncUnreadableSnapshot();
                if (
                  reloaded.status === 'loaded' ||
                  reloaded.status === 'conflict' ||
                  reloaded.status === 'pending'
                ) {
                  safeInstallDocumentOnEditor(reloaded.document, false);
                }
                refreshStatus();
              } finally {
                reloadFromSharedInFlight = false;
              }
            }).catch(() => {});
          };

          const handleCoordinatorPeerEvent = (
            activeOplog: LocalOplog,
            data: CoordinatorPeerEvent
          ): void => {
            if (destroyed) return;
            const sameSharedStorage =
              sharedStorageId !== null &&
              'sharedStorageId' in data &&
              data.sharedStorageId === sharedStorageId;

            if (data.kind === 'delta' && data.payload instanceof Uint8Array) {
              const payloadBytes = data.payload;

              void enqueueTask(async () => {
                if (destroyed) return;
                const currentOplog = oplog ?? activeOplog;
                let verifiedDisjointDuringComposition = false;
                let scopeBeforeImport = null as ReturnType<
                  typeof getOwnerCompositionScope
                >;

                if (isOwnerComposing(owner)) {
                  const decoded = await decodeOplogPayload(payloadBytes);

                  if (destroyed) return;
                  if (isOwnerComposing(owner)) {
                    scopeBeforeImport = getOwnerCompositionScope(owner);
                    const shouldHold =
                      heldCompositionItems.length > 0 ||
                      heldCompositionOverflowed ||
                      deferredEditorInstall ||
                      !decoded.ok ||
                      payloadTouchesComposition(decoded.payload, currentOplog);

                    if (shouldHold) {
                      enqueueHeldCompositionItem({
                        bytes: payloadBytes.byteLength,
                        kind: 'coordinator-delta',
                        payloadBytes,
                        sameSharedStorage,
                      });
                      if (!isOwnerComposing(owner)) {
                        triggerDrainHeldComposition?.();
                      }

                      return;
                    }
                    verifiedDisjointDuringComposition = true;
                  }
                }
                const imported = await currentOplog.importBatch(
                  [payloadBytes],
                  {
                    markFlushed: sameSharedStorage,
                    strategy: options.mergeStrategy ?? 'auto',
                  }
                );

                if (
                  !destroyed &&
                  (imported.status === 'imported' ||
                    imported.status === 'conflict')
                ) {
                  const stillDisjoint =
                    verifiedDisjointDuringComposition &&
                    getOwnerCompositionScope(owner) === scopeBeforeImport;

                  safeInstallDocumentOnEditor(
                    imported.document,
                    false,
                    stillDisjoint
                  );
                }
                if (
                  !destroyed &&
                  options.storage !== undefined &&
                  (imported.status === 'imported' ||
                    imported.status === 'conflict' ||
                    imported.status === 'pending') &&
                  imported.pendingCount > 0
                ) {
                  reloadFromSharedStorage(activeOplog);
                }
                if (!destroyed) refreshStatus();
              }).catch(() => {});
            } else if (data.kind === 'resync-request' && options.coordinator) {
              const fromVv = data.from ?? Object.freeze({});

              void enqueueTask(async () => {
                if (destroyed || !options.coordinator) return;
                const delta = await activeOplog.export({
                  flushedOnly: true,
                  from: fromVv,
                  mode: 'update',
                });

                if (destroyed) return;
                options.coordinator.publish(coordinatorTopic, {
                  kind: 'delta',
                  payload: delta,
                  sharedStorageId,
                });
              }).catch(() => {});
            } else if (data.kind === 'epoch' && options.e2ee) {
              const { record } = data;

              if (seenEpochIds.has(record.epochId)) return;
              void enqueueTask(async () => {
                if (destroyed || seenEpochIds.has(record.epochId)) return;
                const { added } = await admitVerifiedEpochs([record]);

                await applyNewlyAdmittedEpochs(
                  activeOplog,
                  added,
                  !sameSharedStorage
                );
                if (!destroyed) refreshStatus();
              }).catch(() => {});
            }
          };

          let localFlushDirty = false;
          let cancelFlushRetryTimer: (() => void) | null = null;
          let flushRetryDelayMs = 25;
          let lastRelayedVv: VersionVector | null = null;
          let lastCoordinatorPublishedVv: VersionVector | null = null;

          const clearFlushRetryTimer = (): void => {
            if (cancelFlushRetryTimer !== null) {
              cancelFlushRetryTimer();
              cancelFlushRetryTimer = null;
            }
          };

          const isRetryableFlushError = (error: unknown): boolean => {
            if (typeof error !== 'object' || error === null) return false;
            const { code } = error as { code?: unknown };

            return (
              code === 'leader-changed' ||
              code === 'no-leader' ||
              code === 'timeout'
            );
          };

          const publishFlushedDeltas = async (
            activeOplog: LocalOplog
          ): Promise<void> => {
            const currentVv = activeOplog.versionVector();

            if (options.e2ee?.relay) {
              const delta = await activeOplog.export({
                flushedOnly: true,
                from: lastRelayedVv ?? Object.freeze({}),
                mode: 'update',
              });

              lastRelayedVv = currentVv;
              enqueueRelayPublish('inc', delta, currentVv);
            }
            if (options.coordinator && !destroyed) {
              const delta = await activeOplog.export({
                flushedOnly: true,
                from: lastCoordinatorPublishedVv ?? Object.freeze({}),
                mode: 'update',
              });

              lastCoordinatorPublishedVv = currentVv;
              options.coordinator.publish(coordinatorTopic, {
                kind: 'delta',
                payload: delta,
                sharedStorageId,
              });
            }
          };

          const runDurableFlushTask = (
            activeOplog: LocalOplog,
            allowRetry: boolean
          ): Promise<void> =>
            enqueueTask(async () => {
              if (!localFlushDirty) return;
              if (options.e2ee && !canSafelyWriteToCurrentGraph()) {
                // Persist edits encrypted under this device's own agreement key so reloads
                // never lose held work while waiting for concurrent epoch heads to merge.
                await saveHeldLocalDraft(activeOplog).catch(() => {});

                return;
              }
              try {
                // Clear before awaiting so commits arriving while storage.save()
                // is in flight re-arm the dirty flag for the next queued task.
                localFlushDirty = false;
                await activeOplog.flush();
                await clearHeldLocalDraft();
                flushRetryDelayMs = 25;
                clearFlushRetryTimer();
                await publishFlushedDeltas(activeOplog);
                if (!destroyed) refreshStatus();
              } catch (error) {
                localFlushDirty = true;
                if (!allowRetry) {
                  throw error;
                }
                if (
                  !destroyed &&
                  options.coordinator?.status().role !== 'closed' &&
                  isRetryableFlushError(error)
                ) {
                  clearFlushRetryTimer();
                  const delayMs = flushRetryDelayMs;

                  flushRetryDelayMs = Math.min(1000, flushRetryDelayMs * 2);
                  cancelFlushRetryTimer = localClock.wait(delayMs, () => {
                    cancelFlushRetryTimer = null;
                    if (!destroyed && localFlushDirty && oplog) {
                      void runDurableFlushTask(oplog, true).catch(() => {});
                    }
                  });
                }
              }
            });

          resumeHeldFlush = () => {
            if (!destroyed && localFlushDirty && oplog) {
              void runDurableFlushTask(oplog, true).catch(() => {});
            }
          };
          markLocalFlushDirty = () => {
            localFlushDirty = true;
          };
          isLocalFlushDirty = () => localFlushDirty;

          // Subscribe BEFORE load() so peer deltas arriving during hydration are buffered, never missed.
          if (options.coordinator) {
            const unsubTopic =
              options.coordinator.subscribe<CoordinatorPeerEvent>(
                coordinatorTopic,
                (message) => {
                  if (destroyed || message.source !== 'peer') return;
                  const data = message.payload;

                  if (!data || typeof data !== 'object') return;
                  if (!coordinatorReady || !oplog) {
                    bufferedCoordinatorEvents.push(data);

                    return;
                  }
                  handleCoordinatorPeerEvent(oplog, data);
                }
              );
            const unsubStatus = options.coordinator.subscribeStatus((s) => {
              if (
                destroyed ||
                !coordinatorReady ||
                !localFlushDirty ||
                !oplog
              ) {
                return;
              }
              if (
                s.role === 'leader' ||
                (s.role === 'follower' && s.leaderId !== null)
              ) {
                clearFlushRetryTimer();
                flushRetryDelayMs = 25;
                void runDurableFlushTask(oplog, true).catch(() => {});
              }
            });
            const unsubResume =
              getMultiTabHostInternal(options.coordinator).onResume?.(() => {
                if (!destroyed && coordinatorReady && oplog) {
                  reloadFromSharedStorage(oplog);
                  if (localFlushDirty) {
                    clearFlushRetryTimer();
                    void runDurableFlushTask(oplog, true).catch(() => {});
                  }
                }
              }) ?? (() => {});

            stopCoordinatorSub = () => {
              clearFlushRetryTimer();
              unsubTopic();
              unsubStatus();
              unsubResume();
            };
          }

          // 2. Construct LocalOplog with verified epochs in `initialEpochs` so `load()`
          //    decrypts newer chunks WITHOUT writing a bogus empty snapshot first.
          const activeOplog = ensureOplog();
          const loaded = await activeOplog.load();

          if (destroyed) return;
          unreadableMap.clear();
          for (const item of loaded.unreadable) {
            unreadableMap.set(item.envelopeId, item);
          }
          syncUnreadableSnapshot();

          if (loaded.status === 'schema-mismatch') {
            failHydration(
              new Error(
                `Schema mismatch during hydration (expected ${loaded.expectedSchema}, got ${loaded.actualSchema}).`
              )
            );

            return;
          }
          if (loaded.status === 'shallow-root-mismatch') {
            failHydration(
              new Error('Shallow-root mismatch during local storage hydration.')
            );

            return;
          }
          if (
            loaded.status === 'loaded' ||
            loaded.status === 'conflict' ||
            loaded.status === 'pending'
          ) {
            installDocumentOnEditor(loaded.document, true);
          }

          // Restore any device-local encrypted drafts held while `safeWriteHead === null`.
          const heldDraftPayloads = await loadHeldLocalDrafts();

          if (heldDraftPayloads.length > 0 && !destroyed) {
            const restored = await activeOplog.importBatch(heldDraftPayloads, {
              strategy: options.mergeStrategy ?? 'auto',
            });

            if (
              restored.status === 'imported' ||
              restored.status === 'conflict'
            ) {
              installDocumentOnEditor(restored.document, true);
              localFlushDirty = true;
            }
          }

          // Persist newly discovered relay epoch metadata to local storage only after
          // hydration succeeded (never writing an empty pre-load snapshot).
          for (const ep of newlyDiscoveredRelayEpochs) {
            await persistEpochRecord(ep);
            seenEpochIds.add(ep.epochId);
          }

          // 3. Best-effort relay catch-up (re-checks epochs rotated during load(),
          //    pulls envelopes, drains buffered live events, and republishes durable
          //    offline edits absent from the relay).
          if (options.e2ee && relay) {
            await syncWithRelay(activeOplog);
          }

          if (destroyed) return;
          lastRelayedVv = activeOplog.versionVector();
          lastCoordinatorPublishedVv = lastRelayedVv;
          coordinatorReady = true;
          if (bufferedCoordinatorEvents.length > 0) {
            const drained = bufferedCoordinatorEvents.splice(0);

            for (const ev of drained) {
              handleCoordinatorPeerEvent(activeOplog, ev);
            }
          }

          triggerDrainHeldComposition = () => {
            if (
              destroyed ||
              isOwnerComposing(owner) ||
              (heldCompositionItems.length === 0 &&
                !heldCompositionOverflowed &&
                !deferredSharedReload &&
                !deferredEditorInstall)
            ) {
              return;
            }
            void enqueueTask(async () => {
              if (destroyed || isOwnerComposing(owner)) return;
              const currentOplog = oplog ?? activeOplog;

              if (heldCompositionOverflowed) {
                heldCompositionItems.splice(0);
                heldCompositionBytes = 0;
                heldCompositionOverflowed = false;
                deferredSharedReload = false;
                deferredEditorInstall = false;
                if (options.e2ee && relay) {
                  await syncWithRelay(currentOplog);
                }
                if (options.storage !== undefined) {
                  reloadFromSharedStorage(currentOplog);
                }
                if (options.coordinator && !destroyed) {
                  options.coordinator.publish(coordinatorTopic, {
                    from: currentOplog.versionVector(),
                    kind: 'resync-request',
                  });
                }
                refreshStatus();

                return;
              }

              while (heldCompositionItems.length > 0) {
                if (destroyed || isOwnerComposing(owner)) return;
                const item = heldCompositionItems.shift();

                if (!item) continue;
                heldCompositionBytes = Math.max(
                  0,
                  heldCompositionBytes - item.bytes
                );
                const liveOplog = oplog ?? activeOplog;

                try {
                  if (item.kind === 'relay') {
                    await ingestRelayEnvelope(item.id, item.envelope);
                  } else {
                    const imported = await liveOplog.importBatch(
                      [item.payloadBytes],
                      {
                        markFlushed: item.sameSharedStorage,
                        strategy: options.mergeStrategy ?? 'auto',
                      }
                    );

                    if (
                      !destroyed &&
                      (imported.status === 'imported' ||
                        imported.status === 'conflict')
                    ) {
                      safeInstallDocumentOnEditor(imported.document, false);
                    }
                    if (
                      !destroyed &&
                      options.storage !== undefined &&
                      (imported.status === 'imported' ||
                        imported.status === 'conflict' ||
                        imported.status === 'pending') &&
                      imported.pendingCount > 0
                    ) {
                      reloadFromSharedStorage(liveOplog);
                    }
                    if (!destroyed) refreshStatus();
                  }
                } catch {
                  if (
                    item.kind === 'coordinator-delta' &&
                    options.coordinator &&
                    !destroyed
                  ) {
                    options.coordinator.publish(coordinatorTopic, {
                      from: liveOplog.versionVector(),
                      kind: 'resync-request',
                    });
                  }
                }
              }

              if (deferredEditorInstall && !isOwnerComposing(owner)) {
                deferredEditorInstall = false;
                const latestOplog = oplog ?? activeOplog;

                safeInstallDocumentOnEditor(latestOplog.document(), false);
              }
              if (deferredSharedReload && !isOwnerComposing(owner)) {
                deferredSharedReload = false;
                reloadFromSharedStorage(oplog ?? activeOplog);
              }
            }).catch(() => {});
          };

          stopCommitSub = subscribe(owner, (commit) => {
            if (applyingRemote || destroyed || commit.changes.empty) return;

            activeOplog.commit(commit.changes);
            localFlushDirty = true;
            refreshStatus();

            // Local durability runs independently of relay publishing and retries on
            // transient coordinator leader failovers so edits are never silently lost.
            void runDurableFlushTask(activeOplog, true).catch(() => {});
          });

          phase = 'ready';
          notifyOwnerReadOnlyContributors(owner);
          notifyEditorAdmissionChange(owner);
          refreshStatus();
          if (localFlushDirty && canSafelyWriteToCurrentGraph()) {
            void runDurableFlushTask(activeOplog, true).catch(() => {});
          } else {
            maybeTriggerAutoMerge();
          }
          resolveReady();
        } catch (error) {
          if (destroyed) return;
          failHydration(
            error instanceof Error ? error : new Error(String(error))
          );
        }
      });

      const publishEpochAndRefresh = async (
        activeOplog: LocalOplog,
        record: KeyEpochRecord
      ): Promise<void> => {
        if (!options.e2ee) {
          throw new LocalSyncError(
            'invalid-epoch-chain',
            'Cannot rotateEpoch on a plaintext localSync plugin.'
          );
        }
        if (options.e2ee.relay) {
          const pub = await options.e2ee.relay.publishEpoch(record);

          if (!pub.ok) {
            throw new LocalSyncError('invalid-epoch-chain', pub.message);
          }
        }
        await admitVerifiedEpochs([record]);
        const reconciledOplog =
          await reconcileAppliedEnvelopesOnAuthorityChange(activeOplog);

        await reconciledOplog.rotateEpoch(record);
        seenEpochIds.add(record.epochId);
        if (options.coordinator && !destroyed) {
          options.coordinator.publish(coordinatorTopic, {
            kind: 'epoch',
            record,
            sharedStorageId: getCoordinatedStorageIdentity(options.storage),
          });
        }
        await drainPendingEnvelopes();
        if (options.e2ee.relay && canSafelyWriteToCurrentGraph()) {
          const snap = await reconciledOplog.export({ mode: 'snapshot' });

          enqueueRelayPublish('snap', snap, reconciledOplog.versionVector());
        }
        refreshStatus();
      };

      const api: LocalSyncApi = Object.freeze({
        compact: (compactOptions) =>
          enqueueTask(async () => {
            const res = await ensureOplog().compact(compactOptions);

            refreshStatus();

            return res;
          }),
        conflicts: () => (oplog ? oplog.conflicts() : Object.freeze([])),
        export: (mode) => enqueueTask(() => ensureOplog().export(mode)),
        flush: async () => {
          await enqueueTask(async () => {
            const activeOplog = ensureOplog();

            if (!options.e2ee || canSafelyWriteToCurrentGraph()) {
              await activeOplog.flush();
            }
            if (options.e2ee?.relay && !relayInitialSyncDone && !destroyed) {
              await syncWithRelay(activeOplog);
            }
            if (options.coordinator && !destroyed) {
              const currentVv = activeOplog.versionVector();
              const delta = await activeOplog.export({
                flushedOnly: true,
                from: Object.freeze({}),
                mode: 'update',
              });

              if (delta.byteLength > 0 && currentVv) {
                options.coordinator.publish(coordinatorTopic, {
                  kind: 'delta',
                  payload: delta,
                  sharedStorageId: getCoordinatedStorageIdentity(
                    options.storage
                  ),
                });
              }
            }
            if (!destroyed) refreshStatus();
          });
          if (options.e2ee?.relay) {
            await drainRelayPublishQueue();
          }
        },
        frontiers: () => (oplog ? oplog.frontiers() : Object.freeze([])),
        importBatch: (payloads, importOptions) =>
          enqueueTask(async () => {
            const res = await ensureOplog().importBatch(payloads, {
              strategy: options.mergeStrategy ?? 'auto',
              ...importOptions,
            });

            if (res.status === 'imported' || res.status === 'conflict') {
              installDocumentOnEditor(res.document, false);
            }
            refreshStatus();

            return res;
          }),
        laggingWriters: () => laggingWritersSnapshot,
        mergeEpochs: (mergeOptions) =>
          enqueueTask(async () => {
            if (!options.e2ee) {
              throw new LocalSyncError(
                'invalid-epoch-chain',
                'Cannot mergeEpochs on a plaintext localSync plugin.'
              );
            }
            const activeOplog = ensureOplog();

            if (options.e2ee.relay) {
              try {
                const relayEpochs = await options.e2ee.relay.listEpochs();
                const { added } = await admitVerifiedEpochs(relayEpochs);

                await applyNewlyAdmittedEpochs(activeOplog, added, true);
              } catch {
                // Offline merge over locally known causal heads still works cleanly.
              }
            }
            if (!verifiedGraph) {
              await admitVerifiedEpochs([]);
            }
            const hasExplicitDeltas =
              (mergeOptions?.addMembers?.length ?? 0) > 0 ||
              (mergeOptions?.revokeDeviceIds?.length ?? 0) > 0 ||
              mergeOptions?.updateRoles !== undefined ||
              mergeOptions?.rotateLeafKeys !== undefined ||
              mergeOptions?.revokedCutoff !== undefined;

            if (
              verifiedGraph &&
              !verifiedGraph.hasConcurrentHeads &&
              !hasExplicitDeltas
            ) {
              return null;
            }

            const trustedGenesisEpochId =
              verifiedEpochs.find((e) => e.depth === 0)?.epochId ??
              verifiedEpochs[0]?.epochId;
            const { epochRecord } = await rotateKeyEpoch({
              ...(mergeOptions?.addMembers !== undefined
                ? { addMembers: mergeOptions.addMembers }
                : {}),
              adminIdentity: options.e2ee.identity,
              ...(mergeOptions?.createdAt !== undefined
                ? { createdAt: mergeOptions.createdAt }
                : {}),
              previousEpochs: verifiedEpochs,
              ...(mergeOptions?.revokedCutoff !== undefined
                ? { revokedCutoff: mergeOptions.revokedCutoff }
                : {}),
              ...(mergeOptions?.revokeDeviceIds !== undefined
                ? { revokeDeviceIds: mergeOptions.revokeDeviceIds }
                : {}),
              ...(mergeOptions?.rotateLeafKeys !== undefined
                ? { rotateLeafKeys: mergeOptions.rotateLeafKeys }
                : {}),
              ...(trustedGenesisEpochId !== undefined
                ? { trustedGenesisEpochId }
                : {}),
              ...(mergeOptions?.updateRoles !== undefined
                ? { updateRoles: mergeOptions.updateRoles }
                : {}),
            });

            await publishEpochAndRefresh(activeOplog, epochRecord);
            await activeOplog.flush();
            await clearHeldLocalDraft();
            if (options.e2ee.relay) {
              void drainRelayPublishQueue();
            }

            return epochRecord;
          }),
        resolveConflicts: (resolutions) =>
          enqueueTask(async () => {
            const activeOplog = ensureOplog();
            const prevVv = activeOplog.versionVector();
            const entry = activeOplog.resolveConflicts(resolutions);

            if (entry) {
              installDocumentOnEditor(activeOplog.document(), false);
              if (!options.e2ee || canSafelyWriteToCurrentGraph()) {
                await activeOplog.flush();
                await clearHeldLocalDraft();
              } else {
                markLocalFlushDirty?.();
                await saveHeldLocalDraft(activeOplog).catch(() => {});
              }
              if (options.e2ee?.relay) {
                const delta = await activeOplog.export({
                  from: prevVv,
                  mode: 'update',
                });

                enqueueRelayPublish('inc', delta, activeOplog.versionVector());
              }
            }
            refreshStatus();
          }),
        exportAuditChain: (auditOptions) =>
          enqueueTask(() => ensureOplog().exportAuditChain(auditOptions)),
        rotateEpoch: (record) =>
          enqueueTask(async () => {
            await publishEpochAndRefresh(ensureOplog(), record);
          }),
        status: () => cachedStatus,
        subscribe: (listener) => {
          listeners.add(listener);

          return () => {
            listeners.delete(listener);
          };
        },
        unreadable: () => unreadableItems,
        verifyProvenance: (verifyOptions) =>
          enqueueTask(() => ensureOplog().verifyProvenance(verifyOptions)),
        versionVector: () =>
          oplog ? oplog.versionVector() : Object.freeze({}),
        whenReady: () => readyPromise,
      });

      const originalDestroy = owner.destroy.bind(owner);

      owner.destroy = () => {
        activeApis.delete(owner);
        if (!destroyed) {
          destroyed = true;
          stopCommitSub?.();
          stopComposingSub?.();
          stopCoordinatorSub?.();
          stopRelaySub?.();
          unregisterReadOnly();
          unregisterAdmission();
          rejectReady(new Error('Editor destroyed before localSync ready.'));
          // Allow any already-queued local flush to complete, and perform one final
          // best-effort flush if a prior flush was pending/failed before destroying the oplog.
          void writeChain
            .then(async () => {
              if (oplog && options.coordinator?.status().role !== 'closed') {
                if (!options.e2ee || canSafelyWriteToCurrentGraph()) {
                  try {
                    await oplog.flush();
                    await clearHeldLocalDraft();
                  } catch {
                    // Leave any held drafts intact if final flush failed.
                  }
                } else if (isLocalFlushDirty()) {
                  await saveHeldLocalDraft(oplog).catch(() => {});
                }
              }
            })
            .finally(() => {
              oplog?.destroy();
            });
        }
        originalDestroy();
      };

      activeApis.set(owner, api);

      return api;
    },
  });
};

/** Plugin type returned by `localSync(options)`. */
export type LocalSyncPlugin = ReturnType<typeof localSync>;
