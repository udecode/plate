import { isRecord } from '../../../../internal/engine-kit';
import { AGGREGATE_FN_NAMES } from './functions';
import { formatCellRef, parseCellRefCoords, parseFormula } from './parser';
import {
  addScaled,
  cleanDisplayDecimalString,
  divScaled,
  formatFormulaScalar,
  formatScaledDecimal,
  isFormulaError,
  parseDecimalToScaled,
  scalarToScaled,
  SCALE_FACTOR,
  isBlockedPropertyKey,
  type DecimalValue,
  type FormulaAstNode,
  type FormulaErrorCode,
  type FormulaLimits,
  type FormulaErrorValue,
  type FormulaMatrixValue,
  type FormulaParseResult,
  type FormulaScalar,
} from './scalars';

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
  authoredMode?: 'accepted' | 'all' | 'original';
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

function isSkippedByAuthoredMode(
  node: LedgerTableNodeLike,
  authoredMode: 'accepted' | 'all' | 'original'
): boolean {
  if (authoredMode === 'all' || !Array.isArray(node.authored)) return false;
  if (authoredMode === 'original') {
    return node.authored.some((mark) => mark?.kind === 'insert');
  }
  return node.authored.some((mark) => mark?.kind === 'delete');
}

export function extractNodeText(
  node: unknown,
  authoredMode: 'accepted' | 'all' | 'original' = 'accepted',
  depth = 0,
  budget?: { depthExceeded: boolean }
): string {
  if (depth > MAX_NODE_DEPTH) {
    if (budget) budget.depthExceeded = true;
    return '';
  }
  if (typeof node !== 'object' || node === null) return '';
  const n = node as LedgerTableNodeLike;
  if (isSkippedByAuthoredMode(n, authoredMode)) return '';
  if (typeof n.text === 'string') return n.text;
  if (!Array.isArray(n.children)) return '';
  let out = '';
  for (let i = 0; i < n.children.length; i += 1) {
    const childText = extractNodeText(
      n.children[i],
      authoredMode,
      depth + 1,
      budget
    );
    if (budget?.depthExceeded) return '';
    if (i > 0 && out && childText) {
      const child = n.children[i] as LedgerTableNodeLike;
      if (child && !('text' in child)) out += '\n';
    }
    out += childText;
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
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  if (!slug || isBlockedPropertyKey(slug)) {
    return `col_${fallbackIndex + 1}`;
  }
  return /^[0-9]/.test(slug) ? `col_${slug}` : slug;
}

export type RawGridCell = Readonly<{
  col: number;
  colSpan: number;
  isHeader: boolean;
  rawText: string;
  ref: string;
  row: number;
  rowSpan: number;
}>;

const MAX_LEDGER_ROWS = 2000;

const MAX_LEDGER_COLS = 200;

export const MAX_LEDGER_GRID_CELLS = 10_000;

export function isColumnTotalFormulaForColumn(
  ast: FormulaAstNode,
  colIndex: number,
  colSlug: string,
  cellRow: number
): boolean {
  const walk = (node: FormulaAstNode): boolean => {
    switch (node.kind) {
      case 'call': {
        if (AGGREGATE_FN_NAMES.has(node.name.toUpperCase())) {
          for (const arg of node.args) {
            if (
              arg.kind === 'identifier' &&
              arg.name.toLowerCase() === colSlug
            ) {
              return true;
            }
            if (arg.kind === 'range') {
              const start = parseCellRefCoords(arg.from);
              const end = parseCellRefCoords(arg.to);
              if (
                start &&
                end &&
                start.col === colIndex &&
                end.col === colIndex &&
                Math.abs(end.row - start.row) > 0 &&
                !(start.row === cellRow && end.row === cellRow)
              ) {
                return true;
              }
            }
          }
        }
        return node.args.some(walk);
      }
      case 'binary': {
        return walk(node.left) || walk(node.right);
      }
      case 'unary': {
        return walk(node.operand);
      }
      case 'method': {
        return walk(node.object) || node.args.some(walk);
      }
      case 'member': {
        return walk(node.object);
      }
      default: {
        return false;
      }
    }
  };
  return walk(ast);
}

function isTopLevelColumnTotalFormula(
  ast: FormulaAstNode,
  colIndex: number,
  colSlug: string,
  cellRow: number
): boolean {
  if (ast.kind === 'call' && AGGREGATE_FN_NAMES.has(ast.name.toUpperCase())) {
    return isColumnTotalFormulaForColumn(ast, colIndex, colSlug, cellRow);
  }
  return false;
}

const FOOTER_LABEL_RE = /^(total|totals|subtotal|grand\s+total|summary)$/i;

function isAuthoredRowExcluded(
  rowNode: LedgerTableNodeLike | undefined,
  authoredMode: 'accepted' | 'all' | 'original'
): boolean {
  if (!rowNode || authoredMode === 'all' || !Array.isArray(rowNode.authored)) {
    return false;
  }
  for (const mark of rowNode.authored) {
    if (authoredMode === 'accepted' && mark?.kind === 'delete') return true;
    if (authoredMode === 'original' && mark?.kind === 'insert') return true;
  }
  return false;
}

/** Returns whether the given input satisfies the valid ledger table node check in the records formula and workbook engine. */
export function isValidLedgerTableNode(
  value: unknown
): value is LedgerTableNodeLike {
  if (!isRecord(value) || !Array.isArray(value.children)) return false;
  if (value.children.length > MAX_LEDGER_ROWS) return false;
  for (const row of value.children) {
    if (!isRecord(row) || !Array.isArray(row.children)) return false;
  }
  return true;
}

type LedgerGrid = Readonly<{
  colCount: number;
  columnHeaders: readonly string[];
  columnSlugs: readonly string[];
  evaluatedByCoord: Map<string, LedgerCellResult>;
  evaluatedByRef: Map<string, LedgerCellResult>;
  excludedRowIndices: ReadonlySet<number>;
  hasHeaderRow: boolean;
  parsedAstByRef: Map<string, FormulaParseResult>;
  rawByCoord: Map<string, RawGridCell>;
  rawByRef: Map<string, RawGridCell>;
  rawGrid: ReadonlyArray<readonly RawGridCell[]>;
  rowCount: number;
  rowIds: readonly string[];
  slugToCol: Map<string, number>;
}>;

export type PreparedWorkbookSheet = LedgerGrid &
  Readonly<{ id: string; name: string }>;

export function prepareGrid(
  tableNode: LedgerTableNodeLike,
  authoredMode: NonNullable<LedgerEvaluateOptions['authoredMode']>,
  headerRow: boolean | undefined,
  budget: { cells: number; occupied: number; maxCells: number }
):
  | { ok: true; grid: LedgerGrid }
  | { ok: false; colCount: number; rowCount: number } {
  const rawRows = Array.isArray(tableNode.children) ? tableNode.children : [];
  const rowCount = rawRows.length;
  if (rowCount > MAX_LEDGER_ROWS) return { ok: false, colCount: 0, rowCount };
  const textBudget = { depthExceeded: false };
  const rawGrid: RawGridCell[][] = [];
  const rawByCoord = new Map<string, RawGridCell>();
  const rawByRef = new Map<string, RawGridCell>();
  let maxCol = 0;
  const rowIds: string[] = [];
  const excludedRowIndices = new Set<number>();

  for (let rowIndex = 0; rowIndex < rawRows.length; rowIndex += 1) {
    const rowNode = rawRows[rowIndex] as LedgerTableNodeLike | undefined;
    rowIds.push(
      typeof rowNode?.id === 'string' && rowNode.id.trim()
        ? rowNode.id.trim()
        : `row-${rowIndex}`
    );
    if (isAuthoredRowExcluded(rowNode, authoredMode)) {
      excludedRowIndices.add(rowIndex);
    }
    const rowCells = Array.isArray(rowNode?.children) ? rowNode.children : [];
    const placedRow: RawGridCell[] = [];
    let colCursor = 0;

    for (const cellUnknown of rowCells) {
      budget.cells += 1;
      while (rawByCoord.has(`${rowIndex}:${colCursor}`)) {
        colCursor += 1;
      }
      const cell = (cellUnknown ?? {}) as LedgerTableNodeLike;
      const colSpan = Math.max(1, Math.min(64, Math.trunc(cell.colSpan ?? 1)));
      const rowSpan = Math.max(1, Math.min(64, Math.trunc(cell.rowSpan ?? 1)));
      budget.occupied += colSpan * rowSpan;
      if (
        colCursor + colSpan > MAX_LEDGER_COLS ||
        budget.occupied > budget.maxCells
      ) {
        return { ok: false, colCount: maxCol, rowCount };
      }
      const rawText = extractNodeText(cell, authoredMode, 0, textBudget).trim();
      if (textBudget.depthExceeded) {
        return { ok: false, colCount: maxCol, rowCount };
      }
      const ref = formatCellRef(rowIndex, colCursor);
      const gridCell: RawGridCell = {
        col: colCursor,
        colSpan,
        isHeader: cell.header === true || cell.type === 'th',
        rawText,
        ref,
        row: rowIndex,
        rowSpan,
      };
      placedRow.push(gridCell);
      rawByRef.set(ref, gridCell);

      for (let r = 0; r < rowSpan; r += 1) {
        for (let c = 0; c < colSpan; c += 1) {
          const coord = `${rowIndex + r}:${colCursor + c}`;
          rawByCoord.set(coord, gridCell);
        }
      }
      colCursor += colSpan;
      if (colCursor > maxCol) maxCol = colCursor;
    }
    rawGrid.push(placedRow);
  }

  const colCount = maxCol;
  const firstRow = rawGrid[0] ?? [];
  const hasHeaderRow = headerRow ?? firstRow.some((cell) => cell.isHeader);

  const columnHeaders: string[] = [];
  const columnSlugs: string[] = [];
  const slugToCol = new Map<string, number>();

  for (let c = 0; c < colCount; c += 1) {
    const headerCell = hasHeaderRow ? rawByCoord.get(`0:${c}`) : undefined;
    const label =
      headerCell?.rawText || formatCellRef(0, c).replace(/\d+$/, '');
    const baseSlug = slugifyColumnHeader(label, c);
    let slug = baseSlug;
    let suffix = 2;
    while (slugToCol.has(slug)) {
      slug = `${baseSlug}_${suffix}`;
      suffix += 1;
    }
    columnHeaders.push(label);
    columnSlugs.push(slug);
    slugToCol.set(slug, c);
  }

  return {
    ok: true,
    grid: {
      colCount,
      columnHeaders,
      columnSlugs,
      evaluatedByCoord: new Map(),
      evaluatedByRef: new Map(),
      excludedRowIndices,
      hasHeaderRow,
      parsedAstByRef: new Map(),
      rawByCoord,
      rawByRef,
      rawGrid,
      rowCount,
      rowIds,
      slugToCol,
    },
  };
}

export function literalCell(cell: RawGridCell): LedgerCellResult {
  const isLeadingZeroId = /^0\d+$/.test(cell.rawText);
  const cleanedNum = isLeadingZeroId
    ? null
    : cleanDisplayDecimalString(cell.rawText);
  let value: FormulaScalar = cell.rawText;
  if (!cell.rawText) {
    value = null;
  } else if (cleanedNum !== null) {
    const scaled = parseDecimalToScaled(cleanedNum);
    if (scaled !== null) {
      value = { kind: 'decimal', value: formatScaledDecimal(scaled) };
    }
  }
  return {
    col: cell.col,
    colSpan: cell.colSpan,
    display: cell.rawText,
    isFormula: false,
    isHeader: cell.isHeader,
    rawText: cell.rawText,
    ref: cell.ref,
    row: cell.row,
    rowSpan: cell.rowSpan,
    value,
  };
}

export function formulaCell(
  cell: RawGridCell,
  value: FormulaScalar
): LedgerCellResult {
  const error = isFormulaError(value) ? value.error : undefined;
  return {
    col: cell.col,
    colSpan: cell.colSpan,
    display: formatFormulaScalar(value),
    ...(error ? { error } : {}),
    formula: cell.rawText,
    isFormula: true,
    isHeader: cell.isHeader,
    rawText: cell.rawText,
    ref: cell.ref,
    row: cell.row,
    rowSpan: cell.rowSpan,
    value,
  };
}

type GridWork = { count: number; exceeded: boolean; limit: number };

export function parseGridFormula(
  sheet: LedgerGrid,
  cell: RawGridCell,
  limits?: FormulaLimits
): FormulaParseResult | null {
  if (!cell.rawText.startsWith('=')) return null;
  const existing = sheet.parsedAstByRef.get(cell.ref);
  if (existing) return existing;
  const parsed = parseFormula(cell.rawText, limits);
  sheet.parsedAstByRef.set(cell.ref, parsed);
  return parsed;
}

export function gridCellAtRef(grid: LedgerGrid, ref: string) {
  const direct = grid.rawByRef.get(ref);
  if (direct) return direct;
  const coords = parseCellRefCoords(ref);
  return coords
    ? grid.rawByCoord.get(`${coords.row}:${coords.col}`)
    : undefined;
}

export function buildRangeMatrix(
  sheet: LedgerGrid,
  from: string,
  to: string,
  work: GridWork,
  read: (cell: RawGridCell) => FormulaScalar
): FormulaErrorValue | FormulaMatrixValue {
  const start = parseCellRefCoords(from);
  const end = parseCellRefCoords(to);
  if (!start || !end) return { error: '#REF!' };
  const minR = Math.min(start.row, end.row);
  const maxR = Math.max(start.row, end.row);
  const minC = Math.min(start.col, end.col);
  const maxC = Math.max(start.col, end.col);
  const rCount = maxR - minR + 1;
  const cCount = maxC - minC + 1;
  if (rCount <= 0 || cCount <= 0) return { error: '#REF!' };
  if (work.count + rCount * cCount > work.limit) {
    work.exceeded = true;
    work.count = work.limit;
    return { error: '#BUDGET!' };
  }
  const matrixRows: FormulaScalar[][] = [];
  for (let r = minR; r <= maxR; r += 1) {
    const rowArr: FormulaScalar[] = [];
    for (let c = minC; c <= maxC; c += 1) {
      work.count += 1;
      if (work.count > work.limit) {
        work.exceeded = true;
        return { error: '#BUDGET!' };
      }
      const target = sheet.rawByCoord.get(`${r}:${c}`);
      rowArr.push(target ? read(target) : null);
    }
    matrixRows.push(rowArr);
  }
  return {
    colCount: cCount,
    kind: 'matrix',
    rowCount: rCount,
    rows: matrixRows,
  };
}

export function buildFlatRange(
  sheet: LedgerGrid,
  from: string,
  to: string,
  work: GridWork,
  read: (cell: RawGridCell) => FormulaScalar
): readonly FormulaScalar[] {
  const start = parseCellRefCoords(from);
  const end = parseCellRefCoords(to);
  if (!start || !end) return [{ error: '#REF!' }];
  const minR = Math.max(0, Math.min(start.row, end.row));
  const maxR = Math.min(sheet.rowCount - 1, Math.max(start.row, end.row));
  const minC = Math.max(0, Math.min(start.col, end.col));
  const maxC = Math.min(sheet.colCount - 1, Math.max(start.col, end.col));
  if (minR > maxR || minC > maxC) return [];
  const spanSize = (maxR - minR + 1) * (maxC - minC + 1);
  if (work.count + spanSize > work.limit) {
    work.exceeded = true;
    work.count = work.limit;
    return [{ error: '#BUDGET!' }];
  }
  const out: FormulaScalar[] = [];
  const seenRefs = new Set<string>();
  for (let r = minR; r <= maxR; r += 1) {
    for (let c = minC; c <= maxC; c += 1) {
      work.count += 1;
      if (work.count > work.limit) {
        work.exceeded = true;
        return [{ error: '#BUDGET!' }];
      }
      const target = sheet.rawByCoord.get(`${r}:${c}`);
      if (!target || seenRefs.has(target.ref)) continue;
      seenRefs.add(target.ref);
      out.push(read(target));
    }
  }
  return out;
}

export function evaluateGrid(
  grid: LedgerGrid,
  evalCell: (cell: RawGridCell) => LedgerCellResult,
  work: GridWork
): LedgerEvaluation {
  const {
    rawGrid,
    evaluatedByCoord,
    parsedAstByRef,
    colCount,
    columnHeaders,
    columnSlugs,
    hasHeaderRow,
    rowCount,
    excludedRowIndices,
  } = grid;
  let formulaCount = 0;
  let errorCount = 0;
  const rows: LedgerCellResult[][] = [];

  for (const rawRow of rawGrid) {
    const outRow: LedgerCellResult[] = [];
    for (const rawCell of rawRow) {
      const evaluated = evalCell(rawCell);
      outRow.push(evaluated);
      if (evaluated.isFormula) formulaCount += 1;
      if (evaluated.error) errorCount += 1;
      for (let r = 0; r < evaluated.rowSpan; r += 1) {
        for (let c = 0; c < evaluated.colSpan; c += 1) {
          evaluatedByCoord.set(
            `${evaluated.row + r}:${evaluated.col + c}`,
            evaluated
          );
        }
      }
    }
    rows.push(outRow);
  }

  // Compute column summaries across non-header, non-column-total data rows.
  const summaries: LedgerColumnSummary[] = [];
  const dataStartRow = hasHeaderRow ? 1 : 0;
  for (let c = 0; c < colCount; c += 1) {
    const numericVals: bigint[] = [];
    let count = 0;
    const colSlug = columnSlugs[c] ?? `col_${c + 1}`;
    for (let r = dataStartRow; r < rowCount; r += 1) {
      if (excludedRowIndices.has(r)) continue;
      const cell = evaluatedByCoord.get(`${r}:${c}`);
      if (!cell || cell.row !== r || cell.col !== c) continue;
      if (cell.isFormula) {
        const parsed = parsedAstByRef.get(cell.ref);
        if (
          parsed?.ok &&
          isColumnTotalFormulaForColumn(parsed.ast, c, colSlug, r)
        ) {
          continue;
        }
      }
      if (
        cell.value !== null &&
        cell.value !== '' &&
        !isFormulaError(cell.value)
      ) {
        count += 1;
        const s = scalarToScaled(cell.value);
        if (s !== null) numericVals.push(s);
      }
    }

    let sumVal: DecimalValue | null = null;
    let avgVal: DecimalValue | null = null;
    let minVal: DecimalValue | null = null;
    let maxVal: DecimalValue | null = null;

    if (numericVals.length > 0) {
      try {
        let total = 0n;
        let min = numericVals[0];
        let max = numericVals[0];
        for (const n of numericVals) {
          total = addScaled(total, n);
          if (n < min) min = n;
          if (n > max) max = n;
        }
        sumVal = { kind: 'decimal', value: formatScaledDecimal(total) };
        const avg = divScaled(total, BigInt(numericVals.length) * SCALE_FACTOR);
        if (avg !== null) {
          avgVal = { kind: 'decimal', value: formatScaledDecimal(avg) };
        }
        minVal = { kind: 'decimal', value: formatScaledDecimal(min) };
        maxVal = { kind: 'decimal', value: formatScaledDecimal(max) };
      } catch {
        // Magnitude overflow leaves summaries null rather than crashing render.
      }
    }

    summaries.push({
      avg: avgVal,
      col: c,
      count,
      header: columnHeaders[c] ?? '',
      max: maxVal,
      min: minVal,
      slug: colSlug,
      sum: sumVal,
    });
  }

  const footerRowIndices = new Set<number>();
  for (let r = dataStartRow; r < rowCount; r += 1) {
    if (excludedRowIndices.has(r)) continue;
    let formulaCellsInRow = 0;
    let topLevelTotalFormulas = 0;
    let nonEmptyNonFormulaNumeric = 0;
    let firstNonEmptyText = '';
    for (let c = 0; c < colCount; c += 1) {
      const cell = evaluatedByCoord.get(`${r}:${c}`);
      if (!cell || cell.row !== r || cell.col !== c) continue;
      const colSlug = columnSlugs[c] ?? `col_${c + 1}`;
      if (cell.isFormula) {
        formulaCellsInRow += 1;
        const parsed = parsedAstByRef.get(cell.ref);
        if (
          parsed?.ok &&
          isTopLevelColumnTotalFormula(parsed.ast, c, colSlug, r)
        ) {
          topLevelTotalFormulas += 1;
        }
      } else if (cell.rawText) {
        if (!firstNonEmptyText) firstNonEmptyText = cell.rawText;
        if (scalarToScaled(cell.value) !== null) {
          nonEmptyNonFormulaNumeric += 1;
        }
      }
    }
    const isAggregateFooter =
      formulaCellsInRow > 0 &&
      topLevelTotalFormulas === formulaCellsInRow &&
      nonEmptyNonFormulaNumeric === 0;
    const isLabeledTotalFooter =
      r === rowCount - 1 &&
      FOOTER_LABEL_RE.test(firstNonEmptyText) &&
      (topLevelTotalFormulas > 0 || nonEmptyNonFormulaNumeric > 0);
    if (isAggregateFooter || isLabeledTotalFooter) {
      footerRowIndices.add(r);
    }
  }

  return {
    ...(work.exceeded ? { budgetExceeded: true } : {}),
    cellByCoord: evaluatedByCoord,
    cellByRef: grid.evaluatedByRef,
    colCount,
    columnHeaders,
    columnSlugs,
    errorCount,
    excludedRowIndices,
    footerRowIndices,
    formulaCount,
    hasHeaderRow,
    rowCount,
    rowIds: grid.rowIds,
    rows,
    summaries,
    workCount: work.count,
  };
}
