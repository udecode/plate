import { documentChangeBetween } from '../../core/change/document-change';
import { getEditorRuntimeOwner } from '../../core/editor-runtime';
import { notifyObservers } from '../../core/lifecycle-error';
import { definePlugin } from '../../core/plugin';
import { getCompiledEditorSchema } from '../../core/plugin-registry';
import {
  applyDocumentChange,
  notifyEditorAdmissionChange,
  notifyOwnerReadOnlyContributors,
  registerEditorAdmissionCheck,
  registerOwnerReadOnlyContributor,
  subscribe,
} from '../../core/public-state';
import { EditorRefusalError } from '../../core/refusal';
import { schemaSetValuedResolver } from '../../core/schema-compiler';
import {
  REMOTE_SNAPSHOT_UPDATE,
  REMOTE_UPDATE,
} from '../../core/update-policy';
import type {
  EditorBranchConflict,
  EditorBranchConflictChoice,
} from '../../interfaces/branch';
import type { EditorDocumentValue } from '../../interfaces/editor';
import type { SchemaLensGraph } from '../../interfaces/schema-lens';
import type { StorageAdapter } from '../wire/storage-adapter';
import {
  type Frontiers,
  parsePeerId,
  type PeerId,
  type VersionVector,
  versionVectorGet,
  versionVectorMerge,
} from './coordinates';
import {
  decryptEnvelope,
  encryptEnvelope,
  envelopeIdOf,
  type EncryptedEnvelope,
  type KeyEpochId,
  type KeyEpochRecord,
  type UnreadableEnvelope,
  unwrapEpochKey,
  verifyKeyEpochChain,
} from './crypto';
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
} from './oplog';
import { decodeOplogPayload, type OplogWirePayload } from './oplog-format';

const UTF8_ENCODER = new TextEncoder();
const DEFAULT_PLUGIN_NAMESPACE = 'oplog';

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

/** Discriminated status snapshot exposed by `editor.api.localSync.status()`. */
export type LocalSyncStatus = Readonly<{
  activeEpochId: KeyEpochId | null;
  conflictCount: number;
  epochForked: boolean;
  frontiers: Frontiers;
  pendingDepsCount: number;
  unreadableCount: number;
}> &
  (
    | Readonly<{ error?: undefined; phase: 'hydrating' | 'ready' }>
    | Readonly<{ error: Error; phase: 'error' }>
  );

/** Options for the headless `localSync()` plugin. */
export type LocalSyncPluginOptions = Readonly<{
  compactAfterOps?: number;
  docId: string;
  e2ee?: LocalE2eeConfig;
  mergeStrategy?: ColdMergeStrategy;
  namespace?: string;
  peerId?: PeerId;
  schemaLenses?: SchemaLensGraph;
  storage: StorageAdapter;
}>;

/** Public local-first sync API mounted at `editor.api.localSync`. */
export type LocalSyncApi = Readonly<{
  compact: (options?: OplogCompactOptions) => Promise<OplogCompactResult>;
  conflicts: () => readonly EditorBranchConflict[];
  export: (mode: OplogExportMode) => Promise<Uint8Array>;
  flush: () => Promise<void>;
  frontiers: () => Frontiers;
  importBatch: (
    payloads: readonly Uint8Array[],
    options?: OplogImportOptions
  ) => Promise<OplogImportResult>;
  resolveConflicts: (
    resolutions: Readonly<Record<string, EditorBranchConflictChoice>>
  ) => Promise<void>;
  rotateEpoch: (record: KeyEpochRecord) => Promise<void>;
  status: () => LocalSyncStatus;
  subscribe: (listener: () => void) => () => void;
  unreadable: () => readonly UnreadableEnvelope[];
  versionVector: () => VersionVector;
  whenReady: () => Promise<void>;
}>;

const sameStatus = (a: LocalSyncStatus, b: LocalSyncStatus): boolean =>
  a.phase === b.phase &&
  a.activeEpochId === b.activeEpochId &&
  a.conflictCount === b.conflictCount &&
  a.epochForked === b.epochForked &&
  a.pendingDepsCount === b.pendingDepsCount &&
  a.unreadableCount === b.unreadableCount &&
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
      let epochForked = false;
      let unreadableItems: readonly UnreadableEnvelope[] = Object.freeze([]);
      let verifiedEpochs: readonly KeyEpochRecord[] = options.e2ee
        ? [...options.e2ee.initialEpochs]
        : [];
      let applyingRemote = false;
      const seenRelayEnvelopeIds = new Set<string>();
      const listeners = new Set<() => void>();
      const initialEpochId = options.e2ee
        ? (options.e2ee.initialEpochs.at(-1)?.epochId ?? null)
        : null;
      let cachedStatus: LocalSyncStatus = Object.freeze({
        activeEpochId: initialEpochId,
        conflictCount: 0,
        epochForked: false,
        frontiers: Object.freeze([]),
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

      const refreshStatus = (): void => {
        const activeEpochId = verifiedEpochs.at(-1)?.epochId ?? null;
        const base = {
          activeEpochId,
          conflictCount: oplog ? oplog.conflicts().length : 0,
          epochForked,
          frontiers: oplog ? oplog.frontiers() : Object.freeze([]),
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
        const delta = documentChangeBetween(curDoc, nextDoc, { isSetValued });

        if (delta.empty) return;
        applyingRemote = true;
        try {
          owner.update(
            snapshot ? REMOTE_SNAPSHOT_UPDATE : REMOTE_UPDATE,
            () => {
              applyDocumentChange(owner, delta);
            }
          );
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

      const seenEpochIds = new Set<KeyEpochId>(
        options.e2ee ? options.e2ee.initialEpochs.map((e) => e.epochId) : []
      );
      const pendingRelayQueue: Array<
        Readonly<{
          kind: 'inc' | 'snap';
          plaintext: Uint8Array;
          vv?: VersionVector;
        }>
      > = [];
      let relayPublishChain = Promise.resolve();
      let relayKnownVv: VersionVector = Object.freeze({});
      let relayInitialSyncDone = false;

      const persistEpochRecord = async (
        record: KeyEpochRecord
      ): Promise<void> => {
        const ns = options.namespace ?? DEFAULT_PLUGIN_NAMESPACE;

        await options.storage.save(
          [
            ns,
            options.docId,
            'epochs',
            String(record.seq).padStart(10, '0'),
            record.epochId,
          ],
          UTF8_ENCODER.encode(JSON.stringify(record))
        );
      };

      const mergeVerifiedRelayEpochs = async (
        candidates: readonly KeyEpochRecord[]
      ): Promise<
        | Readonly<{ ok: true; ordered: readonly KeyEpochRecord[] }>
        | Readonly<{
            conflictingEpochIds: readonly KeyEpochId[];
            ok: false;
            reason: 'epoch-fork';
            seq: number;
          }>
      > => {
        if (!options.e2ee) {
          return { ok: true, ordered: verifiedEpochs };
        }

        const merged = [...verifiedEpochs, ...candidates];
        const fullCheck = await verifyKeyEpochChain(merged, {
          docId: options.docId,
          spaceId: options.e2ee.spaceId,
          trustedGenesisEpochId: options.e2ee.trustedGenesisEpochId,
        });

        if (fullCheck.ok) {
          return { ok: true, ordered: fullCheck.ordered };
        }
        if (fullCheck.reason === 'epoch-fork') {
          return fullCheck;
        }

        // Untrusted relay may include unsigned/corrupted junk candidates alongside valid
        // signed epochs: advance seq-by-seq accepting valid signed extensions and still
        // flagging any genuine signed fork.
        const accepted: KeyEpochRecord[] = [...verifiedEpochs];
        const bySeq = new Map<number, KeyEpochRecord[]>();

        for (const rec of candidates) {
          if (typeof rec.seq !== 'number' || !Number.isSafeInteger(rec.seq)) {
            continue;
          }
          const list = bySeq.get(rec.seq);

          if (list) list.push(rec);
          else bySeq.set(rec.seq, [rec]);
        }

        const seqs = [...bySeq.keys()].sort((a, b) => a - b);

        for (const seq of seqs) {
          const validAtSeq = new Map<KeyEpochId, KeyEpochRecord>();
          const existingAtSeq = accepted.find((e) => e.seq === seq);

          if (existingAtSeq) {
            validAtSeq.set(existingAtSeq.epochId, existingAtSeq);
          }

          for (const candidate of bySeq.get(seq) ?? []) {
            if (validAtSeq.has(candidate.epochId)) continue;
            const prefix = accepted.filter((e) => e.seq < seq);
            const singleCheck = await verifyKeyEpochChain(
              [...prefix, candidate],
              {
                docId: options.docId,
                spaceId: options.e2ee.spaceId,
                trustedGenesisEpochId: options.e2ee.trustedGenesisEpochId,
              }
            );

            if (singleCheck.ok) {
              validAtSeq.set(candidate.epochId, candidate);
            }
          }

          if (validAtSeq.size > 1) {
            return {
              conflictingEpochIds: Object.freeze([...validAtSeq.keys()].sort()),
              ok: false,
              reason: 'epoch-fork',
              seq,
            };
          }
          if (!existingAtSeq && validAtSeq.size === 1) {
            const nextRec = [...validAtSeq.values()][0];

            if (nextRec && nextRec.seq === accepted.length) {
              accepted.push(nextRec);
            }
          }
        }

        return { ok: true, ordered: Object.freeze(accepted) };
      };

      const drainRelayPublishQueue = (): Promise<void> => {
        const next = relayPublishChain
          .catch(() => {})
          .then(async () => {
            if (!options.e2ee?.relay) return;
            while (pendingRelayQueue.length > 0) {
              const item = pendingRelayQueue[0];

              if (!item) break;
              const latest = verifiedEpochs.at(-1);

              if (!latest) return;
              const unwrapped = await unwrapEpochKey(
                latest,
                options.e2ee.identity
              );

              if (!unwrapped.ok) return;
              if (unwrapped.role !== 'admin' && unwrapped.role !== 'edit') {
                pendingRelayQueue.shift();
                continue;
              }

              const envelope = await encryptEnvelope({
                docId: options.docId,
                epochKey: unwrapped.epochKey,
                epochRecord: latest,
                identity: options.e2ee.identity,
                kind: item.kind,
                plaintext: item.plaintext,
                spaceId: options.e2ee.spaceId,
              });
              const id = await envelopeIdOf(envelope);
              let result: Readonly<{ ok: boolean; reason?: string }>;

              try {
                result = await options.e2ee.relay.publishEnvelope(envelope);
              } catch {
                // Keep item queued so a later retry or flush delivers it once relay recovers.
                return;
              }

              if (!result.ok) {
                if (
                  result.reason === 'size' ||
                  result.reason === 'invalid' ||
                  result.reason === 'unauthorized'
                ) {
                  // Drop permanently rejected envelopes so subsequent valid publishes proceed.
                  pendingRelayQueue.shift();
                  unreadableItems = Object.freeze([
                    ...unreadableItems,
                    Object.freeze({
                      docId: options.docId,
                      envelopeId: id,
                      epochId: envelope.epochId,
                      reason:
                        result.reason === 'unauthorized'
                          ? 'unauthorized'
                          : 'invalid-ciphertext',
                      writerDeviceId: envelope.writerDeviceId,
                    }),
                  ]);
                  refreshStatus();
                  continue;
                }

                return;
              }
              seenRelayEnvelopeIds.add(id);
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
        seenRelayEnvelopeIds.add(id);

        const decrypted = await decryptEnvelope({
          allowRevokedWithCutoff: true,
          envelope,
          expectedDocId: options.docId,
          expectedSpaceId: options.e2ee.spaceId,
          identity: options.e2ee.identity,
          verifiedChain: verifiedEpochs,
        });

        if (!decrypted.ok) {
          unreadableItems = Object.freeze([
            ...unreadableItems,
            Object.freeze({
              docId: options.docId,
              envelopeId: id,
              epochId: envelope.epochId,
              reason: decrypted.reason,
              writerDeviceId: envelope.writerDeviceId,
            }),
          ]);
          refreshStatus();

          return;
        }

        const decoded = await decodeOplogPayload(decrypted.plaintext);

        if (!decoded.ok) {
          unreadableItems = Object.freeze([
            ...unreadableItems,
            Object.freeze({
              docId: options.docId,
              envelopeId: id,
              epochId: envelope.epochId,
              reason: 'invalid-ciphertext',
              writerDeviceId: envelope.writerDeviceId,
            }),
          ]);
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
          unreadableItems = Object.freeze([
            ...unreadableItems,
            Object.freeze({
              docId: options.docId,
              envelopeId: id,
              epochId: envelope.epochId,
              reason: 'stale-epoch',
              writerDeviceId: envelope.writerDeviceId,
            }),
          ]);
          refreshStatus();

          return;
        }

        const imported = await oplog.importBatch([decrypted.plaintext], {
          strategy: options.mergeStrategy ?? 'auto',
        });

        if (
          imported.status === 'invalid' ||
          imported.status === 'schema-mismatch' ||
          imported.status === 'shallow-root-mismatch'
        ) {
          unreadableItems = Object.freeze([
            ...unreadableItems,
            Object.freeze({
              docId: options.docId,
              envelopeId: id,
              epochId: envelope.epochId,
              reason: 'invalid-ciphertext',
              writerDeviceId: envelope.writerDeviceId,
            }),
          ]);
        } else {
          relayKnownVv = versionVectorMerge(
            relayKnownVv,
            payloadVersionVector(decoded.payload)
          );
          if (
            imported.status === 'imported' ||
            imported.status === 'conflict'
          ) {
            installDocumentOnEditor(imported.document, false);
          }
        }
        refreshStatus();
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

      const ensureOplog = (): LocalOplog => {
        if (oplog) return oplog;
        oplog = createLocalOplog({
          ...(options.compactAfterOps !== undefined
            ? { compactAfterOps: options.compactAfterOps }
            : {}),
          docId: options.docId,
          ...(options.e2ee !== undefined
            ? {
                e2ee: {
                  ...options.e2ee,
                  initialEpochs:
                    verifiedEpochs.length > 0
                      ? ([
                          verifiedEpochs[0],
                          ...verifiedEpochs.slice(1),
                        ] as const)
                      : options.e2ee.initialEpochs,
                },
              }
            : {}),
          editor: owner,
          initialValue: owner.read.value(),
          ...(options.namespace !== undefined
            ? { namespace: options.namespace }
            : {}),
          ...(options.peerId !== undefined ? { peerId: options.peerId } : {}),
          ...(options.schemaLenses !== undefined
            ? { schemaLenses: options.schemaLenses }
            : {}),
          storage: options.storage,
        });

        return oplog;
      };

      let stopRelaySub: (() => void) | null = null;
      let stopCommitSub: (() => void) | null = null;
      let destroyed = false;

      const bufferedRelayEvents: Array<
        | Readonly<{
            envelope: EncryptedEnvelope;
            id: string;
            type: 'envelope';
          }>
        | Readonly<{ record: KeyEpochRecord; type: 'epoch' }>
      > = [];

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
          const merged = await mergeVerifiedRelayEpochs([event.record]);

          if (!merged.ok) {
            epochForked = true;
            refreshStatus();

            return;
          }
          if (merged.ordered.some((e) => e.epochId === event.record.epochId)) {
            verifiedEpochs = merged.ordered;
            await activeOplog.rotateEpoch(event.record);
            seenEpochIds.add(event.record.epochId);
          }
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
          const merged = await mergeVerifiedRelayEpochs(relayEpochs);

          if (!merged.ok) {
            epochForked = true;
            refreshStatus();

            return false;
          }

          const prevKnown = new Set(seenEpochIds);

          verifiedEpochs = merged.ordered;
          for (const ep of verifiedEpochs) {
            if (!prevKnown.has(ep.epochId)) {
              await persistEpochRecord(ep);
              await activeOplog.rotateEpoch(ep);
              seenEpochIds.add(ep.epochId);
            }
          }

          let cursor: string | undefined;

          for (;;) {
            const page = await relay.listEnvelopes(
              cursor ? { cursor } : undefined
            );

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

      const failHydration = (err: Error, markFork = false): void => {
        if (markFork) epochForked = true;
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

          // 1. Subscribe BEFORE listing epochs or loading storage so no concurrent
          //    relay epoch rotation or envelope published during load() is missed.
          if (options.e2ee && relay) {
            ensureRelaySubscription();
            try {
              const relayEpochs = await relay.listEpochs();
              const merged = await mergeVerifiedRelayEpochs(relayEpochs);

              if (!merged.ok) {
                failHydration(
                  new Error(`Key epoch fork detected at seq ${merged.seq}.`),
                  true
                );

                return;
              }
              for (const ep of merged.ordered) {
                if (!seenEpochIds.has(ep.epochId)) {
                  newlyDiscoveredRelayEpochs.push(ep);
                }
              }
              verifiedEpochs = merged.ordered;
            } catch {
              // Offline startup: proceed using local storage and initialEpochs.
            }
          }

          // 2. Construct LocalOplog with verified epochs in `initialEpochs` so `load()`
          //    decrypts newer chunks WITHOUT writing a bogus empty snapshot first.
          const activeOplog = ensureOplog();
          const loaded = await activeOplog.load();

          if (destroyed) return;
          unreadableItems = loaded.unreadable;

          if (loaded.status === 'epoch-fork') {
            failHydration(
              new Error(
                `Key epoch fork detected: ${loaded.conflictingEpochIds.join(', ')}`
              ),
              true
            );

            return;
          }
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

          stopCommitSub = subscribe(owner, (commit) => {
            if (applyingRemote || destroyed || commit.changes.empty) return;
            const prevVv = activeOplog.versionVector();

            activeOplog.commit(commit.changes);
            const nextVv = activeOplog.versionVector();

            refreshStatus();

            // Local durability runs independently of relay publishing and still completes
            // even if the editor is destroyed right after an edit.
            void enqueueTask(async () => {
              await activeOplog.flush();
              if (options.e2ee?.relay) {
                const delta = await activeOplog.export({
                  from: prevVv,
                  mode: 'update',
                });

                enqueueRelayPublish('inc', delta, nextVv);
              }
              if (!destroyed) refreshStatus();
            });
          });

          phase = 'ready';
          notifyOwnerReadOnlyContributors(owner);
          notifyEditorAdmissionChange(owner);
          refreshStatus();
          resolveReady();
        } catch (error) {
          if (destroyed) return;
          failHydration(
            error instanceof Error ? error : new Error(String(error))
          );
        }
      });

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

            await activeOplog.flush();
            if (options.e2ee?.relay && !relayInitialSyncDone && !destroyed) {
              await syncWithRelay(activeOplog);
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
        resolveConflicts: (resolutions) =>
          enqueueTask(async () => {
            const activeOplog = ensureOplog();
            const prevVv = activeOplog.versionVector();
            const entry = activeOplog.resolveConflicts(resolutions);

            if (entry) {
              installDocumentOnEditor(activeOplog.document(), false);
              await activeOplog.flush();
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
        rotateEpoch: (record) =>
          enqueueTask(async () => {
            const activeOplog = ensureOplog();

            if (options.e2ee?.relay) {
              const pub = await options.e2ee.relay.publishEpoch(record);

              if (!pub.ok) {
                throw new Error(pub.message);
              }
            }
            await activeOplog.rotateEpoch(record);
            seenEpochIds.add(record.epochId);
            if (options.e2ee) {
              const verified = await verifyKeyEpochChain(
                [...verifiedEpochs, record],
                {
                  docId: options.docId,
                  spaceId: options.e2ee.spaceId,
                  trustedGenesisEpochId: options.e2ee.trustedGenesisEpochId,
                }
              );

              if (verified.ok) verifiedEpochs = verified.ordered;
              if (options.e2ee.relay) {
                const snap = await activeOplog.export({ mode: 'snapshot' });

                enqueueRelayPublish('snap', snap, activeOplog.versionVector());
              }
            }
            refreshStatus();
          }),
        status: () => cachedStatus,
        subscribe: (listener) => {
          listeners.add(listener);

          return () => {
            listeners.delete(listener);
          };
        },
        unreadable: () => unreadableItems,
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
          stopRelaySub?.();
          unregisterReadOnly();
          unregisterAdmission();
          rejectReady(new Error('Editor destroyed before localSync ready.'));
          // Allow any already-queued local flush to complete before destroying the oplog.
          void writeChain.finally(() => {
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
