import {
  aggregateCells,
  clampCount,
  compareCodeUnits,
  pushTo,
  type PivotCell,
} from './aggregation';
import type { BasesEvaluatedRow, BasesPivotConfig } from './bases-types';
import { bucketLabel, readProjectedRowField } from './projection';
import type { FormulaScalar, LedgerSummaryKind } from './scalars';

const MAX_ROW_FIELDS = 4;
const MAX_COL_FIELDS = 2;
const MAX_CELLS = 2500;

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
  const { agg, valueField = null } = config;
  const diagnostics: string[] = [];
  const cap = (name: 'colFields' | 'rowFields', most: number) => {
    const fields = config[name] ?? [];
    if (fields.length > most) {
      diagnostics.push(`Pivot ${name} capped at ${most}`);
    }
    return fields.slice(0, most);
  };
  const rowFields = cap('rowFields', MAX_ROW_FIELDS);
  const colFields = cap('colFields', MAX_COL_FIELDS);
  const maxCells = clampCount(config.maxCells, 1, MAX_CELLS);
  const keyOf = (row: BasesEvaluatedRow, fields: readonly string[]) =>
    JSON.stringify(
      fields.length > 0
        ? fields.map((field) => bucketLabel(row, field))
        : ['Value']
    );

  const rowTotals = new Map<string, FormulaScalar[]>();
  const colTotals = new Map<string, FormulaScalar[]>();
  const cells = new Map<string, FormulaScalar[]>();
  const all: FormulaScalar[] = [];
  const empty = { agg, colFields, diagnostics, rowFields, valueField };
  for (const row of rows) {
    const rowKey = rowFields.length > 0 ? keyOf(row, rowFields) : '[]';
    const colKey = keyOf(row, colFields);
    const value = readProjectedRowField(row, valueField ?? undefined);
    pushTo(rowTotals, rowKey, value);
    pushTo(colTotals, colKey, value);
    if (rowTotals.size * colTotals.size > maxCells) {
      diagnostics.push(`Pivot matrix exceeded maxCells cap (${maxCells})`);
      return {
        ...empty,
        budgetExceeded: true,
        colHeaders: [],
        colTotals: [],
        grandTotal: null,
        rows: [],
      };
    }
    pushTo(cells, `${rowKey}${colKey}`, value);
    all.push(value);
  }
  const total = (
    values: readonly FormulaScalar[] | undefined,
    isShown = true
  ) => (isShown && values?.length ? aggregateCells(values, agg) : null);
  const labelsOf = (key: string): readonly string[] => JSON.parse(key);
  const colKeys = [...colTotals.keys()].sort(compareCodeUnits);
  return {
    ...empty,
    budgetExceeded: false,
    colHeaders: colKeys.map((key) => ({ key, labels: labelsOf(key) })),
    colTotals:
      config.showColTotals === false
        ? []
        : colKeys.map((key) => total(colTotals.get(key))),
    grandTotal: total(all, config.showGrandTotal !== false),
    rows: [...rowTotals.keys()].sort(compareCodeUnits).map((key) => ({
      cells: colKeys.map((colKey) => total(cells.get(`${key}${colKey}`))),
      key,
      labels: labelsOf(key),
      total: total(rowTotals.get(key), config.showRowTotals !== false),
    })),
  };
}
