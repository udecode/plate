import { normalizeRangeRef } from './keys';
import { type CalcSheetOccupancy, ChunkedMonoidTree } from './range-index';
import type {
  CalcCycleInfo,
  CalcFieldSetQuery,
  CalcFormulaSpec,
  CalcNodeKey,
  CalcNodeRef,
  CalcRangeEntry,
  CalcRangeReducer,
  CalcRangeRef,
  CalcRangeSnapshot,
} from './types';

const RANGE_CHUNK_SIZE = 64;

export const DYNAMIC_DEP_RESTART = new Error('calc.dynamicDepRestart');
export const CYCLE_PROBE_ABORT = new Error('calc.cycleProbeAbort');

export type NodeDirtyState = 'clean' | 'dirty' | 'maybeDirty';

export type FormulaNode<TValue> = {
  changedRevision: number;
  cycleInfo: CalcCycleInfo | null;
  deps: Set<CalcNodeKey>;
  dirty: NodeDirtyState;
  hasValue: boolean;
  key: CalcNodeKey;
  ref: CalcNodeRef;
  spec: CalcFormulaSpec<TValue>;
  staticDeps: Set<CalcNodeKey>;
  value: TValue | undefined;
  verifiedRevision: number;
};

export type RangeReducerNode<TValue> = {
  acc: unknown;
  chainParentKey: string | null;
  changedRevision: number;
  dirty: NodeDirtyState;
  dirtyCells: Set<CalcNodeKey>;
  dirtyFull: boolean;
  hasValue: boolean;
  key: CalcNodeKey;
  range: CalcRangeRef;
  reducer: CalcRangeReducer<TValue, unknown>;
  reducerId: string;
  spatialStrip: CalcRangeRef;
  tree: ChunkedMonoidTree<unknown> | null;
  value: TValue | undefined;
  verifiedRevision: number;
};

export type FieldSetReducerNode<TValue> = {
  acc: unknown;
  changedRevision: number;
  dirty: NodeDirtyState;
  dirtyFull: boolean;
  dirtyMembers: Set<CalcNodeKey>;
  fieldSetKey: string;
  hasValue: boolean;
  key: CalcNodeKey;
  query: CalcFieldSetQuery;
  reducer: CalcRangeReducer<TValue, unknown>;
  reducerId: string;
  value: TValue | undefined;
  verifiedRevision: number;
};

export type RangeReadNode = {
  changedRevision: number;
  key: CalcNodeKey;
  range: CalcRangeRef;
};

export const isInternalRangeReducerKey = (key: string): boolean =>
  key.startsWith('["$rr",');
export const isInternalRangeReadKey = (key: string): boolean =>
  key.startsWith('["$rs",');
export const isInternalFieldSetKey = (key: string): boolean =>
  key.startsWith('["$fs",');

export const rangeReducerKey = (
  range: CalcRangeRef,
  reducerId: string
): string =>
  JSON.stringify([
    '$rr',
    range.docId ?? null,
    range.sheet,
    range.startRow,
    range.startCol,
    range.endRow,
    range.endCol,
    reducerId,
  ]);

export const rangeReadKey = (range: CalcRangeRef): string =>
  JSON.stringify([
    '$rs',
    range.docId ?? null,
    range.sheet,
    range.startRow,
    range.startCol,
    range.endRow,
    range.endCol,
  ]);

export const fieldSetReducerKey = (
  query: CalcFieldSetQuery,
  reducerId: string
): string =>
  JSON.stringify([
    '$fs',
    query.docId ?? null,
    query.recordSet,
    query.field,
    reducerId,
  ]);

export type ReducerEvalContext<TValue> = Readonly<{
  currentRevision: () => number;
  equals: (left: TValue, right: TValue) => boolean;
  fieldSetIndex: ReadonlyMap<string, ReadonlySet<CalcNodeKey>>;
  getCurrentNodeValue: (key: CalcNodeKey) => TValue | undefined;
  occupancy: CalcSheetOccupancy;
  rangeReducers: ReadonlyMap<CalcNodeKey, RangeReducerNode<TValue>>;
  refsByKey: ReadonlyMap<CalcNodeKey, CalcNodeRef>;
}>;

export const evaluateRangeReducerNode = <TValue>(
  ctx: ReducerEvalContext<TValue>,
  node: RangeReducerNode<TValue>,
  prevSnapshot: ReadonlyMap<CalcNodeKey, TValue | undefined>,
  overrideNextSnapshot: ReadonlyMap<CalcNodeKey, TValue | undefined> | null
): boolean => {
  const { range, reducer } = node;
  const finalize = (acc: unknown): TValue =>
    reducer.finalize ? reducer.finalize(acc) : (acc as TValue);

  const foldStrip = (strip: CalcRangeRef): unknown => {
    let acc = reducer.empty();

    ctx.occupancy.forEachInRange(strip, (_r, _c, cellKey) => {
      const val = overrideNextSnapshot?.has(cellKey)
        ? overrideNextSnapshot.get(cellKey)
        : ctx.getCurrentNodeValue(cellKey);

      if (val !== undefined) {
        acc = reducer.fold(acc, val);
      }
    });

    return acc;
  };

  let nextAcc: unknown;

  // Path 1: Prefix-chained range (`parentAcc ⊕ tailStripAcc`)
  if (node.chainParentKey !== null && reducer.combine) {
    const parent = ctx.rangeReducers.get(node.chainParentKey);

    if (parent) {
      const tailAcc = foldStrip(node.spatialStrip);

      nextAcc = reducer.combine(parent.acc, tailAcc);
    } else {
      nextAcc = foldStrip(range);
    }
  } else if (
    // Path 2: O(1) exact invertible delta update
    !node.dirtyFull &&
    node.hasValue &&
    reducer.exactUpdate === true &&
    typeof reducer.update === 'function' &&
    node.dirtyCells.size > 0
  ) {
    let candidate: unknown = node.acc;
    let ok = true;

    for (const cellKey of node.dirtyCells) {
      const prevVal = prevSnapshot.has(cellKey)
        ? prevSnapshot.get(cellKey)
        : ctx.getCurrentNodeValue(cellKey);
      const nextVal = overrideNextSnapshot?.has(cellKey)
        ? overrideNextSnapshot.get(cellKey)
        : ctx.getCurrentNodeValue(cellKey);
      const updated = reducer.update(candidate, prevVal, nextVal);

      if (updated === undefined) {
        ok = false;
        break;
      }
      candidate = updated;
    }

    nextAcc = ok ? candidate : foldStrip(range);
  } else if (reducer.combine) {
    // Path 3: Chunked binary segment tree (`O(chunk + log chunks)` per cell edit)
    const height = range.endRow - range.startRow + 1;
    const width = range.endCol - range.startCol + 1;
    const axis: 'col' | 'row' = height >= width ? 'row' : 'col';
    const startOffset = axis === 'row' ? range.startRow : range.startCol;
    const spanLength = axis === 'row' ? height : width;
    const maxEnd = axis === 'row' ? range.endRow : range.endCol;

    if (!node.tree || node.dirtyFull) {
      const tree = new ChunkedMonoidTree<unknown>(
        axis,
        startOffset,
        spanLength,
        RANGE_CHUNK_SIZE
      );
      const chunkAccs = new Map<number, unknown>();

      ctx.occupancy.forEachInRange(range, (r, c, cellKey) => {
        const val = overrideNextSnapshot?.has(cellKey)
          ? overrideNextSnapshot.get(cellKey)
          : ctx.getCurrentNodeValue(cellKey);

        if (val === undefined) return;
        const chunkIdx = tree.chunkIndexFor(axis === 'row' ? r : c);
        const prevChunk = chunkAccs.has(chunkIdx)
          ? chunkAccs.get(chunkIdx)
          : reducer.empty();

        chunkAccs.set(chunkIdx, reducer.fold(prevChunk, val));
      });
      for (const [chunkIdx, acc] of chunkAccs) {
        tree.setLeaf(chunkIdx, acc);
      }
      tree.buildAll(reducer.combine);
      node.tree = tree;
    } else {
      const { tree } = node;
      const dirtyChunks = new Set<number>();

      for (const cellKey of node.dirtyCells) {
        const ref = ctx.refsByKey.get(cellKey);

        if (ref?.kind === 'cell') {
          dirtyChunks.add(
            tree.chunkIndexFor(axis === 'row' ? ref.row : ref.col)
          );
        }
      }
      for (const chunkIdx of dirtyChunks) {
        const [cStart, cEnd] = tree.chunkBounds(chunkIdx, maxEnd);
        const chunkRange: CalcRangeRef =
          axis === 'row'
            ? { ...range, endRow: cEnd, startRow: cStart }
            : { ...range, endCol: cEnd, startCol: cStart };
        let hasAny = false;
        let acc = reducer.empty();

        ctx.occupancy.forEachInRange(chunkRange, (_r, _c, cellKey) => {
          const val = overrideNextSnapshot?.has(cellKey)
            ? overrideNextSnapshot.get(cellKey)
            : ctx.getCurrentNodeValue(cellKey);

          if (val !== undefined) {
            hasAny = true;
            acc = reducer.fold(acc, val);
          }
        });
        tree.updateLeaf(chunkIdx, hasAny ? acc : undefined, reducer.combine);
      }
    }
    nextAcc = node.tree.root(reducer.empty);
  } else {
    // Path 4: General non-monoid full fold over occupied cells
    nextAcc = foldStrip(range);
  }

  const nextValue = finalize(nextAcc);
  const changed =
    !node.hasValue || !ctx.equals(node.value as TValue, nextValue);
  const rev = ctx.currentRevision();

  node.acc = nextAcc;
  node.value = nextValue;
  node.hasValue = true;
  node.dirty = 'clean';
  node.dirtyFull = false;
  node.dirtyCells.clear();
  node.verifiedRevision = rev;
  if (changed) {
    node.changedRevision = rev;
  }

  return changed;
};

export const evaluateFieldSetReducerNode = <TValue>(
  ctx: ReducerEvalContext<TValue>,
  node: FieldSetReducerNode<TValue>,
  prevSnapshot: ReadonlyMap<CalcNodeKey, TValue | undefined>,
  overrideNextSnapshot: ReadonlyMap<CalcNodeKey, TValue | undefined> | null
): boolean => {
  const { reducer } = node;
  const finalize = (acc: unknown): TValue =>
    reducer.finalize ? reducer.finalize(acc) : (acc as TValue);

  const foldAll = (): unknown => {
    let acc = reducer.empty();
    const members = ctx.fieldSetIndex.get(node.fieldSetKey);

    if (members) {
      const sorted = [...members].sort();

      for (const memberKey of sorted) {
        const val = overrideNextSnapshot?.has(memberKey)
          ? overrideNextSnapshot.get(memberKey)
          : ctx.getCurrentNodeValue(memberKey);

        if (val !== undefined) {
          acc = reducer.fold(acc, val);
        }
      }
    }

    return acc;
  };

  let nextAcc: unknown;

  if (
    !node.dirtyFull &&
    node.hasValue &&
    reducer.exactUpdate === true &&
    typeof reducer.update === 'function' &&
    node.dirtyMembers.size > 0
  ) {
    let candidate: unknown = node.acc;
    let ok = true;

    for (const memberKey of node.dirtyMembers) {
      const prevVal = prevSnapshot.has(memberKey)
        ? prevSnapshot.get(memberKey)
        : ctx.getCurrentNodeValue(memberKey);
      const nextVal = overrideNextSnapshot?.has(memberKey)
        ? overrideNextSnapshot.get(memberKey)
        : ctx.getCurrentNodeValue(memberKey);
      const updated = reducer.update(candidate, prevVal, nextVal);

      if (updated === undefined) {
        ok = false;
        break;
      }
      candidate = updated;
    }
    nextAcc = ok ? candidate : foldAll();
  } else {
    nextAcc = foldAll();
  }

  const nextValue = finalize(nextAcc);
  const changed =
    !node.hasValue || !ctx.equals(node.value as TValue, nextValue);
  const rev = ctx.currentRevision();

  node.acc = nextAcc;
  node.value = nextValue;
  node.hasValue = true;
  node.dirty = 'clean';
  node.dirtyFull = false;
  node.dirtyMembers.clear();
  node.verifiedRevision = rev;
  if (changed) {
    node.changedRevision = rev;
  }

  return changed;
};

export const makeRangeSnapshot = <TValue>(
  occupancy: CalcSheetOccupancy,
  getCurrentNodeValue: (key: CalcNodeKey) => TValue | undefined,
  rawRange: CalcRangeRef,
  dirtySet: ReadonlySet<CalcNodeKey>,
  abortOnDirty: boolean,
  sccForbidden: ReadonlySet<CalcNodeKey> | null,
  fixedPointValues: ReadonlyMap<CalcNodeKey, TValue | undefined> | null
): CalcRangeSnapshot<TValue> => {
  const range = normalizeRangeRef(rawRange);
  const entriesList: Array<CalcRangeEntry<TValue>> = [];
  const byCoord = new Map<string, TValue>();

  occupancy.forEachInRange(range, (r, c, cellKey) => {
    if (sccForbidden?.has(cellKey)) throw CYCLE_PROBE_ABORT;
    if (abortOnDirty && dirtySet.has(cellKey)) throw DYNAMIC_DEP_RESTART;

    const val = fixedPointValues?.has(cellKey)
      ? fixedPointValues.get(cellKey)
      : getCurrentNodeValue(cellKey);

    if (val !== undefined) {
      entriesList.push(Object.freeze({ col: c, row: r, value: val }));
      byCoord.set(`${r}:${c}`, val);
    }
  });

  const frozenEntries = Object.freeze(entriesList);

  return Object.freeze({
    endCol: range.endCol,
    endRow: range.endRow,
    entries: () => frozenEntries,
    get: (row: number, col: number) => byCoord.get(`${row}:${col}`),
    startCol: range.startCol,
    startRow: range.startRow,
  });
};
