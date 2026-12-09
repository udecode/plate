import {
  getAttachedTelemetrySink,
  registerTelemetryHost,
  runTelemetrySyncSpan,
} from '../telemetry/internal';
import { TelemetryOp } from '../telemetry/types';
import { type CalcFlushHost, runGraphFlush } from './flush';
import {
  calcFieldSetKey,
  calcNodeKey,
  calcSheetKey,
  normalizeNodeRef,
  normalizeRangeRef,
} from './keys';
import { CalcSheetOccupancy, CalcSpatialRangeIndex } from './range-index';
import {
  type FieldSetReducerNode,
  type FormulaNode,
  type NodeDirtyState,
  type RangeReadNode,
  type RangeReducerNode,
  type ReducerEvalContext,
  fieldSetReducerKey,
  rangeReadKey,
  rangeReducerKey,
} from './reducer-eval';
import { createCalcSensitivityTracker } from './sensitivity';
import type {
  CalcCellRef,
  CalcCycleInfo,
  CalcFieldRef,
  CalcFieldSetQuery,
  CalcFlushResult,
  CalcFormulaSpec,
  CalcGraph,
  CalcGraphOptions,
  CalcNodeKey,
  CalcNodeRef,
  CalcRangeReducer,
  CalcRangeRef,
} from './types';

const DEFAULT_MAX_WORK = 1_000_000;

/**
 * Create a pure-TS range-compressed incremental calculation graph (`CalcGraph`).
 * Supports `cell`, `field`, `range`, and `custom` nodes, 2D spatial + prefix-chained
 * range compression, chunked binary segment trees and exact invertible reducers,
 * Salsa early cutoff, iterative Tarjan SCC / bounded fixed-point cycle recovery,
 * and cross-doc invalidation.
 */
export const createCalcGraph = <TValue, TLabel = unknown>(
  options: CalcGraphOptions<TValue, TLabel> = {}
): CalcGraph<TValue, TLabel> => {
  const equals: (left: TValue, right: TValue) => boolean =
    options.equals ?? Object.is;
  const maxWork = options.maxWork ?? DEFAULT_MAX_WORK;
  const cyclePolicy = options.cycle;

  let currentRevision = 0;
  let batchDepth = 0;
  let pendingDirty = false;
  let nextReducerObjId = 1;

  const reducerIds = new WeakMap<object, string>();
  const getReducerId = (reducer: CalcRangeReducer<TValue, unknown>): string => {
    if (reducer.id) return `id:${reducer.id}`;
    let existing = reducerIds.get(reducer);

    if (!existing) {
      existing = `obj:${nextReducerObjId}`;
      nextReducerObjId += 1;
      reducerIds.set(reducer, existing);
    }

    return existing;
  };

  const refsByKey = new Map<CalcNodeKey, CalcNodeRef>();
  const inputs = new Map<CalcNodeKey, TValue>();
  const inputChangedRevision = new Map<CalcNodeKey, number>();
  const pendingPrevValues = new Map<CalcNodeKey, TValue | undefined>();
  const recordPendingPrev = (
    key: CalcNodeKey,
    prev: TValue | undefined
  ): boolean => {
    if (pendingPrevValues.has(key)) return true;
    pendingPrevValues.set(key, prev);

    return false;
  };
  const formulas = new Map<CalcNodeKey, FormulaNode<TValue>>();
  const rangeReducers = new Map<CalcNodeKey, RangeReducerNode<TValue>>();
  const rangeReads = new Map<CalcNodeKey, RangeReadNode>();
  const fieldSetReducers = new Map<CalcNodeKey, FieldSetReducerNode<TValue>>();
  const fieldSetIndex = new Map<string, Set<CalcNodeKey>>();
  const fieldSetSubscribers = new Map<string, Set<CalcNodeKey>>();
  const reverseDeps = new Map<CalcNodeKey, Set<CalcNodeKey>>();
  const docOwnedKeys = new Map<string, Set<CalcNodeKey>>();
  const sheetFormulaKeys = new Map<string, Set<CalcNodeKey>>();
  const listeners = new Set<(result: CalcFlushResult) => void>();

  const occupancy = new CalcSheetOccupancy();
  const spatialRanges = new CalcSpatialRangeIndex();
  const dirtyQueue = new Set<CalcNodeKey>();
  const sensitivity = createCalcSensitivityTracker(options.sensitivity, {
    fieldSetIndex,
    fieldSetReducers,
    formulas,
    inputs,
    occupancy,
    rangeReads,
    rangeReducers,
    refsByKey,
  });

  const trackDocKey = (docId: string | undefined, key: CalcNodeKey): void => {
    if (docId === undefined) return;
    let bucket = docOwnedKeys.get(docId);

    if (!bucket) {
      bucket = new Set();
      docOwnedKeys.set(docId, bucket);
    }
    bucket.add(key);
  };

  const untrackDocKey = (docId: string | undefined, key: CalcNodeKey): void => {
    if (docId === undefined) return;
    const bucket = docOwnedKeys.get(docId);

    if (bucket) {
      bucket.delete(key);
      if (bucket.size === 0) docOwnedKeys.delete(docId);
    }
  };

  const addReverseEdge = (
    depKey: CalcNodeKey,
    dependentKey: CalcNodeKey
  ): void => {
    let set = reverseDeps.get(depKey);

    if (!set) {
      set = new Set();
      reverseDeps.set(depKey, set);
    }
    set.add(dependentKey);
  };

  const removeReverseEdge = (
    depKey: CalcNodeKey,
    dependentKey: CalcNodeKey
  ): void => {
    const set = reverseDeps.get(depKey);

    if (set) {
      set.delete(dependentKey);
      if (set.size === 0) reverseDeps.delete(depKey);
    }
  };

  const getCurrentNodeValue = (key: CalcNodeKey): TValue | undefined => {
    const formula = formulas.get(key);

    if (formula) return formula.value;
    if (inputs.has(key)) return inputs.get(key);
    const rr = rangeReducers.get(key);

    if (rr) return rr.value;
    const fs = fieldSetReducers.get(key);

    if (fs) return fs.value;

    return undefined;
  };

  const getNodeChangedRevision = (key: CalcNodeKey): number => {
    const formula = formulas.get(key);

    if (formula) return formula.changedRevision;
    const rr = rangeReducers.get(key);

    if (rr) return rr.changedRevision;
    const rs = rangeReads.get(key);

    if (rs) return rs.changedRevision;
    const fs = fieldSetReducers.get(key);

    if (fs) return fs.changedRevision;

    return inputChangedRevision.get(key) ?? 0;
  };

  const markNodeDirty = (
    key: CalcNodeKey,
    state: Exclude<NodeDirtyState, 'clean'>
  ): boolean => {
    const formula = formulas.get(key);

    if (formula) {
      if (formula.dirty === 'dirty') return false;
      if (formula.dirty === 'maybeDirty' && state === 'maybeDirty') {
        return false;
      }
      formula.dirty = state;
      dirtyQueue.add(key);
      pendingDirty = true;

      return true;
    }

    const rr = rangeReducers.get(key);

    if (rr) {
      if (rr.dirty === 'dirty') return false;
      if (rr.dirty === 'maybeDirty' && state === 'maybeDirty') return false;
      rr.dirty = state;
      dirtyQueue.add(key);
      pendingDirty = true;

      return true;
    }

    const fs = fieldSetReducers.get(key);

    if (fs) {
      if (fs.dirty === 'dirty') return false;
      if (fs.dirty === 'maybeDirty' && state === 'maybeDirty') return false;
      fs.dirty = state;
      dirtyQueue.add(key);
      pendingDirty = true;

      return true;
    }

    return false;
  };

  const propagateDownstream = (startKeys: Iterable<CalcNodeKey>): void => {
    const queue: Array<readonly [CalcNodeKey, 'dirty' | 'maybeDirty']> = [];

    for (const key of startKeys) {
      const direct = reverseDeps.get(key);

      if (direct) {
        for (const dep of direct) {
          queue.push([dep, 'dirty']);
        }
      }
    }

    let head = 0;

    while (head < queue.length) {
      const entry = queue[head];

      head += 1;
      if (!entry) continue;
      const [currentKey, nextState] = entry;

      if (!markNodeDirty(currentKey, nextState)) continue;

      const downstream = reverseDeps.get(currentKey);

      if (downstream) {
        for (const dep of downstream) {
          queue.push([dep, 'maybeDirty']);
        }
      }
    }
  };

  const notifyCellChange = (
    cell: CalcCellRef,
    cellKey: CalcNodeKey,
    forceFullRange: boolean
  ): void => {
    const covering = spatialRanges.findCovering(cell);
    const touchedRangeReadKeys: CalcNodeKey[] = [];

    for (const rk of covering) {
      const rr = rangeReducers.get(rk);

      if (rr) {
        if (forceFullRange) {
          rr.dirtyFull = true;
        } else {
          rr.dirtyCells.add(cellKey);
        }
        markNodeDirty(rk, 'dirty');
        propagateDownstream([rk]);
        continue;
      }

      const rs = rangeReads.get(rk);

      if (rs) {
        rs.changedRevision = currentRevision;
        touchedRangeReadKeys.push(rk);
      }
    }

    if (touchedRangeReadKeys.length > 0) {
      propagateDownstream(touchedRangeReadKeys);
    }
  };

  const notifyFieldSetChange = (
    ref: CalcFieldRef,
    fieldKey: CalcNodeKey,
    forceFull: boolean
  ): void => {
    const fsk = calcFieldSetKey({
      docId: ref.docId,
      field: ref.field,
      recordSet: ref.recordSet,
    });
    const subs = fieldSetSubscribers.get(fsk);

    if (!subs) return;

    for (const fsNodeKey of subs) {
      const fs = fieldSetReducers.get(fsNodeKey);

      if (!fs) continue;
      if (forceFull) fs.dirtyFull = true;
      else fs.dirtyMembers.add(fieldKey);
      markNodeDirty(fsNodeKey, 'dirty');
      propagateDownstream([fsNodeKey]);
    }
  };

  const ensureRangeReadNode = (rawRange: CalcRangeRef): RangeReadNode => {
    const range = normalizeRangeRef(rawRange);
    const rk = rangeReadKey(range);
    let existing = rangeReads.get(rk);

    if (!existing) {
      existing = {
        changedRevision: currentRevision,
        key: rk,
        range,
      };
      rangeReads.set(rk, existing);
      spatialRanges.add({
        chainParentKey: null,
        key: rk,
        range,
        sheetKey: calcSheetKey(range.docId, range.sheet),
        spatialStrip: range,
      });
    }

    return existing;
  };

  const ensureRangeReducerNode = (
    rawRange: CalcRangeRef,
    reducer: CalcRangeReducer<TValue, unknown>
  ): RangeReducerNode<TValue> => {
    const range = normalizeRangeRef(rawRange);
    const reducerId = getReducerId(reducer);
    const rk = rangeReducerKey(range, reducerId);
    const existing = rangeReducers.get(rk);

    if (existing) return existing;

    // Prefix range chaining (HyperFormula-style): when `combine` is available and a
    // vertical or horizontal prefix range already exists, chain off it so N cumulative
    // prefix ranges build in O(N) edges and O(1) spatial entries.
    let chainParentKey: string | null = null;
    let spatialStrip: CalcRangeRef = range;

    if (reducer.combine) {
      if (range.endRow > range.startRow) {
        const prefixRange = normalizeRangeRef({
          ...range,
          endRow: range.endRow - 1,
        });
        const candidateKey = rangeReducerKey(prefixRange, reducerId);

        if (rangeReducers.has(candidateKey)) {
          chainParentKey = candidateKey;
          spatialStrip = normalizeRangeRef({
            ...range,
            startRow: range.endRow,
          });
        }
      }
      if (chainParentKey === null && range.endCol > range.startCol) {
        const prefixRange = normalizeRangeRef({
          ...range,
          endCol: range.endCol - 1,
        });
        const candidateKey = rangeReducerKey(prefixRange, reducerId);

        if (rangeReducers.has(candidateKey)) {
          chainParentKey = candidateKey;
          spatialStrip = normalizeRangeRef({
            ...range,
            startCol: range.endCol,
          });
        }
      }
    }

    const node: RangeReducerNode<TValue> = {
      acc: reducer.empty(),
      chainParentKey,
      changedRevision: 0,
      dirty: 'dirty',
      dirtyCells: new Set(),
      dirtyFull: true,
      hasValue: false,
      key: rk,
      range,
      reducer,
      reducerId,
      spatialStrip,
      tree: null,
      value: undefined,
      verifiedRevision: -1,
    };

    rangeReducers.set(rk, node);
    spatialRanges.add({
      chainParentKey,
      key: rk,
      range,
      sheetKey: calcSheetKey(range.docId, range.sheet),
      spatialStrip,
    });
    if (chainParentKey !== null) {
      addReverseEdge(chainParentKey, rk);
    }
    dirtyQueue.add(rk);
    pendingDirty = true;

    return node;
  };

  const ensureFieldSetReducerNode = (
    query: CalcFieldSetQuery,
    reducer: CalcRangeReducer<TValue, unknown>
  ): FieldSetReducerNode<TValue> => {
    const reducerId = getReducerId(reducer);
    const fk = fieldSetReducerKey(query, reducerId);
    const existing = fieldSetReducers.get(fk);

    if (existing) return existing;

    const fsk = calcFieldSetKey(query);
    const node: FieldSetReducerNode<TValue> = {
      acc: reducer.empty(),
      changedRevision: 0,
      dirty: 'dirty',
      dirtyFull: true,
      dirtyMembers: new Set(),
      fieldSetKey: fsk,
      hasValue: false,
      key: fk,
      query,
      reducer,
      reducerId,
      value: undefined,
      verifiedRevision: -1,
    };

    fieldSetReducers.set(fk, node);
    let subs = fieldSetSubscribers.get(fsk);

    if (!subs) {
      subs = new Set();
      fieldSetSubscribers.set(fsk, subs);
    }
    subs.add(fk);
    dirtyQueue.add(fk);
    pendingDirty = true;

    return node;
  };

  const syncFormulaDependencies = (
    formula: FormulaNode<TValue>,
    nextDeps: Set<CalcNodeKey>
  ): void => {
    for (const oldDep of formula.deps) {
      if (!nextDeps.has(oldDep)) {
        removeReverseEdge(oldDep, formula.key);
      }
    }
    for (const newDep of nextDeps) {
      if (!formula.deps.has(newDep)) {
        addReverseEdge(newDep, formula.key);
      }
    }
    formula.deps = nextDeps;
  };

  const evalCtx: ReducerEvalContext<TValue> = {
    currentRevision: () => currentRevision,
    equals,
    fieldSetIndex,
    getCurrentNodeValue,
    occupancy,
    rangeReducers,
    refsByKey,
  };

  const flushHost: CalcFlushHost<TValue> = {
    clearPendingDirty: () => {
      pendingDirty = false;
    },
    cyclePolicy,
    dirtyQueue,
    ensureFieldSetReducerNode,
    ensureRangeReadNode,
    ensureRangeReducerNode,
    evalCtx,
    fieldSetReducers,
    formulas,
    getNodeChangedRevision,
    isPendingDirty: () => pendingDirty,
    listeners,
    markNodeDirty,
    maxWork,
    notifyCellChange,
    notifyFieldSetChange,
    pendingPrevValues,
    propagateDownstream,
    rangeReads,
    rangeReducers,
    recordPendingPrev,
    refsByKey,
    sheetFormulaKeys,
    syncFormulaDependencies,
  };

  const removeExistingFormula = (key: CalcNodeKey): void => {
    const existing = formulas.get(key);

    if (!existing) return;
    for (const dep of existing.deps) {
      removeReverseEdge(dep, key);
    }
    formulas.delete(key);
    dirtyQueue.delete(key);
    if (existing.ref.kind === 'cell') {
      const sk = calcSheetKey(existing.ref.docId, existing.ref.sheet);
      const set = sheetFormulaKeys.get(sk);

      if (set) {
        set.delete(key);
        if (set.size === 0) sheetFormulaKeys.delete(sk);
      }
    }
  };

  const setInput = (rawRef: CalcNodeRef, value: TValue): void => {
    if (rawRef.kind === 'range') {
      throw new TypeError('CalcGraph.setInput does not accept a "range" ref.');
    }

    const ref = normalizeNodeRef(rawRef);
    const key = calcNodeKey(ref);
    const hadInput = inputs.has(key);
    const hadFormula = formulas.has(key);

    if (hadInput && !hadFormula && equals(inputs.get(key) as TValue, value)) {
      return;
    }

    const prevVal = hadInput
      ? inputs.get(key)
      : formulas.get(key)?.hasValue
        ? formulas.get(key)?.value
        : undefined;

    recordPendingPrev(key, prevVal);
    currentRevision += 1;
    refsByKey.set(key, ref);
    trackDocKey(ref.docId, key);

    if (hadFormula) {
      removeExistingFormula(key);
    }

    inputs.set(key, value);
    inputChangedRevision.set(key, currentRevision);

    if (ref.kind === 'cell') {
      occupancy.set(ref, key);
      notifyCellChange(ref, key, false);
    } else if (ref.kind === 'field') {
      const fsk = calcFieldSetKey({
        docId: ref.docId,
        field: ref.field,
        recordSet: ref.recordSet,
      });
      let members = fieldSetIndex.get(fsk);

      if (!members) {
        members = new Set();
        fieldSetIndex.set(fsk, members);
      }
      members.add(key);
      notifyFieldSetChange(ref, key, false);
    }

    propagateDownstream([key]);
    pendingDirty = true;
    sensitivity.markDirty();
  };

  const setFormula = (
    rawRef: CalcNodeRef,
    spec: CalcFormulaSpec<TValue>
  ): void => {
    if (rawRef.kind === 'range') {
      throw new TypeError(
        'CalcGraph.setFormula does not accept a "range" ref.'
      );
    }

    const ref = normalizeNodeRef(rawRef);
    const key = calcNodeKey(ref);

    currentRevision += 1;
    refsByKey.set(key, ref);
    trackDocKey(ref.docId, key);

    if (inputs.has(key)) {
      recordPendingPrev(key, inputs.get(key));
      inputs.delete(key);
      inputChangedRevision.delete(key);
    }

    const existing = formulas.get(key);
    const staticDeps = new Set<CalcNodeKey>();

    if (spec.deps) {
      for (const depRef of spec.deps) {
        const normDep = normalizeNodeRef(depRef);

        if (normDep.kind === 'range') {
          const rs = ensureRangeReadNode(normDep);

          staticDeps.add(rs.key);
        } else {
          const depKey = calcNodeKey(normDep);

          if (!refsByKey.has(depKey)) refsByKey.set(depKey, normDep);
          staticDeps.add(depKey);
        }
      }
    }

    if (existing) {
      const nextDeps = new Set(staticDeps);

      syncFormulaDependencies(existing, nextDeps);
      existing.spec = spec;
      existing.staticDeps = staticDeps;
      existing.dirty = 'dirty';
      dirtyQueue.add(key);
    } else {
      const formula: FormulaNode<TValue> = {
        changedRevision: 0,
        cycleInfo: null,
        deps: new Set(staticDeps),
        dirty: 'dirty',
        hasValue: false,
        key,
        ref,
        spec,
        staticDeps,
        value: undefined,
        verifiedRevision: -1,
      };

      for (const depKey of staticDeps) {
        addReverseEdge(depKey, key);
      }
      formulas.set(key, formula);
      dirtyQueue.add(key);

      if (ref.kind === 'cell') {
        occupancy.set(ref, key);
        const sk = calcSheetKey(ref.docId, ref.sheet);
        let set = sheetFormulaKeys.get(sk);

        if (!set) {
          set = new Set();
          sheetFormulaKeys.set(sk, set);
        }
        set.add(key);
      } else if (ref.kind === 'field') {
        const fsk = calcFieldSetKey({
          docId: ref.docId,
          field: ref.field,
          recordSet: ref.recordSet,
        });
        let members = fieldSetIndex.get(fsk);

        if (!members) {
          members = new Set();
          fieldSetIndex.set(fsk, members);
        }
        members.add(key);
      }
    }

    if (ref.kind === 'cell') {
      notifyCellChange(ref, key, false);
    } else if (ref.kind === 'field') {
      notifyFieldSetChange(ref, key, false);
    }
    propagateDownstream([key]);
    pendingDirty = true;
    sensitivity.markDirty();
  };

  const setInputSensitivity = (
    rawRef: CalcNodeRef,
    label: TLabel | undefined
  ): void => {
    if (rawRef.kind === 'range') {
      throw new TypeError(
        'CalcGraph.setInputSensitivity does not accept a "range" ref.'
      );
    }
    if (!sensitivity.enabled) {
      throw new Error(
        'CalcGraph.setInputSensitivity requires options.sensitivity to be configured.'
      );
    }

    const ref = normalizeNodeRef(rawRef);
    const key = calcNodeKey(ref);

    refsByKey.set(key, ref);
    trackDocKey(ref.docId, key);
    if (!sensitivity.setInputLabel(ref, key, label)) return;
    currentRevision += 1;
    pendingDirty = true;
  };

  const removeNode = (rawRef: CalcNodeRef): boolean => {
    const ref = normalizeNodeRef(rawRef);
    const key = calcNodeKey(ref);
    const existed =
      inputs.has(key) || formulas.has(key) || sensitivity.hasInput(key);

    if (!existed) return false;

    const prevVal = inputs.has(key)
      ? inputs.get(key)
      : formulas.get(key)?.hasValue
        ? formulas.get(key)?.value
        : undefined;

    recordPendingPrev(key, prevVal);
    currentRevision += 1;
    inputs.delete(key);
    sensitivity.deleteKey(key);
    inputChangedRevision.set(key, currentRevision);
    removeExistingFormula(key);
    untrackDocKey(ref.docId, key);

    if (ref.kind === 'cell') {
      occupancy.delete(ref);
      notifyCellChange(ref, key, false);
    } else if (ref.kind === 'field') {
      const fsk = calcFieldSetKey({
        docId: ref.docId,
        field: ref.field,
        recordSet: ref.recordSet,
      });
      const members = fieldSetIndex.get(fsk);

      if (members) {
        members.delete(key);
        if (members.size === 0) fieldSetIndex.delete(fsk);
      }
      notifyFieldSetChange(ref, key, false);
    }

    propagateDownstream([key]);
    pendingDirty = true;
    sensitivity.markDirty();

    return true;
  };

  const invalidate = (rawRef: CalcNodeRef): void =>
    runTelemetrySyncSpan(
      getAttachedTelemetrySink(graph),
      TelemetryOp.CalcInvalidate,
      () => {
        const ref = normalizeNodeRef(rawRef);
        const key = calcNodeKey(ref);

        currentRevision += 1;
        if (formulas.has(key)) {
          markNodeDirty(key, 'dirty');
        } else {
          inputChangedRevision.set(key, currentRevision);
        }
        if (ref.kind === 'cell') {
          notifyCellChange(ref, key, true);
        } else if (ref.kind === 'field') {
          notifyFieldSetChange(ref, key, true);
        }
        propagateDownstream([key]);
        pendingDirty = true;
      }
    );

  const clearDoc = (docId: string): void => {
    const keys = docOwnedKeys.get(docId);

    if (!keys || keys.size === 0) return;

    for (const key of [...keys]) {
      const ref = refsByKey.get(key);

      if (ref) removeNode(ref);
    }
    docOwnedKeys.delete(docId);
  };

  const clear = (): void => {
    currentRevision += 1;
    inputs.clear();
    inputChangedRevision.clear();
    pendingPrevValues.clear();
    formulas.clear();
    rangeReducers.clear();
    rangeReads.clear();
    fieldSetReducers.clear();
    fieldSetIndex.clear();
    fieldSetSubscribers.clear();
    reverseDeps.clear();
    refsByKey.clear();
    docOwnedKeys.clear();
    sheetFormulaKeys.clear();
    occupancy.clear();
    spatialRanges.clear();
    dirtyQueue.clear();
    sensitivity.clear();
    pendingDirty = false;
  };

  const batch = <TResult>(fn: () => TResult): TResult => {
    batchDepth += 1;
    try {
      return fn();
    } finally {
      batchDepth -= 1;
    }
  };

  const flush = (): CalcFlushResult =>
    runTelemetrySyncSpan(
      getAttachedTelemetrySink(graph),
      TelemetryOp.CalcFlush,
      () => {
        const hadWork =
          pendingDirty || dirtyQueue.size > 0 || sensitivity.isDirty();
        const base = runGraphFlush(flushHost);

        return sensitivity.finishFlush(base, hadWork, listeners);
      }
    );

  const get = (rawRef: CalcNodeRef): TValue | undefined => {
    if (
      batchDepth === 0 &&
      (pendingDirty || dirtyQueue.size > 0 || sensitivity.isDirty())
    ) {
      flush();
    }

    const key = calcNodeKey(normalizeNodeRef(rawRef));

    return getCurrentNodeValue(key);
  };

  const getSensitivity = (rawRef: CalcNodeRef): TLabel | undefined => {
    if (!sensitivity.enabled) return undefined;
    if (
      batchDepth === 0 &&
      (pendingDirty || dirtyQueue.size > 0 || sensitivity.isDirty())
    ) {
      flush();
    }

    return sensitivity.getLabel(calcNodeKey(normalizeNodeRef(rawRef)));
  };

  const getDependencies = (rawRef: CalcNodeRef): readonly CalcNodeRef[] => {
    if (batchDepth === 0 && (pendingDirty || dirtyQueue.size > 0)) {
      flush();
    }
    const key = calcNodeKey(normalizeNodeRef(rawRef));
    const formula = formulas.get(key);

    if (!formula) return Object.freeze([]);
    const out: CalcNodeRef[] = [];

    for (const depKey of formula.deps) {
      const ref =
        refsByKey.get(depKey) ??
        rangeReads.get(depKey)?.range ??
        rangeReducers.get(depKey)?.range;

      if (ref) out.push(ref);
    }

    return Object.freeze(out);
  };

  const has = (rawRef: CalcNodeRef): boolean => {
    const key = calcNodeKey(normalizeNodeRef(rawRef));

    return inputs.has(key) || formulas.has(key);
  };

  const getCycleInfo = (rawRef: CalcNodeRef): CalcCycleInfo | null => {
    if (batchDepth === 0 && (pendingDirty || dirtyQueue.size > 0)) {
      runGraphFlush(flushHost);
    }

    const key = calcNodeKey(normalizeNodeRef(rawRef));

    return formulas.get(key)?.cycleInfo ?? null;
  };

  const cycleNodes = (): readonly CalcNodeRef[] => {
    if (batchDepth === 0 && (pendingDirty || dirtyQueue.size > 0)) {
      runGraphFlush(flushHost);
    }

    return Object.freeze(
      [...formulas.values()]
        .filter((f) => f.cycleInfo !== null)
        .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
        .map((f) => f.ref)
    );
  };

  const subscribe = (
    listener: (result: CalcFlushResult) => void
  ): (() => void) => {
    listeners.add(listener);

    return () => {
      listeners.delete(listener);
    };
  };

  const graph: CalcGraph<TValue, TLabel> = Object.freeze({
    batch,
    clear,
    clearDoc,
    cycleNodes,
    flush,
    get,
    getCycleInfo,
    getDependencies,
    getSensitivity,
    has,
    invalidate,
    removeNode,
    revision: () => currentRevision,
    setFormula,
    setInput,
    setInputSensitivity,
    subscribe,
  });

  registerTelemetryHost(graph);

  return graph;
};
