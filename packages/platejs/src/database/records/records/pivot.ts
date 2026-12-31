import {
  compareCodeUnits,
  createAccumulator,
  finalizeAccumulator,
  pushToAccumulator,
  type AggregateAccumulator,
  type PivotCell,
} from './aggregation';
import type { BasesEvaluatedRow, BasesPivotConfig } from './bases-types';
import { readProjectedRowField } from './projection';
import { formatFormulaScalar, type LedgerSummaryKind } from './scalars';

const MAX_PIVOT_ROW_FIELDS = 4;

const MAX_PIVOT_COL_FIELDS = 2;

const HARD_MAX_PIVOT_CELLS = 2500;

/** Structured payload carrying `cells`, `key`, `labels`, `total` for the records formula and workbook engine. */
export type PivotRow = Readonly<{
  cells: ReadonlyArray<PivotCell | null>;
  key: string;
  labels: readonly string[];
  total: PivotCell | null;
}>;

/** Structured payload carrying `agg`, `budgetExceeded`, `colFields`, `colHeaders`, `colTotals`, and more for the records formula and workbook engine. */
export type PivotProjection = Readonly<{
  agg: LedgerSummaryKind;
  budgetExceeded: boolean;
  colFields: readonly string[];
  colHeaders: ReadonlyArray<
    Readonly<{ key: string; labels: readonly string[] }>
  >;
  colTotals: ReadonlyArray<PivotCell | null>;
  diagnostics: readonly string[];
  grandTotal: PivotCell | null;
  rowFields: readonly string[];
  rows: readonly PivotRow[];
  valueField: string | null;
}>;

/**
 * Projects rows into an exact-decimal multi-dimensional Pivot matrix with
 * collision-free tuple keys, pre-allocation Cartesian cell cap enforcement, and
 * raw-population row/col/grand `avg` totals.
 */
export function projectPivotView(
  rows: readonly BasesEvaluatedRow[],
  config: BasesPivotConfig
): PivotProjection {
  const diagnostics: string[] = [];
  const rowFields = config.rowFields.slice(0, MAX_PIVOT_ROW_FIELDS);
  const colFields = (config.colFields ?? []).slice(0, MAX_PIVOT_COL_FIELDS);
  if (config.rowFields.length > MAX_PIVOT_ROW_FIELDS) {
    diagnostics.push(`Pivot rowFields capped at ${MAX_PIVOT_ROW_FIELDS}`);
  }
  if ((config.colFields?.length ?? 0) > MAX_PIVOT_COL_FIELDS) {
    diagnostics.push(`Pivot colFields capped at ${MAX_PIVOT_COL_FIELDS}`);
  }
  const rawMaxCells = config.maxCells;
  const maxCells = Math.max(
    1,
    Math.min(
      HARD_MAX_PIVOT_CELLS,
      typeof rawMaxCells === 'number' && Number.isFinite(rawMaxCells)
        ? Math.trunc(rawMaxCells)
        : HARD_MAX_PIVOT_CELLS
    )
  );
  const { agg } = config;
  const valueField = config.valueField ?? null;

  const rowLabelsMap = new Map<string, readonly string[]>();
  const colLabelsMap = new Map<string, readonly string[]>();
  const cellAcc = new Map<string, AggregateAccumulator>();
  const rowTotalAcc = new Map<string, AggregateAccumulator>();
  const colTotalAcc = new Map<string, AggregateAccumulator>();
  const grandTotalAcc = createAccumulator();

  let budgetExceeded = false;

  for (const row of rows) {
    const rLabels = rowFields.map(
      (f) =>
        formatFormulaScalar(readProjectedRowField(row, f)) || 'Uncategorized'
    );
    const rKey = JSON.stringify(rLabels);
    const cLabels =
      colFields.length > 0
        ? colFields.map(
            (f) =>
              formatFormulaScalar(readProjectedRowField(row, f)) ||
              'Uncategorized'
          )
        : ['Value'];
    const cKey = JSON.stringify(cLabels);

    if (!rowLabelsMap.has(rKey)) rowLabelsMap.set(rKey, rLabels);
    if (!colLabelsMap.has(cKey)) colLabelsMap.set(cKey, cLabels);

    if (rowLabelsMap.size * Math.max(1, colLabelsMap.size) > maxCells) {
      budgetExceeded = true;
      diagnostics.push(`Pivot matrix exceeded maxCells cap (${maxCells})`);
      break;
    }

    const val = valueField ? readProjectedRowField(row, valueField) : null;
    const cellKey = JSON.stringify([rKey, cKey]);
    let acc = cellAcc.get(cellKey);
    if (!acc) {
      acc = createAccumulator();
      cellAcc.set(cellKey, acc);
    }
    pushToAccumulator(acc, val);

    let rAcc = rowTotalAcc.get(rKey);
    if (!rAcc) {
      rAcc = createAccumulator();
      rowTotalAcc.set(rKey, rAcc);
    }
    pushToAccumulator(rAcc, val);

    let cAcc = colTotalAcc.get(cKey);
    if (!cAcc) {
      cAcc = createAccumulator();
      colTotalAcc.set(cKey, cAcc);
    }
    pushToAccumulator(cAcc, val);

    pushToAccumulator(grandTotalAcc, val);
  }

  if (budgetExceeded) {
    return {
      agg,
      budgetExceeded: true,
      colFields,
      colHeaders: [],
      colTotals: [],
      diagnostics,
      grandTotal: null,
      rowFields,
      rows: [],
      valueField,
    };
  }

  const sortedRowKeys = [...rowLabelsMap.keys()].sort(compareCodeUnits);
  const sortedColKeys = [...colLabelsMap.keys()].sort(compareCodeUnits);

  const colHeaders = sortedColKeys.map((key) => ({
    key,
    labels: colLabelsMap.get(key) ?? ['Value'],
  }));

  const showRowTotals = config.showRowTotals !== false;
  const showColTotals = config.showColTotals !== false;
  const showGrandTotal = config.showGrandTotal !== false;

  const pivotRows: PivotRow[] = sortedRowKeys.map((rKey) => {
    const cells = sortedColKeys.map((cKey) => {
      const acc = cellAcc.get(JSON.stringify([rKey, cKey]));
      return acc ? finalizeAccumulator(acc, agg) : null;
    });
    const rAcc = rowTotalAcc.get(rKey);
    return {
      cells,
      key: rKey,
      labels: rowLabelsMap.get(rKey) ?? [],
      total: showRowTotals && rAcc ? finalizeAccumulator(rAcc, agg) : null,
    };
  });

  const colTotals = showColTotals
    ? sortedColKeys.map((cKey) => {
        const cAcc = colTotalAcc.get(cKey);
        return cAcc ? finalizeAccumulator(cAcc, agg) : null;
      })
    : [];

  const grandTotal =
    showGrandTotal && grandTotalAcc.count > 0
      ? finalizeAccumulator(grandTotalAcc, agg)
      : null;

  return {
    agg,
    budgetExceeded: false,
    colFields,
    colHeaders,
    colTotals,
    diagnostics,
    grandTotal,
    rowFields,
    rows: pivotRows,
    valueField,
  };
}
