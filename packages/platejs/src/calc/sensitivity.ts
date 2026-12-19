import { calcFieldSetKey, calcNodeKey } from './keys';
import { analyzeCalcDependencies } from './tarjan';
import type {
  CalcCellRef,
  CalcFieldRef,
  CalcFieldSetQuery,
  CalcFlushResult,
  CalcNodeKey,
  CalcNodeRef,
  CalcRangeRef,
  CalcSensitivityOptions,
} from './types';

export interface CalcSensitivityRecomputeHost {
  readonly fieldSetIndex: ReadonlyMap<string, ReadonlySet<CalcNodeKey>>;
  readonly fieldSetReducers: ReadonlyMap<
    CalcNodeKey,
    Readonly<{ query: CalcFieldSetQuery }>
  >;
  readonly formulas: ReadonlyMap<
    CalcNodeKey,
    Readonly<{
      deps: ReadonlySet<CalcNodeKey>;
      staticDeps: ReadonlySet<CalcNodeKey>;
    }>
  >;
  readonly inputs: ReadonlyMap<CalcNodeKey, unknown>;
  readonly occupancy: Readonly<{
    forEachInRange: (
      range: CalcRangeRef,
      visitor: (row: number, col: number, cellKey: CalcNodeKey) => void
    ) => void;
  }>;
  readonly rangeReads: ReadonlyMap<
    CalcNodeKey,
    Readonly<{ range: CalcRangeRef }>
  >;
  readonly rangeReducers: ReadonlyMap<
    CalcNodeKey,
    Readonly<{ range: CalcRangeRef }>
  >;
  readonly refsByKey: ReadonlyMap<CalcNodeKey, CalcNodeRef>;
}

/** Encapsulates optional monotonic sensitivity tracking for a `CalcGraph`. */
export const createCalcSensitivityTracker = <TLabel>(
  sensitivityConfig: CalcSensitivityOptions<TLabel> | undefined,
  host: CalcSensitivityRecomputeHost
) => {
  const sensEquals: (left: TLabel, right: TLabel) => boolean =
    sensitivityConfig?.lattice.equals ?? Object.is;
  const normalizeSens = (label: TLabel): TLabel =>
    sensitivityConfig?.lattice.normalize
      ? sensitivityConfig.lattice.normalize(label)
      : label;

  const inputSensitivities = new Map<CalcNodeKey, TLabel>();
  const computedSensitivities = new Map<CalcNodeKey, TLabel>();
  const labeledCellRefs = new Map<CalcNodeKey, CalcCellRef>();
  const labeledFieldRefs = new Map<CalcNodeKey, CalcFieldRef>();
  let dirty = false;

  const recompute = (): CalcNodeRef[] => {
    if (!sensitivityConfig) return [];
    const changed = recomputeCalcSensitivities({
      ...host,
      computedSensitivities,
      inputSensitivities,
      labeledCellRefs,
      labeledFieldRefs,
      normalizeSens,
      sensEquals,
      sensitivityConfig,
    });

    dirty = false;

    return changed;
  };

  return {
    clear: (): void => {
      inputSensitivities.clear();
      computedSensitivities.clear();
      labeledCellRefs.clear();
      labeledFieldRefs.clear();
      dirty = false;
    },
    deleteKey: (key: CalcNodeKey): void => {
      inputSensitivities.delete(key);
      computedSensitivities.delete(key);
      labeledCellRefs.delete(key);
      labeledFieldRefs.delete(key);
    },
    enabled: sensitivityConfig !== undefined,
    finishFlush: (
      base: CalcFlushResult,
      hadWork: boolean,
      listeners: ReadonlySet<(result: CalcFlushResult) => void>
    ): CalcFlushResult => {
      if (!sensitivityConfig) return base;
      if (!hadWork && base.changed.length === 0) return base;

      const sensChanged = recompute();

      if (sensChanged.length === 0) return base;

      const mergedByKey = new Map<string, CalcNodeRef>();

      for (const ref of base.changed) mergedByKey.set(calcNodeKey(ref), ref);
      for (const ref of sensChanged) mergedByKey.set(calcNodeKey(ref), ref);

      const enriched: CalcFlushResult = Object.freeze({
        changed: Object.freeze(
          [...mergedByKey.entries()]
            .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
            .map(([, ref]) => ref)
        ),
        cycles: base.cycles,
        revision: base.revision,
      });

      if (base.changed.length === 0 && listeners.size > 0) {
        for (const listener of [...listeners]) {
          listener(enriched);
        }
      }

      return enriched;
    },
    getLabel: (key: CalcNodeKey): TLabel | undefined => {
      if (!sensitivityConfig) return undefined;

      return (
        computedSensitivities.get(key) ??
        inputSensitivities.get(key) ??
        sensitivityConfig.lattice.bottom
      );
    },
    hasInput: (key: CalcNodeKey): boolean => inputSensitivities.has(key),
    isDirty: (): boolean => dirty,
    markDirty: (): void => {
      if (sensitivityConfig) dirty = true;
    },
    setInputLabel: (
      ref: CalcNodeRef,
      key: CalcNodeKey,
      label: TLabel | undefined
    ): boolean => {
      if (label === undefined) {
        if (!inputSensitivities.delete(key)) return false;
        labeledCellRefs.delete(key);
        labeledFieldRefs.delete(key);
      } else {
        const normalized = normalizeSens(label);
        const prev = inputSensitivities.get(key);

        if (prev !== undefined && sensEquals(prev, normalized)) return false;
        inputSensitivities.set(key, normalized);
        if (ref.kind === 'cell') {
          labeledCellRefs.set(key, ref);
        } else if (ref.kind === 'field') {
          labeledFieldRefs.set(key, ref);
        }
      }
      dirty = true;

      return true;
    },
  };
};

interface CalcSensitivityRecomputeState<
  TLabel,
> extends CalcSensitivityRecomputeHost {
  readonly computedSensitivities: Map<CalcNodeKey, TLabel>;
  readonly inputSensitivities: ReadonlyMap<CalcNodeKey, TLabel>;
  readonly labeledCellRefs: ReadonlyMap<CalcNodeKey, CalcCellRef>;
  readonly labeledFieldRefs: ReadonlyMap<CalcNodeKey, CalcFieldRef>;
  readonly normalizeSens: (label: TLabel) => TLabel;
  readonly sensEquals: (a: TLabel, b: TLabel) => boolean;
  readonly sensitivityConfig: CalcSensitivityOptions<TLabel>;
}

const recomputeCalcSensitivities = <TLabel>(
  host: CalcSensitivityRecomputeState<TLabel>
): CalcNodeRef[] => {
  const {
    computedSensitivities,
    fieldSetIndex,
    fieldSetReducers,
    formulas,
    inputSensitivities,
    inputs,
    labeledCellRefs,
    labeledFieldRefs,
    normalizeSens,
    occupancy,
    rangeReads,
    rangeReducers,
    refsByKey,
    sensEquals,
    sensitivityConfig,
  } = host;
  const { declassify, lattice } = sensitivityConfig;
  const sensCyclePolicy = sensitivityConfig.cyclePolicy ?? 'fail-closed';
  const cycleTop = lattice.top ?? lattice.bottom;

  const allKeys = new Set<CalcNodeKey>();

  for (const k of inputs.keys()) allKeys.add(k);
  for (const k of inputSensitivities.keys()) allKeys.add(k);
  for (const k of formulas.keys()) allKeys.add(k);
  for (const k of rangeReads.keys()) allKeys.add(k);
  for (const k of rangeReducers.keys()) allKeys.add(k);
  for (const k of fieldSetReducers.keys()) allKeys.add(k);

  const edges = new Map<CalcNodeKey, Set<CalcNodeKey>>();
  const seeds = new Map<CalcNodeKey, TLabel>();
  const severed = new Set<CalcNodeKey>();

  const collectRangeMemberKeys = (range: CalcRangeRef): Set<CalcNodeKey> => {
    const members = new Set<CalcNodeKey>();

    occupancy.forEachInRange(range, (_row, _col, cellKey) => {
      members.add(cellKey);
    });
    for (const [cellKey, cellRef] of labeledCellRefs) {
      if (
        cellRef.docId === range.docId &&
        cellRef.sheet === range.sheet &&
        cellRef.row >= range.startRow &&
        cellRef.row <= range.endRow &&
        cellRef.col >= range.startCol &&
        cellRef.col <= range.endCol
      ) {
        members.add(cellKey);
      }
    }

    return members;
  };

  const collectFieldSetMemberKeys = (
    query: CalcFieldSetQuery
  ): Set<CalcNodeKey> => {
    const members = new Set<CalcNodeKey>();
    const fsk = calcFieldSetKey(query);
    const indexed = fieldSetIndex.get(fsk);

    if (indexed) {
      for (const k of indexed) members.add(k);
    }
    for (const [fieldKey, fieldRef] of labeledFieldRefs) {
      if (
        fieldRef.docId === query.docId &&
        fieldRef.recordSet === query.recordSet &&
        fieldRef.field === query.field
      ) {
        members.add(fieldKey);
      }
    }

    return members;
  };

  for (const key of allKeys) {
    let seed = inputSensitivities.get(key) ?? lattice.bottom;
    const ref = refsByKey.get(key);

    if (declassify && ref) {
      const decision = declassify(ref);

      if (decision) {
        seed = normalizeSens(decision.label);
        if (decision.sever !== false) {
          severed.add(key);
          seeds.set(key, seed);
          edges.set(key, new Set());
          continue;
        }
      }
    }
    seeds.set(key, seed);

    const depSet = new Set<CalcNodeKey>();
    const formula = formulas.get(key);

    if (formula) {
      for (const dep of formula.deps) {
        if (allKeys.has(dep)) depSet.add(dep);
      }
      for (const dep of formula.staticDeps) {
        if (allKeys.has(dep)) depSet.add(dep);
      }
    } else {
      const rr = rangeReads.get(key);

      if (rr) {
        for (const member of collectRangeMemberKeys(rr.range)) {
          if (allKeys.has(member)) depSet.add(member);
        }
      } else {
        const rred = rangeReducers.get(key);

        if (rred) {
          for (const member of collectRangeMemberKeys(rred.range)) {
            if (allKeys.has(member)) depSet.add(member);
          }
        } else {
          const fsr = fieldSetReducers.get(key);

          if (fsr) {
            for (const member of collectFieldSetMemberKeys(fsr.query)) {
              if (allKeys.has(member)) depSet.add(member);
            }
          }
        }
      }
    }

    edges.set(key, depSet);
  }

  const analysis = analyzeCalcDependencies([...allKeys], edges);
  const nextLabels = new Map<CalcNodeKey, TLabel>();

  for (const k of analysis.topoOrder) {
    if (analysis.cycleNodes.has(k)) continue;
    let label = seeds.get(k) ?? lattice.bottom;

    if (!severed.has(k)) {
      const deps = edges.get(k);

      if (deps) {
        for (const dep of deps) {
          label = lattice.join(
            label,
            nextLabels.get(dep) ?? seeds.get(dep) ?? lattice.bottom
          );
        }
      }
    }
    nextLabels.set(k, label);
  }

  for (const cycle of analysis.cycles) {
    const cycleSet = new Set<string>(cycle);
    let sccLabel = lattice.bottom;

    for (const k of cycle) {
      sccLabel = lattice.join(sccLabel, seeds.get(k) ?? lattice.bottom);
      const deps = edges.get(k);

      if (deps) {
        for (const dep of deps) {
          if (cycleSet.has(dep)) continue;
          sccLabel = lattice.join(
            sccLabel,
            nextLabels.get(dep) ?? seeds.get(dep) ?? lattice.bottom
          );
        }
      }
    }
    if (sensCyclePolicy === 'fail-closed') {
      sccLabel = lattice.join(sccLabel, cycleTop);
    }
    for (const rawKey of cycle) {
      nextLabels.set(rawKey, sccLabel);
    }
  }

  if (analysis.cycles.length > 0) {
    for (const k of analysis.topoOrder) {
      if (analysis.cycleNodes.has(k) || severed.has(k)) continue;
      let label = seeds.get(k) ?? lattice.bottom;
      const deps = edges.get(k);

      if (deps) {
        for (const dep of deps) {
          label = lattice.join(label, nextLabels.get(dep) ?? lattice.bottom);
        }
      }
      nextLabels.set(k, label);
    }
  }

  const changedSensRefs: CalcNodeRef[] = [];

  for (const [k, nextLabel] of nextLabels) {
    const prevLabel = computedSensitivities.get(k);

    if (prevLabel === undefined || !sensEquals(prevLabel, nextLabel)) {
      computedSensitivities.set(k, nextLabel);
      const ref = refsByKey.get(k);

      if (ref) changedSensRefs.push(ref);
    }
  }
  for (const k of [...computedSensitivities.keys()]) {
    if (!nextLabels.has(k)) {
      computedSensitivities.delete(k);
    }
  }

  return changedSensRefs;
};
