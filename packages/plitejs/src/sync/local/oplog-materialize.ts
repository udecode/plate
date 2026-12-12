import {
  deduplicateRestoredSteps,
  evaluateStepLiveness,
  remapV4StepsIds,
} from '../../causal/step-closure';
import {
  createV4DocumentChange,
  DocumentChange,
  getV4RecordSteps,
  getV4Steps,
  hasAuthoritativeV4Source,
} from '../../core/change/document-change';
import { cloneJson } from '../../core/change/json';
import type { DocumentSetPropertyResolver } from '../../core/change/root-change';
import type { JsonEditorValue } from '../../core/change/tokens';
import {
  extractRegisterSteps,
  extractV4Between,
} from '../../core/change/v4/extract';
import type { GridSchemaSpec } from '../../core/change/v4/grid';
import type { V4Step } from '../../core/change/v4/types';
import type { getEditorRuntimeOwner } from '../../core/editor-runtime';
import {
  applyRecordCrdtOp,
  type RecordCrdtState,
} from '../../core/record-crdt';
import type { EditorDocumentValue } from '../../interfaces/editor';
import type { EditorLens } from '../../interfaces/lens';
import { verifyLensCanonicalTransition } from '../wire/capability-lens';
import { rebaseOver, SYNC_REBASE } from '../wire/protocol';
import {
  formatOpId,
  type Frontiers,
  frontiersEqual,
  normalizeFrontiers,
  normalizeVersionVector,
  type OpId,
  parsePeerId,
  type PeerId,
  versionVectorGet,
} from './coordinates';
import { LocalSyncError } from './errors';
import { createOplogDagOrder } from './oplog-dag-order';
import type { OplogEntry } from './oplog-format';
import {
  applyMaterializedRecords,
  buildV4Change,
  diffPlainRecords,
  extractRecordOpsFromChange,
  frontiersKey,
  remintCollidingIdsForEntry,
  seedRecordCrdtFromDocument,
  applyChangeWithDeterministicSalvage,
} from './oplog-helpers';
import type { OplogIngestState } from './oplog-types';

export type OplogMaterializerDeps = Readonly<{
  authorityOwner: ReturnType<typeof getEditorRuntimeOwner>;
  filterConditionalRecordInverseSteps: (
    invChange: DocumentChange,
    entryAfterDoc: JsonEditorValue,
    workingDoc: JsonEditorValue
  ) => DocumentChange;
  getActiveMaterializeCapLenses: () => ReadonlyMap<string, EditorLens> | null;
  gridSpec: GridSchemaSpec | null;
  isSetValued: DocumentSetPropertyResolver;
  mutableRecordSets: ReadonlySet<string>;
  peerId: PeerId;
  setFieldsByRecordSet: ReadonlyMap<string, readonly string[]>;
  state: OplogIngestState;
  validateDocument: (doc: EditorDocumentValue) => void;
}>;

export const createOplogMaterializer = (ctx: OplogMaterializerDeps) => {
  const {
    authorityOwner,
    filterConditionalRecordInverseSteps,
    getActiveMaterializeCapLenses,
    gridSpec,
    isSetValued,
    mutableRecordSets,
    peerId,
    setFieldsByRecordSet,
    state,
    validateDocument,
  } = ctx;

  const {
    collectAncestors,
    computeFrontiersToVv,
    isDepSatisfied,
    isEntryIncompatibleWithShallowRoot,
    topologicalOrder,
  } = createOplogDagOrder(state);

  type AppliedEntryRecord = Readonly<{
    afterDoc: JsonEditorValue;
    appliedChange: DocumentChange;
    beforeDoc: JsonEditorValue;
    entry: OplogEntry;
  }>;

  const materializeSubset = (
    subset: ReadonlyMap<string, OplogEntry>,
    sharedStateCache?: Map<string, JsonEditorValue>,
    collectTrace = false
  ): Readonly<{
    appliedLog: readonly AppliedEntryRecord[];
    currentlyReverted: ReadonlySet<string>;
    document: EditorDocumentValue;
    recordCrdt: RecordCrdtState;
  }> => {
    const ordered = topologicalOrder(subset);
    let doc: JsonEditorValue = cloneJson(state.baseDocument);
    let crdt = state.shallowRecordCrdtState
      ? cloneJson(state.shallowRecordCrdtState)
      : seedRecordCrdtFromDocument(
          state.baseDocument,
          mutableRecordSets,
          setFieldsByRecordSet
        );
    const stateCache = sharedStateCache ?? new Map<string, JsonEditorValue>();
    type IdCreator = Readonly<{ opId: OpId | null; remintedId: string }>;
    const creatorsByOriginalId = new Map<string, IdCreator[]>();
    const collidedOriginalIds = new Set<string>();
    const vvByEntry = new Map<string, Map<string, number>>();
    const seedBaseCreators = (nodes: readonly unknown[]): void => {
      for (const item of nodes) {
        if (!item || typeof item !== 'object') continue;
        const rec = item as { children?: readonly unknown[]; id?: unknown };

        if (
          typeof rec.id === 'string' &&
          rec.id.length > 0 &&
          !creatorsByOriginalId.has(rec.id)
        ) {
          creatorsByOriginalId.set(rec.id, [
            { opId: null, remintedId: rec.id },
          ]);
        }
        if (Array.isArray(rec.children)) {
          seedBaseCreators(rec.children);
        }
      }
    };

    seedBaseCreators(doc.children);
    if (doc.roots) {
      for (const rootName of Object.keys(doc.roots)) {
        if (!Object.hasOwn(doc.roots, rootName)) continue;
        const children = doc.roots[rootName];

        if (Array.isArray(children)) seedBaseCreators(children);
      }
    }

    const registerIntroducedCreators = (
      change: DocumentChange,
      opId: OpId,
      remintMap?: ReadonlyMap<string, string>
    ): void => {
      if (remintMap && remintMap.size > 0) {
        for (const [oldId, newId] of remintMap) {
          let list = creatorsByOriginalId.get(oldId);

          if (!list) {
            list = [];
            creatorsByOriginalId.set(oldId, list);
          }
          list.push({ opId, remintedId: newId });
          collidedOriginalIds.add(oldId);
        }
      }

      const steps = getV4Steps(change);

      if (!steps) return;
      const registerTree = (node: unknown): void => {
        if (!node || typeof node !== 'object') return;
        const rec = node as { children?: readonly unknown[]; id?: unknown };

        if (
          typeof rec.id === 'string' &&
          rec.id.length > 0 &&
          !creatorsByOriginalId.has(rec.id)
        ) {
          creatorsByOriginalId.set(rec.id, [{ opId, remintedId: rec.id }]);
        }
        if (Array.isArray(rec.children)) {
          for (const child of rec.children) registerTree(child);
        }
      };

      for (const step of steps) {
        if (step.op === 'insert_node' || step.op === 'wrap_inline') {
          registerTree(step.node);
        } else if (
          step.op === 'split_node' &&
          !creatorsByOriginalId.has(step.newId)
        ) {
          creatorsByOriginalId.set(step.newId, [
            { opId, remintedId: step.newId },
          ]);
        }
      }
    };

    const hasAnyRevert = ordered.some(
      (e) => e.reverts !== undefined && e.reverts.length > 0
    );
    const trackAppliedRecords = collectTrace || hasAnyRevert;
    const revertHistory: Array<
      Readonly<{ key: string; targets: readonly string[] }>
    > = [];
    const skippedDuplicateReverts = new Set<string>();
    const computeCurrentlyReverted = (): Set<string> => {
      const reverted = new Set<string>();

      for (let i = revertHistory.length - 1; i >= 0; i -= 1) {
        const item = revertHistory[i];

        if (reverted.has(item.key)) continue;
        for (const t of item.targets) reverted.add(t);
      }

      return reverted;
    };
    const appliedByKey = new Map<string, AppliedEntryRecord>();
    const appliedOrder = new Map<string, number>();
    let nextAppliedSeq = 0;
    const appliedLog: AppliedEntryRecord[] = [];
    const appliedKeysInOrder: string[] = [];
    const appliedDocStepsBySeq: Array<Readonly<{
      authoritative: boolean;
      steps: readonly V4Step[];
    }> | null> = [];
    const recordAppliedDocSteps = (key: string, change: DocumentChange) => {
      appliedKeysInOrder.push(key);
      if (change.empty) {
        appliedDocStepsBySeq.push({ authoritative: true, steps: [] });
        return;
      }
      const steps = getV4Steps(change);

      appliedDocStepsBySeq.push(
        steps
          ? {
              authoritative: hasAuthoritativeV4Source(change),
              steps: steps.filter((s) => s.op !== 'patch_record'),
            }
          : null
      );
    };

    if (!stateCache.has('')) {
      stateCache.set('', cloneJson(doc));
    }

    const getStateAtDeps = (deps: Frontiers): JsonEditorValue => {
      if (
        deps.length === 0 ||
        (state.shallowRootState !== null &&
          frontiersEqual(deps, state.shallowRootState))
      ) {
        return cloneJson(state.baseDocument);
      }
      const cacheKey = frontiersKey(deps);
      const cached = stateCache.get(cacheKey);

      if (cached) return cloneJson(cached);

      const ancMap = collectAncestors(deps.map(formatOpId), subset);
      const subResult = materializeSubset(ancMap, stateCache, false);
      const subDoc = subResult.document as JsonEditorValue;

      stateCache.set(cacheKey, cloneJson(subDoc));

      return subDoc;
    };

    // Track only the maximal frontier tips of already-applied entries (O(|frontiers|) memory).
    const appliedFrontiers = new Set<string>();

    for (const entry of ordered) {
      const entryKey = formatOpId(entry.id);
      const entryDepKeys = new Set<string>();
      const depVv = new Map<string, number>();

      for (const dep of entry.deps) {
        const depKey = formatOpId(dep);

        if (subset.has(depKey)) {
          entryDepKeys.add(depKey);
          const parentVv = vvByEntry.get(depKey);

          if (parentVv) {
            for (const [peer, count] of parentVv) {
              const prev = depVv.get(peer) ?? 0;

              if (count > prev) depVv.set(peer, count);
            }
          }
        }
      }
      const entryVv = new Map(depVv);

      entryVv.set(
        entry.id.peer,
        Math.max(entryVv.get(entry.id.peer) ?? 0, entry.id.counter)
      );
      vvByEntry.set(entryKey, entryVv);

      if (state.revokedMaskedOpKeys.has(entryKey)) {
        for (const depKey of entryDepKeys) {
          appliedFrontiers.delete(depKey);
        }
        appliedFrontiers.add(entryKey);
        appliedOrder.set(entryKey, nextAppliedSeq);
        recordAppliedDocSteps(entryKey, DocumentChange.empty);
        nextAppliedSeq += 1;
        if (trackAppliedRecords) {
          const emptyRec: AppliedEntryRecord = {
            afterDoc: cloneJson(doc),
            appliedChange: DocumentChange.empty,
            beforeDoc: cloneJson(doc),
            entry,
          };

          appliedByKey.set(entryKey, emptyRec);
          if (collectTrace) appliedLog.push(emptyRec);
        }
        continue;
      }

      let rawChange = DocumentChange.fromJSON(entry.change);

      // For every collided original ID, find the earliest canonical creator
      // observed in this entry's strict causal past (`depVv`): that creator
      // held the plain ID in this entry's dependency document. If that creator
      // was reminted in the global replay, translate `oldId -> remintedId`.
      if (collidedOriginalIds.size > 0) {
        const remapIds = new Map<string, string>();

        for (const oldId of collidedOriginalIds) {
          const creators = creatorsByOriginalId.get(oldId);

          if (!creators || creators.length < 2) continue;
          let winnerInDepDoc: IdCreator | null = null;

          for (const creator of creators) {
            if (
              creator.opId === null ||
              (depVv.get(creator.opId.peer) ?? 0) >= creator.opId.counter
            ) {
              winnerInDepDoc = creator;
              break;
            }
          }
          if (winnerInDepDoc && winnerInDepDoc.remintedId !== oldId) {
            remapIds.set(oldId, winnerInDepDoc.remintedId);
          }
        }
        if (remapIds.size > 0) {
          const rawSteps = getV4Steps(rawChange);

          if (rawSteps && rawSteps.length > 0) {
            const remapped = remapV4StepsIds(rawSteps, remapIds);

            if (remapped !== rawSteps) {
              rawChange = buildV4Change(
                remapped,
                rawChange.toJSON().records,
                hasAuthoritativeV4Source(rawChange)
              );
            }
          }
        }
      }

      // Causal revert check: resolve transitive revert-chain status, skip
      // already-reverted targets (or targets of skipped duplicate reverts), and
      // recompute only the remaining targets in descending applied order.
      const entryReverts =
        entry.reverts !== undefined && entry.reverts.length > 0
          ? entry.reverts
          : null;
      const targetRevertKeys = entryReverts
        ? entryReverts.map(formatOpId)
        : null;
      const currentlyRevertedNow =
        targetRevertKeys !== null ? computeCurrentlyReverted() : null;
      const remainingRevertKeys =
        targetRevertKeys !== null && currentlyRevertedNow !== null
          ? targetRevertKeys.filter(
              (k) =>
                !currentlyRevertedNow.has(k) && !skippedDuplicateReverts.has(k)
            )
          : null;

      if (remainingRevertKeys !== null && remainingRevertKeys.length === 0) {
        skippedDuplicateReverts.add(entryKey);
        for (const depKey of entryDepKeys) {
          appliedFrontiers.delete(depKey);
        }
        appliedFrontiers.add(entryKey);
        appliedOrder.set(entryKey, nextAppliedSeq);
        recordAppliedDocSteps(entryKey, DocumentChange.empty);
        nextAppliedSeq += 1;
        if (trackAppliedRecords) {
          const emptyRec: AppliedEntryRecord = {
            afterDoc: cloneJson(doc),
            appliedChange: DocumentChange.empty,
            beforeDoc: cloneJson(doc),
            entry,
          };

          appliedByKey.set(entryKey, emptyRec);
          if (collectTrace) appliedLog.push(emptyRec);
        }
        continue;
      }

      let partialRevertComputedOnLiveDoc = false;

      if (
        remainingRevertKeys !== null &&
        targetRevertKeys !== null &&
        remainingRevertKeys.length < targetRevertKeys.length
      ) {
        let workingDoc: JsonEditorValue = doc;
        const partialDocSteps: V4Step[] = [];
        let partialDocStepsComplete = true;
        let partialDocStepsAuthoritative = true;
        const partialRecordSteps = [];
        const remainingRecords = [...remainingRevertKeys]
          .map((k) => appliedByKey.get(k))
          .filter((r): r is AppliedEntryRecord => r !== undefined)
          .sort(
            (a, b) =>
              (appliedOrder.get(formatOpId(b.entry.id)) ?? 0) -
              (appliedOrder.get(formatOpId(a.entry.id)) ?? 0)
          );

        for (const rec of remainingRecords) {
          if (rec.appliedChange.empty) continue;
          const rawInv = rec.appliedChange.invert(rec.beforeDoc);
          const filteredInv = filterConditionalRecordInverseSteps(
            rawInv,
            rec.afterDoc,
            workingDoc
          );

          if (filteredInv.empty) continue;
          const filteredInvRecordSteps = getV4RecordSteps(filteredInv);
          const filteredInvDocSteps = (getV4Steps(filteredInv) ?? []).filter(
            (s) => s.op !== 'patch_record'
          );
          const filteredInvPlainRecords = filteredInv.toJSON().records;
          const filteredInvAuthoritative =
            hasAuthoritativeV4Source(filteredInv);
          const docOnlyInv = buildV4Change(
            filteredInvDocSteps,
            filteredInvPlainRecords,
            filteredInvAuthoritative
          );
          const recSeq = appliedOrder.get(formatOpId(rec.entry.id));
          let bridgeSteps: readonly V4Step[] | null = null;
          let bridgeAuthoritative = partialDocStepsAuthoritative;

          if (recSeq !== undefined && partialDocStepsComplete) {
            const carried: V4Step[] = [];
            let complete = true;

            for (let i = recSeq + 1; i < appliedDocStepsBySeq.length; i += 1) {
              const s = appliedDocStepsBySeq[i];

              if (s === null) {
                complete = false;
                break;
              }
              if (!s.authoritative) bridgeAuthoritative = false;
              for (const step of s.steps) carried.push(step);
            }
            if (complete) {
              for (const step of partialDocSteps) carried.push(step);
              bridgeSteps = carried;
            }
          }

          if (bridgeSteps === null) {
            bridgeAuthoritative = false;
            bridgeSteps = extractV4Between(rec.afterDoc, workingDoc, {
              isSetValued,
            }).filter((s) => s.op !== 'patch_record');
          }
          const bridgeChange =
            bridgeSteps.length > 0
              ? createV4DocumentChange(bridgeSteps, {
                  authoritative: bridgeAuthoritative,
                })
              : DocumentChange.empty;
          let candidateDocPart = docOnlyInv;

          if (!docOnlyInv.empty && !bridgeChange.empty) {
            const rebased = rebaseOver(
              [bridgeChange],
              docOnlyInv,
              rec.afterDoc,
              {
                ...SYNC_REBASE,
                ...(gridSpec ? { gridSpec } : {}),
                isSetValued,
              }
            );

            if (rebased.kind !== 'rebased') continue;
            candidateDocPart = rebased.change;
          }
          const candidateAuthoritative =
            (candidateDocPart.empty ||
              hasAuthoritativeV4Source(candidateDocPart)) &&
            filteredInvAuthoritative;
          const candidate = buildV4Change(
            [
              ...(getV4Steps(candidateDocPart) ?? []).filter(
                (s) => s.op !== 'patch_record'
              ),
              ...filteredInvRecordSteps,
            ],
            candidateDocPart.toJSON().records,
            candidateAuthoritative
          );
          const candSteps = getV4Steps(candidate) ?? [];
          const candRecords = candidate.toJSON().records;
          const deduped = deduplicateRestoredSteps(workingDoc, candSteps);

          if (!deduped.ok) continue;
          const liveness = evaluateStepLiveness(
            workingDoc,
            deduped.steps,
            'skip'
          );

          if (
            !liveness.ok ||
            (liveness.appliedSteps.length === 0 && !candRecords)
          ) {
            continue;
          }
          const stepChange = buildV4Change(
            liveness.appliedSteps,
            candRecords,
            candidateAuthoritative
          );

          if (stepChange.empty) continue;
          const nextApplied = applyChangeWithDeterministicSalvage(
            stepChange,
            workingDoc
          );

          workingDoc = nextApplied.document;
          const appliedSteps = nextApplied.applied.empty
            ? []
            : getV4Steps(nextApplied.applied);

          if (appliedSteps) {
            if (
              !nextApplied.applied.empty &&
              !hasAuthoritativeV4Source(nextApplied.applied)
            ) {
              partialDocStepsAuthoritative = false;
            }
            for (const s of appliedSteps) {
              if (s.op !== 'patch_record') partialDocSteps.push(s);
            }
          } else {
            partialDocStepsComplete = false;
            partialDocStepsAuthoritative = false;
          }
          for (const rs of getV4RecordSteps(stepChange)) {
            partialRecordSteps.push(rs);
          }
        }

        const resolvedPartialDocSteps = partialDocStepsComplete
          ? partialDocSteps
          : extractV4Between(doc, workingDoc, {
              isSetValued,
            }).filter((s) => s.op !== 'patch_record');
        const partialPlainRecords = diffPlainRecords(
          doc,
          workingDoc,
          mutableRecordSets
        );
        const combinedSteps = [
          ...resolvedPartialDocSteps,
          ...partialRecordSteps,
        ];

        rawChange = buildV4Change(
          combinedSteps,
          partialPlainRecords,
          partialDocStepsComplete && partialDocStepsAuthoritative
        );
        partialRevertComputedOnLiveDoc = true;
      }

      for (const recOp of extractRecordOpsFromChange(
        rawChange,
        entry,
        mutableRecordSets,
        setFieldsByRecordSet,
        doc
      )) {
        crdt = applyRecordCrdtOp(crdt, recOp);
      }

      let isLinear = true;

      for (const frontierKey of appliedFrontiers) {
        if (!entryDepKeys.has(frontierKey)) {
          isLinear = false;
          break;
        }
      }
      let nextChange = rawChange;
      let remintMap: ReadonlyMap<string, string> | undefined;

      if (!isLinear && !partialRevertComputedOnLiveDoc) {
        const depDoc = getStateAtDeps(entry.deps);
        const reminted = remintCollidingIdsForEntry(rawChange, doc, entryKey);

        if (reminted.idMap.size > 0) {
          remintMap = reminted.idMap;
        }

        const depAnc =
          entry.deps.length === 0 ||
          (state.shallowRootState !== null &&
            frontiersEqual(entry.deps, state.shallowRootState))
            ? new Map<string, OplogEntry>()
            : collectAncestors(entry.deps.map(formatOpId), subset);
        let carriedDeltaSteps: V4Step[] | null = null;
        let carriedAuthoritative = true;

        if (depAnc.size <= appliedKeysInOrder.length) {
          let isPrefix = true;

          for (let i = 0; i < depAnc.size; i += 1) {
            if (!depAnc.has(appliedKeysInOrder[i])) {
              isPrefix = false;
              break;
            }
          }
          if (isPrefix) {
            const carried: V4Step[] = [];
            let complete = true;

            for (let i = depAnc.size; i < appliedDocStepsBySeq.length; i += 1) {
              const s = appliedDocStepsBySeq[i];

              if (s === null) {
                complete = false;
                break;
              }
              if (!s.authoritative) carriedAuthoritative = false;
              for (const step of s.steps) carried.push(step);
            }
            if (complete) {
              const extractedRegs = extractRegisterSteps(depDoc, doc);

              if (extractedRegs.length > 0) carriedAuthoritative = false;
              for (const reg of extractedRegs) {
                carried.push(reg);
              }
              carriedDeltaSteps = carried;
            }
          }
        }

        const deltaAuthoritative =
          carriedDeltaSteps !== null && carriedAuthoritative;
        const deltaSteps =
          carriedDeltaSteps ?? extractV4Between(depDoc, doc, { isSetValued });
        const bridgeChange =
          deltaSteps.length > 0
            ? createV4DocumentChange(deltaSteps, {
                authoritative: deltaAuthoritative,
              })
            : DocumentChange.empty;

        nextChange = reminted.change;

        if (!bridgeChange.empty && !nextChange.empty) {
          const rebased = rebaseOver([bridgeChange], reminted.change, depDoc, {
            ...SYNC_REBASE,
            ...(gridSpec ? { gridSpec } : {}),
            isSetValued,
          });

          if (rebased.kind === 'rebased') {
            nextChange = rebased.change;
          }
        }
      }

      const beforeEntryDoc = trackAppliedRecords ? cloneJson(doc) : doc;
      const applied = applyChangeWithDeterministicSalvage(nextChange, doc);

      doc = applied.document;
      registerIntroducedCreators(applied.applied, entry.id, remintMap);

      if (remainingRevertKeys !== null && remainingRevertKeys.length > 0) {
        revertHistory.push({ key: entryKey, targets: remainingRevertKeys });
      }

      for (const depKey of entryDepKeys) {
        appliedFrontiers.delete(depKey);
      }
      appliedFrontiers.add(entryKey);
      appliedOrder.set(entryKey, nextAppliedSeq);
      recordAppliedDocSteps(entryKey, applied.applied);
      nextAppliedSeq += 1;
      const docWithRecords = applyMaterializedRecords(
        doc,
        crdt,
        mutableRecordSets
      );

      doc = docWithRecords;
      const activeCapLenses = getActiveMaterializeCapLenses();

      if (activeCapLenses !== null && entry.capabilityCid !== undefined) {
        const capLens = activeCapLenses.get(entry.capabilityCid);

        if (capLens) {
          try {
            verifyLensCanonicalTransition(
              authorityOwner,
              capLens,
              beforeEntryDoc,
              doc,
              applied.applied
            );
          } catch (error) {
            throw new LocalSyncError(
              'unauthorized',
              `Entry ${entryKey} violates capability scope: ${error instanceof Error ? error.message : String(error)}`
            );
          }
        }
      }
      if (trackAppliedRecords) {
        const appliedRec: AppliedEntryRecord = {
          afterDoc: cloneJson(doc),
          appliedChange: applied.applied,
          beforeDoc: beforeEntryDoc,
          entry,
        };

        appliedByKey.set(entryKey, appliedRec);
        if (collectTrace) {
          appliedLog.push(appliedRec);
        }
      }
    }

    const finalDoc = cloneJson(doc) as EditorDocumentValue;

    validateDocument(finalDoc);

    return {
      appliedLog,
      currentlyReverted: computeCurrentlyReverted(),
      document: finalDoc,
      recordCrdt: crdt,
    };
  };

  const recomputeCoordinates = (): void => {
    // 1. Compute Frontiers: ready entries that are not cited as a dep by any other ready entry.
    const referenced = new Set<string>();

    for (const entry of state.readyEntries.values()) {
      for (const dep of entry.deps) {
        referenced.add(formatOpId(dep));
      }
    }

    const tips: OpId[] = [];

    for (const [key, entry] of state.readyEntries) {
      if (!referenced.has(key)) {
        tips.push(entry.id);
      }
    }

    if (tips.length === 0 && state.shallowRootState !== null) {
      state.currentFrontiers = state.shallowRootState;
    } else {
      state.currentFrontiers = normalizeFrontiers(tips);
    }

    // 2. Compute contiguous VersionVector (base shallowBaseVv + contiguous ready entries per peer).
    const countersByPeer = new Map<PeerId, Set<number>>();

    for (const entry of state.readyEntries.values()) {
      let set = countersByPeer.get(entry.id.peer);

      if (!set) {
        set = new Set();
        countersByPeer.set(entry.id.peer, set);
      }
      set.add(entry.id.counter);
    }

    const vv: Record<string, number> = {};

    for (const key of Object.keys(state.shallowBaseVvState)) {
      const peer = parsePeerId(key);

      if (peer) {
        vv[peer] = versionVectorGet(state.shallowBaseVvState, peer);
      }
    }

    for (const [peer, set] of countersByPeer) {
      let cursor = Object.hasOwn(vv, peer) ? vv[peer] : 0;

      while (set.has(cursor + 1)) {
        cursor += 1;
      }
      if (cursor >= 1) {
        vv[peer] = cursor;
      }
    }

    state.currentVv = normalizeVersionVector(vv);
    const knownLocalCounter = Math.max(
      versionVectorGet(state.shallowBaseVvState, peerId),
      versionVectorGet(state.currentVv, peerId)
    );

    if (knownLocalCounter > state.localCounter) {
      state.localCounter = knownLocalCounter;
    }
  };

  const drainPending = (): number => {
    let promoted = 0;
    let progress = true;

    while (progress) {
      progress = false;
      for (const [key, entry] of [...state.pendingEntries.entries()]) {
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
          promoted += 1;
          progress = true;
        }
      }
    }

    return promoted;
  };

  const rebuildMaterializedState = (): void => {
    recomputeCoordinates();
    const materialized = materializeSubset(state.readyEntries);

    state.currentDocument = materialized.document;
    state.currentRecordCrdt = materialized.recordCrdt;
  };

  return {
    collectAncestors,
    computeFrontiersToVv,
    drainPending,
    isDepSatisfied,
    isEntryIncompatibleWithShallowRoot,
    materializeSubset,
    rebuildMaterializedState,
    recomputeCoordinates,
    topologicalOrder,
  };
};
