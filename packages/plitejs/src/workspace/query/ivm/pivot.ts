import type { EditorJsonValue } from '../../../interfaces/json';
import { compareCodePoints } from '../../shape-filter';
import { WorkspaceQueryError } from '../errors';
import type {
  PivotAxisNode,
  PivotCell,
  PivotQueryResult,
  QuerySortSpec,
} from '../types';
import {
  createMetricAccumulatorBucket,
  type IvmAggregateMetricSpec,
  type MetricAccumulatorBucket,
} from './aggregate';
import { type IvmWorkCounter, OrderStatBTree } from './btree';
import {
  compareGroupKeyValues,
  compareOrderByValues,
  encodeCompoundKey,
  encodeTypedValueKey,
  jsonDeepEqual,
} from './values';
import type { ZSetDelta } from './zset';

const ROOT_AXIS_KEY = 'p:root';

export type IvmPivotOptions<TRow> = Readonly<{
  aggregates: ReadonlyArray<IvmAggregateMetricSpec<TRow>>;
  columnLimit: number;
  columnOffset: number;
  columnOrderBy: ReadonlyArray<Required<QuerySortSpec>>;
  columns: ReadonlyArray<(row: TRow) => EditorJsonValue | undefined>;
  columnSubtotals: boolean;
  counter?: IvmWorkCounter;
  maxCells: number;
  rowLimit: number;
  rowOffset: number;
  rowOrderBy: ReadonlyArray<Required<QuerySortSpec>>;
  rows: ReadonlyArray<(row: TRow) => EditorJsonValue | undefined>;
  rowSubtotals: boolean;
}>;

type IvmPivotStepResult = Readonly<{
  changed: boolean;
  data: PivotQueryResult;
  totalCount: number;
}>;

export type IvmPivotOperator<TRow> = Readonly<{
  reset: () => IvmPivotStepResult;
  snapshot: () => IvmPivotStepResult;
  step: (delta: ZSetDelta<TRow>) => IvmPivotStepResult;
}>;

interface AxisSortEntry {
  count: number;
  key: string;
  metrics: Readonly<Record<string, EditorJsonValue | null>>;
  ownRawValue: EditorJsonValue | undefined;
}

interface AxisNodeState<TRow> {
  childrenTree: OrderStatBTree<AxisSortEntry>;
  inParentTree: boolean;
  marginal: MetricAccumulatorBucket<TRow>;
  node: PivotAxisNode;
  ownRawValue: EditorJsonValue | undefined;
  parent: AxisNodeState<TRow> | null;
  sortEntry: AxisSortEntry | null;
  visibleSubtreeCount: number;
}

interface CellState<TRow> {
  bucket: MetricAccumulatorBucket<TRow>;
  cached: PivotCell | null;
}

const createAxisSortComparator =
  (
    orderBy: ReadonlyArray<Required<QuerySortSpec>>
  ): ((left: AxisSortEntry, right: AxisSortEntry) => number) =>
  (left, right) => {
    for (const term of orderBy) {
      let cmp = 0;

      if (term.field === 'key') {
        cmp = compareGroupKeyValues(left.ownRawValue, right.ownRawValue);
        if (term.direction === 'desc') cmp = -cmp;
      } else if (term.field === 'count') {
        cmp = left.count < right.count ? -1 : left.count > right.count ? 1 : 0;
        if (term.direction === 'desc') cmp = -cmp;
      } else {
        const lv = left.metrics[term.field];
        const rv = right.metrics[term.field];

        cmp = compareOrderByValues(
          lv === undefined ? { present: false } : { present: true, value: lv },
          rv === undefined ? { present: false } : { present: true, value: rv },
          term.direction,
          term.nulls
        );
      }
      if (cmp !== 0) return cmp;
    }

    const keyCmp = compareGroupKeyValues(left.ownRawValue, right.ownRawValue);

    if (keyCmp !== 0) return keyCmp;

    return compareCodePoints(left.key, right.key);
  };

const encodeAxisKey = (encodedParts: readonly string[]): string =>
  `p:${JSON.stringify(encodedParts)}`;

const createGrandTotalNode = (): PivotAxisNode =>
  Object.freeze({
    depth: 0,
    isGrandTotal: true,
    isSubtotal: false,
    key: ROOT_AXIS_KEY,
    missingMask: 0,
    parentKey: null,
    path: Object.freeze([]),
  });

/**
 * Hierarchical 2D pivot axis maintaining per-parent `OrderStatBTree` sibling ordering
 * so edits update marginal totals in `O(log M)` and re-rank siblings in `O(log siblings)`
 * without moving descendants.
 */
class PivotAxisHierarchy<TRow> {
  private readonly aggregates: ReadonlyArray<IvmAggregateMetricSpec<TRow>>;
  private readonly compareEntry: (a: AxisSortEntry, b: AxisSortEntry) => number;
  private readonly counter: IvmWorkCounter | undefined;
  private readonly dimCount: number;
  private readonly grandTotalNode: PivotAxisNode = createGrandTotalNode();
  private readonly nodesByKey = new Map<string, AxisNodeState<TRow>>();
  private readonly rootChildrenTree: OrderStatBTree<AxisSortEntry>;
  private readonly subtotals: boolean;
  private rootVisibleChildrenCount = 0;
  private totalRecords = 0;

  constructor(
    dimCount: number,
    subtotals: boolean,
    orderBy: ReadonlyArray<Required<QuerySortSpec>>,
    aggregates: ReadonlyArray<IvmAggregateMetricSpec<TRow>>,
    counter?: IvmWorkCounter
  ) {
    this.dimCount = dimCount;
    this.subtotals = subtotals;
    this.aggregates = aggregates;
    this.counter = counter;
    this.compareEntry = createAxisSortComparator(orderBy);
    this.rootChildrenTree = new OrderStatBTree(this.compareEntry, counter);
  }

  clear(): void {
    this.nodesByKey.clear();
    this.rootChildrenTree.clear();
    this.rootVisibleChildrenCount = 0;
    this.totalRecords = 0;
  }

  private isNodeVisible(depth: number): boolean {
    if (depth === this.dimCount) return true;

    return this.subtotals;
  }

  private adjustAncestorCounts(
    parent: AxisNodeState<TRow> | null,
    delta: number
  ): void {
    if (delta === 0) return;
    let cur = parent;

    while (cur !== null) {
      cur.visibleSubtreeCount += delta;
      cur = cur.parent;
    }
    this.rootVisibleChildrenCount += delta;
  }

  private ensureNode(
    depth: number,
    key: string,
    parent: AxisNodeState<TRow> | null,
    rawPrefix: ReadonlyArray<EditorJsonValue | undefined>
  ): AxisNodeState<TRow> {
    const existing = this.nodesByKey.get(key);

    if (existing !== undefined) return existing;

    let missingMask = 0;
    const path: Array<EditorJsonValue | null> = [];

    for (let i = 0; i < depth; i += 1) {
      const val = rawPrefix[i];

      if (val === undefined) {
        missingMask |= 1 << i;
        path.push(null);
      } else {
        path.push(val);
      }
    }

    const isLeaf = depth === this.dimCount;
    const node: PivotAxisNode = Object.freeze({
      depth,
      isGrandTotal: false,
      isSubtotal: !isLeaf,
      key,
      missingMask,
      parentKey: parent !== null ? parent.node.key : null,
      path: Object.freeze(path),
    });

    const selfVisible = this.isNodeVisible(depth) ? 1 : 0;
    const state: AxisNodeState<TRow> = {
      childrenTree: new OrderStatBTree(this.compareEntry, this.counter),
      inParentTree: false,
      marginal: createMetricAccumulatorBucket(this.aggregates, this.counter),
      node,
      ownRawValue: rawPrefix[depth - 1],
      parent,
      sortEntry: null,
      visibleSubtreeCount: selfVisible,
    };

    this.nodesByKey.set(key, state);
    if (selfVisible !== 0) {
      this.adjustAncestorCounts(parent, selfVisible);
    }

    return state;
  }

  /**
   * Applies one row delta to this axis and returns the active axis keys
   * (visible prefix keys + grand total when enabled) that participate in 2D cells.
   */
  applyRow(
    rawValues: ReadonlyArray<EditorJsonValue | undefined>,
    row: TRow,
    weight: number,
    touchedNodes: Set<AxisNodeState<TRow>>
  ): readonly string[] {
    this.totalRecords += weight;
    const activeKeys: string[] = [];

    if (this.dimCount === 0) {
      activeKeys.push(ROOT_AXIS_KEY);

      return activeKeys;
    }

    const encodedParts: string[] = [];
    let parent: AxisNodeState<TRow> | null = null;

    for (let d = 1; d <= this.dimCount; d += 1) {
      encodedParts.push(encodeTypedValueKey(rawValues[d - 1]));
      const key = encodeAxisKey(encodedParts);
      const state = this.ensureNode(d, key, parent, rawValues);

      state.marginal.apply(row, weight);
      touchedNodes.add(state);
      if (this.isNodeVisible(d)) {
        activeKeys.push(key);
      }
      parent = state;
    }

    if (this.subtotals) {
      activeKeys.push(ROOT_AXIS_KEY);
    }

    return activeKeys;
  }

  /** Re-ranks touched nodes inside their parent `OrderStatBTree` and prunes zero-count nodes. */
  commitTouched(touchedNodes: ReadonlySet<AxisNodeState<TRow>>): void {
    if (this.totalRecords < 0) {
      this.totalRecords = 0;
    }
    if (touchedNodes.size === 0) return;

    // Process deeper nodes first so pruning leaves happens before pruning parents.
    const sorted = [...touchedNodes].sort(
      (a, b) => b.node.depth - a.node.depth
    );

    for (const state of sorted) {
      const parentTree =
        state.parent !== null
          ? state.parent.childrenTree
          : this.rootChildrenTree;

      if (state.inParentTree && state.sortEntry !== null) {
        parentTree.delete(state.sortEntry);
        state.inParentTree = false;
      }

      if (state.marginal.count <= 0) {
        this.nodesByKey.delete(state.node.key);
        const selfVisible = this.isNodeVisible(state.node.depth) ? 1 : 0;

        if (selfVisible !== 0) {
          this.adjustAncestorCounts(state.parent, -selfVisible);
        }
        state.sortEntry = null;
        continue;
      }

      const nextEntry: AxisSortEntry = {
        count: state.marginal.count,
        key: state.node.key,
        metrics: state.marginal.materialize(),
        ownRawValue: state.ownRawValue,
      };

      state.sortEntry = nextEntry;
      parentTree.insert(nextEntry);
      state.inParentTree = true;
    }
  }

  totalVisible(): number {
    if (this.totalRecords <= 0) return 0;
    if (this.dimCount === 0) return 1;

    return this.rootVisibleChildrenCount + (this.subtotals ? 1 : 0);
  }

  sliceVisible(offset: number, limit: number): readonly PivotAxisNode[] {
    const total = this.totalVisible();

    if (total === 0 || limit <= 0 || offset >= total) {
      return Object.freeze([]);
    }
    if (this.dimCount === 0) {
      return offset === 0
        ? Object.freeze([this.grandTotalNode])
        : Object.freeze([]);
    }

    const out: PivotAxisNode[] = [];
    const end = Math.min(total, offset + limit);

    if (this.dimCount === 1) {
      const treeCount = this.rootChildrenTree.size;

      if (offset < treeCount) {
        const take = Math.min(end, treeCount) - offset;
        const entries = this.rootChildrenTree.slice(offset, take);

        for (const entry of entries) {
          const state = this.nodesByKey.get(entry.key);

          if (state !== undefined) out.push(state.node);
        }
      }
      if (this.subtotals && end > treeCount) {
        out.push(this.grandTotalNode);
      }

      return Object.freeze(out);
    }

    const collectChildren = (
      tree: OrderStatBTree<AxisSortEntry>,
      childDepth: number,
      cursor: number
    ): number => {
      if (cursor >= end) return cursor;

      // Fast path: children are leaves (each has visibleSubtreeCount === 1).
      if (childDepth === this.dimCount) {
        const treeSize = tree.size;

        if (cursor + treeSize <= offset) {
          return cursor + treeSize;
        }
        const localStart = Math.max(0, offset - cursor);
        const localEnd = Math.min(treeSize, end - cursor);
        const entries = tree.slice(localStart, localEnd - localStart);

        for (const entry of entries) {
          const state = this.nodesByKey.get(entry.key);

          if (state !== undefined) out.push(state.node);
        }

        return cursor + treeSize;
      }

      // Traverse ordered siblings, skipping subtrees strictly before `offset`.
      const siblings = tree.slice(0, tree.size);
      let pos = cursor;

      for (const entry of siblings) {
        if (pos >= end) break;
        const state = this.nodesByKey.get(entry.key);

        if (state === undefined) continue;
        const subCount = state.visibleSubtreeCount;

        if (pos + subCount <= offset) {
          pos += subCount;
          continue;
        }

        if (this.subtotals) {
          if (pos >= offset && pos < end) {
            out.push(state.node);
          }
          pos += 1;
        }

        pos = collectChildren(state.childrenTree, childDepth + 1, pos);
      }

      return pos;
    };

    const afterTree = collectChildren(this.rootChildrenTree, 1, 0);

    if (this.subtotals && afterTree >= offset && afterTree < end) {
      out.push(this.grandTotalNode);
    }

    return Object.freeze(out);
  }
}

const EMPTY_PIVOT_RESULT: PivotQueryResult = Object.freeze({
  cells: Object.freeze({}),
  columns: Object.freeze([]),
  rows: Object.freeze([]),
  totalColumns: 0,
  totalRows: 0,
});

/**
 * Stateful O(|delta| * (D_r + 1) * (D_c + 1) * log M) incremental 2D pivot operator.
 */
export const createIvmPivot = <TRow>(
  options: IvmPivotOptions<TRow>
): IvmPivotOperator<TRow> => {
  const {
    aggregates,
    columnLimit,
    columnOffset,
    columnOrderBy,
    columns,
    columnSubtotals,
    counter,
    maxCells,
    rowLimit,
    rowOffset,
    rowOrderBy,
    rows,
    rowSubtotals,
  } = options;

  const rowAxis = new PivotAxisHierarchy<TRow>(
    rows.length,
    rowSubtotals,
    rowOrderBy,
    aggregates,
    counter
  );
  const colAxis = new PivotAxisHierarchy<TRow>(
    columns.length,
    columnSubtotals,
    columnOrderBy,
    aggregates,
    counter
  );
  const cellsByPair = new Map<string, CellState<TRow>>();
  let published: PivotQueryResult = EMPTY_PIVOT_RESULT;

  const materializeResult = (): PivotQueryResult => {
    const totalRows = rowAxis.totalVisible();
    const totalColumns = colAxis.totalVisible();

    if (totalRows === 0 || totalColumns === 0) {
      return EMPTY_PIVOT_RESULT;
    }

    const visibleRows = rowAxis.sliceVisible(rowOffset, rowLimit);
    const visibleCols = colAxis.sliceVisible(columnOffset, columnLimit);
    const cells: Record<string, Readonly<Record<string, PivotCell>>> = {};

    for (const rNode of visibleRows) {
      let rowCells: Record<string, PivotCell> | null = null;

      for (const cNode of visibleCols) {
        const pairKey = encodeCompoundKey([rNode.key, cNode.key]);
        const cellState = cellsByPair.get(pairKey);

        if (cellState === undefined || cellState.bucket.count <= 0) continue;
        if (cellState.cached === null) {
          cellState.cached = Object.freeze({
            count: cellState.bucket.count,
            metrics: cellState.bucket.materialize(),
          });
        }
        rowCells ??= {};
        rowCells[cNode.key] = cellState.cached;
      }
      if (rowCells !== null) {
        cells[rNode.key] = Object.freeze(rowCells);
      }
    }

    return Object.freeze({
      cells: Object.freeze(cells),
      columns: visibleCols,
      rows: visibleRows,
      totalColumns,
      totalRows,
    });
  };

  return {
    reset: () => {
      const hadData = published !== EMPTY_PIVOT_RESULT;

      rowAxis.clear();
      colAxis.clear();
      cellsByPair.clear();
      published = EMPTY_PIVOT_RESULT;

      return {
        changed: hadData,
        data: published,
        totalCount: 0,
      };
    },

    snapshot: () => ({
      changed: false,
      data: published,
      totalCount: published.totalRows,
    }),

    step: (delta) => {
      if (delta.length === 0) {
        return {
          changed: false,
          data: published,
          totalCount: published.totalRows,
        };
      }

      const touchedRows = new Set<AxisNodeState<TRow>>();
      const touchedCols = new Set<AxisNodeState<TRow>>();
      const touchedCells = new Set<string>();

      for (const change of delta) {
        if (change.weight === 0) continue;

        const rowRaw: Array<EditorJsonValue | undefined> = [];

        for (const readRowDim of rows) {
          rowRaw.push(readRowDim(change.row));
        }

        const colRaw: Array<EditorJsonValue | undefined> = [];

        for (const readColDim of columns) {
          colRaw.push(readColDim(change.row));
        }

        const activeRowKeys = rowAxis.applyRow(
          rowRaw,
          change.row,
          change.weight,
          touchedRows
        );
        const activeColKeys = colAxis.applyRow(
          colRaw,
          change.row,
          change.weight,
          touchedCols
        );

        for (const rKey of activeRowKeys) {
          for (const cKey of activeColKeys) {
            const pairKey = encodeCompoundKey([rKey, cKey]);
            let cellState = cellsByPair.get(pairKey);

            if (cellState === undefined) {
              if (change.weight <= 0) continue;
              cellState = {
                bucket: createMetricAccumulatorBucket(aggregates, counter),
                cached: null,
              };
              cellsByPair.set(pairKey, cellState);
            }
            cellState.bucket.apply(change.row, change.weight);
            cellState.cached = null;
            touchedCells.add(pairKey);
          }
        }
      }

      // Prune zero-count cells before enforcing `maxCells` cap.
      for (const pairKey of touchedCells) {
        const cellState = cellsByPair.get(pairKey);

        if (cellState !== undefined && cellState.bucket.count <= 0) {
          cellsByPair.delete(pairKey);
        }
      }

      if (cellsByPair.size > maxCells) {
        throw new WorkspaceQueryError(
          'invalid-query',
          `LiveQuerySpec pivot exceeded maxCells cap (${maxCells}).`
        );
      }

      rowAxis.commitTouched(touchedRows);
      colAxis.commitTouched(touchedCols);

      const next = materializeResult();

      if (jsonDeepEqual(published, next)) {
        return {
          changed: false,
          data: published,
          totalCount: published.totalRows,
        };
      }

      published = next;

      return {
        changed: true,
        data: published,
        totalCount: published.totalRows,
      };
    },
  };
};
