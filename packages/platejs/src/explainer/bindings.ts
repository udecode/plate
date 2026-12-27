import { isRecord } from '../internal/engine-kit';
import {
  FORBIDDEN_KEYS,
  MAX_EXPLAINER_BINDINGS,
  MAX_EXPLAINER_SENSITIVITY_AXIS,
  MAX_EXPLAINER_SENSITIVITY_CELLS,
} from './source-validation';
import { hasControlChar } from './svg';

// Unified ID-first $record Binding Contract, Resolver & Sensitivity Matrix

/** Allowed explainer chart type values ('area' | 'bar' | 'line' | 'pie') in the live explainer diagram, SVG, and binding engine. */
export type ExplainerChartType = 'area' | 'bar' | 'line' | 'pie';

/** Allowed explainer summary op values ('avg' | 'count' | 'max' | 'min' | 'sum') in the live explainer diagram, SVG, and binding engine. */
export type ExplainerSummaryOp = 'avg' | 'count' | 'max' | 'min' | 'sum';

/** Discriminated union of 4 live block explainer binding shapes in the live explainer diagram, SVG, and binding engine. */
export type LiveBlockExplainerBinding =
  | Readonly<{
      column?: string;
      columnId?: string;
      kind: 'cell';
      precision?: number;
      row?: number;
      rowId?: string;
      sheet?: string;
      statePath: string;
      tableId?: string;
      writable?: boolean;
    }>
  | Readonly<{
      column?: string;
      columnId?: string;
      kind: 'summary';
      op: ExplainerSummaryOp;
      sheet?: string;
      statePath: string;
      tableId?: string;
    }>
  | Readonly<{
      chartType?: ExplainerChartType;
      kind: 'chart';
      labelColumn: string;
      sheet?: string;
      statePath: string;
      tableId?: string;
      title?: string;
      valueColumn: string;
    }>
  | Readonly<{
      idColumn: string;
      kind: 'diagramStatus';
      sheet?: string;
      statePath: string;
      statusColumn: string;
      tableId?: string;
    }>;

const SAFE_STATE_PATH_RE = /^\/[A-Za-z0-9_~-]+(?:\/[A-Za-z0-9_~-]+){0,11}$/;

const isSafeBindingPath = (raw: unknown): raw is string => {
  if (typeof raw !== 'string' || !SAFE_STATE_PATH_RE.test(raw)) return false;
  for (const seg of raw.slice(1).split('/')) {
    if (!seg || FORBIDDEN_KEYS.has(seg) || seg.startsWith('$')) return false;
  }
  return true;
};

const cleanOptString = (value: unknown, maxLen = 128): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > maxLen || hasControlChar(trimmed)) {
    return undefined;
  }
  return trimmed;
};

/** Canonical sanitize explainer bindings constant defined for the live explainer diagram, SVG, and binding engine. */
export const sanitizeExplainerBindings = (
  raw: unknown
): readonly LiveBlockExplainerBinding[] => {
  if (!Array.isArray(raw)) return [];
  const out: LiveBlockExplainerBinding[] = [];

  for (const item of raw) {
    if (out.length >= MAX_EXPLAINER_BINDINGS) break;
    if (!isRecord(item)) continue;
    if (!isSafeBindingPath(item.statePath)) continue;

    const tableId = cleanOptString(item.tableId);
    const sheet = cleanOptString(item.sheet);
    if (!tableId && !sheet) continue;

    if (item.kind === 'cell') {
      const column = cleanOptString(item.column);
      const columnId = cleanOptString(item.columnId);
      const rowId = cleanOptString(item.rowId);
      const row =
        typeof item.row === 'number' &&
        Number.isInteger(item.row) &&
        item.row >= 0 &&
        item.row <= 500
          ? item.row
          : undefined;
      if ((!column && !columnId) || (!rowId && row === undefined)) continue;
      const precision =
        typeof item.precision === 'number' &&
        Number.isInteger(item.precision) &&
        item.precision >= 0 &&
        item.precision <= 6
          ? item.precision
          : undefined;

      out.push({
        ...(column ? { column } : {}),
        ...(columnId ? { columnId } : {}),
        kind: 'cell',
        ...(precision !== undefined ? { precision } : {}),
        ...(row !== undefined ? { row } : {}),
        ...(rowId ? { rowId } : {}),
        ...(sheet ? { sheet } : {}),
        statePath: item.statePath,
        ...(tableId ? { tableId } : {}),
        ...(item.writable === true ? { writable: true } : {}),
      });
    } else if (item.kind === 'summary') {
      const column = cleanOptString(item.column);
      const columnId = cleanOptString(item.columnId);
      const { op } = item;
      if (
        (!column && !columnId) ||
        (op !== 'avg' &&
          op !== 'count' &&
          op !== 'max' &&
          op !== 'min' &&
          op !== 'sum')
      ) {
        continue;
      }
      out.push({
        ...(column ? { column } : {}),
        ...(columnId ? { columnId } : {}),
        kind: 'summary',
        op,
        ...(sheet ? { sheet } : {}),
        statePath: item.statePath,
        ...(tableId ? { tableId } : {}),
      });
    } else if (item.kind === 'chart') {
      const labelColumn = cleanOptString(item.labelColumn);
      const valueColumn = cleanOptString(item.valueColumn);
      if (!labelColumn || !valueColumn) continue;
      const chartType =
        item.chartType === 'area' ||
        item.chartType === 'bar' ||
        item.chartType === 'line' ||
        item.chartType === 'pie'
          ? item.chartType
          : undefined;
      const title = cleanOptString(item.title);
      out.push({
        ...(chartType ? { chartType } : {}),
        kind: 'chart',
        labelColumn,
        ...(sheet ? { sheet } : {}),
        statePath: item.statePath,
        ...(tableId ? { tableId } : {}),
        ...(title ? { title } : {}),
        valueColumn,
      });
    } else if (item.kind === 'diagramStatus') {
      const idColumn = cleanOptString(item.idColumn);
      const statusColumn = cleanOptString(item.statusColumn);
      if (!idColumn || !statusColumn) continue;
      out.push({
        idColumn,
        kind: 'diagramStatus',
        ...(sheet ? { sheet } : {}),
        statePath: item.statePath,
        statusColumn,
        ...(tableId ? { tableId } : {}),
      });
    }
  }

  return out;
};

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
