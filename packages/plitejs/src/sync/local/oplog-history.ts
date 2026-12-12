import {
  type AppliedOpTraceEntry,
  computeDocumentBlame,
  deduplicateRestoredSteps,
  evaluateStepLiveness,
} from '../../causal/step-closure';
import {
  createV4DocumentChange,
  DocumentChange,
  documentChangeBetween,
  getV4RecordSteps,
  getV4Steps,
  hasAuthoritativeV4Source,
} from '../../core/change/document-change';
import { cloneJson, isRecord, jsonEqual } from '../../core/change/json';
import type { DocumentSetPropertyResolver } from '../../core/change/root-change';
import type { JsonEditorValue } from '../../core/change/tokens';
import { extractV4Between } from '../../core/change/v4/extract';
import type { GridSchemaSpec } from '../../core/change/v4/grid';
import {
  readRecordFieldBaseWriteId,
  readRecordFieldWriteId,
  readRecordWriteId,
} from '../../core/change/v4/record-steps';
import type { V4Step } from '../../core/change/v4/types';
import { getValueRecords, recordStoreToJson } from '../../core/record-store';
import type { EditorDocumentValue } from '../../interfaces/editor';
import { rebaseOver, SYNC_REBASE } from '../wire/protocol';
import {
  compareOpId,
  formatOpId,
  type Frontiers,
  frontiersEqual,
  normalizeFrontiers,
  type OpId,
  type VersionVector,
  versionVectorContains,
} from './coordinates';
import type { OplogEntry } from './oplog-format';
import { buildV4Change, diffPlainRecords } from './oplog-helpers';
import type { createOplogMaterializer } from './oplog-materialize';
import type {
  OplogBlameResult,
  OplogCheckoutResult,
  OplogCommitOptions,
  OplogDiffResult,
  OplogEntryFilter,
  OplogIngestState,
  OplogRevertOptions,
  OplogRevertResult,
  OplogRevertTarget,
} from './oplog-types';

type OplogMaterializer = ReturnType<typeof createOplogMaterializer>;

export type OplogHistoryDeps = Readonly<{
  assertAlive: () => void;
  collectAncestors: OplogMaterializer['collectAncestors'];
  commitInternal: (
    change: DocumentChange,
    commitOptions?: OplogCommitOptions
  ) => OplogEntry;
  computeFrontiersToVv: OplogMaterializer['computeFrontiersToVv'];
  gridSpec: GridSchemaSpec | null;
  isSetValued: DocumentSetPropertyResolver;
  materializeSubset: OplogMaterializer['materializeSubset'];
  mutableRecordSets: ReadonlySet<string>;
  state: OplogIngestState;
  topologicalOrder: OplogMaterializer['topologicalOrder'];
  validateDocument: (doc: EditorDocumentValue) => void;
}>;

export const createOplogHistoryController = (deps: OplogHistoryDeps) => {
  const {
    assertAlive,
    collectAncestors,
    commitInternal,
    computeFrontiersToVv,
    gridSpec,
    isSetValued,
    materializeSubset,
    mutableRecordSets,
    state,
    topologicalOrder,
    validateDocument,
  } = deps;

  type ValidatedFrontiers =
    | Readonly<{
        ancMap: Map<string, OplogEntry>;
        frontiers: Frontiers;
        status: 'ok';
        vv: VersionVector;
      }>
    | Readonly<{ missing: Frontiers; status: 'missing-frontiers' }>
    | Readonly<{ shallowRoot: Frontiers; status: 'before-shallow-root' }>;

  const validateCausalFrontiers = (
    rawFrontiers: Frontiers
  ): ValidatedFrontiers => {
    const normalized = normalizeFrontiers(rawFrontiers);

    if (normalized.length === 0) {
      if (state.shallowRootState !== null) {
        return {
          shallowRoot: state.shallowRootState,
          status: 'before-shallow-root',
        };
      }

      return {
        ancMap: new Map(),
        frontiers: normalized,
        status: 'ok',
        vv: Object.freeze({}),
      };
    }

    if (
      state.shallowRootState !== null &&
      frontiersEqual(normalized, state.shallowRootState)
    ) {
      return {
        ancMap: new Map(),
        frontiers: normalized,
        status: 'ok',
        vv: state.shallowBaseVvState,
      };
    }

    const missing: OpId[] = [];
    let sawPruned = false;

    for (const tip of normalized) {
      const key = formatOpId(tip);

      if (state.readyEntries.has(key)) continue;
      if (
        state.shallowRootState !== null &&
        (state.shallowRootState.some((r) => compareOpId(r, tip) === 0) ||
          versionVectorContains(state.shallowBaseVvState, tip))
      ) {
        sawPruned = true;
        continue;
      }
      missing.push(tip);
    }

    if (missing.length > 0) {
      return {
        missing: normalizeFrontiers(missing),
        status: 'missing-frontiers',
      };
    }

    const ancMap = collectAncestors(
      normalized.map(formatOpId),
      state.readyEntries
    );

    // Every shallowRoot tip must either be explicitly in `normalized` or causally
    // reached via `ancMap`'s dependency edges; otherwise the frontier predates shallowRoot.
    if (state.shallowRootState !== null) {
      const reachedShallowTips = new Set<string>();

      for (const tip of normalized) {
        if (state.shallowRootState.some((r) => compareOpId(r, tip) === 0)) {
          reachedShallowTips.add(formatOpId(tip));
        }
      }
      for (const ancEntry of ancMap.values()) {
        for (const dep of ancEntry.deps) {
          if (state.shallowRootState.some((r) => compareOpId(r, dep) === 0)) {
            reachedShallowTips.add(formatOpId(dep));
          }
        }
      }
      const coversShallowRoot = state.shallowRootState.every((rootTip) =>
        reachedShallowTips.has(formatOpId(rootTip))
      );

      if (!coversShallowRoot || (sawPruned && ancMap.size === 0)) {
        return {
          shallowRoot: state.shallowRootState,
          status: 'before-shallow-root',
        };
      }
    }

    const vv = computeFrontiersToVv(normalized) ?? state.shallowBaseVvState;

    return { ancMap, frontiers: normalized, status: 'ok', vv };
  };

  const maximalTipsOf = (pool: ReadonlyMap<string, OplogEntry>): Frontiers => {
    if (pool.size === 0) {
      return state.shallowRootState ?? Object.freeze([]);
    }
    const referenced = new Set<string>();

    for (const entry of pool.values()) {
      for (const dep of entry.deps) {
        referenced.add(formatOpId(dep));
      }
    }
    const tips: OpId[] = [];

    for (const [key, entry] of pool) {
      if (!referenced.has(key)) tips.push(entry.id);
    }

    return normalizeFrontiers(tips);
  };

  const filterConditionalRecordInverseSteps = (
    invChange: DocumentChange,
    entryAfterDoc: JsonEditorValue,
    workingDoc: JsonEditorValue
  ): DocumentChange => {
    const rawJson = invChange.toJSON();
    const recordSteps = getV4RecordSteps(invChange);
    const hasPlainRecords =
      rawJson.records !== undefined && Object.keys(rawJson.records).length > 0;
    const docSteps = getV4Steps(invChange) ?? [];
    const nonRecordSteps = docSteps.filter((s) => s.op !== 'patch_record');

    if (recordSteps.length === 0 && !hasPlainRecords) return invChange;

    const afterRecords = recordStoreToJson(getValueRecords(entryAfterDoc));
    const workingStore = getValueRecords(workingDoc);
    const currentRecords = recordStoreToJson(workingStore);
    const filteredRecordSteps = [];

    for (const recStep of recordSteps) {
      if (!mutableRecordSets.has(recStep.recordSet)) {
        filteredRecordSteps.push(recStep);
        continue;
      }
      const afterRec = afterRecords[recStep.recordSet]?.[recStep.id];
      const liveRec = currentRecords[recStep.recordSet]?.[recStep.id];

      if (recStep.action === 'patch') {
        const nextSet: Record<string, unknown> = {};
        const nextUnset: string[] = [];
        const reboundExpectedWriteIds: Record<string, string | null> = {};

        if (recStep.delta.set) {
          for (const [field, val] of Object.entries(recStep.delta.set)) {
            // Only revert field if live record still holds what the reverted entry wrote.
            const liveField = isRecord(liveRec) ? liveRec[field] : undefined;
            const afterField = isRecord(afterRec) ? afterRec[field] : undefined;

            if (jsonEqual(liveField, afterField)) {
              nextSet[field] = val;
              reboundExpectedWriteIds[field] = readRecordFieldWriteId(
                workingStore,
                recStep.recordSet,
                recStep.id,
                field
              );
            }
          }
        }
        if (recStep.delta.unset) {
          for (const field of recStep.delta.unset) {
            const liveField = isRecord(liveRec) ? liveRec[field] : undefined;
            const afterField = isRecord(afterRec) ? afterRec[field] : undefined;

            if (jsonEqual(liveField, afterField)) {
              nextUnset.push(field);
              reboundExpectedWriteIds[field] = readRecordFieldWriteId(
                workingStore,
                recStep.recordSet,
                recStep.id,
                field
              );
            }
          }
        }
        if (recStep.delta.add) {
          for (const field of Object.keys(recStep.delta.add)) {
            reboundExpectedWriteIds[field] = readRecordFieldWriteId(
              workingStore,
              recStep.recordSet,
              recStep.id,
              field
            );
          }
        }
        if (recStep.delta.remove) {
          for (const field of Object.keys(recStep.delta.remove)) {
            reboundExpectedWriteIds[field] = readRecordFieldWriteId(
              workingStore,
              recStep.recordSet,
              recStep.id,
              field
            );
          }
        }
        if (recStep.delta.increment) {
          for (const field of Object.keys(recStep.delta.increment)) {
            reboundExpectedWriteIds[field] = readRecordFieldBaseWriteId(
              workingStore,
              recStep.recordSet,
              recStep.id,
              field
            );
          }
        }
        if (
          Object.keys(nextSet).length > 0 ||
          nextUnset.length > 0 ||
          recStep.delta.add ||
          recStep.delta.remove ||
          recStep.delta.increment
        ) {
          filteredRecordSteps.push({
            ...recStep,
            delta: {
              ...(Object.keys(nextSet).length > 0 ? { set: nextSet } : {}),
              ...(nextUnset.length > 0 ? { unset: nextUnset } : {}),
              ...(recStep.delta.add ? { add: recStep.delta.add } : {}),
              ...(recStep.delta.increment
                ? { increment: recStep.delta.increment }
                : {}),
              ...(recStep.delta.remove ? { remove: recStep.delta.remove } : {}),
            },
            ...(recStep.expectedWriteIds !== undefined
              ? { expectedWriteIds: reboundExpectedWriteIds }
              : {}),
          });
        }
      } else if (recStep.action === 'drop') {
        if (jsonEqual(liveRec, afterRec)) {
          filteredRecordSteps.push({
            ...recStep,
            ...(recStep.expectedWriteId !== undefined
              ? {
                  expectedWriteId: readRecordWriteId(
                    workingStore,
                    recStep.recordSet,
                    recStep.id
                  ),
                }
              : {}),
          });
        }
      } else if (
        recStep.action === 'put' &&
        (afterRec === undefined
          ? liveRec === undefined
          : jsonEqual(liveRec, afterRec))
      ) {
        filteredRecordSteps.push({
          ...recStep,
          ...(recStep.expectedWriteId !== undefined
            ? {
                expectedWriteId: readRecordWriteId(
                  workingStore,
                  recStep.recordSet,
                  recStep.id
                ),
              }
            : {}),
        });
      }
    }

    let filteredRecords: typeof rawJson.records;

    if (rawJson.records) {
      const nextRecords: Record<string, Record<string, string | null>> = {};

      for (const [setName, entries] of Object.entries(rawJson.records)) {
        if (!mutableRecordSets.has(setName)) {
          nextRecords[setName] = entries;
          continue;
        }
        const keptEntries: Record<string, string | null> = {};

        for (const [recId, rawVal] of Object.entries(entries)) {
          const afterRec = afterRecords[setName]?.[recId];
          const liveRec = currentRecords[setName]?.[recId];

          if (
            afterRec === undefined
              ? liveRec === undefined
              : jsonEqual(liveRec, afterRec)
          ) {
            keptEntries[recId] = rawVal;
          }
        }
        if (Object.keys(keptEntries).length > 0) {
          nextRecords[setName] = keptEntries;
        }
      }
      if (Object.keys(nextRecords).length > 0) {
        filteredRecords = nextRecords;
      }
    }

    const nextSteps = [...nonRecordSteps, ...filteredRecordSteps];

    return buildV4Change(nextSteps, filteredRecords);
  };

  const methods = {
    blame: (frontiers?: Frontiers): OplogBlameResult => {
      assertAlive();
      const targetFrontiers = frontiers ?? state.currentFrontiers;
      const validated = validateCausalFrontiers(targetFrontiers);

      if (validated.status !== 'ok') {
        return Object.freeze(validated);
      }

      const materialized = materializeSubset(validated.ancMap, undefined, true);
      const trace: Array<AppliedOpTraceEntry<OpId>> =
        materialized.appliedLog.map(
          ({ appliedChange, beforeDoc, afterDoc, entry }) => {
            let steps = getV4Steps(appliedChange);

            if ((!steps || steps.length === 0) && !appliedChange.empty) {
              try {
                steps = extractV4Between(beforeDoc, afterDoc, { isSetValued });
              } catch {
                steps = [];
              }
            }

            return {
              attribution: Object.freeze({
                ...(entry.author !== undefined ? { author: entry.author } : {}),
                opId: entry.id,
                ...(entry.origin !== undefined ? { origin: entry.origin } : {}),
                ...(entry.timestamp !== undefined
                  ? { timestamp: entry.timestamp }
                  : {}),
              }),
              steps: steps ?? [],
            };
          }
        );

      const blocks = computeDocumentBlame(
        state.baseDocument as JsonEditorValue,
        materialized.document as JsonEditorValue,
        trace
      );

      return Object.freeze({
        blocks,
        frontiers: validated.frontiers,
        status: 'ok',
      });
    },
    checkout: (frontiers: Frontiers): OplogCheckoutResult => {
      assertAlive();
      const validated = validateCausalFrontiers(frontiers);

      if (validated.status !== 'ok') {
        return Object.freeze(validated);
      }

      const materialized = materializeSubset(validated.ancMap);

      return Object.freeze({
        document: materialized.document,
        frontiers: validated.frontiers,
        status: 'ok',
        versionVector: validated.vv,
      });
    },
    diff: (from: Frontiers, to: Frontiers): OplogDiffResult => {
      assertAlive();
      const fromValidated = validateCausalFrontiers(from);

      if (fromValidated.status !== 'ok') {
        return Object.freeze(fromValidated);
      }
      const toValidated = validateCausalFrontiers(to);

      if (toValidated.status !== 'ok') {
        return Object.freeze(toValidated);
      }

      const commonPool = new Map<string, OplogEntry>();
      const addedPool = new Map<string, OplogEntry>();
      const removedPool = new Map<string, OplogEntry>();

      for (const [key, entry] of toValidated.ancMap) {
        if (fromValidated.ancMap.has(key)) {
          commonPool.set(key, entry);
        } else {
          addedPool.set(key, entry);
        }
      }
      for (const [key, entry] of fromValidated.ancMap) {
        if (!toValidated.ancMap.has(key)) {
          removedPool.set(key, entry);
        }
      }

      const sharedCache = new Map<string, JsonEditorValue>();
      const fromMat = materializeSubset(fromValidated.ancMap, sharedCache);
      const toMat = materializeSubset(toValidated.ancMap, sharedCache);
      const change = documentChangeBetween(fromMat.document, toMat.document, {
        isSetValued,
      });

      return Object.freeze({
        added: Object.freeze(topologicalOrder(addedPool)),
        change,
        commonFrontiers: maximalTipsOf(commonPool),
        fromDocument: fromMat.document,
        removed: Object.freeze(topologicalOrder(removedPool)),
        status: 'ok',
        toDocument: toMat.document,
      });
    },
    entries: (filter?: OplogEntryFilter): readonly OplogEntry[] => {
      assertAlive();
      const ordered = topologicalOrder(state.readyEntries);

      if (!filter) return Object.freeze(ordered);

      return Object.freeze(
        ordered.filter((entry) => {
          if (filter.author !== undefined && entry.author !== filter.author) {
            return false;
          }
          if (filter.origin !== undefined && entry.origin !== filter.origin) {
            return false;
          }
          if (filter.txId !== undefined && entry.txId !== filter.txId) {
            return false;
          }

          return true;
        })
      );
    },
    revert: (
      target: OplogRevertTarget,
      revertOptions: OplogRevertOptions = {}
    ): OplogRevertResult => {
      assertAlive();
      const missingParentPolicy = revertOptions.onMissingParent ?? 'block';
      const targetKeys = new Set<string>();
      const missing: OpId[] = [];
      let sawPruned = false;

      if (target.kind === 'opIds') {
        for (const id of target.opIds) {
          const key = formatOpId(id);

          if (state.readyEntries.has(key)) {
            targetKeys.add(key);
          } else if (
            state.shallowRootState !== null &&
            versionVectorContains(state.shallowBaseVvState, id)
          ) {
            sawPruned = true;
          } else {
            missing.push(id);
          }
        }
      } else if (target.kind === 'spans') {
        for (const span of target.spans) {
          for (let offset = 0; offset < span.len; offset += 1) {
            const id: OpId = {
              counter: span.counter + offset,
              peer: span.peer,
            };
            const key = formatOpId(id);

            if (state.readyEntries.has(key)) {
              targetKeys.add(key);
            } else if (
              state.shallowRootState !== null &&
              versionVectorContains(state.shallowBaseVvState, id)
            ) {
              sawPruned = true;
            } else {
              missing.push(id);
            }
          }
        }
      } else {
        for (const [key, entry] of state.readyEntries) {
          if (
            (target.kind === 'author' && entry.author === target.author) ||
            (target.kind === 'origin' && entry.origin === target.origin) ||
            (target.kind === 'txId' && entry.txId === target.txId)
          ) {
            targetKeys.add(key);
          }
        }
      }

      if (missing.length > 0) {
        return Object.freeze({
          missing: normalizeFrontiers(missing),
          status: 'missing-frontiers',
        });
      }
      if (sawPruned && state.shallowRootState !== null) {
        return Object.freeze({
          shallowRoot: state.shallowRootState,
          status: 'before-shallow-root',
        });
      }
      if (targetKeys.size === 0) {
        return Object.freeze({ status: 'empty' });
      }

      const materialized = materializeSubset(
        state.readyEntries,
        undefined,
        true
      );
      const targetRecords = materialized.appliedLog
        .filter((rec) => {
          const key = formatOpId(rec.entry.id);

          return (
            targetKeys.has(key) && !materialized.currentlyReverted.has(key)
          );
        })
        .reverse();

      if (targetRecords.length === 0) {
        return Object.freeze({ status: 'empty' });
      }

      const logIndexByOpKey = new Map<string, number>();
      const docStepsByLogIndex: Array<Readonly<{
        authoritative: boolean;
        steps: readonly V4Step[];
      }> | null> = materialized.appliedLog.map((rec, idx) => {
        logIndexByOpKey.set(formatOpId(rec.entry.id), idx);
        if (rec.appliedChange.empty) {
          return { authoritative: true, steps: [] };
        }
        const steps = getV4Steps(rec.appliedChange);

        return steps
          ? {
              authoritative: hasAuthoritativeV4Source(rec.appliedChange),
              steps: steps.filter((s) => s.op !== 'patch_record'),
            }
          : null;
      });

      let workingDoc: JsonEditorValue = state.currentDocument;
      const appliedDocSteps: V4Step[] = [];
      let appliedDocStepsAuthoritative = true;
      const appliedRecordSteps = [];
      const revertedOps: OpId[] = [];
      const skippedOps: OpId[] = [];

      const collectBridgeDocSteps = (
        rec: (typeof targetRecords)[number]
      ): Readonly<{ authoritative: boolean; steps: readonly V4Step[] }> => {
        const recIdx = logIndexByOpKey.get(formatOpId(rec.entry.id));

        if (recIdx !== undefined) {
          const out: V4Step[] = [];
          let complete = true;
          let authoritative = appliedDocStepsAuthoritative;

          for (let i = recIdx + 1; i < docStepsByLogIndex.length; i += 1) {
            const entry = docStepsByLogIndex[i];

            if (entry === null) {
              complete = false;
              break;
            }
            if (!entry.authoritative) authoritative = false;
            for (const s of entry.steps) out.push(s);
          }
          if (complete) {
            for (const s of appliedDocSteps) out.push(s);
            return { authoritative, steps: out };
          }
        }

        return {
          authoritative: false,
          steps: extractV4Between(rec.afterDoc, workingDoc, {
            isSetValued,
          }).filter((s) => s.op !== 'patch_record'),
        };
      };

      for (const rec of targetRecords) {
        if (rec.appliedChange.empty) {
          skippedOps.push(rec.entry.id);
          continue;
        }

        const rawInverse = rec.appliedChange.invert(rec.beforeDoc);
        const filteredInverse = filterConditionalRecordInverseSteps(
          rawInverse,
          rec.afterDoc,
          workingDoc
        );

        if (filteredInverse.empty) {
          skippedOps.push(rec.entry.id);
          continue;
        }

        const filteredRecordSteps = getV4RecordSteps(filteredInverse);
        const filteredDocSteps = (getV4Steps(filteredInverse) ?? []).filter(
          (s) => s.op !== 'patch_record'
        );
        const filteredPlainRecords = filteredInverse.toJSON().records;
        const filteredInverseAuthoritative =
          hasAuthoritativeV4Source(filteredInverse);
        const docOnlyInverse = buildV4Change(
          filteredDocSteps,
          filteredPlainRecords,
          filteredInverseAuthoritative
        );
        const bridge = collectBridgeDocSteps(rec);
        const bridgeChange =
          bridge.steps.length > 0
            ? createV4DocumentChange(bridge.steps, {
                authoritative: bridge.authoritative,
              })
            : DocumentChange.empty;

        let candidateDocPart = docOnlyInverse;

        if (!docOnlyInverse.empty && !bridgeChange.empty) {
          const rebased = rebaseOver(
            [bridgeChange],
            docOnlyInverse,
            rec.afterDoc,
            {
              ...SYNC_REBASE,
              ...(gridSpec ? { gridSpec } : {}),
              isSetValued,
            }
          );

          if (rebased.kind !== 'rebased') {
            const rawSteps = getV4Steps(docOnlyInverse) ?? [];
            const rawLiveness = evaluateStepLiveness(
              workingDoc,
              rawSteps,
              missingParentPolicy
            );

            if (!rawLiveness.ok) {
              return Object.freeze({
                missingParents: rawLiveness.missingParents,
                reason: rawLiveness.reason,
                status: 'blocked',
              });
            }
            if (
              missingParentPolicy === 'skip' &&
              rawLiveness.missingParents.length > 0
            ) {
              const rawRecords = docOnlyInverse.toJSON().records;

              if (
                rawLiveness.appliedSteps.length === 0 &&
                !rawRecords &&
                filteredRecordSteps.length === 0
              ) {
                skippedOps.push(rec.entry.id);
                continue;
              }
              if (rawLiveness.appliedSteps.length > 0 || rawRecords) {
                const survivingChange = buildV4Change(
                  rawLiveness.appliedSteps,
                  rawRecords,
                  filteredInverseAuthoritative
                );
                const reRebased = rebaseOver(
                  [bridgeChange],
                  survivingChange,
                  rec.afterDoc,
                  {
                    ...SYNC_REBASE,
                    ...(gridSpec ? { gridSpec } : {}),
                    isSetValued,
                  }
                );

                if (reRebased.kind !== 'rebased') {
                  return Object.freeze({
                    missingParents: rawLiveness.missingParents,
                    reason: 'rebase-conflict',
                    status: 'blocked',
                  });
                }
                candidateDocPart = reRebased.change;
              } else {
                candidateDocPart = DocumentChange.empty;
              }
            } else {
              return Object.freeze({
                missingParents: [],
                reason: 'rebase-conflict',
                status: 'blocked',
              });
            }
          } else {
            candidateDocPart = rebased.change;
          }
        }

        const candidateAuthoritative =
          (candidateDocPart.empty ||
            hasAuthoritativeV4Source(candidateDocPart)) &&
          filteredInverseAuthoritative;
        const candidateChange = buildV4Change(
          [
            ...(getV4Steps(candidateDocPart) ?? []).filter(
              (s) => s.op !== 'patch_record'
            ),
            ...filteredRecordSteps,
          ],
          candidateDocPart.toJSON().records,
          candidateAuthoritative
        );

        const candidateSteps = getV4Steps(candidateChange) ?? [];
        const deduped = deduplicateRestoredSteps(workingDoc, candidateSteps);

        if (!deduped.ok) {
          return Object.freeze({
            missingParents: deduped.conflictingIds,
            reason: deduped.reason,
            status: 'blocked',
          });
        }

        const liveness = evaluateStepLiveness(
          workingDoc,
          deduped.steps,
          missingParentPolicy
        );

        if (!liveness.ok) {
          return Object.freeze({
            missingParents: liveness.missingParents,
            reason: liveness.reason,
            status: 'blocked',
          });
        }

        const candidateRecords = candidateChange.toJSON().records;

        if (liveness.appliedSteps.length === 0 && !candidateRecords) {
          skippedOps.push(rec.entry.id);
          continue;
        }

        const stepChange = buildV4Change(
          liveness.appliedSteps,
          candidateRecords,
          candidateAuthoritative
        );

        if (stepChange.empty) {
          skippedOps.push(rec.entry.id);
          continue;
        }

        try {
          const nextWorking = stepChange.apply(workingDoc);

          validateDocument(nextWorking as EditorDocumentValue);
          workingDoc = nextWorking;
          if (!candidateAuthoritative) appliedDocStepsAuthoritative = false;
          for (const s of liveness.appliedSteps) {
            if (s.op !== 'patch_record') appliedDocSteps.push(s);
          }
          for (const rs of getV4RecordSteps(stepChange)) {
            appliedRecordSteps.push(rs);
          }
          revertedOps.push(rec.entry.id);
        } catch {
          return Object.freeze({
            missingParents: liveness.missingParents,
            reason:
              missingParentPolicy === 'skip'
                ? 'invalid-after-skip'
                : 'deleted-parent',
            status: 'blocked',
          });
        }
      }

      const netPlainRecords = diffPlainRecords(
        state.currentDocument,
        workingDoc,
        mutableRecordSets
      );
      const netSteps = [...appliedDocSteps, ...appliedRecordSteps];
      const netChange =
        netSteps.length > 0 || netPlainRecords !== undefined
          ? buildV4Change(
              netSteps,
              netPlainRecords,
              appliedDocStepsAuthoritative
            )
          : DocumentChange.empty;

      if (netChange.empty) {
        return Object.freeze({ status: 'empty' });
      }

      const normalizedReverted = normalizeFrontiers(revertedOps);
      const normalizedSkipped = normalizeFrontiers(skippedOps);

      if (revertOptions.dryRun === true) {
        return Object.freeze({
          change: netChange,
          document: cloneJson(workingDoc) as EditorDocumentValue,
          frontiers: state.currentFrontiers,
          revertedOps: normalizedReverted,
          skippedOps: normalizedSkipped,
          status: 'preview',
        });
      }

      const entry = commitInternal(netChange, {
        ...(revertOptions.revertAuthor !== undefined
          ? { author: revertOptions.revertAuthor }
          : {}),
        origin: revertOptions.revertOrigin ?? 'undo',
        reverts: normalizedReverted,
        ...(revertOptions.timestamp !== undefined
          ? { timestamp: revertOptions.timestamp }
          : {}),
        ...(revertOptions.txId !== undefined
          ? { txId: revertOptions.txId }
          : {}),
      });

      return Object.freeze({
        change: netChange,
        document: cloneJson(state.currentDocument),
        entry,
        frontiers: state.currentFrontiers,
        revertedOps: normalizedReverted,
        skippedOps: normalizedSkipped,
        status: 'applied',
      });
    },
  };

  return {
    blame: methods.blame,
    checkout: methods.checkout,
    diff: methods.diff,
    entries: methods.entries,
    filterConditionalRecordInverseSteps,
    maximalTipsOf,
    revert: methods.revert,
    validateCausalFrontiers,
  };
};
