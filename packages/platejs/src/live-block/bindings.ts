import { isRecord } from '../internal/engine-kit';
import { hasControlChar } from '../safety/untrusted';
import { FORBIDDEN_KEYS, MAX_EXPLAINER_BINDINGS } from './source-validation';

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
