import { isRecord } from '../../../internal/engine-kit';
import { summaryNamed } from '../../functions';
import { isDecimal, toDecimal } from '../../values';
import { listOf, shapeOf } from './checks';
import { isAggregateName } from './evaluate';
import { childNodes, formatCellRef, parseCellRefCoords } from './parser';
import {
  isBlockedPropertyKey,
  scalarToScaled,
  toValue,
  wireDecimal,
  type DecimalValue,
  type FormulaAstNode,
  type FormulaErrorCode,
  type FormulaLimits,
  type FormulaScalar,
} from './scalars';

/** Which side of its suggestions a document shows. */
export type AuthoredMode = 'accepted' | 'all' | 'original';
/** Structured payload carrying `authored`, `children`, `colSpan`, `header`, `id`, and more for the records formula and workbook engine. */
export type LedgerTableNodeLike = Readonly<{
  authored?: ReadonlyArray<Readonly<{ kind?: string }>>;
  children?: readonly unknown[];
  colSpan?: number;
  header?: boolean;
  id?: string;
  rowSpan?: number;
  text?: string;
  type?: string;
}>;

/** Structured payload carrying `col`, `colSpan`, `display`, `error`, `formula`, and more for the records formula and workbook engine. */
export type LedgerCellResult = Readonly<{
  col: number;
  colSpan: number;
  display: string;
  error?: FormulaErrorCode;
  formula?: string;
  isFormula: boolean;
  isHeader: boolean;
  rawText: string;
  ref: string;
  row: number;
  rowSpan: number;
  value: FormulaScalar;
}>;

/** Structured payload carrying `avg`, `col`, `count`, `header`, `max`, and more for the records formula and workbook engine. */
export type LedgerColumnSummary = Readonly<{
  avg: DecimalValue | null;
  col: number;
  count: number;
  header: string;
  max: DecimalValue | null;
  min: DecimalValue | null;
  slug: string;
  sum: DecimalValue | null;
}>;

/** Structured payload carrying `authoredMode`, `headerRow`, `limits` for the records formula and workbook engine. */
export type LedgerEvaluateOptions = Readonly<{
  authoredMode?: AuthoredMode;
  headerRow?: boolean;
  limits?: FormulaLimits;
}>;

/** Structured payload carrying `budgetExceeded`, `cellByCoord`, `cellByRef`, `colCount`, `columnHeaders`, and more for the records formula and workbook engine. */
export type LedgerEvaluation = Readonly<{
  budgetExceeded?: boolean;
  cellByCoord: ReadonlyMap<string, LedgerCellResult>;
  cellByRef: ReadonlyMap<string, LedgerCellResult>;
  colCount: number;
  columnHeaders: readonly string[];
  columnSlugs: readonly string[];
  errorCount: number;
  excludedRowIndices?: ReadonlySet<number>;
  footerRowIndices?: ReadonlySet<number>;
  formulaCount: number;
  hasHeaderRow: boolean;
  rowCount: number;
  rowIds?: readonly string[];
  rows: ReadonlyArray<readonly LedgerCellResult[]>;
  summaries: readonly LedgerColumnSummary[];
  workCount: number;
}>;

const MAX_NODE_DEPTH = 64;
const MAX_LEDGER_ROWS = 2000;
const MAX_LEDGER_COLS = 200;
const FOOTER_LABEL_RE = /^(total|totals|subtotal|grand\s+total|summary)$/i;

/** Whether a suggestion takes the node out of the version that a reader asked for. */
function isHidden(node: LedgerTableNodeLike, mode: AuthoredMode): boolean {
  if (mode === 'all' || !Array.isArray(node.authored)) return false;
  const kind = mode === 'original' ? 'insert' : 'delete';
  return node.authored.some((mark) => mark?.kind === kind);
}

/** The text of a node, with a line for each block. Null when the nodes nest too deep. */
export function nodeText(
  node: unknown,
  mode: AuthoredMode,
  depth = 0
): string | null {
  if (depth > MAX_NODE_DEPTH) return null;
  if (!isRecord(node) || isHidden(node, mode)) return '';
  if (typeof node.text === 'string') return node.text;
  let out = '';
  for (const child of Array.isArray(node.children) ? node.children : []) {
    const text = nodeText(child, mode, depth + 1);
    if (text === null) return null;
    const isBlock = isRecord(child) && !('text' in child);
    out += out && text && isBlock ? `\n${text}` : text;
  }
  return out;
}

/** Runs slugify column header from `header`, `fallbackIndex` within the records formula and workbook engine. */
export function slugifyColumnHeader(
  header: string,
  fallbackIndex: number
): string {
  const slug = header
    .trim()
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, '_')
    .replaceAll(/^_+|_+$/g, '');
  if (!slug || isBlockedPropertyKey(slug)) return `col_${fallbackIndex + 1}`;
  return /^[0-9]/.test(slug) ? `col_${slug}` : slug;
}

/** Returns whether the given input satisfies the valid ledger table node check in the records formula and workbook engine. */
export const isValidLedgerTableNode = (
  value: unknown
): value is LedgerTableNodeLike =>
  shapeOf({
    children: listOf(shapeOf({ children: Array.isArray }), MAX_LEDGER_ROWS),
  })(value);

export type GridCell = Pick<
  LedgerCellResult,
  'col' | 'colSpan' | 'isHeader' | 'rawText' | 'ref' | 'row' | 'rowSpan'
>;
export type LedgerGrid = Readonly<{
  /** The cell at `row:col`. A merged cell is at every place that it covers. */
  cells: ReadonlyMap<string, GridCell>;
  colCount: number;
  columnHeaders: readonly string[];
  columnSlugs: readonly string[];
  excluded: ReadonlySet<number>;
  hasHeaderRow: boolean;
  id: string;
  rowCount: number;
  rowIds: readonly string[];
  rows: ReadonlyArray<readonly GridCell[]>;
}>;
export const isFormulaCell = (cell: GridCell): boolean =>
  cell.rawText.startsWith('=');
export const cellAtRef = (grid: LedgerGrid, ref: string) => {
  const at = parseCellRefCoords(ref);
  return at ? grid.cells.get(`${at.row}:${at.col}`) : undefined;
};

/** The cells of a table at their places. `budget` is shared by all tables of a workbook. */
export function prepareGrid(
  table: LedgerTableNodeLike,
  id: string,
  mode: AuthoredMode,
  headerRow: boolean | undefined,
  budget: { cells: number; occupied: number; maxCells: number }
): LedgerGrid | Readonly<{ colCount: number; isTooLarge: true }> {
  const source = (
    Array.isArray(table.children) ? table.children : []
  ) as ReadonlyArray<LedgerTableNodeLike | undefined>;
  if (source.length > MAX_LEDGER_ROWS) return { colCount: 0, isTooLarge: true };
  const cells = new Map<string, GridCell>();
  const rows: GridCell[][] = [];
  const rowIds: string[] = [];
  const excluded = new Set<number>();
  let colCount = 0;

  for (const [row, rowNode] of source.entries()) {
    const ownId = typeof rowNode?.id === 'string' ? rowNode.id.trim() : '';
    rowIds.push(ownId || `row-${row}`);
    if (rowNode && isHidden(rowNode, mode)) excluded.add(row);
    const placed: GridCell[] = [];
    let col = 0;
    for (const node of Array.isArray(rowNode?.children)
      ? rowNode.children
      : []) {
      budget.cells += 1;
      while (cells.has(`${row}:${col}`)) col += 1;
      const cell = (node ?? {}) as LedgerTableNodeLike;
      const span = (size = 1) => Math.max(1, Math.min(64, Math.trunc(size)));
      const [colSpan, rowSpan] = [span(cell.colSpan), span(cell.rowSpan)];
      budget.occupied += colSpan * rowSpan;
      const isOver =
        col + colSpan > MAX_LEDGER_COLS || budget.occupied > budget.maxCells;
      const text = isOver ? null : nodeText(cell, mode);
      if (text === null) return { colCount, isTooLarge: true };
      const isHeader = cell.header === true || cell.type === 'th';
      const ref = formatCellRef(row, col);
      const rawText = text.trim();
      const at = { col, colSpan, isHeader, rawText, ref, row, rowSpan };
      placed.push(at);
      for (let r = 0; r < rowSpan; r += 1) {
        for (let c = 0; c < colSpan; c += 1) {
          cells.set(`${row + r}:${col + c}`, at);
        }
      }
      col += colSpan;
      colCount = Math.max(colCount, col);
    }
    rows.push(placed);
  }

  const hasHeaderRow = headerRow ?? !!rows[0]?.some((cell) => cell.isHeader);
  const columnHeaders: string[] = [];
  const columnSlugs: string[] = [];
  for (let col = 0; col < colCount; col += 1) {
    const header = hasHeaderRow ? cells.get(`0:${col}`)?.rawText : '';
    const label = header || formatCellRef(0, col).slice(0, -1);
    const base = slugifyColumnHeader(label, col);
    let slug = base;
    for (let next = 2; columnSlugs.includes(slug); next += 1) {
      slug = `${base}_${next}`;
    }
    columnHeaders.push(label);
    columnSlugs.push(slug);
  }
  return {
    cells,
    colCount,
    columnHeaders,
    columnSlugs,
    excluded,
    hasHeaderRow,
    id,
    rowCount: source.length,
    rowIds,
    rows,
  };
}

/** Whether a function in the formula sums up the column, such as `SUM(price)` or `MAX(C2:C9)`. */
export function totalsColumn(
  node: FormulaAstNode,
  grid: LedgerGrid,
  col: number
): boolean {
  const namesColumn = (arg: FormulaAstNode): boolean => {
    if (arg.kind === 'identifier') {
      return arg.name.toLowerCase() === grid.columnSlugs[col];
    }
    if (arg.kind !== 'range') return false;
    const [from, to] = [arg.from, arg.to].map(parseCellRefCoords);
    return from?.col === col && to?.col === col && from.row !== to.row;
  };
  return (
    (node.kind === 'call' &&
      isAggregateName(node.name) &&
      node.args.some(namesColumn)) ||
    childNodes(node).some((child) => totalsColumn(child, grid, col))
  );
}

export type GridWork = { count: number; exceeded: boolean; limit: number };

/** What a reader gets of the grid: its answers, a summary of each column, and the rows that only hold totals. */
export function summarizeGrid(
  grid: LedgerGrid,
  evaluate: (cell: GridCell) => LedgerCellResult,
  astOf: (cell: GridCell) => FormulaAstNode | null,
  work: GridWork
): LedgerEvaluation {
  const { colCount, columnHeaders, columnSlugs, excluded, hasHeaderRow } = grid;
  const rows = grid.rows.map((row) => row.map(evaluate));
  const all = rows.flat();
  const cellByCoord = new Map<string, LedgerCellResult>();
  for (const cell of all) {
    for (let r = 0; r < cell.rowSpan; r += 1) {
      for (let c = 0; c < cell.colSpan; c += 1) {
        cellByCoord.set(`${cell.row + r}:${cell.col + c}`, cell);
      }
    }
  }
  const isData = (row: number) => row >= Number(hasHeaderRow);
  const isTotal = (cell: GridCell) => {
    const ast = astOf(cell);
    return !!ast && totalsColumn(ast, grid, cell.col);
  };
  const filled = all.filter(
    (cell) =>
      isData(cell.row) &&
      !excluded.has(cell.row) &&
      cell.value !== null &&
      cell.value !== '' &&
      !cell.error &&
      !isTotal(cell)
  );
  const summaries = columnSlugs.map((slug, col): LedgerColumnSummary => {
    const values = filled.filter((cell) => cell.col === col);
    const numbers = values.flatMap(({ value }) => {
      const number = toDecimal(toValue(value));
      return number ? [number] : [];
    });
    const sum = summaryNamed('SUM')?.(numbers) ?? null;
    const summary = (name: string) => {
      const answer = summaryNamed(name)?.(numbers) ?? null;
      // One column of numbers that don't fit has no summary at all.
      return numbers.length > 0 && isDecimal(sum) && isDecimal(answer)
        ? wireDecimal(answer)
        : null;
    };
    return {
      avg: summary('AVG'),
      col,
      count: values.length,
      header: columnHeaders[col],
      max: summary('MAX'),
      min: summary('MIN'),
      slug,
      sum: summary('SUM'),
    };
  });

  const footerRowIndices = new Set<number>();
  for (const [row, cells] of rows.entries()) {
    if (!isData(row) || excluded.has(row)) continue;
    const formulas = cells.filter((cell) => cell.isFormula);
    const literals = cells.filter((cell) => !cell.isFormula && cell.rawText);
    const totals = formulas.filter((cell) => {
      const ast = astOf(cell);
      return ast?.kind === 'call' && isAggregateName(ast.name) && isTotal(cell);
    });
    const hasNumber = literals.some(
      ({ value }) => scalarToScaled(value) !== null
    );
    const isTotals =
      formulas.length > 0 && totals.length === formulas.length && !hasNumber;
    const isLabeled =
      row === grid.rowCount - 1 &&
      FOOTER_LABEL_RE.test(literals[0]?.rawText ?? '') &&
      (totals.length > 0 || hasNumber);
    if (isTotals || isLabeled) footerRowIndices.add(row);
  }

  return {
    ...(work.exceeded ? { budgetExceeded: true } : {}),
    cellByCoord,
    cellByRef: new Map(all.map((cell) => [cell.ref, cell])),
    colCount,
    columnHeaders,
    columnSlugs,
    errorCount: all.filter((cell) => cell.error).length,
    excludedRowIndices: excluded,
    footerRowIndices,
    formulaCount: all.filter((cell) => cell.isFormula).length,
    hasHeaderRow,
    rowCount: grid.rowCount,
    rowIds: grid.rowIds,
    rows,
    summaries,
    workCount: work.count,
  };
}
