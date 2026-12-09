import { computeThreeWayBranchMerge } from '../../core/branch-merge';
import {
  type DocumentChange,
  documentChangeBetween,
} from '../../core/change/document-change';
import { cloneJson } from '../../core/change/json';
import type { DocumentSetPropertyResolver } from '../../core/change/root-change';
import type { GridSchemaSpec } from '../../core/change/v4/grid';
import type { getEditorRuntimeOwner } from '../../core/editor-runtime';
import type { RecordCrdtState } from '../../core/record-crdt';
import type { CompiledEditorSchema } from '../../core/schema-compiler';
import { SchemaLensError } from '../../core/schema-lens';
import type { SensitivityLattice } from '../../core/sensitivity';
import type { EditorDocumentValue } from '../../interfaces/editor';
import type { EditorLens } from '../../interfaces/lens';
import type { SchemaLensGraph } from '../../interfaces/schema-lens';
import type { CapabilityRevocation, CapabilityToken } from '../wire/capability';
import type { DidKey } from '../wire/did-key';
import {
  formatOpId,
  normalizeFrontiers,
  type OpId,
  parsePeerId,
  type PeerId,
  versionVectorContains,
  versionVectorGet,
  versionVectorMerge,
} from './coordinates';
import {
  computeBaseDocumentHash,
  type OplogEntry,
  type OplogWirePayload,
} from './oplog-format';
import { compareCanonicalEntries } from './oplog-helpers';
import { createOplogIngestVerifier } from './oplog-ingest-verify';
import type { createOplogMaterializer } from './oplog-materialize';
import {
  type OplogCommitOptions,
  type OplogImportOptions,
  type OplogImportResult,
  type OplogIngestState,
  type OplogSignaturePolicy,
  restoreOplogIngestState,
  snapshotOplogIngestState,
} from './oplog-types';

type OplogMaterializer = ReturnType<typeof createOplogMaterializer>;

export type OplogIngestDeps = Readonly<{
  authorityOwner: ReturnType<typeof getEditorRuntimeOwner>;
  capabilityResource: string;
  collectAncestors: OplogMaterializer['collectAncestors'];
  commitInternal: (
    change: DocumentChange,
    commitOptions?: OplogCommitOptions
  ) => OplogEntry;
  compiledSchema: CompiledEditorSchema;
  configuredCapabilityTrustRoots?: readonly DidKey[];
  configuredRevocations: readonly CapabilityRevocation[];
  configuredTrustedSigners?: readonly DidKey[];
  defaultSignaturePolicy: OplogSignaturePolicy;
  docId: string;
  drainPending: OplogMaterializer['drainPending'];
  drainPendingSignatures: () => Promise<void>;
  getSchemaFingerprint: () => string;
  gridSpec: GridSchemaSpec | null;
  isDepSatisfied: OplogMaterializer['isDepSatisfied'];
  isEntryIncompatibleWithShallowRoot: OplogMaterializer['isEntryIncompatibleWithShallowRoot'];
  isEntryRevokedUnder: (
    entry: OplogEntry,
    revocations: readonly CapabilityRevocation[],
    capLookup: ReadonlyMap<string, CapabilityToken>
  ) => Promise<boolean>;
  isSetValued: DocumentSetPropertyResolver;
  materializeSubset: OplogMaterializer['materializeSubset'];
  peerId: PeerId;
  rebuildMaterializedState: OplogMaterializer['rebuildMaterializedState'];
  recordForeignWrapperPairsFromDoc: (
    docVal: EditorDocumentValue,
    schemaKey: string
  ) => void;
  resolveOfflineLens?: (name: string) => EditorLens | null;
  schemaLenses?: SchemaLensGraph;
  sensitivityLattice: SensitivityLattice;
  setActiveMaterializeCapLenses: (
    lenses: ReadonlyMap<string, EditorLens> | null
  ) => void;
  state: OplogIngestState;
  translateForeignDoc: (
    doc: EditorDocumentValue,
    sourceSchema: string,
    targetSchema: string
  ) => EditorDocumentValue;
  translateForeignRecordCrdt: (
    crdt: RecordCrdtState,
    sourceSchema: string,
    targetSchema: string
  ) => RecordCrdtState;
  validateDocument: (doc: EditorDocumentValue) => void;
}>;

export const createOplogIngestController = (deps: OplogIngestDeps) => {
  const {
    collectAncestors,
    commitInternal,
    compiledSchema,
    docId,
    drainPending,
    getSchemaFingerprint,
    gridSpec,
    isDepSatisfied,
    isEntryIncompatibleWithShallowRoot,
    isSetValued,
    materializeSubset,
    peerId,
    rebuildMaterializedState,
    recordForeignWrapperPairsFromDoc,
    schemaLenses,
    state,
    translateForeignDoc,
    translateForeignRecordCrdt,
    validateDocument,
  } = deps;

  const ingestDecodedPayloadsSync = (
    decodedPayloads: readonly OplogWirePayload[],
    importOptions: OplogImportOptions = {},
    candidateCapabilities?: ReadonlyMap<string, CapabilityToken>,
    incomingMaskedKeys?: ReadonlySet<string>
  ): OplogImportResult => {
    const expectedSchema = getSchemaFingerprint();
    const strategy = importOptions.strategy ?? 'auto';
    let lastForeignSchema: string | null = null;

    for (const payload of decodedPayloads) {
      if (payload.docId !== docId) {
        return Object.freeze({
          message: `Oplog docId mismatch: expected "${docId}", received "${payload.docId}".`,
          status: 'invalid',
        });
      }
      if (payload.schema !== expectedSchema) {
        if (!schemaLenses?.resolve(payload.schema, expectedSchema)) {
          return Object.freeze({
            actualSchema: payload.schema,
            expectedSchema,
            status: 'schema-mismatch',
          });
        }
        lastForeignSchema = payload.schema;
      }
      for (const entry of [...payload.entries, ...(payload.pending ?? [])]) {
        const entrySchema = entry.schema ?? payload.schema;

        if (entrySchema !== expectedSchema) {
          if (!schemaLenses?.resolve(entrySchema, expectedSchema)) {
            return Object.freeze({
              actualSchema: entrySchema,
              expectedSchema,
              status: 'schema-mismatch',
            });
          }
          lastForeignSchema = entrySchema;
        }
      }
    }

    const ingestSnapshot = snapshotOplogIngestState(state);
    const rollbackIngest = (): void => {
      restoreOplogIngestState(state, ingestSnapshot);
    };

    if (incomingMaskedKeys && incomingMaskedKeys.size > 0) {
      for (const k of incomingMaskedKeys) {
        state.revokedMaskedOpKeys.add(k);
      }
    }

    const beforeDoc = cloneJson(state.currentDocument);
    const beforeFrontiers = state.currentFrontiers;
    const beforeEntriesCount = state.readyEntries.size;
    let appliedCount = 0;
    let snapshotAdopted = false;

    // 0. Restore any persisted foreign provenance metadata and capabilities before validation and replay.
    if (candidateCapabilities) {
      for (const [cid, cap] of candidateCapabilities) {
        state.knownCapabilities.set(cid, cap);
      }
    }
    for (const payload of decodedPayloads) {
      if (payload.foreignBaseHashes) {
        for (const [schemaKey, hashes] of Object.entries(
          payload.foreignBaseHashes
        )) {
          let set = state.knownForeignBaseHashes.get(schemaKey);

          if (!set) {
            set = new Set<string>();
            state.knownForeignBaseHashes.set(schemaKey, set);
          }
          for (const h of hashes) set.add(h);
        }
      }
      if (payload.foreignWrapperIds) {
        for (const [schemaKey, mapping] of Object.entries(
          payload.foreignWrapperIds
        )) {
          let map = state.knownForeignWrapperIdsBySchema.get(schemaKey);

          if (!map) {
            map = new Map<string, string>();
            state.knownForeignWrapperIdsBySchema.set(schemaKey, map);
          }
          for (const [childId, wrapperId] of Object.entries(mapping)) {
            map.set(childId, wrapperId);
          }
        }
      }
    }

    // 1. Adopt snapshots (or initial baseDocument) safely, comparing against merged effective VV.
    for (const payload of decodedPayloads) {
      if (payload.baseDocument === undefined) continue;

      let incomingBaseDoc: EditorDocumentValue;
      let incomingRecordCrdt: RecordCrdtState | null;

      try {
        incomingBaseDoc = translateForeignDoc(
          payload.baseDocument,
          payload.schema,
          expectedSchema
        );
        incomingRecordCrdt = payload.shallowRecordCrdt
          ? translateForeignRecordCrdt(
              payload.shallowRecordCrdt,
              payload.schema,
              expectedSchema
            )
          : null;
      } catch (error) {
        rollbackIngest();
        if (error instanceof SchemaLensError) {
          return Object.freeze({
            actualSchema: payload.schema,
            expectedSchema,
            status: 'schema-mismatch',
          });
        }

        return Object.freeze({
          message:
            error instanceof Error
              ? error.message
              : 'Failed to translate incoming payload base document.',
          status: 'invalid',
        });
      }

      const recordAdoptedForeignBase = (): void => {
        if (payload.schema === expectedSchema || !payload.baseDocument) return;
        let hashSet = state.knownForeignBaseHashes.get(payload.schema);

        if (!hashSet) {
          hashSet = new Set<string>();
          state.knownForeignBaseHashes.set(payload.schema, hashSet);
        }
        const rawHash = computeBaseDocumentHash(payload.baseDocument);

        if (!hashSet.has(rawHash)) {
          hashSet.add(rawHash);
          state.foreignProvenanceDirty = true;
        }
        const prevWrapperSize =
          state.knownForeignWrapperIdsBySchema.get(payload.schema)?.size ?? 0;

        recordForeignWrapperPairsFromDoc(payload.baseDocument, payload.schema);
        if (
          (state.knownForeignWrapperIdsBySchema.get(payload.schema)?.size ??
            0) > prevWrapperSize
        ) {
          state.foreignProvenanceDirty = true;
        }
      };

      if (
        (payload.mode === 'snapshot' || payload.mode === 'shallow-snapshot') &&
        state.readyEntries.size === 0 &&
        state.shallowRootState === null &&
        !state.hasAuthoritativeBase &&
        !snapshotAdopted
      ) {
        state.baseDocument = incomingBaseDoc;
        recordAdoptedForeignBase();
        if (payload.mode === 'shallow-snapshot') {
          state.shallowRootState = payload.shallowRoot ?? Object.freeze([]);
          state.shallowRootHashesState = payload.shallowRootHashes ?? null;
          state.shallowBaseVvState = payload.shallowBaseVv ?? Object.freeze({});
          state.shallowLamportFloorState = payload.shallowLamportFloor ?? 0;
          state.shallowRecordCrdtState = incomingRecordCrdt;
          if (state.shallowLamportFloorState > state.maxLamport) {
            state.maxLamport = state.shallowLamportFloorState;
          }
        }
        if (payload.baseAttestation !== undefined) {
          state.lastBaseAttestation = payload.baseAttestation;
        }
        snapshotAdopted = true;
        state.hasAuthoritativeBase = true;
      } else if (
        payload.mode === 'shallow-snapshot' &&
        payload.shallowRoot &&
        payload.shallowBaseVv
      ) {
        const incomingShallowVv = payload.shallowBaseVv;
        const effectiveVv = versionVectorMerge(
          state.shallowBaseVvState,
          state.currentVv
        );
        const dominates = Object.keys(effectiveVv).every((key) => {
          const p = parsePeerId(key);

          if (!p) return true;

          return (
            versionVectorGet(incomingShallowVv, p) >=
            versionVectorGet(effectiveVv, p)
          );
        });
        const strictlyNewer = Object.keys(incomingShallowVv).some((key) => {
          const p = parsePeerId(key);

          if (!p) return false;

          return (
            versionVectorGet(incomingShallowVv, p) >
            versionVectorGet(effectiveVv, p)
          );
        });

        if (dominates && strictlyNewer && state.readyEntries.size === 0) {
          state.baseDocument = incomingBaseDoc;
          recordAdoptedForeignBase();
          state.shallowRootState = payload.shallowRoot;
          state.shallowRootHashesState = payload.shallowRootHashes ?? null;
          state.shallowBaseVvState = payload.shallowBaseVv;
          state.shallowLamportFloorState = payload.shallowLamportFloor ?? 0;
          state.shallowRecordCrdtState = incomingRecordCrdt;
          if (payload.baseAttestation !== undefined) {
            state.lastBaseAttestation = payload.baseAttestation;
          }
          if (state.shallowLamportFloorState > state.maxLamport) {
            state.maxLamport = state.shallowLamportFloorState;
          }
          snapshotAdopted = true;
          state.hasAuthoritativeBase = true;
        }
      } else if (
        payload.mode === 'update' &&
        state.readyEntries.size === 0 &&
        state.shallowRootState === null &&
        !state.hasAuthoritativeBase &&
        !snapshotAdopted
      ) {
        state.baseDocument = incomingBaseDoc;
        recordAdoptedForeignBase();
        snapshotAdopted = true;
        state.hasAuthoritativeBase = true;
      } else if (
        (payload.mode === 'snapshot' || payload.mode === 'update') &&
        state.shallowRootState === null &&
        computeBaseDocumentHash(incomingBaseDoc) !==
          computeBaseDocumentHash(state.baseDocument) &&
        !(
          payload.schema !== expectedSchema &&
          state.knownForeignBaseHashes
            .get(payload.schema)
            ?.has(computeBaseDocumentHash(payload.baseDocument))
        )
      ) {
        rollbackIngest();

        return Object.freeze({
          message:
            'Incoming payload base document does not match local base document.',
          status: 'invalid',
        });
      } else if (
        (payload.mode === 'snapshot' || payload.mode === 'update') &&
        state.shallowRootState === null
      ) {
        recordAdoptedForeignBase();
      }
    }

    // 1b. Verify baseHash on update payloads against local baseDocument when full history is active.
    const activeBaseHash = computeBaseDocumentHash(state.baseDocument);
    const foreignBaseHashCache = new Map<string, string>();

    for (const payload of decodedPayloads) {
      if (
        (payload.mode === 'update' || payload.mode === 'updates-in-range') &&
        payload.baseHash !== undefined &&
        state.shallowRootState === null
      ) {
        let expectedBaseHash = activeBaseHash;

        if (payload.schema !== expectedSchema) {
          const cached = foreignBaseHashCache.get(payload.schema);

          if (cached !== undefined) {
            expectedBaseHash = cached;
          } else {
            try {
              const projectedBase = translateForeignDoc(
                state.baseDocument,
                expectedSchema,
                payload.schema
              );

              expectedBaseHash = computeBaseDocumentHash(projectedBase);
              foreignBaseHashCache.set(payload.schema, expectedBaseHash);
            } catch (error) {
              rollbackIngest();
              if (error instanceof SchemaLensError) {
                return Object.freeze({
                  actualSchema: payload.schema,
                  expectedSchema,
                  status: 'schema-mismatch',
                });
              }

              return Object.freeze({
                message:
                  error instanceof Error
                    ? error.message
                    : 'Failed to project local base document for schema hash check.',
                status: 'invalid',
              });
            }
          }
        }
        if (
          payload.baseHash !== expectedBaseHash &&
          !(
            payload.schema !== expectedSchema &&
            state.knownForeignBaseHashes
              .get(payload.schema)
              ?.has(payload.baseHash)
          )
        ) {
          rollbackIngest();

          return Object.freeze({
            message:
              'Incoming update base document hash does not match local base document.',
            status: 'invalid',
          });
        }
      }
    }

    // 2. Stage all entries, preserving authored change bytes and contentHash while recording
    // foreign provenance schema for causal materialization-time translation.
    const normalizeStagedEntry = (
      entry: OplogEntry,
      payloadSchema: string
    ): OplogEntry => {
      const effectiveSchema = entry.schema ?? payloadSchema;

      if (
        effectiveSchema === expectedSchema ||
        entry.schema === effectiveSchema
      ) {
        return entry;
      }

      return Object.freeze({
        ...entry,
        schema: effectiveSchema,
      });
    };
    const newlyStaged: OplogEntry[] = [];
    const readyIncomingKeys = new Set<string>();
    const stagedFromPendingKeys = new Set<string>();
    const batchSeenHashes = new Map<string, string>();
    const missingPreRoot: OpId[] = [];
    const prospectivePool = new Map(state.readyEntries);

    for (const payload of decodedPayloads) {
      for (const rawEntry of payload.entries) {
        readyIncomingKeys.add(formatOpId(rawEntry.id));
      }
      for (const rawEntry of [...payload.entries, ...(payload.pending ?? [])]) {
        if (
          state.shallowRootState !== null &&
          versionVectorContains(state.shallowBaseVvState, rawEntry.id)
        ) {
          continue;
        }
        const entry = normalizeStagedEntry(rawEntry, payload.schema);

        prospectivePool.set(formatOpId(entry.id), entry);
      }
    }

    for (const payload of decodedPayloads) {
      const allIncoming: Array<
        Readonly<{ entry: OplogEntry; fromPending: boolean }>
      > = [
        ...payload.entries.map((entry) => ({ entry, fromPending: false })),
        ...(payload.pending ?? []).map((entry) => ({
          entry,
          fromPending: true,
        })),
      ];

      for (const { entry: rawEntry, fromPending } of allIncoming) {
        const entry = normalizeStagedEntry(rawEntry, payload.schema);
        const key = formatOpId(entry.id);
        const batchHash = batchSeenHashes.get(key);

        if (batchHash !== undefined) {
          if (batchHash !== entry.contentHash) {
            rollbackIngest();

            return Object.freeze({
              message: `OpId collision detected inside importBatch for ${key}: conflicting content hashes.`,
              status: 'invalid',
            });
          }
          continue;
        }
        batchSeenHashes.set(key, entry.contentHash);

        const existingReady = state.readyEntries.get(key);

        if (existingReady) {
          if (
            existingReady.contentHash !== entry.contentHash ||
            (existingReady.signature !== undefined &&
              entry.signature !== undefined &&
              existingReady.signature !== entry.signature)
          ) {
            rollbackIngest();

            return Object.freeze({
              message: `OpId collision detected for ${key}: conflicting content hashes or signatures.`,
              status: 'invalid',
            });
          }
          continue;
        }
        const existingPending = state.pendingEntries.get(key);

        if (existingPending) {
          if (
            existingPending.contentHash !== entry.contentHash ||
            (existingPending.signature !== undefined &&
              entry.signature !== undefined &&
              existingPending.signature !== entry.signature)
          ) {
            rollbackIngest();

            return Object.freeze({
              message: `OpId collision detected for pending ${key}: conflicting content hashes or signatures.`,
              status: 'invalid',
            });
          }
          continue;
        }
        if (
          state.shallowRootState !== null &&
          versionVectorContains(state.shallowBaseVvState, entry.id)
        ) {
          continue;
        }

        if (
          isEntryIncompatibleWithShallowRoot(
            entry,
            prospectivePool,
            state.shallowRootState,
            state.shallowBaseVvState
          )
        ) {
          for (const dep of entry.deps) missingPreRoot.push(dep);
          if (entry.deps.length === 0 && state.shallowRootState) {
            for (const tip of state.shallowRootState) missingPreRoot.push(tip);
          }
        }
        if (fromPending && !readyIncomingKeys.has(key)) {
          stagedFromPendingKeys.add(key);
        }
        newlyStaged.push(entry);
      }
    }

    if (missingPreRoot.length > 0 && state.shallowRootState !== null) {
      const mismatchRoot = state.shallowRootState;

      rollbackIngest();

      return Object.freeze({
        missingFrontiers: normalizeFrontiers(missingPreRoot),
        shallowRoot: mismatchRoot,
        status: 'shallow-root-mismatch',
      });
    }

    try {
      // Detect concurrent keep-conflicts BEFORE mutating readyEntries if requested
      let resolvedTargetDoc: EditorDocumentValue | null = null;

      if (
        strategy === 'keep-conflicts' &&
        beforeEntriesCount > 0 &&
        newlyStaged.length > 0
      ) {
        const candidatePool = new Map(state.readyEntries);

        for (const e of newlyStaged) {
          candidatePool.set(formatOpId(e.id), e);
        }
        const remoteOnlyPool = new Map<string, OplogEntry>();

        for (const [k, e] of candidatePool) {
          if (!state.readyEntries.has(k)) remoteOnlyPool.set(k, e);
        }

        const localAnc = collectAncestors(
          beforeFrontiers.map(formatOpId),
          state.readyEntries
        );
        const remoteDeps = new Set<string>();

        for (const e of remoteOnlyPool.values()) {
          for (const d of e.deps) {
            const dk = formatOpId(d);

            if (localAnc.has(dk)) remoteDeps.add(dk);
          }
        }
        const lcaSubset = collectAncestors([...remoteDeps], state.readyEntries);
        const lcaDoc = materializeSubset(lcaSubset).document;

        if (
          lcaSubset.size < state.readyEntries.size &&
          remoteOnlyPool.size > 0
        ) {
          const remoteFull = new Map(lcaSubset);
          let stagedMore = true;

          while (stagedMore) {
            stagedMore = false;
            for (const [k, e] of remoteOnlyPool) {
              if (remoteFull.has(k)) continue;
              if (
                e.deps.every(
                  (d) => remoteFull.has(formatOpId(d)) || isDepSatisfied(d)
                )
              ) {
                remoteFull.set(k, e);
                stagedMore = true;
              }
            }
          }
          const remoteDoc = materializeSubset(remoteFull).document;
          const localBranchChange = documentChangeBetween(lcaDoc, beforeDoc, {
            isSetValued,
          });
          const remoteBranchChange = documentChangeBetween(lcaDoc, remoteDoc, {
            isSetValued,
          });
          const branchMerge = computeThreeWayBranchMerge({
            base: lcaDoc,
            branchChanges: [remoteBranchChange],
            branchHead: remoteDoc,
            gridSpec,
            isSetValued,
            parentChanges: [localBranchChange],
            parentHead: beforeDoc,
            resolutions: importOptions.resolutions,
            schema: compiledSchema,
            strategy: 'abort',
            validateDocument,
          });

          if (branchMerge.kind === 'conflict') {
            for (const e of newlyStaged) {
              state.pendingEntries.set(formatOpId(e.id), e);
            }
            drainPending();
            if (importOptions.markFlushed === true) {
              for (const entry of newlyStaged) {
                const key = formatOpId(entry.id);

                if (state.readyEntries.has(key)) {
                  state.flushedEntryKeys.add(key);
                } else if (state.pendingEntries.has(key)) {
                  state.flushedPendingKeys.add(key);
                }
              }
            }
            rebuildMaterializedState();
            state.activeConflicts = branchMerge.conflicts;
            state.pendingConflictContext = {
              base: cloneJson(lcaDoc),
              conflictMaterializedDoc: cloneJson(state.currentDocument),
              localHead: cloneJson(beforeDoc),
              remoteHead: cloneJson(remoteDoc),
            };

            return Object.freeze({
              conflicts: branchMerge.conflicts,
              document: cloneJson(state.currentDocument),
              frontiers: state.currentFrontiers,
              mergeBase: cloneJson(lcaDoc),
              pendingCount: state.pendingEntries.size,
              remoteDocument: cloneJson(remoteDoc),
              status: 'conflict',
              versionVector: state.currentVv,
            });
          }
          if (importOptions.resolutions) {
            resolvedTargetDoc =
              branchMerge.kind === 'merged' ? branchMerge.document : beforeDoc;
          }
        }
      }

      const deferredPendingKeys = new Set<string>([
        ...state.pendingEntries.keys(),
        ...stagedFromPendingKeys,
      ]);

      for (const entry of newlyStaged) {
        state.pendingEntries.set(formatOpId(entry.id), entry);
      }

      if (deferredPendingKeys.size === 0 || schemaLenses === undefined) {
        appliedCount = drainPending();
        if (appliedCount > 0 || snapshotAdopted) {
          rebuildMaterializedState();
        }
      } else {
        // Drain newly incoming committed entries first so a previously parked or
        // flushed untranslatable foreign pending entry cannot poison valid predecessors.
        let progress = true;

        while (progress) {
          progress = false;
          for (const [key, entry] of [...state.pendingEntries.entries()]) {
            if (deferredPendingKeys.has(key)) continue;
            if (entry.deps.every(isDepSatisfied)) {
              state.pendingEntries.delete(key);
              if (state.flushedPendingKeys.delete(key)) {
                state.flushedEntryKeys.add(key);
              }
              state.readyEntries.set(key, entry);
              if (entry.lamport > state.maxLamport) {
                state.maxLamport = entry.lamport;
              }
              if (
                entry.id.peer === peerId &&
                entry.id.counter > state.localCounter
              ) {
                state.localCounter = entry.id.counter;
              }
              appliedCount += 1;
              progress = true;
            }
          }
        }
        if (appliedCount > 0 || snapshotAdopted) {
          rebuildMaterializedState();
        }

        // Now drain satisfiable deferred pending entries one by one; evict ONLY
        // foreign-schema entries whose translation/validation fails without
        // rolling back valid predecessors (native pending entries still throw).
        let pendingProgress = true;

        while (pendingProgress) {
          pendingProgress = false;
          const readyCandidates = [...state.pendingEntries.entries()]
            .filter(([, entry]) => entry.deps.every(isDepSatisfied))
            .sort(([, a], [, b]) => compareCanonicalEntries(a, b));

          for (const [key, entry] of readyCandidates) {
            if (!state.pendingEntries.has(key)) continue;
            state.pendingEntries.delete(key);
            const wasFlushedPending = state.flushedPendingKeys.delete(key);
            state.readyEntries.set(key, entry);
            const prevLamport = state.maxLamport;
            const prevCounter = state.localCounter;

            if (entry.lamport > state.maxLamport) {
              state.maxLamport = entry.lamport;
            }
            if (
              entry.id.peer === peerId &&
              entry.id.counter > state.localCounter
            ) {
              state.localCounter = entry.id.counter;
            }
            try {
              rebuildMaterializedState();
              if (wasFlushedPending) {
                state.flushedEntryKeys.add(key);
              }
              appliedCount += 1;
              pendingProgress = true;
            } catch (pendingError) {
              state.readyEntries.delete(key);
              state.maxLamport = prevLamport;
              state.localCounter = prevCounter;
              const isForeignDeferred =
                deferredPendingKeys.has(key) &&
                entry.schema !== undefined &&
                entry.schema !== expectedSchema;

              if (!isForeignDeferred) {
                throw pendingError;
              }
              rebuildMaterializedState();
            }
          }
        }
      }

      if (importOptions.markFlushed === true) {
        for (const entry of newlyStaged) {
          const key = formatOpId(entry.id);

          if (state.readyEntries.has(key)) {
            state.flushedEntryKeys.add(key);
          } else if (state.pendingEntries.has(key)) {
            state.flushedPendingKeys.add(key);
          }
        }
      }

      if (appliedCount > 0 || snapshotAdopted) {
        if (resolvedTargetDoc !== null) {
          const net = documentChangeBetween(
            state.currentDocument,
            resolvedTargetDoc,
            {
              isSetValued,
            }
          );

          if (!net.empty) {
            commitInternal(net);
          }
        }
        if (appliedCount > 0 && importOptions.resolutions) {
          state.activeConflicts = Object.freeze([]);
          state.pendingConflictContext = null;
        }

        return Object.freeze({
          appliedCount,
          document: cloneJson(state.currentDocument),
          frontiers: state.currentFrontiers,
          pendingCount: state.pendingEntries.size,
          status: 'imported',
          versionVector: state.currentVv,
        });
      }

      if (state.pendingEntries.size > 0 && newlyStaged.length > 0) {
        const missing: OpId[] = [];

        for (const entry of state.pendingEntries.values()) {
          for (const dep of entry.deps) {
            if (!isDepSatisfied(dep)) missing.push(dep);
          }
        }

        return Object.freeze({
          document: cloneJson(state.currentDocument),
          frontiers: state.currentFrontiers,
          missingDeps: normalizeFrontiers(missing),
          pendingCount: state.pendingEntries.size,
          status: 'pending',
          versionVector: state.currentVv,
        });
      }

      return Object.freeze({
        document: cloneJson(state.currentDocument),
        frontiers: state.currentFrontiers,
        pendingCount: state.pendingEntries.size,
        status: 'noop',
        versionVector: state.currentVv,
      });
    } catch (error) {
      rollbackIngest();
      if (error instanceof SchemaLensError) {
        return Object.freeze({
          actualSchema: lastForeignSchema ?? expectedSchema,
          expectedSchema,
          status: 'schema-mismatch',
        });
      }

      return Object.freeze({
        message:
          error instanceof Error
            ? error.message
            : 'Failed to apply incoming oplog payload.',
        status: 'invalid',
      });
    }
  };

  const ingestDecodedPayloads = createOplogIngestVerifier(
    deps,
    ingestDecodedPayloadsSync
  );

  return {
    ingestDecodedPayloads,
    ingestDecodedPayloadsSync,
  };
};
