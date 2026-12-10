import { computeThreeWayBranchMerge } from '../../core/branch-merge';
import {
  type DocumentChange,
  documentChangeBetween,
} from '../../core/change/document-change';
import { cloneJson } from '../../core/change/json';
import type { DocumentSetPropertyResolver } from '../../core/change/root-change';
import type { GridSchemaSpec } from '../../core/change/v4/grid';
import type { getEditorRuntimeOwner } from '../../core/editor-runtime';
import type { CompiledEditorSchema } from '../../core/schema-compiler';
import type { SensitivityLattice } from '../../core/sensitivity';
import type { EditorDocumentValue } from '../../interfaces/editor';
import type { EditorLens } from '../../interfaces/lens';
import type { CapabilityRevocation, CapabilityToken } from '../wire/capability';
import type { DidKey } from '../wire/did-key';
import {
  formatOpId,
  normalizeFrontiers,
  type OpId,
  parsePeerId,
  versionVectorContains,
  versionVectorGet,
  versionVectorMerge,
} from './coordinates';
import {
  computeBaseDocumentHash,
  type OplogEntry,
  type OplogWirePayload,
} from './oplog-format';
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
  isAcceptedSchemaFingerprint: (candidate: string) => boolean;
  isDepSatisfied: OplogMaterializer['isDepSatisfied'];
  isEntryIncompatibleWithShallowRoot: OplogMaterializer['isEntryIncompatibleWithShallowRoot'];
  isEntryRevokedUnder: (
    entry: OplogEntry,
    revocations: readonly CapabilityRevocation[],
    capLookup: ReadonlyMap<string, CapabilityToken>
  ) => Promise<boolean>;
  isSetValued: DocumentSetPropertyResolver;
  materializeSubset: OplogMaterializer['materializeSubset'];
  rebuildMaterializedState: OplogMaterializer['rebuildMaterializedState'];
  resolveOfflineLens?: (name: string) => EditorLens | null;
  sensitivityLattice: SensitivityLattice;
  setActiveMaterializeCapLenses: (
    lenses: ReadonlyMap<string, EditorLens> | null
  ) => void;
  state: OplogIngestState;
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
    isAcceptedSchemaFingerprint,
    isDepSatisfied,
    isEntryIncompatibleWithShallowRoot,
    isSetValued,
    materializeSubset,
    rebuildMaterializedState,
    state,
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

    for (const payload of decodedPayloads) {
      if (payload.docId !== docId) {
        return Object.freeze({
          message: `Oplog docId mismatch: expected "${docId}", received "${payload.docId}".`,
          status: 'invalid',
        });
      }
      if (!isAcceptedSchemaFingerprint(payload.schema)) {
        return Object.freeze({
          actualSchema: payload.schema,
          expectedSchema,
          status: 'schema-mismatch',
        });
      }
      for (const entry of [...payload.entries, ...(payload.pending ?? [])]) {
        const entrySchema = entry.schema ?? payload.schema;

        if (!isAcceptedSchemaFingerprint(entrySchema)) {
          return Object.freeze({
            actualSchema: entrySchema,
            expectedSchema,
            status: 'schema-mismatch',
          });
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

    // 0. Restore capabilities before validation and replay.
    if (candidateCapabilities) {
      for (const [cid, cap] of candidateCapabilities) {
        state.knownCapabilities.set(cid, cap);
      }
    }

    // 1. Adopt snapshots (or initial baseDocument) safely, comparing against merged effective VV.
    for (const payload of decodedPayloads) {
      if (payload.baseDocument === undefined) continue;

      const incomingBaseDoc = cloneJson(payload.baseDocument);
      const incomingRecordCrdt = payload.shallowRecordCrdt
        ? cloneJson(payload.shallowRecordCrdt)
        : null;

      if (
        (payload.mode === 'snapshot' || payload.mode === 'shallow-snapshot') &&
        state.readyEntries.size === 0 &&
        state.shallowRootState === null &&
        !state.hasAuthoritativeBase &&
        !snapshotAdopted
      ) {
        state.baseDocument = incomingBaseDoc;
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
        snapshotAdopted = true;
        state.hasAuthoritativeBase = true;
      } else if (
        (payload.mode === 'snapshot' || payload.mode === 'update') &&
        state.shallowRootState === null &&
        computeBaseDocumentHash(incomingBaseDoc) !==
          computeBaseDocumentHash(state.baseDocument)
      ) {
        rollbackIngest();

        return Object.freeze({
          message:
            'Incoming payload base document does not match local base document.',
          status: 'invalid',
        });
      }
    }

    // 1b. Verify baseHash on update payloads against local baseDocument when full history is active.
    const activeBaseHash = computeBaseDocumentHash(state.baseDocument);

    for (const payload of decodedPayloads) {
      if (
        (payload.mode === 'update' || payload.mode === 'updates-in-range') &&
        payload.baseHash !== undefined &&
        state.shallowRootState === null &&
        payload.baseHash !== activeBaseHash
      ) {
        rollbackIngest();

        return Object.freeze({
          message:
            'Incoming update base document hash does not match local base document.',
          status: 'invalid',
        });
      }
    }

    // 2. Stage all entries, preserving authored change bytes and contentHash.
    const newlyStaged: OplogEntry[] = [];
    const batchSeenHashes = new Map<string, string>();
    const missingPreRoot: OpId[] = [];
    const prospectivePool = new Map(state.readyEntries);

    for (const payload of decodedPayloads) {
      for (const rawEntry of [...payload.entries, ...(payload.pending ?? [])]) {
        const entry =
          rawEntry.schema !== undefined || payload.schema === expectedSchema
            ? rawEntry
            : Object.freeze({ ...rawEntry, schema: payload.schema });

        if (
          state.shallowRootState !== null &&
          versionVectorContains(state.shallowBaseVvState, entry.id)
        ) {
          continue;
        }

        prospectivePool.set(formatOpId(entry.id), entry);
      }
    }

    for (const payload of decodedPayloads) {
      for (const rawEntry of [...payload.entries, ...(payload.pending ?? [])]) {
        const entry =
          rawEntry.schema !== undefined || payload.schema === expectedSchema
            ? rawEntry
            : Object.freeze({ ...rawEntry, schema: payload.schema });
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

      for (const entry of newlyStaged) {
        state.pendingEntries.set(formatOpId(entry.id), entry);
      }

      appliedCount = drainPending();
      if (appliedCount > 0 || snapshotAdopted) {
        rebuildMaterializedState();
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
