import type { LiveBlockExplainerBinding } from '../live-block/bindings';
import {
  FORBIDDEN_KEYS,
  MAX_EXPLAINER_SENSITIVITY_AXIS,
  MAX_EXPLAINER_SENSITIVITY_CELLS,
} from './source-validation';

export {
  type ExplainerChartType,
  type ExplainerSummaryOp,
  type LiveBlockExplainerBinding,
  sanitizeExplainerBindings,
} from '../live-block/bindings';

/**
 * Format a numeric slider value to the exact decimal precision implied by
 * `step` (or explicit `precision`) so binary float artifacts like
 * `0.30000000000000004` never enter exact-decimal `Records` cells.
 */
export const formatStepValue = (
  value: number,
  step?: number,
  explicitPrecision?: number
): string => {
  if (!Number.isFinite(value)) return '0';
  let decimals = explicitPrecision;
  if (
    decimals === undefined &&
    typeof step === 'number' &&
    Number.isFinite(step) &&
    step > 0
  ) {
    const stepStr = String(step).toLowerCase();
    if (stepStr.includes('e-')) {
      decimals = Number.parseInt(stepStr.split('e-')[1], 10);
    } else {
      const dot = stepStr.indexOf('.');
      decimals = dot === -1 ? 0 : stepStr.length - dot - 1;
    }
  }
  const clamped = Math.max(0, Math.min(6, decimals ?? 0));
  const normalized = Number(value.toFixed(clamped));
  const safeZero = Object.is(normalized, -0) ? 0 : normalized;
  return clamped > 0
    ? safeZero.toFixed(clamped).replace(/\.?0+$/, '')
    : String(safeZero);
};

/** Structured payload carrying `display`, `isFormula`, `numericValue`, `rawText` for the live explainer diagram, SVG, and binding engine. */
export type ExplainerWorkbookCellSnapshot = Readonly<{
  display: string;
  isFormula: boolean;
  numericValue: number | null;
  rawText: string;
}>;

/** Structured payload carrying `cells`, `rowId`, `rowIndex` for the live explainer diagram, SVG, and binding engine. */
export type ExplainerWorkbookRowSnapshot = Readonly<{
  cells: Readonly<Record<string, ExplainerWorkbookCellSnapshot>>;
  rowId?: string;
  rowIndex: number;
}>;

/** Structured payload carrying `aliases`, `columns`, `name`, `rows`, `summaries`, and more for the live explainer diagram, SVG, and binding engine. */
export type ExplainerWorkbookSheetSnapshot = Readonly<{
  aliases?: readonly string[];
  columns: ReadonlyArray<Readonly<{ id: string; label: string }>>;
  name: string;
  rows: readonly ExplainerWorkbookRowSnapshot[];
  summaries?: Readonly<
    Record<
      string,
      Readonly<{
        avg?: string | null;
        count?: number;
        max?: string | null;
        min?: string | null;
        sum?: string | null;
      }>
    >
  >;
  tableId?: string;
}>;

/** Structured payload carrying `sheets` for the live explainer diagram, SVG, and binding engine. */
export type ExplainerWorkbookSnapshot = Readonly<{
  sheets: readonly ExplainerWorkbookSheetSnapshot[];
}>;

/** Structured payload carrying `display`, `label`, `value` for the live explainer diagram, SVG, and binding engine. */
export type ResolvedExplainerChartPoint = Readonly<{
  display: string;
  label: string;
  value: number;
}>;

/** Structured payload carrying `columnId`, `columnLabel`, `isFormula`, `precision`, `rowId`, and more for the live explainer diagram, SVG, and binding engine. */
export type ResolvedExplainerWritableTarget = Readonly<{
  columnId: string;
  columnLabel: string;
  isFormula: boolean;
  precision?: number;
  rowId?: string;
  rowIndex: number;
  sheetName: string;
  statePath: string;
  tableId?: string;
}>;

/** Structured payload carrying `diagnostics`, `overlay`, `writableTargets` for the live explainer diagram, SVG, and binding engine. */
export type ResolveExplainerBindingsResult = Readonly<{
  diagnostics: readonly string[];
  overlay: Readonly<Record<string, unknown>>;
  writableTargets: Readonly<Record<string, ResolvedExplainerWritableTarget>>;
}>;

const matchSheet = (
  sheets: readonly ExplainerWorkbookSheetSnapshot[],
  tableId?: string,
  sheetName?: string
): ExplainerWorkbookSheetSnapshot | null => {
  if (tableId) {
    const byId = sheets.find((s) => s.tableId === tableId);
    if (byId) return byId;
    return null;
  }
  if (!sheetName) return null;
  const lower = sheetName.trim().toLowerCase();
  return (
    sheets.find(
      (s) =>
        s.name.toLowerCase() === lower ||
        (s.aliases?.some((alias) => alias.toLowerCase() === lower) ?? false)
    ) ?? null
  );
};

const matchColumn = (
  sheet: ExplainerWorkbookSheetSnapshot,
  columnId?: string,
  columnLabel?: string
): Readonly<{ id: string; label: string }> | null => {
  if (columnId) {
    const byId = sheet.columns.find((c) => c.id === columnId);
    if (byId) return byId;
  }
  if (columnLabel) {
    const lower = columnLabel.trim().toLowerCase();
    return (
      sheet.columns.find(
        (c) => c.label.toLowerCase() === lower || c.id.toLowerCase() === lower
      ) ?? null
    );
  }
  return null;
};

const matchRow = (
  sheet: ExplainerWorkbookSheetSnapshot,
  rowId?: string,
  rowIndex?: number
): ExplainerWorkbookRowSnapshot | null => {
  if (rowId) {
    return sheet.rows.find((r) => r.rowId === rowId) ?? null;
  }
  if (typeof rowIndex === 'number') {
    return sheet.rows[rowIndex] ?? null;
  }
  return null;
};

/**
 * Resolve `$record` explainer bindings against an evaluated workbook snapshot
 * into a flat JSON-Pointer state overlay (never persisted to CRDT records) plus
 * resolved writable target descriptors.
 */
export const resolveExplainerRecordBindings = (
  bindings: readonly LiveBlockExplainerBinding[],
  workbook: ExplainerWorkbookSnapshot | null
): ResolveExplainerBindingsResult => {
  const overlay: Record<string, unknown> = Object.create(null);
  const writableTargets: Record<string, ResolvedExplainerWritableTarget> =
    Object.create(null);
  const diagnostics: string[] = [];

  if (!workbook || bindings.length === 0) {
    return { diagnostics, overlay, writableTargets };
  }

  for (const binding of bindings) {
    const sheet = matchSheet(workbook.sheets, binding.tableId, binding.sheet);
    if (!sheet) {
      diagnostics.push(
        `Binding ${binding.statePath}: sheet "${binding.tableId ?? binding.sheet ?? ''}" not found.`
      );
      continue;
    }

    if (binding.kind === 'cell') {
      const col = matchColumn(sheet, binding.columnId, binding.column);
      const row = matchRow(sheet, binding.rowId, binding.row);
      if (!col || !row) {
        diagnostics.push(
          `Binding ${binding.statePath}: target cell not found in "${sheet.name}".`
        );
        continue;
      }
      const cell = row.cells[col.id] ?? row.cells[col.label];
      if (!cell) continue;

      if (binding.writable) {
        writableTargets[binding.statePath] = {
          columnId: col.id,
          columnLabel: col.label,
          isFormula: cell.isFormula,
          ...(binding.precision !== undefined
            ? { precision: binding.precision }
            : {}),
          ...(row.rowId ? { rowId: row.rowId } : {}),
          rowIndex: row.rowIndex,
          sheetName: sheet.name,
          statePath: binding.statePath,
          ...(sheet.tableId ? { tableId: sheet.tableId } : {}),
        };
      }

      overlay[binding.statePath] =
        cell.numericValue !== null ? cell.numericValue : cell.display;
    } else if (binding.kind === 'summary') {
      const col = matchColumn(sheet, binding.columnId, binding.column);
      if (!col) continue;
      const summary = sheet.summaries?.[col.id] ?? sheet.summaries?.[col.label];
      if (summary) {
        const val = summary[binding.op];
        if (val !== undefined && val !== null) {
          overlay[binding.statePath] = val;
          continue;
        }
      }
      if (binding.op === 'count') {
        overlay[binding.statePath] = sheet.rows.length;
      }
    } else if (binding.kind === 'chart') {
      const labelCol = matchColumn(
        sheet,
        binding.labelColumn,
        binding.labelColumn
      );
      const valueCol = matchColumn(
        sheet,
        binding.valueColumn,
        binding.valueColumn
      );
      if (!labelCol || !valueCol) continue;

      const points: ResolvedExplainerChartPoint[] = [];
      for (const row of sheet.rows) {
        const labelCell = row.cells[labelCol.id] ?? row.cells[labelCol.label];
        const valueCell = row.cells[valueCol.id] ?? row.cells[valueCol.label];
        if (!labelCell || !valueCell || valueCell.numericValue === null) {
          continue;
        }
        points.push({
          display: valueCell.display,
          label: labelCell.display || `Row ${row.rowIndex + 1}`,
          value: valueCell.numericValue,
        });
      }
      overlay[binding.statePath] = points;
    } else if (binding.kind === 'diagramStatus') {
      const idCol = matchColumn(sheet, binding.idColumn, binding.idColumn);
      const statusCol = matchColumn(
        sheet,
        binding.statusColumn,
        binding.statusColumn
      );
      if (!idCol || !statusCol) continue;

      const statuses: Record<string, string> = Object.create(null);
      for (const row of sheet.rows) {
        const idCell = row.cells[idCol.id] ?? row.cells[idCol.label];
        const statusCell =
          row.cells[statusCol.id] ?? row.cells[statusCol.label];
        if (!idCell || !statusCell) continue;
        const key = idCell.display.trim();
        if (!key || FORBIDDEN_KEYS.has(key)) continue;
        statuses[key] = statusCell.display.trim();
      }
      overlay[binding.statePath] = statuses;
    }
  }

  return { diagnostics, overlay, writableTargets };
};

/** Structured payload carrying `column`, `columnId`, `nextRawText`, `row`, `rowId`, and more for the live explainer diagram, SVG, and binding engine. */
export type ExplainerRecordMutation = Readonly<{
  column?: string;
  columnId?: string;
  nextRawText: string;
  row?: number;
  rowId?: string;
  sheet?: string;
  statePath: string;
  tableId?: string;
}>;

/**
 * Compute cell mutations for writable bindings whose state value changed.
 */
export const diffExplainerRecordMutations = (
  bindings: readonly LiveBlockExplainerBinding[],
  previousValues: Readonly<Record<string, unknown>>,
  nextValues: Readonly<Record<string, unknown>>
): readonly ExplainerRecordMutation[] => {
  const mutations: ExplainerRecordMutation[] = [];

  for (const binding of bindings) {
    if (binding.kind !== 'cell' || !binding.writable) continue;
    if (!Object.hasOwn(nextValues, binding.statePath)) continue;
    const nextVal = nextValues[binding.statePath];
    const prevVal = previousValues[binding.statePath];
    if (nextVal === prevVal) continue;

    let nextRawText: string;
    if (typeof nextVal === 'number') {
      if (!Number.isFinite(nextVal)) continue;
      nextRawText = formatStepValue(nextVal, undefined, binding.precision);
    } else if (typeof nextVal === 'string') {
      if (nextVal.trim().startsWith('=')) continue;
      nextRawText = nextVal;
    } else if (typeof nextVal === 'boolean') {
      nextRawText = nextVal ? 'true' : 'false';
    } else {
      continue;
    }

    mutations.push({
      ...(binding.column ? { column: binding.column } : {}),
      ...(binding.columnId ? { columnId: binding.columnId } : {}),
      nextRawText,
      ...(binding.row !== undefined ? { row: binding.row } : {}),
      ...(binding.rowId ? { rowId: binding.rowId } : {}),
      ...(binding.sheet ? { sheet: binding.sheet } : {}),
      statePath: binding.statePath,
      ...(binding.tableId ? { tableId: binding.tableId } : {}),
    });
  }

  return mutations;
};

/** Structured payload carrying `label`, `paramKey`, `values` for the live explainer diagram, SVG, and binding engine. */
export type SensitivityAxisSpec = Readonly<{
  label: string;
  paramKey: string;
  values: ReadonlyArray<number | string>;
}>;

/** Structured payload carrying `colValue`, `display`, `rowValue`, `value` for the live explainer diagram, SVG, and binding engine. */
export type SensitivityMatrixCell = Readonly<{
  colValue: number | string;
  display: string;
  rowValue: number | string;
  value: number | string | null;
}>;

/** Structured payload carrying `colAxis`, `outputLabel`, `rowAxis`, `rows`, `truncated` for the live explainer diagram, SVG, and binding engine. */
export type SensitivityMatrixResult = Readonly<{
  colAxis: SensitivityAxisSpec;
  outputLabel: string;
  rowAxis: SensitivityAxisSpec;
  rows: ReadonlyArray<readonly SensitivityMatrixCell[]>;
  truncated: boolean;
}>;

/**
 * Compute a bounded 2D sensitivity matrix using an injected exact-decimal
 * workbook evaluator (`<= 100` total cells, max 10x10).
 */
export const computeSensitivityMatrix = (
  options: Readonly<{
    colAxis: SensitivityAxisSpec;
    evaluate: (
      params: Readonly<Record<string, number | string>>
    ) => Readonly<{ display: string; value: number | string | null }>;
    outputLabel: string;
    rowAxis: SensitivityAxisSpec;
  }>
): SensitivityMatrixResult => {
  const rowVals = options.rowAxis.values.slice(
    0,
    MAX_EXPLAINER_SENSITIVITY_AXIS
  );
  const colVals = options.colAxis.values.slice(
    0,
    MAX_EXPLAINER_SENSITIVITY_AXIS
  );
  const truncated =
    rowVals.length < options.rowAxis.values.length ||
    colVals.length < options.colAxis.values.length;

  const rows: SensitivityMatrixCell[][] = [];
  let evaluated = 0;

  for (const rowValue of rowVals) {
    const rowCells: SensitivityMatrixCell[] = [];
    for (const colValue of colVals) {
      if (evaluated >= MAX_EXPLAINER_SENSITIVITY_CELLS) break;
      evaluated += 1;
      const result = options.evaluate({
        [options.colAxis.paramKey]: colValue,
        [options.rowAxis.paramKey]: rowValue,
      });
      rowCells.push({
        colValue,
        display: result.display,
        rowValue,
        value: result.value,
      });
    }
    rows.push(rowCells);
  }

  return {
    colAxis: { ...options.colAxis, values: colVals },
    outputLabel: options.outputLabel,
    rowAxis: { ...options.rowAxis, values: rowVals },
    rows,
    truncated,
  };
};
