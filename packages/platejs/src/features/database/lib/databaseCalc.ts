import { parseCell, readCell } from './databaseCells';
import { applyViewQuery } from './databaseQuery';
import {
  applySchemaChange,
  isSelectProperty,
  parseSchemaChange,
} from './databaseSchema';
import {
  type AddOption,
  type CalculationOperator,
  type Cell,
  type DatabaseAutofillAction,
  type DatabaseProperties,
  type DatabasePropertyAI,
  type DatabaseRow,
  type DatabaseRowValues,
  type DatabaseSnapshot,
  DEFAULT_AUTOFILL_LANGUAGE,
  type ValueProperty,
} from './databaseTypes';

const minMaxNumbers = (
  values: readonly number[]
): { max: number; min: number } => {
  let min = values[0];
  let max = values[0];
  for (let i = 1; i < values.length; i += 1) {
    const value = values[i];
    if (value < min) min = value;
    if (value > max) max = value;
  }
  return { max, min };
};

/** Formatted summary label and numeric value produced by `calculateColumn`. */
export type ColumnCalculationResult = {
  formatted: string;
  value: number | string | null;
};

const formatNumberResult = (value: number): string =>
  Number.isInteger(value) ? String(value) : String(Number(value.toFixed(2)));

const formatPercent = (
  part: number,
  total: number
): ColumnCalculationResult => {
  if (total === 0) return { formatted: '0%', value: 0 };
  const pct = Math.round((part / total) * 100);

  return { formatted: `${pct}%`, value: pct };
};

/** Compute a single column summary calculation across a list of rows. */
export function calculateColumn(
  rows: readonly DatabaseRow[],
  property: DatabaseProperties[number],
  operator: CalculationOperator
): ColumnCalculationResult {
  if (operator === 'none') return { formatted: '', value: null };
  if (operator === 'count_all') {
    return { formatted: String(rows.length), value: rows.length };
  }

  const total = rows.length;

  if (property.type === 'checkbox') {
    let checked = 0;
    for (const row of rows) {
      if (readCell(property, row.cells[property.id]).value === true) {
        checked += 1;
      }
    }
    const unchecked = total - checked;

    switch (operator) {
      case 'checked': {
        return { formatted: String(checked), value: checked };
      }
      case 'unchecked': {
        return { formatted: String(unchecked), value: unchecked };
      }
      case 'percent_checked': {
        return formatPercent(checked, total);
      }
      case 'percent_unchecked': {
        return formatPercent(unchecked, total);
      }
      default: {
        return { formatted: '', value: null };
      }
    }
  }

  let nonEmpty = 0;
  let valueCount = 0;
  const uniqueKeys = new Set<string>();
  const numbers: number[] = [];
  const dates: string[] = [];

  for (const row of rows) {
    if (property.type === 'title') {
      const text = row.title?.trim() ?? '';
      if (text.length > 0) {
        nonEmpty += 1;
        valueCount += 1;
        uniqueKeys.add(text);
      }
      continue;
    }

    const cell = readCell(property, row.cells[property.id], row);

    switch (cell.type) {
      case 'text':
      case 'url': {
        const text = cell.value?.trim() ?? '';
        if (text.length > 0) {
          nonEmpty += 1;
          valueCount += 1;
          uniqueKeys.add(text);
        }
        break;
      }
      case 'created-time':
      case 'date':
      case 'edited-time': {
        if (cell.value !== null) {
          const day = cell.value.slice(0, 10);
          nonEmpty += 1;
          valueCount += 1;
          uniqueKeys.add(day);
          dates.push(day);
        }
        break;
      }
      case 'number': {
        if (cell.value !== null) {
          nonEmpty += 1;
          valueCount += 1;
          uniqueKeys.add(String(cell.value));
          numbers.push(cell.value);
        }
        break;
      }
      case 'select':
      case 'status': {
        if (cell.value !== null) {
          nonEmpty += 1;
          valueCount += 1;
          uniqueKeys.add(cell.value.id);
        }
        break;
      }
      case 'multi-select': {
        if (cell.value.length > 0) {
          nonEmpty += 1;
          valueCount += cell.value.length;
          for (const option of cell.value) uniqueKeys.add(option.id);
        }
        break;
      }
      case 'files':
      case 'person': {
        if (cell.value.length > 0) {
          nonEmpty += 1;
          valueCount += cell.value.length;
          for (const entry of cell.value) uniqueKeys.add(entry);
        }
        break;
      }
      case 'checkbox': {
        break;
      }
    }
  }

  const empty = total - nonEmpty;

  switch (operator) {
    case 'count_values': {
      return { formatted: String(valueCount), value: valueCount };
    }
    case 'count_unique': {
      return { formatted: String(uniqueKeys.size), value: uniqueKeys.size };
    }
    case 'count_empty': {
      return { formatted: String(empty), value: empty };
    }
    case 'count_not_empty': {
      return { formatted: String(nonEmpty), value: nonEmpty };
    }
    case 'percent_empty': {
      return formatPercent(empty, total);
    }
    case 'percent_not_empty': {
      return formatPercent(nonEmpty, total);
    }
    case 'sum': {
      if (property.type !== 'number' || numbers.length === 0) {
        return { formatted: '', value: null };
      }
      const sum = numbers.reduce((acc, n) => acc + n, 0);

      return { formatted: formatNumberResult(sum), value: sum };
    }
    case 'average': {
      if (property.type !== 'number' || numbers.length === 0) {
        return { formatted: '', value: null };
      }
      const avg = numbers.reduce((acc, n) => acc + n, 0) / numbers.length;

      return { formatted: formatNumberResult(avg), value: avg };
    }
    case 'median': {
      if (property.type !== 'number' || numbers.length === 0) {
        return { formatted: '', value: null };
      }
      const sorted = [...numbers].sort((a, b) => a - b);
      const mid = Math.floor(sorted.length / 2);
      const median =
        sorted.length % 2 === 1
          ? sorted[mid]
          : (sorted[mid - 1] + sorted[mid]) / 2;

      return { formatted: formatNumberResult(median), value: median };
    }
    case 'min': {
      if (property.type !== 'number' || numbers.length === 0) {
        return { formatted: '', value: null };
      }
      const { min } = minMaxNumbers(numbers);

      return { formatted: formatNumberResult(min), value: min };
    }
    case 'max': {
      if (property.type !== 'number' || numbers.length === 0) {
        return { formatted: '', value: null };
      }
      const { max } = minMaxNumbers(numbers);

      return { formatted: formatNumberResult(max), value: max };
    }
    case 'range': {
      if (property.type !== 'number' || numbers.length === 0) {
        return { formatted: '', value: null };
      }
      const { max, min } = minMaxNumbers(numbers);
      const range = max - min;

      return { formatted: formatNumberResult(range), value: range };
    }
    case 'earliest_date': {
      if (
        (property.type !== 'date' &&
          property.type !== 'created-time' &&
          property.type !== 'edited-time') ||
        dates.length === 0
      ) {
        return { formatted: '', value: null };
      }
      const earliest = dates.reduce((a, b) => (a < b ? a : b));

      return { formatted: earliest, value: earliest };
    }
    case 'latest_date': {
      if (
        (property.type !== 'date' &&
          property.type !== 'created-time' &&
          property.type !== 'edited-time') ||
        dates.length === 0
      ) {
        return { formatted: '', value: null };
      }
      const latest = dates.reduce((a, b) => (a > b ? a : b));

      return { formatted: latest, value: latest };
    }
    default: {
      return { formatted: '', value: null };
    }
  }
}

/** Plain string column headers and cell rows prepared for HTML, Markdown, CSV, or DOCX export. */
export type DatabaseExportTable = {
  columns: readonly string[];
  rows: ReadonlyArray<readonly string[]>;
  title: string;
};

const formatExportCell = (
  property: DatabaseProperties[number],
  row: DatabaseRow
): string => {
  if (property.type === 'title') return row.title?.trim() || 'Untitled';

  const cell = readCell(property, row.cells[property.id], row);

  switch (cell.type) {
    case 'checkbox': {
      return cell.value ? 'Yes' : '';
    }
    case 'created-time':
    case 'edited-time': {
      return cell.value ? cell.value.slice(0, 10) : '';
    }
    case 'date': {
      return cell.value ?? '';
    }
    case 'files':
    case 'person': {
      return cell.value.join(', ');
    }
    case 'multi-select': {
      return cell.value.map((option) => option.name).join(', ');
    }
    case 'number': {
      return cell.value === null ? '' : String(cell.value);
    }
    case 'select':
    case 'status': {
      return cell.value?.name ?? '';
    }
    case 'text':
    case 'url': {
      return cell.value ?? '';
    }
    default: {
      return '';
    }
  }
};

/** Project a `DatabaseSnapshot` and optional view into a flat `DatabaseExportTable`. */
export function buildDatabaseExportTable(
  snapshot: DatabaseSnapshot,
  viewId?: string | null,
  maxRows?: number
): DatabaseExportTable {
  const view =
    (viewId ? snapshot.views.find((v) => v.id === viewId) : undefined) ??
    snapshot.views[0];
  const hidden = new Set(view.config.hiddenProperties);
  const visible = snapshot.properties.filter(
    (property) => property.type === 'title' || !hidden.has(property.id)
  );
  const queried = applyViewQuery(snapshot.rows, snapshot.properties, view);
  const sliced = maxRows !== undefined ? queried.slice(0, maxRows) : queried;

  return {
    columns: visible.map((property) => property.name),
    rows: sliced.map((row) =>
      visible.map((property) => formatExportCell(property, row))
    ),
    title: snapshot.title?.trim() || 'Database',
  };
}

const escapeMarkdownCell = (value: string) =>
  value.replaceAll('|', '\\|').replaceAll(/\r?\n/g, ' ').trim();

/** Render a `DatabaseSnapshot` as a GitHub-flavored Markdown table with optional row limit. */
export function formatDatabaseMarkdown(
  snapshot: DatabaseSnapshot,
  viewId?: string | null,
  maxRows = 100
): string {
  const table = buildDatabaseExportTable(snapshot, viewId, maxRows);
  const header = `| ${table.columns.map(escapeMarkdownCell).join(' | ')} |`;
  const divider = `| ${table.columns.map(() => '---').join(' | ')} |`;
  const body = table.rows.map(
    (cells) => `| ${cells.map(escapeMarkdownCell).join(' | ')} |`
  );

  return [`### ${table.title}`, '', header, divider, ...body].join('\n');
}

/** Format the effective instruction prompt sent to a `DatabaseAutofillAdapter`. */
export function formatDatabaseAutofillPrompt(
  ai: DatabasePropertyAI
): string | undefined {
  if (ai.action !== 'translate') return ai.prompt;

  const language = ai.targetLanguage ?? DEFAULT_AUTOFILL_LANGUAGE;

  return ai.prompt
    ? `Translate into ${language}. ${ai.prompt}`
    : `Translate into ${language}.`;
}

/** Scoped input passed to a `DatabaseAutofillAdapter` for one target property and row subset. */
export type DatabaseAutofillInput = {
  action: DatabaseAutofillAction;
  database: DatabaseSnapshot;
  propertyId: string;
  rowIds: readonly string[];
  model?: string;
  prompt?: string;
  signal?: AbortSignal;
  targetLanguage?: string;
};

/** Single proposed cell value returned by a `DatabaseAutofillAdapter` for a row. */
export type DatabaseAutofillCellResult = {
  rowId: string;
  value: Cell | null;
};

/** Proposed option additions and cell values returned by a `DatabaseAutofillAdapter`. */
export type DatabaseAutofillResult = {
  cells: readonly DatabaseAutofillCellResult[];
  options?: readonly AddOption[];
};

/** Pluggable transport-agnostic AI autofill function configured on `BaseDatabasePlugin`. */
export type DatabaseAutofillAdapter = {
  run: (input: DatabaseAutofillInput) => Promise<DatabaseAutofillResult>;
};

/**
 * Scope an AI autofill response strictly to the requested property and rows,
 * skipping any row whose cell changed since the autofill run started.
 */
export function applyDatabaseAutofillResult(
  current: DatabaseSnapshot,
  input: Pick<DatabaseAutofillInput, 'database' | 'propertyId' | 'rowIds'>,
  result: DatabaseAutofillResult
): { options: AddOption[]; rows: DatabaseRowValues[] } {
  const property = current.properties.find(
    (candidate): candidate is ValueProperty =>
      candidate.type !== 'title' && candidate.id === input.propertyId
  );

  if (!property) return { options: [], rows: [] };

  const scopedOptions: AddOption[] = [];
  let nextProperties = current.properties;

  if (isSelectProperty(property) && result.options?.length) {
    for (const optionChange of result.options) {
      if (optionChange.propertyId !== property.id) continue;
      const parsed = parseSchemaChange(optionChange);
      if (!parsed.ok || parsed.value.type !== 'addOption') continue;
      try {
        nextProperties = applySchemaChange(nextProperties, parsed.value);
        scopedOptions.push(parsed.value);
      } catch {
        // Skip options that exceed limits or conflict with schema laws.
      }
    }
  }

  const effectiveProperty = nextProperties.find(
    (candidate): candidate is ValueProperty =>
      candidate.type !== 'title' && candidate.id === property.id
  );
  if (!effectiveProperty) return { options: [], rows: [] };

  const allowedRowIds = new Set(input.rowIds);
  const beforeRows = new Map(input.database.rows.map((row) => [row.id, row]));
  const currentRows = new Map(current.rows.map((row) => [row.id, row]));
  const rows: DatabaseRowValues[] = [];
  const seen = new Set<string>();

  for (const item of result.cells) {
    if (!allowedRowIds.has(item.rowId) || seen.has(item.rowId)) continue;
    seen.add(item.rowId);

    const beforeRow = beforeRows.get(item.rowId);
    const currentRow = currentRows.get(item.rowId);
    if (!beforeRow || !currentRow) continue;

    const beforeValue = beforeRow.cells[property.id] ?? null;
    const currentValue = currentRow.cells[property.id] ?? null;

    // Guard against late async responses overwriting a manual edit.
    if (JSON.stringify(beforeValue) !== JSON.stringify(currentValue)) continue;

    let validated: Cell | null;
    try {
      validated = parseCell(effectiveProperty, item.value);
    } catch {
      continue;
    }

    if (JSON.stringify(currentValue) === JSON.stringify(validated)) continue;

    rows.push({
      cells: { [property.id]: validated },
      rowId: item.rowId,
    });
  }

  return { options: scopedOptions, rows };
}
