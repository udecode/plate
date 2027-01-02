import { hasBlockedPathKey } from './bases-schema';
import type {
  BasesEvaluatedRow,
  BasesViewSpec,
  RecordFieldValue,
  WorkspaceRecord,
} from './bases-types';
import type { LedgerEvaluation } from './grid';
import {
  fileProperty,
  formatFormulaScalar,
  isBlockedPropertyKey,
  isDecimalValue,
  type FormulaScalar,
} from './scalars';

/** Which fields a view tries when its config names none. */
const GUESSES = {
  calendar: {
    dateField: ['date', 'start', 'start_date', 'startDate', 'due', 'due_date'],
    endDateField: ['end', 'end_date', 'endDate', 'due', 'due_date'],
  },
  gallery: { coverField: ['cover', 'image', 'thumbnail', 'avatar'] },
  timeline: {
    startField: ['start', 'start_date', 'startDate', 'date'],
    endField: ['end', 'end_date', 'endDate', 'due', 'due_date'],
    dependencyField: ['depends_on', 'dependencies', 'blocked_by'],
    colorField: ['status', 'stage', 'category', 'owner'],
    milestoneField: ['milestone', 'is_milestone'],
  },
} as const;
type Guesses = typeof GUESSES;
export type GuessedKey<K extends keyof Guesses> = keyof Guesses[K];

/** The fields that `view` may guess, so that a query reads them too. */
export function guessedFields(view: BasesViewSpec): readonly string[] {
  const { type } = view;
  if (type !== 'calendar' && type !== 'gallery' && type !== 'timeline') {
    return [];
  }
  const config: Readonly<Record<string, unknown>> = view[type] ?? {};
  return Object.entries<readonly string[]>(GUESSES[type]).flatMap(
    ([key, names]) => (config[key] ? [] : names)
  );
}
/** The field from the config, or else the first guess that a row has a value for. */
export function fieldOf<K extends keyof Guesses>(
  rows: readonly BasesEvaluatedRow[],
  kind: K,
  key: GuessedKey<K>,
  configured: string | undefined
): string | undefined {
  const names = GUESSES[kind][key] as readonly string[];
  const hasValue = (name: string) =>
    rows.some((row) => (readProjectedRowField(row, name) ?? '') !== '');
  return configured ?? names.find(hasValue);
}

/** Structured payload carrying `columnLabels`, `columns`, `records` for the records formula and workbook engine. */
export type LedgerRecordsProjection = Readonly<{
  columnLabels: Readonly<Record<string, string>>;
  columns: readonly string[];
  records: readonly WorkspaceRecord[];
}>;

export function toFieldValue(value: FormulaScalar): RecordFieldValue {
  if (Array.isArray(value)) return value.map(formatFormulaScalar);
  return typeof value === 'object' && !isDecimalValue(value) && value !== null
    ? formatFormulaScalar(value)
    : value;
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
  const { cellByCoord, excludedRowIndices, footerRowIndices, rowIds } =
    evaluation;
  const columnLabels: Record<string, string> = Object.create(null);
  const columns = Array.from({ length: evaluation.colCount }, (_, at) => {
    const preset = `col_${at + 1}`;
    const slug = evaluation.columnSlugs[at] ?? preset;
    const key = isBlockedPropertyKey(slug) ? preset : slug;
    columnLabels[key] = evaluation.columnHeaders[at] || key;
    return key;
  });
  const records: WorkspaceRecord[] = [];
  const first = evaluation.hasHeaderRow ? 1 : 0;
  for (let at = first; at < evaluation.rowCount; at += 1) {
    if (excludedRowIndices?.has(at) || footerRowIndices?.has(at)) continue;
    const properties: Record<string, RecordFieldValue> = Object.create(null);
    let isEmpty = true;
    let label = '';
    for (const [col, key] of columns.entries()) {
      const cell = cellByCoord.get(`${at}:${col}`);
      const value = cell ? toFieldValue(cell.value) : null;
      properties[key] = value;
      if (!cell || value === null || value === '') continue;
      isEmpty = false;
      label ||= cell.display || cell.rawText || formatFormulaScalar(cell.value);
    }
    if (isEmpty) continue;
    const id = rowIds?.[at] ?? `row-${at}`;
    records.push({
      file: {
        ext: 'row',
        folder: 'ledger',
        name: label || id,
        path: `ledger/${id}`,
      },
      id,
      properties,
    });
  }
  return { columnLabels, columns, records };
}

export function readProjectedRowField(
  { file, formulas, values }: BasesEvaluatedRow,
  field: string | undefined
): FormulaScalar {
  if (!field || hasBlockedPathKey(field)) return null;
  if (Object.hasOwn(values, field)) return values[field] ?? null;
  const [, root, name] = /^(file|formula|note)\.([^]+)$/.exec(field) ?? [];
  if (root === 'file') return fileProperty(file, name);
  const owner = root === 'formula' ? formulas : values;
  return root && Object.hasOwn(owner, name) ? (owner[name] ?? null) : null;
}
/** What a row is called in a chart or a pivot. */
export const bucketLabel = (
  row: BasesEvaluatedRow,
  field: string | undefined
): string =>
  formatFormulaScalar(readProjectedRowField(row, field)) || 'Uncategorized';

export function resolveRowLabel(row: BasesEvaluatedRow): string {
  const named = ['title', 'name', 'task', 'item', 'file.name'].map((field) =>
    readProjectedRowField(row, field)
  );
  const candidates = [...named, ...Object.values(row.values)];
  const texts = candidates.map(formatFormulaScalar);
  return texts.find(Boolean) ?? (row.file.name || row.id);
}
