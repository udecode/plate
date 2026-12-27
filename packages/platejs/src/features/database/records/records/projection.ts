import { hasBlockedPathKey } from './bases-schema';
import type {
  BasesEvaluatedRow,
  RecordFieldValue,
  WorkspaceRecord,
} from './bases-types';
import type { LedgerEvaluation } from './grid';
import {
  formatFormulaScalar,
  isBlockedPropertyKey,
  isDecimalValue,
  isFormulaError,
  readFileMetaProperty,
  type FormulaScalar,
} from './scalars';

export const TIMELINE_START_CANDIDATES = [
  'start',
  'start_date',
  'startDate',
  'date',
] as const;

export const TIMELINE_END_CANDIDATES = [
  'end',
  'end_date',
  'endDate',
  'due',
  'due_date',
] as const;

export const TIMELINE_DEP_CANDIDATES = [
  'depends_on',
  'dependencies',
  'blocked_by',
] as const;

export const TIMELINE_COLOR_CANDIDATES = [
  'status',
  'stage',
  'category',
  'owner',
] as const;

export const TIMELINE_MILESTONE_CANDIDATES = [
  'milestone',
  'is_milestone',
] as const;

export const CALENDAR_DATE_CANDIDATES = [
  'date',
  'start',
  'start_date',
  'startDate',
  'due',
  'due_date',
] as const;

export const CALENDAR_END_CANDIDATES = [
  'end',
  'end_date',
  'endDate',
  'due',
  'due_date',
] as const;

/** Structured payload carrying `columnLabels`, `columns`, `records` for the records formula and workbook engine. */
export type LedgerRecordsProjection = Readonly<{
  columnLabels: Readonly<Record<string, string>>;
  columns: readonly string[];
  records: readonly WorkspaceRecord[];
}>;

function scalarToRecordFieldValue(value: FormulaScalar): RecordFieldValue {
  if (
    value === null ||
    typeof value === 'boolean' ||
    typeof value === 'string'
  ) {
    return value;
  }
  if (isDecimalValue(value)) return value;
  if (isFormulaError(value)) return value.error;
  if (Array.isArray(value)) {
    return value.map((item) => formatFormulaScalar(item));
  }
  return formatFormulaScalar(value);
}

/**
 * Projects a live `LedgerEvaluation` (excluding headers, excluded authored rows,
 * and aggregate/total footer rows, while inheriting `rowSpan` cell values via
 * `cellByCoord`) into `WorkspaceRecord[]` so inline tables share the same
 * multi-view projections as `.base` query blocks.
 */
export function ledgerEvaluationToRecords(
  evaluation: LedgerEvaluation
): LedgerRecordsProjection {
  const columns: string[] = [];
  const columnLabels = Object.create(null) as Record<string, string>;
  for (let c = 0; c < evaluation.colCount; c += 1) {
    const rawSlug = evaluation.columnSlugs[c] ?? `col_${c + 1}`;
    const safeSlug = isBlockedPropertyKey(rawSlug) ? `col_${c + 1}` : rawSlug;
    columns.push(safeSlug);
    columnLabels[safeSlug] = evaluation.columnHeaders[c] || safeSlug;
  }

  const dataStartRow = evaluation.hasHeaderRow ? 1 : 0;
  const records: WorkspaceRecord[] = [];
  for (let r = dataStartRow; r < evaluation.rowCount; r += 1) {
    if (evaluation.excludedRowIndices?.has(r)) continue;
    if (evaluation.footerRowIndices?.has(r)) continue;

    const properties = Object.create(null) as Record<string, RecordFieldValue>;
    let hasAnyValue = false;
    let firstLabel = '';

    for (let c = 0; c < evaluation.colCount; c += 1) {
      const colKey = columns[c] ?? `col_${c + 1}`;
      const cell = evaluation.cellByCoord.get(`${r}:${c}`);
      const fieldVal = cell ? scalarToRecordFieldValue(cell.value) : null;
      properties[colKey] = fieldVal;
      if (fieldVal !== null && fieldVal !== '') {
        hasAnyValue = true;
        if (!firstLabel && cell) {
          firstLabel =
            cell.display || cell.rawText || formatFormulaScalar(cell.value);
        }
      }
    }

    if (!hasAnyValue) continue;
    const rowId = evaluation.rowIds?.[r] ?? `row-${r}`;
    const name = firstLabel || rowId;
    records.push({
      file: {
        ext: 'row',
        folder: 'ledger',
        name,
        path: `ledger/${rowId}`,
      },
      id: rowId,
      properties,
    });
  }

  return {
    columnLabels,
    columns,
    records,
  };
}

export function readProjectedRowField(
  row: BasesEvaluatedRow,
  field: string | undefined
): FormulaScalar {
  if (!field || hasBlockedPathKey(field)) return null;
  if (Object.hasOwn(row.values, field)) return row.values[field] ?? null;
  if (field.startsWith('formula.')) {
    const fName = field.slice('formula.'.length);
    return Object.hasOwn(row.formulas, fName)
      ? (row.formulas[fName] ?? null)
      : null;
  }
  if (field.startsWith('file.')) {
    return readFileMetaProperty(row.file, field.slice('file.'.length));
  }
  if (field.startsWith('note.')) {
    const bare = field.slice('note.'.length);
    if (Object.hasOwn(row.values, bare)) return row.values[bare] ?? null;
  }
  return null;
}

export function firstPresentField(
  rows: readonly BasesEvaluatedRow[],
  candidates: readonly string[]
): string | undefined {
  for (const candidate of candidates) {
    for (const row of rows) {
      const val = readProjectedRowField(row, candidate);
      if (val !== null && val !== '') return candidate;
    }
  }
  return undefined;
}

export function resolveRowLabel(row: BasesEvaluatedRow): string {
  for (const field of ['title', 'name', 'task', 'item', 'file.name'] as const) {
    const formatted = formatFormulaScalar(readProjectedRowField(row, field));
    if (formatted) return formatted;
  }
  for (const val of Object.values(row.values)) {
    const text = formatFormulaScalar(val);
    if (text) return text;
  }
  return row.file.name || row.id;
}
