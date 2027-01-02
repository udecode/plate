import {
  hasDangerousCsvFormulaLead,
  quoteCsvField,
} from '../../../internal/edge-csv';
import {
  prepareGrid,
  type LedgerEvaluateOptions,
  type LedgerEvaluation,
  type LedgerTableNodeLike,
} from './grid';
import {
  DEFAULT_MAX_EVAL_DEPTH,
  DEFAULT_MAX_STEPS,
  formatFormulaScalar,
  isFormulaError,
  normalizeCanonicalScalar,
  isDecimalValue,
  type FormulaScalar,
} from './scalars';
import { evaluateSheets } from './workbook';

const MAX_LEDGER_GRID_CELLS = 10_000;
/** A table node never changes, so its evaluation without options doesn't either. */
const EVALUATIONS = new WeakMap<LedgerTableNodeLike, LedgerEvaluation>();

/** Evaluates ledger table from `tableNode`, `options` deterministically in the records formula and workbook engine. */
export function evaluateLedgerTable(
  tableNode: LedgerTableNodeLike,
  options?: LedgerEvaluateOptions
): LedgerEvaluation {
  const known = options ? undefined : EVALUATIONS.get(tableNode);
  if (known) return known;
  const budget = { cells: 0, maxCells: MAX_LEDGER_GRID_CELLS, occupied: 0 };
  const mode = options?.authoredMode ?? 'accepted';
  const grid = prepareGrid(tableNode, '', mode, options?.headerRow, budget);
  if ('isTooLarge' in grid) {
    return {
      budgetExceeded: true,
      cellByCoord: new Map(),
      cellByRef: new Map(),
      colCount: grid.colCount,
      columnHeaders: [],
      columnSlugs: [],
      errorCount: 1,
      formulaCount: 0,
      hasHeaderRow: false,
      rowCount: tableNode.children?.length ?? 0,
      rows: [],
      summaries: [],
      workCount: budget.cells,
    };
  }
  const limit =
    options?.limits?.maxSteps ??
    Math.max(DEFAULT_MAX_STEPS, Math.min(250_000, budget.cells * 64));
  const { sheets } = evaluateSheets({
    find: () => undefined,
    limits: options?.limits,
    maxDepth: DEFAULT_MAX_EVAL_DEPTH,
    named: new Map(),
    readsPositions: false,
    sheets: [grid],
    work: { count: budget.cells, exceeded: false, limit },
  });
  if (!options) EVALUATIONS.set(tableNode, sheets[0]);
  return sheets[0];
}

/**
 * Neutralizes spreadsheet formula injection (OWASP CSV Injection) across headers and cells.
 * Pure finite numeric outputs (e.g. `-50.00` from the decimal engine) stay numeric;
 * all untrusted strings with leading whitespace/control + `[=+\-@\t\r\n＝＋－＠]`
 * are prefixed with `'` and RFC-4180 quoted.
 * Note: Spreadsheet apps such as Excel may strip leading `'` if a user re-saves CSV.
 */
export function sanitizeSpreadsheetCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'boolean') return String(value);
  if (typeof value === 'number') {
    return Number.isFinite(value) ? quoteCsvField(String(value), true) : '';
  }
  const number = isDecimalValue(value) ? normalizeCanonicalScalar(value) : null;
  if (isDecimalValue(number)) return quoteCsvField(number.value, true);
  let text: string;
  if (typeof value === 'string') text = value;
  else if (Array.isArray(value) || isFormulaError(value)) {
    text = formatFormulaScalar(normalizeCanonicalScalar(value));
  } else text = JSON.stringify(value);
  const isUnsafe = hasDangerousCsvFormulaLead(text, {
    skipUnicodeSpaces: true,
  });
  return quoteCsvField(isUnsafe ? `'${text}` : text, true);
}

/** Serializes ledger csv from `evaluation`, `options` into an external export artifact in the records formula and workbook engine. */
export function exportLedgerCsv(
  evaluation: LedgerEvaluation,
  options?: Readonly<{ includeSummaries?: boolean }>
): string {
  const { colCount, rows, summaries } = evaluation;
  const lines = rows.map((row) => {
    const line = Array.from({ length: colCount }, () => '');
    for (const { col, isHeader, rawText, value } of row) {
      line[col] = sanitizeSpreadsheetCell(isHeader ? rawText : value);
    }
    return line;
  });
  if (options?.includeSummaries && summaries.some(({ sum }) => sum !== null)) {
    lines.push(
      summaries.map(({ sum }, at) =>
        sanitizeSpreadsheetCell(sum ?? (at === 0 ? 'Total' : null))
      )
    );
  }
  return lines.map((line) => line.join(',')).join('\r\n');
}

/** Serializes records rows csv from `columns`, `columnLabels`, `rows` into an external export artifact in the records formula and workbook engine. */
export function exportRecordsRowsCsv(
  columns: readonly string[],
  columnLabels: Readonly<Record<string, string>>,
  rows: ReadonlyArray<Readonly<Record<string, FormulaScalar>>>
): string {
  const own = <T, O>(
    from: Readonly<Record<string, T>>,
    key: string,
    other: O
  ) => (Object.hasOwn(from, key) ? from[key] : other);
  return [
    columns.map((column) => own(columnLabels, column, column)),
    ...rows.map((row) => columns.map((column) => own(row, column, null))),
  ]
    .map((line) => line.map(sanitizeSpreadsheetCell).join(','))
    .join('\r\n');
}
