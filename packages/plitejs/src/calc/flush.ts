import {
  getActiveTelemetrySink,
  TELEMETRY_WORK_COUNTER_INDEX,
} from '../telemetry/internal';
import { calcNodeKey, calcSheetKey, normalizeNodeRef } from './keys';
import {
  CYCLE_PROBE_ABORT,
  DYNAMIC_DEP_RESTART,
  type FieldSetReducerNode,
  type FormulaNode,
  type NodeDirtyState,
  type RangeReadNode,
  type RangeReducerNode,
  type ReducerEvalContext,
  evaluateFieldSetReducerNode,
  evaluateRangeReducerNode,
  isInternalFieldSetKey,
  isInternalRangeReadKey,
  isInternalRangeReducerKey,
  makeRangeSnapshot,
} from './reducer-eval';
import { computeTarjanSccs } from './tarjan';
import {
  CalcBudgetExceededError,
  type CalcCellRef,
  type CalcCycleInfo,
  type CalcCyclePolicy,
  type CalcEvalContext,
  type CalcFieldRef,
  type CalcFieldSetQuery,
  type CalcFlushResult,
  type CalcNodeKey,
  type CalcNodeRef,
  type CalcRangeReducer,
  type CalcRangeRef,
} from './types';

const DEFAULT_MAX_FIXED_POINT_ITERATIONS = 64;
const MIN_TOPOLOGY_ROUNDS = 128;

export type CalcFlushHost<TValue> = Readonly<{
  clearPendingDirty: () => void;
  cyclePolicy: CalcCyclePolicy<TValue> | undefined;
  dirtyQueue: Set<CalcNodeKey>;
  ensureFieldSetReducerNode: (
    query: CalcFieldSetQuery,
    reducer: CalcRangeReducer<TValue, unknown>
  ) => FieldSetReducerNode<TValue>;
  ensureRangeReadNode: (rawRange: CalcRangeRef) => RangeReadNode;
  ensureRangeReducerNode: (
    rawRange: CalcRangeRef,
    reducer: CalcRangeReducer<TValue, unknown>
  ) => RangeReducerNode<TValue>;
  evalCtx: ReducerEvalContext<TValue>;
  fieldSetReducers: Map<CalcNodeKey, FieldSetReducerNode<TValue>>;
  formulas: Map<CalcNodeKey, FormulaNode<TValue>>;
  getNodeChangedRevision: (key: CalcNodeKey) => number;
  isPendingDirty: () => boolean;
  listeners: ReadonlySet<(result: CalcFlushResult) => void>;
  markNodeDirty: (
    key: CalcNodeKey,
    state: Exclude<NodeDirtyState, 'clean'>
  ) => boolean;
  maxWork: number;
  notifyCellChange: (
    cell: CalcCellRef,
    cellKey: CalcNodeKey,
    forceFullRange: boolean
  ) => void;
  notifyFieldSetChange: (
    ref: CalcFieldRef,
    fieldKey: CalcNodeKey,
    forceFull: boolean
  ) => void;
  pendingPrevValues: Map<CalcNodeKey, TValue | undefined>;
  propagateDownstream: (startKeys: Iterable<CalcNodeKey>) => void;
  rangeReads: Map<CalcNodeKey, RangeReadNode>;
  rangeReducers: Map<CalcNodeKey, RangeReducerNode<TValue>>;
  recordPendingPrev: (key: CalcNodeKey, prev: TValue | undefined) => boolean;
  refsByKey: Map<CalcNodeKey, CalcNodeRef>;
  sheetFormulaKeys: Map<string, Set<CalcNodeKey>>;
  syncFormulaDependencies: (
    formula: FormulaNode<TValue>,
    nextDeps: Set<CalcNodeKey>
  ) => void;
}>;

const collectDynamicDeps = <TValue>(
  host: CalcFlushHost<TValue>,
  formula: FormulaNode<TValue>,
  dirtySet: ReadonlySet<CalcNodeKey>,
  abortOnDirty: boolean,
  sccForbidden: ReadonlySet<CalcNodeKey> | null,
  fixedPointValues: ReadonlyMap<CalcNodeKey, TValue | undefined> | null
): Readonly<{ deps: Set<CalcNodeKey>; value: TValue }> => {
  const recordedDeps = new Set<CalcNodeKey>(formula.staticDeps);

  const ctx: CalcEvalContext<TValue> = {
    read: (rawRef) => {
      const norm = normalizeNodeRef(rawRef);
      const depKey = calcNodeKey(norm);

      if (!host.refsByKey.has(depKey)) {
        host.refsByKey.set(depKey, norm);
      }
      recordedDeps.add(depKey);

      if (depKey === formula.key) {
        if (sccForbidden?.has(depKey)) throw CYCLE_PROBE_ABORT;
        if (fixedPointValues?.has(depKey)) {
          return fixedPointValues.get(depKey);
        }
        if (abortOnDirty) {
          host.syncFormulaDependencies(formula, recordedDeps);
          throw DYNAMIC_DEP_RESTART;
        }
      }

      if (sccForbidden?.has(depKey)) {
        throw CYCLE_PROBE_ABORT;
      }
      if (fixedPointValues?.has(depKey)) {
        return fixedPointValues.get(depKey);
      }
      if (abortOnDirty && dirtySet.has(depKey)) {
        host.syncFormulaDependencies(formula, recordedDeps);
        throw DYNAMIC_DEP_RESTART;
      }

      return host.evalCtx.getCurrentNodeValue(depKey);
    },
    readRange: (rawRange) => {
      const rs = host.ensureRangeReadNode(rawRange);

      recordedDeps.add(rs.key);

      return makeRangeSnapshot(
        host.evalCtx.occupancy,
        host.evalCtx.getCurrentNodeValue,
        rs.range,
        dirtySet,
        abortOnDirty,
        sccForbidden,
        fixedPointValues
      );
    },
    reduceFieldSet: (query, reducer) => {
      const fs = host.ensureFieldSetReducerNode(
        query,
        reducer as CalcRangeReducer<TValue, unknown>
      );

      recordedDeps.add(fs.key);

      if (sccForbidden?.has(fs.key)) throw CYCLE_PROBE_ABORT;
      if (fixedPointValues?.has(fs.key)) {
        return fixedPointValues.get(fs.key) as TValue;
      }
      if (abortOnDirty && dirtySet.has(fs.key)) {
        host.syncFormulaDependencies(formula, recordedDeps);
        throw DYNAMIC_DEP_RESTART;
      }

      return fs.value as TValue;
    },
    reduceRange: (rawRange, reducer) => {
      const rr = host.ensureRangeReducerNode(
        rawRange,
        reducer as CalcRangeReducer<TValue, unknown>
      );

      recordedDeps.add(rr.key);

      if (sccForbidden?.has(rr.key)) throw CYCLE_PROBE_ABORT;
      if (fixedPointValues?.has(rr.key)) {
        return fixedPointValues.get(rr.key) as TValue;
      }
      if (abortOnDirty && dirtySet.has(rr.key)) {
        host.syncFormulaDependencies(formula, recordedDeps);
        throw DYNAMIC_DEP_RESTART;
      }

      return rr.value as TValue;
    },
  };

  const value = formula.spec.compute(ctx);

  return { deps: recordedDeps, value };
};

const buildDirtySubgraphDeps = <TValue>(
  host: CalcFlushHost<TValue>,
  activeKeys: ReadonlySet<CalcNodeKey>
): Map<CalcNodeKey, Set<CalcNodeKey>> => {
  const depsMap = new Map<CalcNodeKey, Set<CalcNodeKey>>();

  for (const key of activeKeys) {
    const deps = new Set<CalcNodeKey>();
    const formula = host.formulas.get(key);

    if (formula) {
      for (const d of formula.deps) {
        if (activeKeys.has(d)) deps.add(d);
      }
      for (const d of formula.staticDeps) {
        if (activeKeys.has(d)) deps.add(d);
      }
    }

    const rr = host.rangeReducers.get(key);

    if (rr) {
      if (rr.chainParentKey && activeKeys.has(rr.chainParentKey)) {
        deps.add(rr.chainParentKey);
      }
      // Connect active dirty formula cells inside the range so self-inclusive or indirect
      // range cycles (e.g. `A5 = SUM(A1:A10)`) form an SCC in the dirty subgraph.
      const sk = calcSheetKey(rr.range.docId, rr.range.sheet);
      const sheetFormulas = host.sheetFormulaKeys.get(sk);

      if (sheetFormulas && sheetFormulas.size > 0) {
        if (sheetFormulas.size <= activeKeys.size) {
          for (const fk of sheetFormulas) {
            if (!activeKeys.has(fk)) continue;
            const fRef = host.refsByKey.get(fk);

            if (
              fRef?.kind === 'cell' &&
              fRef.row >= rr.spatialStrip.startRow &&
              fRef.row <= rr.spatialStrip.endRow &&
              fRef.col >= rr.spatialStrip.startCol &&
              fRef.col <= rr.spatialStrip.endCol
            ) {
              deps.add(fk);
            }
          }
        } else {
          host.evalCtx.occupancy.forEachInRange(
            rr.spatialStrip,
            (_r, _c, cellKey) => {
              if (activeKeys.has(cellKey)) deps.add(cellKey);
            }
          );
        }
      }
    }

    const fs = host.fieldSetReducers.get(key);

    if (fs) {
      const members = host.evalCtx.fieldSetIndex.get(fs.fieldSetKey);

      if (members) {
        for (const mk of members) {
          if (activeKeys.has(mk)) deps.add(mk);
        }
      }
    }

    depsMap.set(key, deps);
  }

  // Connect dirty formula cells inside a readRange to any active formula reading
  // that range so self-inclusive `readRange` cycles form an SCC.
  for (const key of activeKeys) {
    const formula = host.formulas.get(key);

    if (!formula) continue;
    for (const dep of formula.deps) {
      if (!isInternalRangeReadKey(dep)) continue;
      const rs = host.rangeReads.get(dep);

      if (!rs) continue;
      const sk = calcSheetKey(rs.range.docId, rs.range.sheet);
      const sheetFormulas = host.sheetFormulaKeys.get(sk);

      if (!sheetFormulas) continue;
      const fDeps = depsMap.get(key);

      if (!fDeps) continue;

      for (const fk of sheetFormulas) {
        if (!activeKeys.has(fk)) continue;
        const fRef = host.refsByKey.get(fk);

        if (
          fRef?.kind === 'cell' &&
          fRef.row >= rs.range.startRow &&
          fRef.row <= rs.range.endRow &&
          fRef.col >= rs.range.startCol &&
          fRef.col <= rs.range.endCol
        ) {
          fDeps.add(fk);
        }
      }
    }
  }

  return depsMap;
};

const evaluateCycleFallback = <TValue>(
  host: CalcFlushHost<TValue>,
  scc: readonly CalcNodeKey[],
  iterations: number,
  reason: 'cycle' | 'non-convergent',
  changedSet: Set<CalcNodeKey>
): void => {
  const rev = host.evalCtx.currentRevision();
  const formulaMembers = scc.filter((k) => host.formulas.has(k));
  const sortedRefs = Object.freeze(
    formulaMembers
      .map((k) => host.refsByKey.get(k))
      .filter((r): r is CalcNodeRef => r !== undefined)
  );
  const info: CalcCycleInfo = Object.freeze({
    iterations,
    nodes: sortedRefs,
    reason,
  });

  for (const key of scc) {
    const formula = host.formulas.get(key);

    if (formula) {
      const nextVal = host.cyclePolicy
        ? host.cyclePolicy.onCycle(info, formula.ref)
        : undefined;
      const valChanged =
        !formula.hasValue ||
        !host.evalCtx.equals(formula.value as TValue, nextVal as TValue);

      formula.value = nextVal;
      formula.hasValue = true;
      formula.cycleInfo = info;
      formula.dirty = 'clean';
      formula.verifiedRevision = rev;
      if (valChanged) {
        formula.changedRevision = rev;
        changedSet.add(key);
        if (formula.ref.kind === 'cell') {
          host.notifyCellChange(formula.ref, key, false);
        } else if (formula.ref.kind === 'field') {
          host.notifyFieldSetChange(formula.ref, key, false);
        }
        host.propagateDownstream([key]);
      }
      continue;
    }

    const rr = host.rangeReducers.get(key);

    if (rr) {
      rr.dirty = 'clean';
      rr.dirtyFull = true;
      rr.dirtyCells.clear();
      rr.verifiedRevision = rev;
      continue;
    }

    const fs = host.fieldSetReducers.get(key);

    if (fs) {
      fs.dirty = 'clean';
      fs.dirtyFull = true;
      fs.dirtyMembers.clear();
      fs.verifiedRevision = rev;
    }
  }
};

export const runGraphFlush = <TValue>(
  host: CalcFlushHost<TValue>
): CalcFlushResult => {
  const { dirtyQueue, evalCtx, formulas } = host;

  if (!host.isPendingDirty() && dirtyQueue.size === 0) {
    const activeCycles = [...formulas.values()]
      .filter((f) => f.cycleInfo !== null)
      .map((f) => f.ref);

    return Object.freeze({
      changed: Object.freeze([]),
      cycles: Object.freeze(activeCycles),
      revision: evalCtx.currentRevision(),
    });
  }

  const changedSet = new Set<CalcNodeKey>();
  let workCount = 0;
  const chargeWork = (units = 1): void => {
    workCount += units;
    const sink = getActiveTelemetrySink();

    if (sink !== null) {
      sink.countWorkByIndex(
        TELEMETRY_WORK_COUNTER_INDEX.calcEvaluations,
        units
      );
    }
    if (workCount > host.maxWork) {
      throw new CalcBudgetExceededError(host.maxWork);
    }
  };

  const maxTopologyRounds = Math.max(MIN_TOPOLOGY_ROUNDS, formulas.size + 64);
  let round = 0;

  while (dirtyQueue.size > 0) {
    round += 1;
    if (round > maxTopologyRounds) {
      // Force-resolve remaining dirty nodes as cycle errors if topology oscillates endlessly.
      const remaining = [...dirtyQueue].sort();

      dirtyQueue.clear();
      evaluateCycleFallback(
        host,
        remaining,
        round,
        'non-convergent',
        changedSet
      );
      break;
    }

    // Include every SCC peer of a dirty cycling formula so breaking a cycle re-evaluates the whole SCC.
    for (const key of [...dirtyQueue]) {
      const formula = formulas.get(key);

      if (formula?.cycleInfo) {
        for (const peerRef of formula.cycleInfo.nodes) {
          const peerKey = calcNodeKey(peerRef);

          if (formulas.has(peerKey) && !dirtyQueue.has(peerKey)) {
            host.markNodeDirty(peerKey, 'dirty');
          }
        }
      }
    }

    const activeKeys = new Set<CalcNodeKey>(dirtyQueue);
    const depsMap = buildDirtySubgraphDeps(host, activeKeys);
    const sccs = computeTarjanSccs([...activeKeys].sort(), (node) =>
      [...(depsMap.get(node) ?? [])].sort()
    );
    const rev = evalCtx.currentRevision();
    let restartTopology = false;

    for (const scc of sccs) {
      if (restartTopology) break;

      const [firstKey] = scc;

      if (firstKey === undefined) continue;
      const isCycle =
        scc.length > 1 ||
        (scc.length === 1 && (depsMap.get(firstKey)?.has(firstKey) ?? false));

      if (isCycle) {
        const sink = getActiveTelemetrySink();

        if (sink !== null) {
          sink.countWorkByIndex(TELEMETRY_WORK_COUNTER_INDEX.calcCycles, 1);
        }
      }
      if (!isCycle) {
        const key = firstKey;

        if (!dirtyQueue.has(key)) continue;

        if (isInternalRangeReducerKey(key)) {
          const rr = host.rangeReducers.get(key);

          dirtyQueue.delete(key);
          if (!rr) continue;
          chargeWork(1);
          if (
            evaluateRangeReducerNode(evalCtx, rr, host.pendingPrevValues, null)
          ) {
            host.propagateDownstream([key]);
          }
          continue;
        }

        if (isInternalFieldSetKey(key)) {
          const fs = host.fieldSetReducers.get(key);

          dirtyQueue.delete(key);
          if (!fs) continue;
          chargeWork(1);
          if (
            evaluateFieldSetReducerNode(
              evalCtx,
              fs,
              host.pendingPrevValues,
              null
            )
          ) {
            host.propagateDownstream([key]);
          }
          continue;
        }

        const formula = formulas.get(key);

        if (!formula) {
          dirtyQueue.delete(key);
          continue;
        }

        // Salsa early cutoff: if only `maybeDirty` and no recorded dependency changed since `verifiedRevision`
        if (
          formula.dirty === 'maybeDirty' &&
          formula.hasValue &&
          formula.cycleInfo === null
        ) {
          let anyDepChanged = false;

          for (const depKey of formula.deps) {
            if (
              host.getNodeChangedRevision(depKey) > formula.verifiedRevision
            ) {
              anyDepChanged = true;
              break;
            }
          }
          if (!anyDepChanged) {
            formula.dirty = 'clean';
            formula.verifiedRevision = rev;
            dirtyQueue.delete(key);
            continue;
          }
        }

        chargeWork(1);
        try {
          const { deps: nextDeps, value: nextValue } = collectDynamicDeps(
            host,
            formula,
            dirtyQueue,
            true,
            null,
            null
          );
          const prevVal = formula.hasValue ? formula.value : undefined;
          const prevCycle = formula.cycleInfo !== null;
          const valChanged =
            !formula.hasValue ||
            prevCycle ||
            !evalCtx.equals(formula.value as TValue, nextValue);

          host.syncFormulaDependencies(formula, nextDeps);
          if (valChanged) {
            const changedTwice = host.recordPendingPrev(key, prevVal);

            formula.value = nextValue;
            formula.hasValue = true;
            formula.cycleInfo = null;
            formula.dirty = 'clean';
            formula.verifiedRevision = rev;
            formula.changedRevision = rev;
            dirtyQueue.delete(key);
            changedSet.add(key);
            if (formula.ref.kind === 'cell') {
              host.notifyCellChange(formula.ref, key, changedTwice);
            } else if (formula.ref.kind === 'field') {
              host.notifyFieldSetChange(formula.ref, key, changedTwice);
            }
            host.propagateDownstream([key]);
          } else {
            formula.value = nextValue;
            formula.hasValue = true;
            formula.cycleInfo = null;
            formula.dirty = 'clean';
            formula.verifiedRevision = rev;
            dirtyQueue.delete(key);
          }
        } catch (error) {
          if (error === DYNAMIC_DEP_RESTART) {
            // Keep this formula in `dirtyQueue` and continue the current pass so
            // sibling formulas discover their dependencies in the same round.
            continue;
          }
          throw error;
        }
        continue;
      }

      const sccSet = new Set<CalcNodeKey>(scc);
      let brokeCycle = false;

      // Probe whether dynamic branch changes broke the cycle (e.g. `IF(flag, B, 1)` where `flag` flipped false).
      for (const key of scc) {
        const formula = formulas.get(key);

        if (!formula) continue;
        chargeWork(1);
        try {
          const { deps: nextDeps, value: nextValue } = collectDynamicDeps(
            host,
            formula,
            dirtyQueue,
            false,
            sccSet,
            null
          );
          // Completed without reading inside `sccSet`; this dynamic branch broke the cycle.
          const prevVal = formula.hasValue ? formula.value : undefined;

          host.syncFormulaDependencies(formula, nextDeps);
          const valChanged =
            !formula.hasValue ||
            formula.cycleInfo !== null ||
            !evalCtx.equals(formula.value as TValue, nextValue);

          if (valChanged) {
            const changedTwice = host.recordPendingPrev(key, prevVal);

            formula.value = nextValue;
            formula.hasValue = true;
            formula.cycleInfo = null;
            formula.dirty = 'clean';
            formula.verifiedRevision = rev;
            formula.changedRevision = rev;
            dirtyQueue.delete(key);
            changedSet.add(key);
            if (formula.ref.kind === 'cell') {
              host.notifyCellChange(formula.ref, key, changedTwice);
            } else if (formula.ref.kind === 'field') {
              host.notifyFieldSetChange(formula.ref, key, changedTwice);
            }
            host.propagateDownstream([key]);
          } else {
            formula.value = nextValue;
            formula.hasValue = true;
            formula.cycleInfo = null;
            formula.dirty = 'clean';
            formula.verifiedRevision = rev;
            dirtyQueue.delete(key);
          }
          brokeCycle = true;
        } catch (error) {
          if (error === CYCLE_PROBE_ABORT) {
            continue;
          }
          throw error;
        }
      }

      if (brokeCycle) {
        for (const key of scc) {
          if (dirtyQueue.has(key)) {
            host.markNodeDirty(key, 'dirty');
          }
        }
        restartTopology = true;
        break;
      }

      if (!host.cyclePolicy || host.cyclePolicy.mode === 'error') {
        for (const k of scc) dirtyQueue.delete(k);
        evaluateCycleFallback(host, scc, 0, 'cycle', changedSet);
        for (const dk of dirtyQueue) {
          if (!activeKeys.has(dk)) {
            restartTopology = true;
            break;
          }
        }
        continue;
      }

      // Deterministic Salsa-style bounded fixed-point iteration (`cycle.mode === 'fixed-point'`)
      const maxIterations = Math.max(
        1,
        host.cyclePolicy.maxIterations ?? DEFAULT_MAX_FIXED_POINT_ITERATIONS
      );
      const fpValues = new Map<CalcNodeKey, TValue | undefined>();

      for (const key of scc) {
        const formula = formulas.get(key);

        if (formula) {
          const initVal =
            typeof host.cyclePolicy.initialValue === 'function'
              ? (
                  host.cyclePolicy.initialValue as (node: CalcNodeRef) => TValue
                )(formula.ref)
              : host.cyclePolicy.initialValue;

          fpValues.set(key, initVal);
        }
      }

      let converged = false;
      let iterationsRun = 0;
      const latestDeps = new Map<CalcNodeKey, Set<CalcNodeKey>>();

      for (let iter = 1; iter <= maxIterations; iter += 1) {
        iterationsRun = iter;
        let allConverged = true;

        for (const key of scc) {
          const rr = host.rangeReducers.get(key);

          if (rr) {
            chargeWork(1);
            rr.dirtyFull = true;
            evaluateRangeReducerNode(
              evalCtx,
              rr,
              host.pendingPrevValues,
              fpValues
            );
            fpValues.set(key, rr.value);
            continue;
          }

          const fs = host.fieldSetReducers.get(key);

          if (fs) {
            chargeWork(1);
            fs.dirtyFull = true;
            evaluateFieldSetReducerNode(
              evalCtx,
              fs,
              host.pendingPrevValues,
              fpValues
            );
            fpValues.set(key, fs.value);
            continue;
          }

          const formula = formulas.get(key);

          if (!formula) continue;
          chargeWork(1);

          const prevIterVal = fpValues.get(key);
          const outsideDirty = new Set<CalcNodeKey>();

          for (const dk of dirtyQueue) {
            if (!sccSet.has(dk)) outsideDirty.add(dk);
          }

          try {
            const { deps, value } = collectDynamicDeps(
              host,
              formula,
              outsideDirty,
              true,
              null,
              fpValues
            );

            latestDeps.set(key, deps);
            fpValues.set(key, value);
            if (
              prevIterVal === undefined ||
              !evalCtx.equals(prevIterVal, value)
            ) {
              allConverged = false;
            }
          } catch (error) {
            if (error === DYNAMIC_DEP_RESTART) {
              restartTopology = true;
              break;
            }
            throw error;
          }
        }

        if (restartTopology) break;
        if (allConverged) {
          converged = true;
          break;
        }
      }

      if (restartTopology) break;

      for (const k of scc) dirtyQueue.delete(k);

      if (converged) {
        for (const key of scc) {
          const formula = formulas.get(key);

          if (!formula) continue;
          const deps = latestDeps.get(key);

          if (deps) host.syncFormulaDependencies(formula, deps);
          const nextVal = fpValues.get(key) as TValue;
          const prevVal = formula.hasValue ? formula.value : undefined;
          const valChanged =
            !formula.hasValue ||
            formula.cycleInfo !== null ||
            !evalCtx.equals(formula.value as TValue, nextVal);

          if (valChanged) {
            const changedTwice = host.recordPendingPrev(key, prevVal);

            formula.value = nextVal;
            formula.hasValue = true;
            formula.cycleInfo = null;
            formula.dirty = 'clean';
            formula.verifiedRevision = rev;
            formula.changedRevision = rev;
            changedSet.add(key);
            if (formula.ref.kind === 'cell') {
              host.notifyCellChange(formula.ref, key, changedTwice);
            } else if (formula.ref.kind === 'field') {
              host.notifyFieldSetChange(formula.ref, key, changedTwice);
            }
            host.propagateDownstream([key]);
          } else {
            formula.value = nextVal;
            formula.hasValue = true;
            formula.cycleInfo = null;
            formula.dirty = 'clean';
            formula.verifiedRevision = rev;
          }
        }
      } else {
        evaluateCycleFallback(
          host,
          scc,
          iterationsRun,
          'non-convergent',
          changedSet
        );
      }

      for (const dk of dirtyQueue) {
        if (!activeKeys.has(dk)) {
          restartTopology = true;
          break;
        }
      }
    }
  }

  host.clearPendingDirty();
  host.pendingPrevValues.clear();

  const changedRefs = Object.freeze(
    [...changedSet]
      .sort()
      .map((k) => host.refsByKey.get(k))
      .filter((r): r is CalcNodeRef => r !== undefined)
  );
  const activeCycleRefs = Object.freeze(
    [...formulas.values()]
      .filter((f) => f.cycleInfo !== null)
      .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
      .map((f) => f.ref)
  );
  const result: CalcFlushResult = Object.freeze({
    changed: changedRefs,
    cycles: activeCycleRefs,
    revision: evalCtx.currentRevision(),
  });

  if (changedRefs.length > 0 || activeCycleRefs.length > 0) {
    for (const listener of host.listeners) {
      listener(result);
    }
  }

  return result;
};
