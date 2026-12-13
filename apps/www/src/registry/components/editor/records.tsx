'use client';

import { cn } from 'cn';
import {
  ArrowDownIcon,
  ArrowUpIcon,
  CalendarDaysIcon,
  ChartColumnIcon,
  ChartGanttIcon,
  ChevronDownIcon,
  ChevronsUpDown,
  Code2Icon,
  Columns3Icon,
  DownloadIcon,
  Grid2X2,
  Grid3x3Icon,
  GripVerticalIcon,
  LayoutGridIcon,
  Link2Icon,
  ListIcon,
  Radical,
  SearchIcon,
  TableIcon,
  TriangleAlertIcon,
  XIcon,
} from 'lucide-react';
import { type Editor, type Path, defineIndex, NodeApi } from 'platejs';
import { AuthoredPlugin } from 'platejs/authored';
import {
  type CalcGraph,
  type CalcSumArithmetic,
  createCalcGraph,
  createSumReducer,
} from 'platejs/calc';
import {
  type BasesEvaluatedRow,
  type BasesViewType,
  decimal,
  type DocumentWorkbookExtraction,
  evaluateBasesQuery,
  evaluateFormulaAst,
  evaluateLedgerTable,
  evaluateRelationalWorkspace,
  evaluateWorkbook,
  exportLedgerCsv,
  exportRecordsRowsCsv,
  extractDocumentWorkbook,
  type FormulaAstNode,
  formatFormulaScalar,
  formatRoundedDecimal,
  formatScaledDecimal,
  type FormulaScalar,
  isBlockedPropertyKey,
  isDecimalValue,
  isFormulaError,
  type LedgerCellResult,
  type LedgerColumnSummary,
  type LedgerEvaluation,
  ledgerEvaluationToRecords,
  type LedgerTableNodeLike,
  normalizeCellRef,
  parseBasesQuerySpec,
  parseCellRefCoords,
  parseDecimalToScaled,
  parseFormula,
  type RecordFieldValue,
  type RelationalColumnDef,
  type RelationalEvaluation,
  type RelationalTableEvaluation,
  type RelationalWorkspaceInput,
  scalarToScaled,
  type WorkbookEvaluation,
  type WorkspaceRecord,
} from 'platejs/database/records';
import { isComposingKeyEvent } from 'platejs/dom';
import { BaseLockPlugin } from 'platejs/lock';
import {
  type EditorElementProps,
  EditorElement,
  HistoryPlugin,
  toReactPlugin,
  useEditor,
  useEditorReadOnly,
  useEditorSelector,
  useElementSelector,
  useForeignSurface,
  usePluginStore,
} from 'platejs/react';
import {
  TableCellPlugin,
  TablePlugin,
  TableRowPlugin,
} from 'platejs/table/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuPortal,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/registry/components/editor/dropdown-menu';

import {
  type CalendarRecordCreateDraft,
  RecordsCalendarView,
  RecordsChartView,
  RecordsGalleryView,
  RecordsPivotView,
  RecordsTimelineView,
} from './records-dataviz';
import { BaseRecordsQueryPlugin } from './records-plugin';
import {
  TableActiveOverlay,
  TableCellElement,
  TableDataToolsContext,
  TableElement,
  TableRowElement,
} from './table';

const LedgerTableContext = React.createContext<LedgerEvaluation | null>(null);
// Sorting would rewrite rows under cell references like =B2, and the ledger
// ships its own formula-safe CSV export.
const LEDGER_DATA_TOOLS = { csv: false, sort: false };
const BOARD_CARD_MIME = 'application/x-records-board-card';
const EMPTY_RECORDS: readonly WorkspaceRecord[] = [];

type DocumentWorkbookInput = Readonly<{
  authoredMode: 'accepted' | 'original';
  extraction: DocumentWorkbookExtraction;
  fingerprint: readonly unknown[];
}>;

export type DocumentWorkbook = Readonly<{
  authoredMode: 'accepted' | 'original';
  evaluation: WorkbookEvaluation;
  extraction: DocumentWorkbookExtraction;
  incrementalFormulaEvaluations?: number;
}>;

const DECIMAL_CALC_ARITHMETIC: CalcSumArithmetic<FormulaScalar> = {
  add: (left, right) => {
    if (!isDecimalValue(left) || !isDecimalValue(right)) return undefined;
    const a = parseDecimalToScaled(left.value);
    const b = parseDecimalToScaled(right.value);
    if (a === null || b === null) return undefined;
    return decimal(formatScaledDecimal(a + b));
  },
  exact: true,
  isError: (value) => isFormulaError(value),
  isNumeric: (value) => isDecimalValue(value),
  sub: (left, right) => {
    if (!isDecimalValue(left) || !isDecimalValue(right)) return undefined;
    const a = parseDecimalToScaled(left.value);
    const b = parseDecimalToScaled(right.value);
    if (a === null || b === null) return undefined;
    return decimal(formatScaledDecimal(a - b));
  },
  zero: decimal('0'),
};

const DECIMAL_SUM_REDUCER = createSumReducer(DECIMAL_CALC_ARITHMETIC);

const BIGINT_ZERO = BigInt(0);
const BIGINT_ONE = BigInt(1);
const BIGINT_TWO = BigInt(2);

function divScaledHalfUp(total: bigint, count: bigint): bigint {
  const neg = total < BIGINT_ZERO;
  const abs = neg ? -total : total;
  const q = abs / count;
  const rem = abs % count;
  const rounded = rem * BIGINT_TWO >= count ? q + BIGINT_ONE : q;
  return neg ? -rounded : rounded;
}

function recomputeColumnSummary(
  sheet: LedgerEvaluation,
  col: number,
  prevSummary: LedgerColumnSummary,
  footerRowIndices: ReadonlySet<number>,
  columnTotalCoords: ReadonlySet<string>
): LedgerColumnSummary {
  const dataStartRow = sheet.hasHeaderRow ? 1 : 0;
  let count = 0;
  let sum = BIGINT_ZERO;
  let min: bigint | null = null;
  let max: bigint | null = null;
  let numericCount = 0;

  for (let r = dataStartRow; r < sheet.rowCount; r += 1) {
    if (sheet.excludedRowIndices?.has(r) || footerRowIndices.has(r)) continue;
    if (columnTotalCoords.has(`${r}:${col}`)) continue;
    const cell = sheet.cellByCoord.get(`${r}:${col}`);
    if (!cell || cell.row !== r || cell.col !== col) continue;
    if (
      cell.value !== null &&
      cell.value !== '' &&
      !isFormulaError(cell.value)
    ) {
      count += 1;
      const scaled = scalarToScaled(cell.value);
      if (scaled !== null) {
        sum += scaled;
        numericCount += 1;
        if (min === null || scaled < min) min = scaled;
        if (max === null || scaled > max) max = scaled;
      }
    }
  }

  return {
    ...prevSummary,
    avg:
      numericCount > 0
        ? decimal(
            formatScaledDecimal(divScaledHalfUp(sum, BigInt(numericCount)))
          )
        : null,
    col,
    count,
    max: max !== null ? decimal(formatScaledDecimal(max)) : null,
    min: min !== null ? decimal(formatScaledDecimal(min)) : null,
    sum: numericCount > 0 ? decimal(formatScaledDecimal(sum)) : null,
  };
}

function formulaScalarEquals(a: FormulaScalar, b: FormulaScalar): boolean {
  if (Object.is(a, b)) return true;
  if (isDecimalValue(a) && isDecimalValue(b)) return a.value === b.value;
  if (isFormulaError(a) && isFormulaError(b)) return a.error === b.error;
  return false;
}

function parsePlainCellScalar(rawText: string): FormulaScalar {
  if (!rawText) return null;
  if (/^0\d+$/.test(rawText)) return rawText;
  const scaled = scalarToScaled(rawText);
  return scaled !== null ? decimal(formatScaledDecimal(scaled)) : rawText;
}

function extractPlainCellTextIfSimple(cellNode: unknown): string | null {
  if (!cellNode || typeof cellNode !== 'object') return null;
  const { children } = cellNode as { children?: unknown };
  if (!Array.isArray(children)) return null;
  const parts: string[] = [];
  const stack = [...children].reverse();
  while (stack.length > 0) {
    const node = stack.pop();
    if (!node || typeof node !== 'object') continue;
    const rec = node as Record<string, unknown>;
    if (rec.suggestion || rec.suggestionDeletion || rec.suggestionInsertion) {
      return null;
    }
    if (typeof rec.text === 'string') {
      parts.push(rec.text);
      continue;
    }
    if (Array.isArray(rec.children)) {
      for (let i = rec.children.length - 1; i >= 0; i -= 1) {
        stack.push(rec.children[i]);
      }
    }
  }
  return parts.join('').trim();
}

function matchSimpleSumRange(ast: FormulaAstNode): {
  endCol: number;
  endRow: number;
  startCol: number;
  startRow: number;
} | null {
  if (ast.kind !== 'call' || ast.name.toUpperCase() !== 'SUM') return null;
  if (ast.args.length !== 1) return null;
  const arg = ast.args[0];
  if (arg.kind !== 'range') return null;
  const start = parseCellRefCoords(arg.from);
  const end = parseCellRefCoords(arg.to);
  if (!start || !end) return null;
  return {
    endCol: Math.max(start.col, end.col),
    endRow: Math.max(start.row, end.row),
    startCol: Math.min(start.col, end.col),
    startRow: Math.min(start.row, end.row),
  };
}

function hasUnsupportedAstForCalcGraph(ast: FormulaAstNode): boolean {
  switch (ast.kind) {
    case 'binary': {
      return (
        hasUnsupportedAstForCalcGraph(ast.left) ||
        hasUnsupportedAstForCalcGraph(ast.right)
      );
    }
    case 'call': {
      return ast.args.some(hasUnsupportedAstForCalcGraph);
    }
    case 'unary': {
      return hasUnsupportedAstForCalcGraph(ast.operand);
    }
    case 'boolean':
    case 'cell':
    case 'decimal':
    case 'identifier':
    case 'null':
    case 'omitted':
    case 'range':
    case 'string': {
      return false;
    }
    default: {
      return true;
    }
  }
}

type CachedIncrementalSheet = Readonly<{
  colCount: number;
  columnSlugs: readonly string[];
  columnTotalCoords: ReadonlySet<string>;
  excludedRowIndices: ReadonlySet<number>;
  footerRowIndices: ReadonlySet<number>;
  formulaMeta: ReadonlyMap<
    string,
    Readonly<{ col: number; formula: string; ref: string; row: number }>
  >;
  hasHeaderRow: boolean;
  id: string;
  rowCount: number;
  rowNodes: readonly unknown[];
  slugToCol: ReadonlyMap<string, number>;
}>;

type IncrementalWorkbookCacheEntry = {
  authoredMode: 'accepted' | 'original';
  evaluation: WorkbookEvaluation;
  graph: CalcGraph<FormulaScalar>;
  key: string;
  sheets: CachedIncrementalSheet[];
};

const incrementalWorkbookCache = new Map<
  string,
  IncrementalWorkbookCacheEntry
>();
const MAX_INCREMENTAL_WORKBOOK_CACHE = 4;

function buildIncrementalCacheKey(
  authoredMode: 'accepted' | 'original',
  extraction: DocumentWorkbookExtraction
): string {
  return `${authoredMode}|${extraction.sheets
    .map(
      (s) =>
        `${s.id}:${s.name}:${s.aliases?.join(',') ?? ''}:${Array.isArray(s.table.children) ? s.table.children.length : 0}`
    )
    .join('|')}`;
}

function seedIncrementalWorkbookCache(
  key: string,
  authoredMode: 'accepted' | 'original',
  extraction: DocumentWorkbookExtraction,
  evaluation: WorkbookEvaluation
): IncrementalWorkbookCacheEntry | null {
  if (evaluation.budgetExceeded || evaluation.cycles.length > 0) return null;

  const graph = createCalcGraph<FormulaScalar>({
    equals: formulaScalarEquals,
  });
  const cachedSheets: CachedIncrementalSheet[] = [];

  for (const sheetInput of extraction.sheets) {
    const ledger = evaluation.sheets[sheetInput.id];
    const rawRows = Array.isArray(sheetInput.table.children)
      ? sheetInput.table.children
      : null;
    if (!ledger || !rawRows || rawRows.length !== ledger.rowCount) return null;

    const slugToCol = new Map<string, number>();
    for (let c = 0; c < ledger.columnSlugs.length; c += 1) {
      const slug = ledger.columnSlugs[c];
      if (slug) slugToCol.set(slug.toLowerCase(), c);
    }

    const formulaMeta = new Map<
      string,
      Readonly<{ col: number; formula: string; ref: string; row: number }>
    >();
    const columnTotalCoords = new Set<string>();

    for (let r = 0; r < ledger.rows.length; r += 1) {
      const row = ledger.rows[r];
      if (row.length !== ledger.colCount) return null;
      for (let c = 0; c < row.length; c += 1) {
        const cell = row[c];
        if (cell.rowSpan !== 1 || cell.colSpan !== 1) return null;
        const ref = {
          col: c,
          kind: 'cell' as const,
          row: r,
          sheet: sheetInput.id,
        };
        if (!cell.isFormula) {
          graph.setInput(ref, cell.value);
          continue;
        }
        const parsed = parseFormula(cell.rawText);
        if (!parsed.ok || hasUnsupportedAstForCalcGraph(parsed.ast)) {
          return null;
        }
        formulaMeta.set(`${r}:${c}`, {
          col: c,
          formula: cell.rawText,
          ref: cell.ref,
          row: r,
        });
        const simpleSum = matchSimpleSumRange(parsed.ast);
        if (simpleSum) {
          if (
            simpleSum.startCol === c &&
            simpleSum.endCol === c &&
            simpleSum.endRow < r
          ) {
            columnTotalCoords.add(`${r}:${c}`);
          }
          const sumRange = {
            endCol: simpleSum.endCol,
            endRow: simpleSum.endRow,
            kind: 'range' as const,
            sheet: sheetInput.id,
            startCol: simpleSum.startCol,
            startRow: simpleSum.startRow,
          };
          graph.setFormula(ref, {
            compute: (ctx) => ctx.reduceRange(sumRange, DECIMAL_SUM_REDUCER),
          });
        } else {
          const { ast } = parsed;
          const sheetId = sheetInput.id;
          const rowIndex = r;
          const dataStartRow = ledger.hasHeaderRow ? 1 : 0;
          const { rowCount } = ledger;
          const footerRows = ledger.footerRowIndices ?? new Set<number>();
          const excludedRows = ledger.excludedRowIndices ?? new Set<number>();
          graph.setFormula(ref, {
            compute: (ctx) =>
              evaluateFormulaAst(ast, {
                resolveCell: (cellRef) => {
                  const norm = normalizeCellRef(cellRef);
                  const coords = norm ? parseCellRefCoords(norm) : null;
                  if (!coords) return { error: '#NAME?' };
                  const val = ctx.read({
                    col: coords.col,
                    kind: 'cell',
                    row: coords.row,
                    sheet: sheetId,
                  });
                  return val === undefined ? { error: '#REF!' } : val;
                },
                resolveField: (name, opts) => {
                  const colBySlug = slugToCol.get(name.toLowerCase());
                  if (colBySlug !== undefined) {
                    if (opts?.mode && opts.mode !== 'scalar') {
                      const snap = ctx.readRange({
                        endCol: colBySlug,
                        endRow: rowCount - 1,
                        kind: 'range',
                        sheet: sheetId,
                        startCol: colBySlug,
                        startRow: dataStartRow,
                      });
                      const values: FormulaScalar[] = [];
                      for (let rr = dataStartRow; rr < rowCount; rr += 1) {
                        if (
                          rr === rowIndex ||
                          excludedRows.has(rr) ||
                          footerRows.has(rr)
                        ) {
                          continue;
                        }
                        values.push(snap.get(rr, colBySlug) ?? null);
                      }
                      return values;
                    }
                    return (
                      ctx.read({
                        col: colBySlug,
                        kind: 'cell',
                        row: rowIndex,
                        sheet: sheetId,
                      }) ?? null
                    );
                  }
                  const norm = normalizeCellRef(name);
                  const coords = norm ? parseCellRefCoords(norm) : null;
                  if (coords) {
                    const val = ctx.read({
                      col: coords.col,
                      kind: 'cell',
                      row: coords.row,
                      sheet: sheetId,
                    });
                    return val === undefined ? { error: '#REF!' } : val;
                  }
                  return { error: '#NAME?' };
                },
                resolveRange: (from, to) => {
                  const start = parseCellRefCoords(from);
                  const end = parseCellRefCoords(to);
                  if (!start || !end) return [{ error: '#REF!' }];
                  const minR = Math.max(0, Math.min(start.row, end.row));
                  const maxR = Math.min(
                    rowCount - 1,
                    Math.max(start.row, end.row)
                  );
                  const minC = Math.max(0, Math.min(start.col, end.col));
                  const maxC = Math.min(
                    ledger.colCount - 1,
                    Math.max(start.col, end.col)
                  );
                  if (minR > maxR || minC > maxC) return [];
                  const snap = ctx.readRange({
                    endCol: maxC,
                    endRow: maxR,
                    kind: 'range',
                    sheet: sheetId,
                    startCol: minC,
                    startRow: minR,
                  });
                  const values: FormulaScalar[] = [];
                  for (let rr = minR; rr <= maxR; rr += 1) {
                    for (let cc = minC; cc <= maxC; cc += 1) {
                      values.push(snap.get(rr, cc) ?? null);
                    }
                  }
                  return values;
                },
              }).value,
          });
        }
      }
    }

    cachedSheets.push({
      colCount: ledger.colCount,
      columnSlugs: ledger.columnSlugs,
      columnTotalCoords,
      excludedRowIndices: ledger.excludedRowIndices ?? new Set(),
      footerRowIndices: ledger.footerRowIndices ?? new Set(),
      formulaMeta,
      hasHeaderRow: ledger.hasHeaderRow,
      id: sheetInput.id,
      rowCount: ledger.rowCount,
      rowNodes: [...rawRows],
      slugToCol,
    });
  }

  graph.flush();

  const entry: IncrementalWorkbookCacheEntry = {
    authoredMode,
    evaluation,
    graph,
    key,
    sheets: cachedSheets,
  };
  if (incrementalWorkbookCache.size >= MAX_INCREMENTAL_WORKBOOK_CACHE) {
    const oldestKey = incrementalWorkbookCache.keys().next().value;
    if (oldestKey !== undefined) incrementalWorkbookCache.delete(oldestKey);
  }
  incrementalWorkbookCache.set(key, entry);
  return entry;
}

function tryIncrementalWorkbookUpdate(
  cached: IncrementalWorkbookCacheEntry,
  extraction: DocumentWorkbookExtraction
): Readonly<{
  evaluation: WorkbookEvaluation;
  formulaEvaluations: number;
}> | null {
  if (cached.sheets.length !== extraction.sheets.length) return null;

  const changedInputs: Array<{
    col: number;
    nextRawText: string;
    nextValue: FormulaScalar;
    row: number;
    sheetIndex: number;
  }> = [];
  const nextRowNodesBySheet: unknown[][] = [];

  for (let sIdx = 0; sIdx < extraction.sheets.length; sIdx += 1) {
    const sheetInput = extraction.sheets[sIdx];
    const prevSheet = cached.sheets[sIdx];
    const prevLedger = cached.evaluation.sheets[prevSheet.id];
    const rawRows = Array.isArray(sheetInput.table.children)
      ? sheetInput.table.children
      : null;
    if (
      !prevLedger ||
      !rawRows ||
      sheetInput.id !== prevSheet.id ||
      rawRows.length !== prevSheet.rowCount
    ) {
      return null;
    }

    nextRowNodesBySheet.push([...rawRows]);

    for (let r = 0; r < rawRows.length; r += 1) {
      if (rawRows[r] === prevSheet.rowNodes[r]) continue;
      if (
        (prevSheet.hasHeaderRow && r === 0) ||
        prevSheet.excludedRowIndices.has(r) ||
        prevSheet.footerRowIndices.has(r)
      ) {
        return null;
      }
      const rowChildren = (rawRows[r] as { children?: unknown })?.children;
      if (
        !Array.isArray(rowChildren) ||
        rowChildren.length !== prevSheet.colCount
      ) {
        return null;
      }
      for (let c = 0; c < rowChildren.length; c += 1) {
        const prevCell = prevLedger.rows[r]?.[c];
        if (!prevCell) return null;
        const nextRawText = extractPlainCellTextIfSimple(rowChildren[c]);
        if (nextRawText === null) return null;
        if (nextRawText === prevCell.rawText) continue;
        if (prevCell.isFormula || nextRawText.startsWith('=')) return null;
        changedInputs.push({
          col: c,
          nextRawText,
          nextValue: parsePlainCellScalar(nextRawText),
          row: r,
          sheetIndex: sIdx,
        });
      }
    }
  }

  if (changedInputs.length === 0) {
    return { evaluation: cached.evaluation, formulaEvaluations: 0 };
  }

  const touchedSheets = new Set<number>();
  const touchedColsBySheet = new Map<number, Set<number>>();
  const markTouched = (sheetIdx: number, col: number) => {
    touchedSheets.add(sheetIdx);
    const cols = touchedColsBySheet.get(sheetIdx) ?? new Set<number>();
    cols.add(col);
    touchedColsBySheet.set(sheetIdx, cols);
  };

  for (const change of changedInputs) {
    const sheetId = cached.sheets[change.sheetIndex].id;
    cached.graph.setInput(
      { col: change.col, kind: 'cell', row: change.row, sheet: sheetId },
      change.nextValue
    );
    markTouched(change.sheetIndex, change.col);
  }

  const flushed = cached.graph.flush();
  if (flushed.cycles.length > 0) return null;

  const sheetIndexById = new Map(cached.sheets.map((s, idx) => [s.id, idx]));
  let formulaEvaluations = 0;

  for (const ref of flushed.changed) {
    if (ref.kind !== 'cell') continue;
    const sIdx = sheetIndexById.get(ref.sheet);
    if (sIdx === undefined) continue;
    if (cached.sheets[sIdx].formulaMeta.has(`${ref.row}:${ref.col}`)) {
      formulaEvaluations += 1;
      markTouched(sIdx, ref.col);
    }
  }

  const nextSheetsOut: Record<string, LedgerEvaluation> = Object.assign(
    Object.create(null),
    cached.evaluation.sheets
  );

  for (const sIdx of touchedSheets) {
    const meta = cached.sheets[sIdx];
    const prev = cached.evaluation.sheets[meta.id];
    const nextRows = prev.rows.map((row) => row);
    const clonedRows = new Map<number, LedgerCellResult[]>();
    const nextByCoord = new Map(prev.cellByCoord);
    const nextByRef = new Map(prev.cellByRef);
    let nextErrorCount = prev.errorCount;

    const writeCell = (
      row: number,
      col: number,
      nextCell: LedgerCellResult
    ) => {
      const prevCell = nextRows[row][col];
      if (prevCell.error && !nextCell.error) nextErrorCount -= 1;
      if (!prevCell.error && nextCell.error) nextErrorCount += 1;
      let clonedRow = clonedRows.get(row);
      if (!clonedRow) {
        clonedRow = [...nextRows[row]];
        clonedRows.set(row, clonedRow);
        nextRows[row] = clonedRow;
      }
      clonedRow[col] = nextCell;
      nextByCoord.set(`${row}:${col}`, nextCell);
      nextByRef.set(nextCell.ref, nextCell);
    };

    for (const change of changedInputs) {
      if (change.sheetIndex !== sIdx) continue;
      const prevCell = prev.rows[change.row][change.col];
      writeCell(change.row, change.col, {
        ...prevCell,
        display: change.nextRawText,
        rawText: change.nextRawText,
        value: change.nextValue,
      });
    }

    for (const ref of flushed.changed) {
      if (ref.kind !== 'cell' || ref.sheet !== meta.id) continue;
      if (!meta.formulaMeta.has(`${ref.row}:${ref.col}`)) continue;
      const prevCell = prev.rows[ref.row][ref.col];
      const nextVal = cached.graph.get(ref) ?? null;
      const nextErr = isFormulaError(nextVal) ? nextVal.error : undefined;
      writeCell(ref.row, ref.col, {
        ...prevCell,
        display: formatFormulaScalar(nextVal),
        error: nextErr,
        value: nextVal,
      });
    }

    const nextSummaries = [...prev.summaries];
    const tempLedger: LedgerEvaluation = {
      ...prev,
      cellByCoord: nextByCoord,
      cellByRef: nextByRef,
      errorCount: nextErrorCount,
      rows: nextRows,
      summaries: nextSummaries,
    };

    for (const col of touchedColsBySheet.get(sIdx) ?? []) {
      const prevSummary = prev.summaries[col];
      if (!prevSummary) continue;
      nextSummaries[col] = recomputeColumnSummary(
        tempLedger,
        col,
        prevSummary,
        meta.footerRowIndices,
        meta.columnTotalCoords
      );
    }

    nextSheetsOut[meta.id] = tempLedger;
    cached.sheets[sIdx] = {
      ...meta,
      rowNodes: nextRowNodesBySheet[sIdx],
    };
  }

  const nextEvaluation: WorkbookEvaluation = {
    ...cached.evaluation,
    sheets: nextSheetsOut,
  };
  cached.evaluation = nextEvaluation;

  return {
    evaluation: nextEvaluation,
    formulaEvaluations,
  };
}

function evaluateWorkbookWithCalcGraph(
  authoredMode: 'accepted' | 'original',
  extraction: DocumentWorkbookExtraction
): Readonly<{
  evaluation: WorkbookEvaluation;
  incrementalFormulaEvaluations?: number;
}> {
  const key = buildIncrementalCacheKey(authoredMode, extraction);
  const cached = incrementalWorkbookCache.get(key);
  if (cached) {
    const incremental = tryIncrementalWorkbookUpdate(cached, extraction);
    if (incremental) {
      return {
        evaluation: incremental.evaluation,
        incrementalFormulaEvaluations: incremental.formulaEvaluations,
      };
    }
    incrementalWorkbookCache.delete(key);
  }

  const evaluation = evaluateWorkbook(
    { sheets: extraction.sheets },
    { authoredMode }
  );
  seedIncrementalWorkbookCache(key, authoredMode, extraction, evaluation);
  return { evaluation };
}

const WORKBOOK_BLOCK_TYPES = [
  'table',
  'heading',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
] as const;

const documentWorkbookInputIndex = defineIndex(
  'records.documentWorkbookInput',
  {
    compute: (
      ctx,
      authoredMode: 'accepted' | 'original'
    ): DocumentWorkbookInput | null => {
      const topLevelNodes: unknown[] = [];

      for (const entry of ctx.nodes.byType(WORKBOOK_BLOCK_TYPES, {
        paths: true,
      })) {
        if (entry.path.length === 1) {
          topLevelNodes.push(entry.node);
        }
      }

      const extraction = extractDocumentWorkbook(topLevelNodes, {
        authoredMode,
      });

      if (extraction.sheets.length === 0) return null;

      const fingerprint = extraction.sheets.flatMap((sheet) => [
        sheet.table,
        sheet.name,
        sheet.aliases?.join('\n') ?? '',
      ]);

      return {
        authoredMode,
        extraction,
        fingerprint,
      };
    },
    equals: (previous, next) => {
      if (previous === next) return true;
      if (!previous || !next) return false;

      return (
        previous.authoredMode === next.authoredMode &&
        previous.fingerprint.length === next.fingerprint.length &&
        previous.fingerprint.every(
          (part, index) => part === next.fingerprint[index]
        )
      );
    },
    keyed: true,
  }
);

export const documentWorkbookIndex = defineIndex('records.documentWorkbook', {
  compute: (
    ctx,
    authoredMode: 'accepted' | 'original'
  ): DocumentWorkbook | null => {
    const input = ctx.index(documentWorkbookInputIndex, authoredMode);

    if (!input) return null;

    const result = evaluateWorkbookWithCalcGraph(
      authoredMode,
      input.extraction
    );

    return {
      authoredMode,
      evaluation: result.evaluation,
      extraction: input.extraction,
      incrementalFormulaEvaluations: result.incrementalFormulaEvaluations,
    };
  },
  keyed: true,
});

export type LedgerCellWriteTarget = Readonly<{
  column?: string;
  columnId?: string;
  row?: number;
  rowId?: string;
  sheet?: string;
  tableId?: string;
}>;

export type LedgerCellWriteResult =
  | Readonly<{ cellPath: Path; ok: true }>
  | Readonly<{ ok: false; reason: string }>;

/**
 * Commit a single non-formula `LedgerTable` cell update inside one atomic,
 * undoable transaction. Resolves stable `tableId` + `rowId` + column identity
 * inside the transaction and refuses read-only, propose-only, locked
 * (`BaseLockPlugin`), formula (`=...`), header, and spanned cells.
 */
export const writeLedgerTableCell = (
  editor: Editor,
  target: LedgerCellWriteTarget,
  nextRawText: string
): LedgerCellWriteResult => {
  if (nextRawText.trim().startsWith('=')) {
    return { ok: false, reason: 'Formula writes are disallowed.' };
  }
  if (editor.read.view.isReadOnly()) {
    return { ok: false, reason: 'Editor is read-only.' };
  }
  const authored = editor.plugin(AuthoredPlugin);
  if (authored.installed) {
    const view = authored.read.view();
    if ('intent' in view && view.intent === 'propose') {
      return {
        ok: false,
        reason: 'Direct table writes are disabled in propose mode.',
      };
    }
    if ('preview' in view) {
      return {
        ok: false,
        reason: 'Direct table writes are disabled in authored preview mode.',
      };
    }
  }

  const workbook = editor.read.index(documentWorkbookIndex, 'accepted');
  if (!workbook) {
    return { ok: false, reason: 'No workbook tables found in document.' };
  }

  // Resolve target sheet: prefer stable tableId, fallback to unambiguous sheet name/alias
  let sheetInput = target.tableId
    ? workbook.extraction.sheets.find((s) => s.table.id === target.tableId)
    : undefined;
  if (!sheetInput && !target.tableId && target.sheet) {
    const lower = target.sheet.trim().toLowerCase();
    const matches = workbook.extraction.sheets.filter(
      (s) =>
        s.name.toLowerCase() === lower ||
        (s.aliases?.some((a) => a.toLowerCase() === lower) ?? false)
    );
    if (matches.length === 1) {
      sheetInput = matches[0];
    } else if (matches.length > 1) {
      return { ok: false, reason: 'Ambiguous sheet name target.' };
    }
  }
  if (!sheetInput) {
    return { ok: false, reason: 'Target table not found.' };
  }

  const sheetEval = workbook.evaluation.sheets[sheetInput.id];
  if (!sheetEval) {
    return { ok: false, reason: 'Sheet evaluation unavailable.' };
  }

  const tableEntry =
    typeof sheetInput.table.id === 'string' && sheetInput.table.id.length > 0
      ? editor.read.nodes.byId(sheetInput.table.id)
      : undefined;
  let tablePath: Path | null = tableEntry ? tableEntry.path : null;
  if (!tablePath) {
    for (const [node, path] of editor.read.nodes.entries({
      at: [],
      type: TablePlugin,
    })) {
      if (node === sheetInput.table) {
        tablePath = path;
        break;
      }
    }
  }
  if (!tablePath) {
    return { ok: false, reason: 'Target table path could not be resolved.' };
  }

  // Resolve target column index
  let targetColIdx = -1;
  for (let c = 0; c < sheetEval.columnHeaders.length; c += 1) {
    const slug = sheetEval.columnSlugs[c];
    const header = sheetEval.columnHeaders[c];
    if (target.columnId && slug === target.columnId) {
      targetColIdx = c;
      break;
    }
    if (
      target.column &&
      (header.toLowerCase() === target.column.trim().toLowerCase() ||
        slug.toLowerCase() === target.column.trim().toLowerCase())
    ) {
      targetColIdx = c;
      break;
    }
  }
  if (targetColIdx < 0) {
    return { ok: false, reason: 'Target column not found.' };
  }

  const rawRows = Array.isArray(sheetInput.table.children)
    ? sheetInput.table.children
    : [];
  const dataStartRow = sheetEval.hasHeaderRow ? 1 : 0;
  let targetRawRowIdx = -1;
  let dataRowCounter = 0;
  for (let r = dataStartRow; r < rawRows.length; r += 1) {
    if (
      sheetEval.excludedRowIndices?.has(r) ||
      sheetEval.footerRowIndices?.has(r)
    ) {
      continue;
    }
    const rowNode = rawRows[r] as LedgerTableNodeLike | undefined;
    const rowId =
      typeof rowNode?.id === 'string' && rowNode.id.length > 0
        ? rowNode.id
        : sheetEval.rowIds?.[r];
    if (target.rowId) {
      if (rowId === target.rowId) {
        targetRawRowIdx = r;
        break;
      }
    } else if (target.row === dataRowCounter) {
      targetRawRowIdx = r;
      break;
    }
    dataRowCounter += 1;
  }
  if (targetRawRowIdx < 0) {
    return { ok: false, reason: 'Target row not found.' };
  }

  const evaluatedCell = sheetEval.rows[targetRawRowIdx]?.find(
    (c) => c.col === targetColIdx
  );
  if (!evaluatedCell) {
    return { ok: false, reason: 'Target cell not found.' };
  }
  if (evaluatedCell.isFormula) {
    return { ok: false, reason: 'Cannot overwrite a formula cell.' };
  }
  if (evaluatedCell.isHeader) {
    return { ok: false, reason: 'Cannot overwrite a header cell.' };
  }
  if (evaluatedCell.colSpan > 1 || evaluatedCell.rowSpan > 1) {
    return { ok: false, reason: 'Cannot overwrite a merged/spanned cell.' };
  }

  const rowNode = rawRows[targetRawRowIdx] as LedgerTableNodeLike | undefined;
  const rawCells = Array.isArray(rowNode?.children) ? rowNode.children : [];
  let visualCol = 0;
  let targetCellChildIdx = -1;
  for (let ci = 0; ci < rawCells.length; ci += 1) {
    const cellNode = rawCells[ci] as LedgerTableNodeLike | undefined;
    const span =
      typeof cellNode?.colSpan === 'number' && cellNode.colSpan > 1
        ? cellNode.colSpan
        : 1;
    if (visualCol === targetColIdx && span === 1) {
      targetCellChildIdx = ci;
      break;
    }
    visualCol += span;
  }
  if (targetCellChildIdx < 0) {
    return {
      ok: false,
      reason: 'Target cell child index could not be resolved.',
    };
  }

  const cellPath: Path = [...tablePath, targetRawRowIdx, targetCellChildIdx];
  const lock = editor.plugin(BaseLockPlugin);
  if (lock.installed && lock.read.isLocked(cellPath)) {
    return { ok: false, reason: 'Target cell is locked.' };
  }

  const cellNode = editor.read.nodes.get(cellPath)?.[0] as
    | LedgerTableNodeLike
    | undefined;
  if (!cellNode) {
    return { ok: false, reason: 'Target cell missing at resolved path.' };
  }

  const currentText = NodeApi.string(cellNode as never);
  if (currentText === nextRawText) {
    return { cellPath, ok: true };
  }

  const hasHistory = editor.plugin(HistoryPlugin).installed;
  const firstBlockPath: Path = [...cellPath, 0];
  const firstBlock = editor.read.nodes.get(firstBlockPath)?.[0] as
    | LedgerTableNodeLike
    | undefined;
  const cellChildCount = Array.isArray(cellNode.children)
    ? cellNode.children.length
    : 1;
  const firstBlockChildCount = Array.isArray(firstBlock?.children)
    ? firstBlock.children.length
    : 0;
  const textPath: Path = [...firstBlockPath, 0];
  const existingLeaf =
    firstBlockChildCount > 0
      ? (editor.read.nodes.get(textPath)?.[0] as { text?: string } | undefined)
      : undefined;
  const existingLen =
    typeof existingLeaf?.text === 'string' ? existingLeaf.text.length : 0;

  editor.update((tx) => {
    if (hasHistory) {
      tx.history.newBatch();
    }

    if (firstBlock && firstBlockChildCount > 0) {
      for (let extra = cellChildCount - 1; extra >= 1; extra -= 1) {
        tx.nodes.remove({ at: [...cellPath, extra] });
      }
      for (
        let extraLeaf = firstBlockChildCount - 1;
        extraLeaf >= 1;
        extraLeaf -= 1
      ) {
        tx.nodes.remove({ at: [...firstBlockPath, extraLeaf] });
      }
      if (existingLen > 0) {
        tx.text.delete({
          at: {
            anchor: { offset: 0, path: textPath },
            focus: { offset: existingLen, path: textPath },
          },
        });
      }
      if (nextRawText.length > 0) {
        tx.text.insert(nextRawText, {
          at: { offset: 0, path: textPath },
        });
      }
    } else {
      tx.nodes.replace([{ children: [{ text: nextRawText }], type: 'p' }], {
        at: firstBlockPath,
      });
    }
  });

  return { cellPath, ok: true };
};

const CURRENCY_COLUMN_RE =
  /\(\$\)|\b(?:arr|mrr|usd|price|budget|spent|remaining|amount|commission|cost|salary|subtotal|line total|monthly|annual|value|rate)\b/iu;
const RATE_COLUMN_RE = /(?:\/|\bper\b|\brate\b|\bprice\b)/iu;
const FORMULA_IDENT_RE = /\b[a-z_][a-z0-9_]*\b/giu;
const FORMULA_IDENT_NORMALIZE_RE = /[^a-z0-9]+/gu;
const FORMULA_EDGE_UNDERSCORES_RE = /^_+|_+$/gu;
const SHORT_MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;
const ISO_DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/u;
const WHOLE_CURRENCY_FORMAT = new Intl.NumberFormat('en-US', {
  currency: 'USD',
  maximumFractionDigits: 0,
  style: 'currency',
});
const CENTS_CURRENCY_FORMAT = new Intl.NumberFormat('en-US', {
  currency: 'USD',
  maximumFractionDigits: 2,
  minimumFractionDigits: 2,
  style: 'currency',
});
const GROUPED_NUMBER_FORMAT = new Intl.NumberFormat('en-US', {
  maximumFractionDigits: 2,
});

const isCurrencyLedgerColumn = (header?: string) =>
  typeof header === 'string' && CURRENCY_COLUMN_RE.test(header);

const normalizeLedgerColumnIdent = (header: string) =>
  header
    .toLowerCase()
    .replace(FORMULA_IDENT_NORMALIZE_RE, '_')
    .replace(FORMULA_EDGE_UNDERSCORES_RE, '');

const isEvaluatedCurrencyColumn = (
  evaluation: LedgerEvaluation | null | undefined,
  col: number | undefined
): boolean => {
  if (!evaluation || col === undefined) return false;
  if (isCurrencyLedgerColumn(evaluation.columnHeaders[col])) return true;

  const currencyIdents = new Set(
    evaluation.columnHeaders
      .filter((header) => isCurrencyLedgerColumn(header))
      .map(normalizeLedgerColumnIdent)
      .filter(Boolean)
  );
  if (currencyIdents.size === 0) return false;

  for (const cell of evaluation.cellByCoord.values()) {
    if (cell.col !== col || !cell.isFormula || !cell.formula) continue;
    if (evaluation.footerRowIndices?.has(cell.row)) continue;
    const refs = cell.formula.match(FORMULA_IDENT_RE) ?? [];
    const matched = refs.filter((ref) => currencyIdents.has(ref.toLowerCase()));
    if (matched.length === 1 && !/\/\s*[a-z_]/iu.test(cell.formula)) {
      return true;
    }
  }
  return false;
};

const isRateLedgerColumn = (header?: string) =>
  typeof header === 'string' && RATE_COLUMN_RE.test(header);

const formatShortIsoDate = (raw: string): string | null => {
  const match = ISO_DATE_ONLY_RE.exec(raw.trim());
  if (!match) return null;
  const monthIdx = Number(match[2]) - 1;
  const day = Number(match[3]);
  const month = SHORT_MONTHS[monthIdx];
  if (!month || !Number.isFinite(day) || day < 1 || day > 31) return null;
  return `${month} ${day}`;
};

const formatLedgerDisplayValue = (raw: string, currency: boolean): string => {
  const trimmed = raw.trim();
  if (!/^-?\d+(?:\.\d+)?$/u.test(trimmed)) return raw;
  const num = Number(trimmed);
  if (!Number.isFinite(num)) return raw;
  if (!currency) return GROUPED_NUMBER_FORMAT.format(num);
  if (Math.abs(num) >= 1000 || Number.isInteger(num)) {
    return WHOLE_CURRENCY_FORMAT.format(num);
  }
  return CENTS_CURRENCY_FORMAT.format(num);
};

const LEDGER_VIEWS = [
  { icon: <TableIcon />, label: 'Table', value: 'table' },
  { icon: <ChartGanttIcon />, label: 'Timeline', value: 'timeline' },
  { icon: <CalendarDaysIcon />, label: 'Calendar', value: 'calendar' },
  { icon: <LayoutGridIcon />, label: 'Gallery', value: 'gallery' },
  { icon: <Grid3x3Icon />, label: 'Pivot', value: 'pivot' },
  { icon: <ChartColumnIcon />, label: 'Chart', value: 'chart' },
] as const;
type LedgerView = (typeof LEDGER_VIEWS)[number]['value'];

/**
 * Live views above an inline ledger. The table below stays mounted and
 * editable; every edit re-projects its formula-evaluated rows here.
 */
function LedgerViewsPanel({
  copiedCsv,
  element,
  evaluation,
  onExportCsv,
  readOnly,
  sheetName,
  showToolbarMeta,
}: {
  copiedCsv?: boolean;
  element: EditorElementProps<typeof TablePlugin>['element'];
  evaluation: LedgerEvaluation;
  onExportCsv?: (event: React.MouseEvent) => void;
  readOnly: boolean;
  sheetName?: string | null;
  showToolbarMeta?: boolean;
}) {
  const [view, setView] = React.useState<LedgerView>('table');
  const { attach: attachViewsSurface, surfaceProps: viewsSurfaceProps } =
    useForeignSurface({
      at: element,
      exitOnEscape: readOnly ? false : 'block',
      undo: readOnly ? undefined : { focusPolicy: 'preserve', mode: 'host' },
    });
  const projected = React.useMemo(
    () => ledgerEvaluationToRecords(evaluation),
    [evaluation]
  );
  const rows = React.useMemo<readonly BasesEvaluatedRow[]>(
    () =>
      projected.records.map((record) => ({
        file: record.file,
        formulas: {},
        id: record.id,
        values: record.properties,
      })),
    [projected]
  );
  const hasDateColumn = React.useMemo(() => {
    const dateHeaderRe = /\b(?:date|due|deadline|start|end|scheduled)\b/iu;
    if (evaluation.columnHeaders.some((h) => dateHeaderRe.test(h))) return true;
    const isoDateRe = /^\d{4}-\d{2}-\d{2}(?:[T\s].*)?$/u;
    for (const cell of evaluation.cellByCoord.values()) {
      if (isoDateRe.test(cell.display.trim())) return true;
    }
    return false;
  }, [evaluation]);
  const availableViews = React.useMemo(
    () =>
      hasDateColumn
        ? LEDGER_VIEWS
        : LEDGER_VIEWS.filter(
            ({ value }) => value !== 'calendar' && value !== 'timeline'
          ),
    [hasDateColumn]
  );
  if (rows.length === 0) return null;

  return (
    <div
      {...viewsSurfaceProps}
      ref={attachViewsSurface}
      className="@container select-none"
      data-ledger-sheet={sheetName ?? undefined}
      data-ledger-views={view}
    >
      <div
        aria-label="Ledger views"
        className={cn(
          'flex flex-nowrap items-center justify-between gap-2 overflow-x-auto px-5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden',
          view === 'table' ? 'pt-3 pb-0' : 'border-b border-border py-2.5'
        )}
        role="group"
      >
        <div className="flex min-w-0 flex-nowrap items-center gap-1">
          {availableViews.map(({ icon, label, value }) => (
            <button
              key={value}
              aria-label={label}
              aria-pressed={view === value}
              className={cn(
                'inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2 text-xs font-medium whitespace-nowrap text-muted-foreground transition-colors hover:bg-accent hover:text-foreground @[460px]:px-2.5 [&_svg]:size-3.5',
                view === value && 'bg-secondary text-foreground'
              )}
              data-ledger-view-option={value}
              title={label}
              type="button"
              onClick={() => setView(value)}
            >
              {icon}
              <span className={cn(view !== value && 'hidden @[460px]:inline')}>
                {label}
              </span>
            </button>
          ))}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <span className="hidden text-xs whitespace-nowrap text-muted-foreground tabular-nums @[520px]:inline">
            {rows.length} {rows.length === 1 ? 'row' : 'rows'} · live
          </span>
          {showToolbarMeta && onExportCsv && (
            <Button
              aria-label="Copy formula-safe CSV"
              className="h-7 gap-1 px-2 text-xs"
              data-ledger-export-csv="true"
              size="sm"
              type="button"
              variant="outline"
              onClick={onExportCsv}
              onMouseDown={(e) => {
                e.preventDefault();
                e.stopPropagation();
              }}
            >
              <DownloadIcon className="size-3" />
              <span className="hidden @[460px]:inline">
                {copiedCsv ? 'Copied CSV' : 'CSV'}
              </span>
            </Button>
          )}
        </div>
      </div>
      {view !== 'table' && (
        <div className="overflow-hidden border-b border-border bg-card text-card-foreground">
          {view === 'timeline' && (
            <RecordsTimelineView readOnly={readOnly} rows={rows} />
          )}
          {view === 'calendar' && <RecordsCalendarView rows={rows} />}
          {view === 'gallery' && (
            <RecordsGalleryView
              columnLabels={projected.columnLabels}
              rows={rows}
            />
          )}
          {view === 'pivot' && (
            <RecordsPivotView
              columnLabels={projected.columnLabels}
              rows={rows}
            />
          )}
          {view === 'chart' && (
            <RecordsChartView
              columnLabels={projected.columnLabels}
              rows={rows}
            />
          )}
        </div>
      )}
    </div>
  );
}

export function LedgerTableElement(
  props: EditorElementProps<typeof TablePlugin>
) {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const tableKey = editor.key(props.element);
  const authoredView = useEditorSelector(
    (innerEditor) => {
      const authored = innerEditor.plugin(AuthoredPlugin);
      return authored.installed ? authored.read.view() : null;
    },
    { dependsOn: 'authored' }
  );
  const authoredPreview = authoredView !== null && 'preview' in authoredView;
  // Plite's 'accepted' preview rejects pending suggestions (original document).
  const authoredMode: 'accepted' | 'original' =
    authoredPreview && authoredView.preview === 'accepted'
      ? 'original'
      : 'accepted';
  const hasControls = !readOnly && !authoredPreview;
  const {
    attach: attachSummaryRowSurface,
    surfaceProps: summaryRowSurfaceProps,
  } = useForeignSurface({
    at: props.element,
    exitOnEscape: hasControls ? 'block' : false,
    undo: hasControls ? { focusPolicy: 'preserve', mode: 'host' } : undefined,
  });

  // Subscribe to live table content changes because Plite's element memo equality
  // ignores descendant text mutations on ancestor elements.
  const { evaluation, sheetName } = useEditorSelector(
    (ed) => {
      const { id } = props.element;
      const liveTable =
        (id
          ? (ed.read.nodes.byId(id)?.node as LedgerTableNodeLike | undefined)
          : undefined) ?? props.element;
      const workbook = ed.read.index(documentWorkbookIndex, authoredMode);
      const sheetId = workbook?.extraction.sheetIdByTableNode.get(liveTable);
      const sheetEvaluation = sheetId
        ? workbook?.evaluation.sheets[sheetId]
        : undefined;
      if (workbook && sheetId && sheetEvaluation) {
        return {
          evaluation: sheetEvaluation,
          sheetName:
            workbook.extraction.sheets.length > 1
              ? (workbook.extraction.sheetNameById[sheetId] ?? sheetId)
              : null,
        };
      }
      return {
        evaluation: evaluateLedgerTable(
          liveTable,
          authoredMode === 'original' ? { authoredMode } : undefined
        ),
        sheetName: null,
      };
    },
    {
      dependsOn: tableKey
        ? [
            { index: documentWorkbookIndex, key: authoredMode },
            { nodeKey: tableKey },
            'authored',
          ]
        : [{ index: documentWorkbookIndex, key: authoredMode }, 'authored'],
      equalityFn: (next, previous) =>
        next.evaluation === previous.evaluation &&
        next.sheetName === previous.sheetName,
    }
  );

  const [copiedCsv, setCopiedCsv] = React.useState(false);
  const copyTimerRef = React.useRef<number | null>(null);

  React.useEffect(
    () => () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    },
    []
  );

  const hasSummaries =
    evaluation.formulaCount > 0 ||
    evaluation.summaries.some((s) => s.sum !== null);

  const handleExportCsv = React.useCallback(
    (event: React.MouseEvent) => {
      event.preventDefault();
      event.stopPropagation();
      const csv = exportLedgerCsv(evaluation, { includeSummaries: true });
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        void navigator.clipboard.writeText(csv).catch(() => {});
      }
      setCopiedCsv(true);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null;
        setCopiedCsv(false);
      }, 1800);
    },
    [evaluation]
  );

  return (
    <LedgerTableContext value={evaluation}>
      <TableElement
        {...props}
        className={cn(
          'mt-3 mb-6 ms-0 overflow-hidden rounded-lg border border-border bg-card pt-0 pb-0 shadow-xs md:pe-0 [&>[data-editor-root-chrome-ignore]]:ps-0 [&_[data-table-scroll-frame]]:before:top-3.5 [&_[data-table-scroll-frame]]:before:bottom-3.5 [&_[data-table-scroll-frame]]:before:from-card [&_[data-table-scroll-frame]]:before:via-card/85 [&_[data-table-scroll-frame]]:after:top-3.5 [&_[data-table-scroll-frame]]:after:bottom-3.5 [&_[data-table-scroll-frame]]:after:from-card [&_[data-table-scroll-frame]]:after:via-card/85 [&_[data-table-scroll]]:pt-3.5 [&_[data-table-scroll]]:pb-3.5 [&_[data-table-wrapper]]:w-fit [&_[data-table-wrapper]]:min-w-full [&_[data-table-wrapper]]:ps-5 [&_[data-table-wrapper]]:pe-5 [&_[data-table-row-handle-slot]]:start-0.5 [&_[data-table-extend-bar]]:hidden [&_colgroup_col]:max-w-none! [&_colgroup_col]:min-w-0! [&_table]:w-full! [&_table]:min-w-[max(100%,var(--table-min-width,0px))] [&_table]:table-auto [&_table]:border-separate [&_table]:border-spacing-0 [&_table]:border-0 [&_:is(td,th)]:px-2 [&_:is(td,th)]:py-1.5 sm:[&_:is(td,th)]:px-2.5 [&_td]:align-middle [&_td]:text-xs [&_td_p]:py-1 [&_td_p]:leading-4 [&_th]:bg-muted/40 [&_th]:text-xs [&_th]:font-medium [&_th]:whitespace-nowrap [&_th]:text-muted-foreground',
          evaluation.colCount <= 4 && 'max-sm:[&_:is(td,th)]:px-1.5'
        )}
        tableMinWidth={
          evaluation.colCount > 4
            ? Math.max(480, evaluation.colCount * 68)
            : undefined
        }
        beforeTable={
          evaluation.colCount > 0 ? (
            <LedgerViewsPanel
              copiedCsv={copiedCsv}
              element={props.element}
              evaluation={evaluation}
              readOnly={!hasControls}
              sheetName={sheetName}
              showToolbarMeta
              onExportCsv={handleExportCsv}
            />
          ) : null
        }
      >
        {props.children}
        {hasSummaries &&
          evaluation.colCount > 0 && (
            // Table row measurement and pagination filter non-content <tr> via chrome-ignore.
            <tr
              {...summaryRowSurfaceProps}
              ref={attachSummaryRowSurface}
              className="text-xs text-muted-foreground select-none"
              data-editor-root-chrome-ignore="true"
              data-ledger-summary-row="true"
            >
              {evaluation.summaries.map((summary, idx) => {
                const header = evaluation.columnHeaders[summary.col];
                const footerRows = evaluation.footerRowIndices;
                const hasExplicitFooterFormula =
                  Boolean(footerRows && footerRows.size > 0) &&
                  [...(footerRows ?? [])].some((rowIdx) => {
                    const footerCell = evaluation.cellByCoord.get(
                      `${rowIdx}:${summary.col}`
                    );
                    return Boolean(footerCell?.isFormula);
                  });
                const skipSum =
                  isRateLedgerColumn(header) ||
                  hasExplicitFooterFormula ||
                  (Boolean(footerRows && footerRows.size > 0) &&
                    [...(footerRows ?? [])].every((rowIdx) => {
                      const footerCell = evaluation.cellByCoord.get(
                        `${rowIdx}:${summary.col}`
                      );
                      return (
                        !footerCell ||
                        (!footerCell.isFormula &&
                          (footerCell.value === null ||
                            footerCell.value === ''))
                      );
                    }));
                const currencyCol = isEvaluatedCurrencyColumn(
                  evaluation,
                  summary.col
                );
                const avgLabel = summary.avg
                  ? formatLedgerDisplayValue(
                      formatRoundedDecimal(summary.avg.value, 2),
                      currencyCol
                    )
                  : '-';
                const sumLabel = summary.sum
                  ? formatLedgerDisplayValue(
                      formatRoundedDecimal(summary.sum.value, 2),
                      currencyCol
                    )
                  : null;

                const isNumericSummary = summary.sum !== null;

                return (
                  <td
                    key={summary.col}
                    className={cn(
                      'overflow-hidden border-e border-b border-border bg-muted/40 px-2 py-2 align-middle first:border-s sm:px-2.5',
                      isNumericSummary &&
                        'min-w-22 text-right whitespace-nowrap'
                    )}
                  >
                    <div
                      className={cn(
                        'flex min-w-0 flex-col gap-0.5',
                        isNumericSummary && 'items-end'
                      )}
                    >
                      {sumLabel && (
                        <div
                          className="flex w-full min-w-0 flex-col items-end gap-0.5"
                          title={`AVG ${avgLabel} · N=${summary.count}`}
                        >
                          {skipSum ? (
                            <span className="max-w-full truncate text-xs font-medium text-foreground tabular-nums">
                              AVG {avgLabel}
                            </span>
                          ) : (
                            <>
                              <span className="max-w-full truncate text-xs font-medium text-foreground tabular-nums">
                                SUM {sumLabel}
                              </span>
                              <span className="hidden max-w-full truncate text-xs text-muted-foreground tabular-nums sm:inline">
                                AVG {avgLabel}
                              </span>
                            </>
                          )}
                        </div>
                      )}
                      {idx === 0 && (
                        <span className="inline-flex min-w-0 items-center gap-1 text-xs font-medium text-foreground">
                          <Radical className="size-3 shrink-0 sm:size-3.5" />
                          <span className="truncate">
                            Ledger ({evaluation.formulaCount} fx)
                          </span>
                        </span>
                      )}
                    </div>
                  </td>
                );
              })}
            </tr>
          )}
      </TableElement>
    </LedgerTableContext>
  );
}

const LEDGER_STATUS_COLUMN_RE = /\bstatus\b/iu;

const LEDGER_STATUS_CHIP_STYLES: Readonly<
  Record<string, { badge: string; dot: string }>
> = {
  degraded: {
    badge:
      'border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-800 dark:bg-amber-950/60 dark:text-amber-300',
    dot: 'bg-amber-500',
  },
  down: {
    badge:
      'border-red-200 bg-red-50 text-red-700 dark:border-red-800 dark:bg-red-950/60 dark:text-red-300',
    dot: 'bg-red-500',
  },
  error: {
    badge:
      'border-red-200 bg-red-50 text-red-700 dark:border-red-800 dark:bg-red-950/60 dark:text-red-300',
    dot: 'bg-red-500',
  },
  healthy: {
    badge:
      'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300',
    dot: 'bg-emerald-500',
  },
  ok: {
    badge:
      'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300',
    dot: 'bg-emerald-500',
  },
  outage: {
    badge:
      'border-red-200 bg-red-50 text-red-700 dark:border-red-800 dark:bg-red-950/60 dark:text-red-300',
    dot: 'bg-red-500',
  },
  warning: {
    badge:
      'border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-800 dark:bg-amber-950/60 dark:text-amber-300',
    dot: 'bg-amber-500',
  },
};

function selectLedgerCellEnd(
  editor: Editor,
  element: EditorElementProps<typeof TableCellPlugin>['element'],
  readOnly: boolean
) {
  if (readOnly) return;
  const path = editor.read.nodes.path(element);
  const point = path ? editor.read.points.end(path) : null;
  if (point) editor.update.selection.set(point);
}

function LedgerStatusChipDisplay({
  display,
  element,
  style,
}: {
  display: string;
  element: EditorElementProps<typeof TableCellPlugin>['element'];
  style: { badge: string; dot: string };
}) {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const { attach, surfaceProps } = useForeignSurface({
    at: element,
    exitOnEscape: false,
  });

  const focusCell = () => selectLedgerCellEnd(editor, element, readOnly);

  return (
    <div
      {...surfaceProps}
      ref={attach}
      className={cn(
        'inline-flex items-center py-0.5 select-none group-focus-within/formula-cell:hidden',
        !readOnly && 'cursor-text'
      )}
      data-ledger-status="true"
      role="button"
      tabIndex={readOnly ? -1 : 0}
      onClick={focusCell}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          focusCell();
        }
      }}
    >
      <span
        className={cn(
          'inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs font-medium',
          style.badge
        )}
      >
        <span
          aria-hidden="true"
          className={cn('size-1.5 shrink-0 rounded-full', style.dot)}
        />
        {display}
      </span>
    </div>
  );
}

function LedgerCurrencyDisplay({
  display,
  element,
}: {
  display: string;
  element: EditorElementProps<typeof TableCellPlugin>['element'];
}) {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const { attach, surfaceProps } = useForeignSurface({
    at: element,
    exitOnEscape: false,
  });

  const focusCell = () => selectLedgerCellEnd(editor, element, readOnly);

  return (
    <div
      {...surfaceProps}
      ref={attach}
      className={cn(
        '-mx-1 inline-flex items-center rounded px-1 py-1 text-xs leading-4 whitespace-nowrap tabular-nums select-none group-focus-within/formula-cell:hidden',
        !readOnly && 'cursor-text transition-colors hover:bg-accent/60'
      )}
      data-ledger-currency="true"
      role="button"
      tabIndex={readOnly ? -1 : 0}
      onClick={focusCell}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          focusCell();
        }
      }}
    >
      {display}
    </div>
  );
}

function LedgerDateDisplay({
  display,
  element,
}: {
  display: string;
  element: EditorElementProps<typeof TableCellPlugin>['element'];
}) {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const { attach, surfaceProps } = useForeignSurface({
    at: element,
    exitOnEscape: false,
  });

  const focusCell = () => selectLedgerCellEnd(editor, element, readOnly);

  return (
    <div
      {...surfaceProps}
      ref={attach}
      className={cn(
        '-mx-1 inline-flex items-center rounded px-1 py-1 text-xs leading-4 whitespace-nowrap tabular-nums select-none group-focus-within/formula-cell:hidden',
        !readOnly && 'cursor-text transition-colors hover:bg-accent/60'
      )}
      data-ledger-date="true"
      role="button"
      tabIndex={readOnly ? -1 : 0}
      onClick={focusCell}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          focusCell();
        }
      }}
    >
      {display}
    </div>
  );
}

function LedgerFormulaResultBadge({
  cellResult,
  currency,
  element,
}: {
  cellResult: LedgerCellResult;
  currency?: boolean;
  element: EditorElementProps<typeof TableCellPlugin>['element'];
}) {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const { attach, surfaceProps } = useForeignSurface({
    at: element,
    exitOnEscape: false,
  });

  const display = cellResult.error
    ? cellResult.display
    : formatLedgerDisplayValue(cellResult.display, Boolean(currency));

  const focusCell = () => selectLedgerCellEnd(editor, element, readOnly);

  return (
    <div
      {...surfaceProps}
      ref={attach}
      className={cn(
        '-mx-1 inline-flex items-center rounded px-1 py-1 whitespace-nowrap tabular-nums select-none',
        'text-xs leading-4 font-medium',
        'group-focus-within/formula-cell:mt-1 group-focus-within/formula-cell:rounded group-focus-within/formula-cell:px-1.5 group-focus-within/formula-cell:py-0.5 group-focus-within/formula-cell:font-mono group-focus-within/formula-cell:text-xs',
        cellResult.error
          ? 'text-destructive group-focus-within/formula-cell:bg-destructive/15'
          : 'text-foreground group-focus-within/formula-cell:bg-primary/15',
        !readOnly && 'cursor-text transition-colors hover:bg-accent/60'
      )}
      data-ledger-error={cellResult.error ?? undefined}
      data-ledger-result={cellResult.display}
      role="button"
      tabIndex={readOnly ? -1 : 0}
      title={cellResult.formula}
      onClick={focusCell}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          focusCell();
        }
      }}
    >
      <span className="hidden group-focus-within/formula-cell:inline">= </span>
      <span>{display}</span>
    </div>
  );
}

export function LedgerTableCellElement(
  props: EditorElementProps<typeof TableCellPlugin>
) {
  const editor = useEditor();
  const evaluation = React.useContext(LedgerTableContext);
  const { element } = props;

  const cellCoords = useElementSelector(
    TablePlugin,
    () => editor.plugin(TablePlugin).read.cell({ at: element }),
    {
      equalityFn: (next, previous) =>
        next?.col === previous?.col && next?.row === previous?.row,
    }
  );

  const cellResult =
    evaluation && cellCoords
      ? evaluation.cellByCoord.get(`${cellCoords.row}:${cellCoords.col}`)
      : undefined;

  const isNumericCol = Boolean(
    evaluation &&
    cellCoords &&
    evaluation.summaries[cellCoords.col]?.sum !== null &&
    evaluation.summaries[cellCoords.col]?.sum !== undefined
  );
  const header =
    evaluation && cellCoords
      ? evaluation.columnHeaders[cellCoords.col]
      : undefined;
  const currencyCol = isEvaluatedCurrencyColumn(evaluation, cellCoords?.col);
  const statusStyle =
    !element.header &&
    !cellResult?.isFormula &&
    header &&
    LEDGER_STATUS_COLUMN_RE.test(header) &&
    cellResult?.display
      ? LEDGER_STATUS_CHIP_STYLES[cellResult.display.trim().toLowerCase()]
      : undefined;
  const isCurrencyPlainNumber =
    Boolean(cellResult) &&
    !cellResult?.isFormula &&
    !element.header &&
    currencyCol &&
    /^-?\d+(?:\.\d+)?$/u.test(cellResult?.display.trim() ?? '');
  const formattedShortDate =
    Boolean(cellResult) && !cellResult?.isFormula && !element.header
      ? formatShortIsoDate(cellResult?.display ?? '')
      : null;

  if (statusStyle && cellResult) {
    return (
      <TableCellElement
        {...props}
        className="group/formula-cell overflow-hidden [&:not(:focus-within)>div:not([data-ledger-status])]:sr-only"
      >
        {props.children}
        <LedgerStatusChipDisplay
          display={cellResult.display.trim()}
          element={element}
          style={statusStyle}
        />
      </TableCellElement>
    );
  }

  if (isCurrencyPlainNumber && cellResult) {
    return (
      <TableCellElement
        {...props}
        className="group/formula-cell overflow-hidden text-right tabular-nums [&:not(:focus-within)>div:not([data-ledger-currency])]:sr-only"
      >
        {props.children}
        <LedgerCurrencyDisplay
          display={formatLedgerDisplayValue(cellResult.display, true)}
          element={element}
        />
      </TableCellElement>
    );
  }

  if (formattedShortDate && cellResult) {
    return (
      <TableCellElement
        {...props}
        className="group/formula-cell overflow-hidden whitespace-nowrap tabular-nums [&:not(:focus-within)>div:not([data-ledger-date])]:sr-only"
      >
        {props.children}
        <LedgerDateDisplay display={formattedShortDate} element={element} />
      </TableCellElement>
    );
  }

  if (!cellResult?.isFormula) {
    return (
      <TableCellElement
        {...props}
        className={isNumericCol ? 'text-right tabular-nums' : undefined}
      />
    );
  }

  return (
    <TableCellElement
      {...props}
      attributes={{
        ...props.attributes,
        title: cellResult.formula,
      }}
      className={cn(
        'group/formula-cell overflow-hidden [&>div:not([data-ledger-result])]:truncate [&>div:not([data-ledger-result])]:font-mono [&>div:not([data-ledger-result])]:text-[11px] [&>div:not([data-ledger-result])]:text-muted-foreground sm:[&>div:not([data-ledger-result])]:text-xs [&:not(:focus-within)>div:not([data-ledger-result])]:sr-only',
        isNumericCol && 'text-right'
      )}
    >
      {props.children}
      <LedgerFormulaResultBadge
        cellResult={cellResult}
        currency={currencyCol}
        element={element}
      />
    </TableCellElement>
  );
}

export function LedgerTableActiveOverlay() {
  return (
    <TableDataToolsContext value={LEDGER_DATA_TOOLS}>
      <TableActiveOverlay />
    </TableDataToolsContext>
  );
}

export const LedgerTableKit = [
  TablePlugin.configure({
    component: LedgerTableElement,
    initialState: { defaultTableWidth: null },
    slots: { afterEditable: LedgerTableActiveOverlay },
  }),
  TableRowPlugin.configure({ component: TableRowElement }),
  TableCellPlugin.configure({ component: LedgerTableCellElement }),
];

export const RecordsQueryPlugin = toReactPlugin(BaseRecordsQueryPlugin);

const VIEW_TYPE_ICON: Record<BasesViewType, React.ReactNode> = {
  board: <Columns3Icon className="size-3.5" />,
  calendar: <CalendarDaysIcon className="size-3.5" />,
  cards: <Grid2X2 className="size-3.5" />,
  chart: <ChartColumnIcon className="size-3.5" />,
  gallery: <LayoutGridIcon className="size-3.5" />,
  list: <ListIcon className="size-3.5" />,
  pivot: <Grid3x3Icon className="size-3.5" />,
  table: <TableIcon className="size-3.5" />,
  timeline: <ChartGanttIcon className="size-3.5" />,
};

const SUMMARY_OPTIONS = ['None', 'Count', 'Sum', 'Avg', 'Min', 'Max'] as const;
type SummaryOption = (typeof SUMMARY_OPTIONS)[number];

function formatSummaryLabel(summaryRef: string): string {
  const upper = summaryRef.trim().toUpperCase();
  if (upper === 'AVERAGE' || upper === 'MEAN') return 'AVG';
  if (
    upper === 'SUM' ||
    upper === 'AVG' ||
    upper === 'MIN' ||
    upper === 'MAX' ||
    upper === 'COUNT'
  ) {
    return upper;
  }
  return summaryRef.trim();
}

const BOARD_WORKFLOW_STAGE_ORDER: Readonly<Record<string, number>> = {
  backlog: 0,
  discovery: 0,
  draft: 0,
  intake: 0,
  planned: 0,
  screen: 0,
  todo: 0,
  active: 1,
  'in progress': 1,
  onsite: 1,
  proposal: 1,
  'pending review': 2,
  pending: 2,
  review: 2,
  approved: 3,
  'closed won': 3,
  completed: 3,
  done: 3,
  offer: 3,
  won: 3,
};

const boardWorkflowRank = (label: string): number =>
  BOARD_WORKFLOW_STAGE_ORDER[label.trim().toLowerCase()] ?? 99;

function formatSummaryDisplay(value: FormulaScalar, currency = false): string {
  const formatted = isDecimalValue(value)
    ? formatRoundedDecimal(value.value, 2)
    : formatFormulaScalar(value);
  if (!formatted) return '-';
  return formatLedgerDisplayValue(formatted, currency);
}

const RECORDS_STATUS_COLUMN_RE = /\b(?:status|stage)\b/iu;

function getRecordsStatusTone(value: string): string {
  const lower = value.trim().toLowerCase();
  if (/^(?:done|won|approved|offer|completed|closed won)$/u.test(lower)) {
    return 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300';
  }
  if (/^(?:in progress|proposal|onsite|active)$/u.test(lower)) {
    return 'bg-sky-500/12 text-sky-700 dark:text-sky-300';
  }
  if (/^(?:review|screen|pending)$/u.test(lower)) {
    return 'bg-amber-500/15 text-amber-700 dark:text-amber-300';
  }
  return 'bg-muted text-muted-foreground';
}

function formatRecordsQueryCell(
  value: FormulaScalar,
  colLabel: string
): string {
  const raw = isDecimalValue(value)
    ? formatRoundedDecimal(value.value, 2)
    : formatFormulaScalar(value);
  if (!raw) return '';
  if (typeof value === 'number' || isDecimalValue(value)) {
    return formatLedgerDisplayValue(raw, isCurrencyLedgerColumn(colLabel));
  }
  return formatShortIsoDate(raw) ?? raw;
}

function normalizeSummaryOption(summaryRef: string | undefined): SummaryOption {
  if (!summaryRef) return 'None';
  const upper = summaryRef.trim().toUpperCase();
  if (upper === 'COUNT') return 'Count';
  if (upper === 'SUM') return 'Sum';
  if (upper === 'AVG' || upper === 'AVERAGE' || upper === 'MEAN') return 'Avg';
  if (upper === 'MIN') return 'Min';
  if (upper === 'MAX') return 'Max';
  return 'None';
}

function readRecordValue(
  values: Readonly<Record<string, FormulaScalar>>,
  col: string
): FormulaScalar {
  return Object.hasOwn(values, col) ? (values[col] ?? null) : null;
}

function readColumnLabel(
  columnLabels: Readonly<Record<string, string>>,
  col: string
): string {
  return Object.hasOwn(columnLabels, col) ? (columnLabels[col] ?? col) : col;
}

function RecordsEmptyState({
  hasSearch,
  hasSourceRecords,
  onClear,
}: {
  hasSearch: boolean;
  hasSourceRecords: boolean;
  onClear: () => void;
}) {
  return (
    <div
      className="flex flex-col items-center justify-center gap-2 px-3 py-6 text-center text-xs text-muted-foreground"
      data-records-empty="true"
    >
      <span>{hasSourceRecords ? 'No matching records' : 'No records yet'}</span>
      {hasSearch && (
        <Button
          className="h-7 px-2.5 text-xs"
          data-records-clear-filter="empty"
          size="sm"
          type="button"
          variant="outline"
          onClick={onClear}
        >
          Clear filter
        </Button>
      )}
    </div>
  );
}

export function RecordsQueryElement(
  props: EditorElementProps<typeof RecordsQueryPlugin>
) {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const records =
    usePluginStore(RecordsQueryPlugin, 'records') ?? EMPTY_RECORDS;
  const currentRecord =
    usePluginStore(RecordsQueryPlugin, 'currentRecord') ?? null;
  const source = props.element.source ?? '';

  const parsed = React.useMemo(() => parseBasesQuerySpec(source), [source]);
  const tabsId = React.useId();

  const [activeViewName, setActiveViewName] = React.useState<string>(
    () => parsed.spec.views[0]?.name ?? 'Table'
  );
  const [search, setSearch] = React.useState('');
  const [sortOverride, setSortOverride] = React.useState<{
    direction: 'asc' | 'desc';
    property: string;
  } | null>(null);
  const [summaryOverrides, setSummaryOverrides] = React.useState<
    Record<string, Record<string, SummaryOption>>
  >({});
  const [lastSource, setLastSource] = React.useState(source);
  const [editingSource, setEditingSource] = React.useState(false);
  const [copiedCsv, setCopiedCsv] = React.useState(false);
  const copyTimerRef = React.useRef<number | null>(null);
  const [draggedCardId, setDraggedCardId] = React.useState<string | null>(null);
  const [dropColumn, setDropColumn] = React.useState<string | null>(null);
  const draggedCardIdRef = React.useRef<string | null>(null);
  const [knownBoardColumns, setKnownBoardColumns] = React.useState<
    Record<string, readonly string[]>
  >({});
  const {
    attach: attachQuerySurface,
    exit: exitQuerySurface,
    surfaceProps: querySurfaceProps,
  } = useForeignSurface({
    at: props.element,
    exitOnEscape: readOnly ? false : 'block',
    onExit: () => {
      if (editingSource) {
        setEditingSource(false);
      }
      return false;
    },
    undo: readOnly ? undefined : { focusPolicy: 'preserve', mode: 'host' },
  });

  if (source !== lastSource) {
    setLastSource(source);
    if (sortOverride !== null) setSortOverride(null);
    if (Object.keys(summaryOverrides).length > 0) setSummaryOverrides({});
    if (Object.keys(knownBoardColumns).length > 0) setKnownBoardColumns({});
  }

  React.useEffect(
    () => () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    },
    []
  );

  const effectiveViewName = parsed.spec.views.some(
    (v) => v.name === activeViewName
  )
    ? activeViewName
    : (parsed.spec.views[0]?.name ?? 'Table');

  const activeViewSpec =
    parsed.spec.views.find((v) => v.name === effectiveViewName) ??
    parsed.spec.views[0];
  const viewSummaryOverrides = Object.hasOwn(
    summaryOverrides,
    effectiveViewName
  )
    ? summaryOverrides[effectiveViewName]
    : undefined;

  const querySpecWithOverrides = React.useMemo(() => {
    if (!sortOverride && !viewSummaryOverrides) return parsed.spec;
    return {
      ...parsed.spec,
      views: parsed.spec.views.map((v) => {
        if (v.name !== effectiveViewName) return v;
        let nextSummaries = v.summaries;
        if (viewSummaryOverrides) {
          const merged: Record<string, string> = Object.create(null);
          if (v.summaries) {
            for (const [k, val] of Object.entries(v.summaries)) {
              if (!isBlockedPropertyKey(k)) {
                merged[k] = val;
              }
            }
          }
          for (const [col, option] of Object.entries(viewSummaryOverrides)) {
            if (isBlockedPropertyKey(col)) continue;
            if (option === 'None') {
              delete merged[col];
            } else {
              merged[col] = option;
            }
          }
          nextSummaries = merged;
        }
        return {
          ...v,
          ...(sortOverride ? { sort: [sortOverride] } : {}),
          ...(nextSummaries ? { summaries: nextSummaries } : {}),
        };
      }),
    };
  }, [effectiveViewName, parsed.spec, sortOverride, viewSummaryOverrides]);

  const result = React.useMemo(
    () =>
      evaluateBasesQuery(querySpecWithOverrides, records, {
        currentRecord,
        search,
        viewName: effectiveViewName,
      }),
    [currentRecord, effectiveViewName, querySpecWithOverrides, records, search]
  );

  const defaultSort = activeViewSpec?.sort?.[0] ?? null;
  const activeSort = sortOverride ?? defaultSort;

  const toggleSort = React.useCallback(
    (property: string) => {
      setSortOverride((prev) => {
        if (defaultSort?.property === property) {
          if (prev?.property === property) {
            return null;
          }
          return {
            direction: defaultSort.direction === 'asc' ? 'desc' : 'asc',
            property,
          };
        }
        if (prev?.property === property) {
          if (prev.direction === 'asc') {
            return { direction: 'desc', property };
          }
          return null;
        }
        return { direction: 'asc', property };
      });
    },
    [defaultSort]
  );

  const setColumnSummary = React.useCallback(
    (col: string, option: SummaryOption) => {
      if (isBlockedPropertyKey(col)) return;
      setSummaryOverrides((prev) => {
        const currentView = Object.hasOwn(prev, effectiveViewName)
          ? prev[effectiveViewName]
          : undefined;
        const nextView: Record<string, SummaryOption> = Object.assign(
          Object.create(null),
          currentView
        );
        nextView[col] = option;
        const nextAll: Record<
          string,
          Record<string, SummaryOption>
        > = Object.assign(Object.create(null), prev);
        nextAll[effectiveViewName] = nextView;
        return nextAll;
      });
    },
    [effectiveViewName]
  );

  const handleExportCsv = React.useCallback(() => {
    const csv = exportRecordsRowsCsv(
      result.columns,
      result.columnLabels,
      result.rows.map((row) => row.values)
    );
    if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) {
      return;
    }
    void navigator.clipboard
      .writeText(csv)
      .then(() => {
        setCopiedCsv(true);
        if (copyTimerRef.current !== null) {
          window.clearTimeout(copyTimerRef.current);
        }
        copyTimerRef.current = window.setTimeout(() => {
          copyTimerRef.current = null;
          setCopiedCsv(false);
        }, 1800);
      })
      .catch(() => {});
  }, [result.columnLabels, result.columns, result.rows]);

  const updateSource = React.useCallback(
    (nextSource: string) => {
      if (readOnly) return;
      editor.update((tx) => {
        tx.nodes.set({ source: nextSource }, { at: props.element });
      });
    },
    [editor, props.element, readOnly]
  );

  const commitRecords = React.useCallback(
    (
      updater: (prev: readonly WorkspaceRecord[]) => readonly WorkspaceRecord[]
    ) => {
      if (readOnly) return;
      const { store } = editor.plugin(RecordsQueryPlugin);
      const current = store.get('records') ?? EMPTY_RECORDS;
      const next = updater(current);
      if (next === current) return;
      store.set({ records: next });
      store.get('onRecordsChange')?.(next);
    },
    [editor, readOnly]
  );

  const updateRecordProperties = React.useCallback(
    (rowId: string, patch: Readonly<Record<string, RecordFieldValue>>) => {
      const safeEntries = Object.entries(patch).filter(
        ([key]) =>
          !isBlockedPropertyKey(key) &&
          !key.startsWith('file.') &&
          !key.startsWith('formula.')
      );
      if (safeEntries.length === 0) return;
      commitRecords((prev) => {
        let changed = false;
        const next = prev.map((record) => {
          if (record.id !== rowId) return record;
          let rowChanged = false;
          const nextProps: Record<string, RecordFieldValue> = {
            ...record.properties,
          };
          for (const [key, value] of safeEntries) {
            if (nextProps[key] !== value) {
              nextProps[key] = value;
              rowChanged = true;
            }
          }
          if (!rowChanged) return record;
          changed = true;
          return { ...record, properties: nextProps };
        });
        return changed ? next : prev;
      });
    },
    [commitRecords]
  );

  const createCalendarRecord = React.useCallback(
    (draft: CalendarRecordCreateDraft): string => {
      const { store } = editor.plugin(RecordsQueryPlugin);
      const current = store.get('records') ?? EMPTY_RECORDS;
      const folder = current[0]?.file.folder ?? '';
      const slugBase =
        draft.title
          .toLowerCase()
          .replaceAll(/[^a-z0-9]+/g, '-')
          .replaceAll(/^-+|-+$/g, '') || 'event';
      const existingIds = new Set(current.map((record) => record.id));
      let id = slugBase;
      let suffix = 2;
      while (existingIds.has(id)) {
        id = `${slugBase}-${suffix}`;
        suffix += 1;
      }
      const properties: Record<string, RecordFieldValue> = {
        [draft.dateField]: draft.date,
        title: draft.title,
      };
      if (draft.statusField && draft.status) {
        properties[draft.statusField] = draft.status;
      }
      const path = folder ? `${folder}/${id}.md` : `${id}.md`;
      const created: WorkspaceRecord = {
        file: {
          ext: 'md',
          folder,
          name: id,
          path,
        },
        id,
        properties,
      };
      commitRecords((prev) => [...prev, created]);
      return id;
    },
    [commitRecords, editor]
  );

  const boardGroupProp =
    result.view.groupBy?.property ??
    result.columns.find((c) => c === 'status' || c === 'stage') ??
    result.columns[1] ??
    'file.folder';
  const canMoveBoardCards =
    !readOnly &&
    !boardGroupProp.startsWith('file.') &&
    !boardGroupProp.startsWith('formula.') &&
    !isBlockedPropertyKey(boardGroupProp);

  const boardGroups = React.useMemo(() => {
    if (result.view.type !== 'board' || result.groups.length === 0) {
      return result.groups;
    }
    const byLabel = new Map(result.groups.map((group) => [group.label, group]));
    const existing = Object.hasOwn(knownBoardColumns, effectiveViewName)
      ? (knownBoardColumns[effectiveViewName] ?? [])
      : [];
    const orderedLabels = [...existing];
    const incoming = result.groups.map((group) => group.label);
    if (RECORDS_STATUS_COLUMN_RE.test(boardGroupProp)) {
      incoming.sort((a, b) => {
        const diff = boardWorkflowRank(a) - boardWorkflowRank(b);
        return diff !== 0 ? diff : a.localeCompare(b);
      });
    }
    for (const label of incoming) {
      if (!orderedLabels.includes(label)) {
        orderedLabels.push(label);
      }
    }
    return orderedLabels.map(
      (label) => byLabel.get(label) ?? { key: label, label, rows: [] }
    );
  }, [
    boardGroupProp,
    effectiveViewName,
    knownBoardColumns,
    result.groups,
    result.view.type,
  ]);

  const moveBoardCard = React.useCallback(
    (cardId: string, targetColumn: string) => {
      if (!canMoveBoardCards) return;
      const snapshotLabels = boardGroups.map((group) => group.label);
      setKnownBoardColumns((prev) => {
        const current = Object.hasOwn(prev, effectiveViewName)
          ? (prev[effectiveViewName] ?? [])
          : [];
        const merged = [...current];
        for (const label of snapshotLabels) {
          if (!merged.includes(label)) merged.push(label);
        }
        if (merged.length === current.length) return prev;
        return { ...prev, [effectiveViewName]: merged };
      });
      updateRecordProperties(cardId, {
        [boardGroupProp]:
          targetColumn === 'Uncategorized' ? null : targetColumn,
      });
    },
    [
      boardGroupProp,
      boardGroups,
      canMoveBoardCards,
      effectiveViewName,
      updateRecordProperties,
    ]
  );

  const viewRows = result.projectionRows ?? result.rows;
  const calendarRows = React.useMemo(() => {
    if (result.view.type !== 'calendar') return viewRows;
    const byId = new Map(records.map((record) => [record.id, record]));
    return viewRows.map((row) => {
      const sourceRecord = byId.get(row.id);
      if (!sourceRecord) return row;
      return {
        ...row,
        values: {
          ...sourceRecord.properties,
          ...row.values,
        },
      };
    });
  }, [records, result.view.type, viewRows]);

  const calendarStatusOptions = React.useMemo(() => {
    const seen = new Set<string>();
    for (const record of records) {
      const raw = record.properties.status ?? record.properties.stage ?? null;
      const text = formatFormulaScalar(raw);
      if (text) seen.add(text);
    }
    return [...seen];
  }, [records]);

  const activeSummaries = result.view.summaries ?? {};
  const clearSearch = React.useCallback(() => setSearch(''), []);
  const activeTabIndex = Math.max(
    0,
    parsed.spec.views.findIndex((v) => v.name === result.view.name)
  );
  const selectView = (name: string) => {
    setActiveViewName(name);
    setSortOverride(null);
  };
  const handleTabKeyDown = (event: React.KeyboardEvent) => {
    const count = parsed.spec.views.length;
    const next =
      event.key === 'ArrowRight'
        ? (activeTabIndex + 1) % count
        : event.key === 'ArrowLeft'
          ? (activeTabIndex - 1 + count) % count
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? count - 1
              : null;
    const nextView = next === null ? undefined : parsed.spec.views[next];
    if (!nextView) return;
    event.preventDefault();
    selectView(nextView.name);
    const tabs =
      event.currentTarget.parentElement?.querySelectorAll<HTMLElement>(
        '[role="tab"]'
      );
    tabs?.item(next ?? 0)?.focus();
  };
  const emptyState = (
    <RecordsEmptyState
      hasSearch={search.length > 0}
      hasSourceRecords={records.length > 0}
      onClear={clearSearch}
    />
  );

  return (
    <EditorElement
      {...props}
      className="my-4 rounded-lg border border-border bg-card text-card-foreground shadow-xs"
    >
      <div
        {...querySurfaceProps}
        ref={attachQuerySurface}
        className="select-none"
        data-records-query-view={result.view.type}
      >
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-3 py-2">
          <div
            aria-label="Query views"
            className="flex max-w-full flex-nowrap items-center gap-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
            role="tablist"
          >
            {parsed.spec.views.map((view, idx) => {
              const selected = idx === activeTabIndex;
              return (
                <Button
                  key={view.name}
                  aria-controls={`${tabsId}-panel`}
                  aria-label={view.name}
                  aria-selected={selected}
                  className={cn(
                    'h-7 shrink-0 gap-1.5 px-2 text-xs sm:px-2.5',
                    !selected && 'text-muted-foreground hover:text-foreground'
                  )}
                  id={`${tabsId}-tab-${idx}`}
                  role="tab"
                  size="sm"
                  tabIndex={selected ? 0 : -1}
                  title={view.name}
                  type="button"
                  variant={selected ? 'secondary' : 'ghost'}
                  onClick={() => selectView(view.name)}
                  onKeyDown={handleTabKeyDown}
                >
                  {VIEW_TYPE_ICON[view.type]}
                  <span className={cn(!selected && 'hidden sm:inline')}>
                    {view.name}
                  </span>
                </Button>
              );
            })}
          </div>

          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <div className="relative min-w-0">
              <SearchIcon className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                aria-label="Filter records"
                className={cn(
                  'h-7 w-32 max-w-full pl-7 text-xs sm:w-36',
                  search.length > 0 && 'pr-6'
                )}
                placeholder="Filter rows..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                onKeyDown={(e) => {
                  if (isComposingKeyEvent(e)) return;
                  if (e.key === 'Escape') {
                    if (search.length > 0) {
                      e.preventDefault();
                      e.stopPropagation();
                      setSearch('');
                    } else if (!readOnly && exitQuerySurface('block')) {
                      e.preventDefault();
                      e.stopPropagation();
                    }
                  }
                }}
              />
              {search.length > 0 && (
                <button
                  aria-label="Clear filter"
                  className="absolute top-1/2 right-1.5 -translate-y-1/2 rounded p-0.5 text-muted-foreground hover:text-foreground"
                  data-records-clear-filter="input"
                  type="button"
                  onClick={clearSearch}
                >
                  <XIcon className="size-3" />
                </button>
              )}
            </div>
            <span className="hidden text-xs whitespace-nowrap text-muted-foreground tabular-nums sm:inline">
              {result.rows.length} / {result.totalMatched}
            </span>
            <Button
              aria-label="Copy formula-safe CSV"
              className="h-7 gap-1 px-2 text-xs"
              data-records-export-csv="true"
              size="sm"
              type="button"
              variant="outline"
              onClick={handleExportCsv}
            >
              <DownloadIcon className="size-3" />
              <span className="hidden sm:inline">
                {copiedCsv ? 'Copied CSV' : 'CSV'}
              </span>
            </Button>
            {!readOnly && (
              <Button
                aria-expanded={editingSource}
                aria-label=".base query source"
                className="h-7 gap-1 px-2 text-xs"
                size="sm"
                type="button"
                variant={editingSource ? 'secondary' : 'outline'}
                onClick={() => setEditingSource((open) => !open)}
              >
                <Code2Icon className="size-3.5" />
                <span className="hidden sm:inline">.base</span>
              </Button>
            )}
          </div>
        </div>

        {editingSource && !readOnly && (
          <div className="border-b border-border bg-muted/30 p-3">
            <Textarea
              aria-label="Base query YAML"
              className="min-h-36 font-mono text-xs"
              value={source}
              onChange={(e) => updateSource(e.target.value)}
              onKeyDown={(e) => {
                if (isComposingKeyEvent(e)) return;
                if (e.key === 'Escape') {
                  e.preventDefault();
                  e.stopPropagation();
                  setEditingSource(false);
                  exitQuerySurface('block');
                }
              }}
            />
          </div>
        )}

        {(parsed.diagnostics.length > 0 || result.diagnostics.length > 0) && (
          <div
            className="border-b border-border bg-destructive/10 px-3 py-1.5 text-xs text-destructive"
            role="alert"
          >
            {[...parsed.diagnostics, ...result.diagnostics].join(' · ')}
          </div>
        )}

        <div
          aria-labelledby={`${tabsId}-tab-${activeTabIndex}`}
          id={`${tabsId}-panel`}
          role="tabpanel"
        >
          {result.view.type === 'timeline' ? (
            viewRows.length === 0 ? (
              emptyState
            ) : (
              <RecordsTimelineView
                key={result.view.name}
                config={result.view.timeline}
                readOnly={readOnly}
                rows={viewRows}
              />
            )
          ) : result.view.type === 'calendar' ? (
            calendarRows.length === 0 ? (
              emptyState
            ) : (
              <RecordsCalendarView
                key={result.view.name}
                columnLabels={result.columnLabels}
                config={result.view.calendar}
                readOnly={readOnly}
                rows={calendarRows}
                statusOptions={calendarStatusOptions}
                onCreateRecord={createCalendarRecord}
                onUpdateRecord={updateRecordProperties}
              />
            )
          ) : result.view.type === 'gallery' ? (
            viewRows.length === 0 ? (
              emptyState
            ) : (
              <RecordsGalleryView
                key={result.view.name}
                columnLabels={result.columnLabels}
                config={result.view.gallery}
                rows={viewRows}
              />
            )
          ) : result.view.type === 'pivot' ? (
            viewRows.length === 0 ? (
              emptyState
            ) : (
              <RecordsPivotView
                key={result.view.name}
                columnLabels={result.columnLabels}
                config={result.view.pivot}
                rows={viewRows}
              />
            )
          ) : result.view.type === 'chart' ? (
            viewRows.length === 0 ? (
              emptyState
            ) : (
              <RecordsChartView
                key={result.view.name}
                columnLabels={result.columnLabels}
                config={result.view.chart}
                rows={viewRows}
              />
            )
          ) : result.view.type === 'board' ? (
            result.groups.length === 0 ? (
              <RecordsEmptyState
                hasSearch={search.length > 0}
                hasSourceRecords={records.length > 0}
                onClear={clearSearch}
              />
            ) : (
              <div className="grid grid-cols-[repeat(auto-fit,minmax(13rem,1fr))] gap-3 p-3">
                {boardGroups.map((group) => (
                  <div
                    key={group.key}
                    className="min-w-0 rounded-md border border-border bg-muted/30 p-2.5 transition-colors data-drop-active:border-primary data-drop-active:bg-primary/5"
                    data-drop-active={dropColumn === group.label || undefined}
                    data-records-board-column={group.label}
                    onDragLeave={(e) => {
                      e.stopPropagation();
                      if (
                        !e.currentTarget.contains(
                          e.relatedTarget as Node | null
                        )
                      ) {
                        setDropColumn((col) =>
                          col === group.label ? null : col
                        );
                      }
                    }}
                    onDragOver={(e) => {
                      if (!canMoveBoardCards) return;
                      e.preventDefault();
                      e.stopPropagation();
                      e.dataTransfer.dropEffect = 'move';
                      setDropColumn(group.label);
                    }}
                    onDrop={(e) => {
                      if (!canMoveBoardCards) return;
                      e.preventDefault();
                      e.stopPropagation();
                      const cardId =
                        e.dataTransfer.getData(BOARD_CARD_MIME) ||
                        draggedCardIdRef.current ||
                        e.dataTransfer.getData('text/plain');
                      setDropColumn(null);
                      setDraggedCardId(null);
                      draggedCardIdRef.current = null;
                      if (cardId) moveBoardCard(cardId, group.label);
                    }}
                  >
                    <div className="mb-2 flex min-w-0 items-center justify-between gap-2 text-xs font-semibold">
                      <span className="truncate">{group.label}</span>
                      <span className="shrink-0 rounded bg-background px-1.5 py-0.5 text-[11px] font-normal text-muted-foreground tabular-nums">
                        {group.rows.length}
                      </span>
                    </div>
                    <div className="flex min-h-12 flex-col gap-2">
                      {group.rows.length === 0 ? (
                        <p className="flex flex-1 items-center justify-center rounded border border-dashed border-border/80 px-2 py-4 text-center text-[11px] text-muted-foreground">
                          Drop a card here
                        </p>
                      ) : (
                        group.rows.map((row) => {
                          const cardTitle = formatFormulaScalar(
                            readRecordValue(
                              row.values,
                              result.columns[0] ?? 'file.name'
                            ) ?? row.file.name
                          );
                          return (
                            <div
                              key={row.id}
                              className={cn(
                                'group/card relative min-w-0 rounded border border-border bg-background p-2 text-xs shadow-2xs transition-[border-color,opacity]',
                                canMoveBoardCards &&
                                  'cursor-grab hover:border-foreground/25 active:cursor-grabbing',
                                draggedCardId === row.id && 'opacity-50'
                              )}
                              data-dragging={
                                draggedCardId === row.id || undefined
                              }
                              data-records-board-card={row.id}
                              draggable={canMoveBoardCards}
                              onDragEnd={(e) => {
                                e.stopPropagation();
                                draggedCardIdRef.current = null;
                                setDraggedCardId(null);
                                setDropColumn(null);
                              }}
                              onDragStart={(e) => {
                                if (!canMoveBoardCards) return;
                                e.stopPropagation();
                                draggedCardIdRef.current = row.id;
                                setDraggedCardId(row.id);
                                e.dataTransfer.setData(BOARD_CARD_MIME, row.id);
                                e.dataTransfer.setData('text/plain', row.id);
                                e.dataTransfer.effectAllowed = 'move';
                              }}
                            >
                              <div className="flex min-w-0 items-start gap-1">
                                {canMoveBoardCards && (
                                  <GripVerticalIcon
                                    aria-hidden
                                    className="mt-0.5 size-3.5 shrink-0 text-muted-foreground/50 transition-colors group-hover/card:text-muted-foreground"
                                  />
                                )}
                                <div className="min-w-0 font-medium break-words text-foreground">
                                  {cardTitle}
                                </div>
                              </div>
                              {canMoveBoardCards && boardGroups.length > 1 && (
                                <DropdownMenu modal={false}>
                                  <DropdownMenuTrigger>
                                    <button
                                      aria-label={`Move ${cardTitle} to column`}
                                      className="absolute top-1.5 right-1.5 rounded bg-background/90 p-0.5 text-muted-foreground opacity-0 transition-opacity group-hover/card:opacity-100 hover:bg-accent hover:text-foreground focus-visible:opacity-100 data-[state=open]:opacity-100"
                                      data-records-board-move={row.id}
                                      type="button"
                                    >
                                      <ChevronDownIcon className="size-3.5" />
                                    </button>
                                  </DropdownMenuTrigger>
                                  <DropdownMenuPortal>
                                    <DropdownMenuContent align="end">
                                      <DropdownMenuLabel>
                                        Move to{' '}
                                        {readColumnLabel(
                                          result.columnLabels,
                                          boardGroupProp
                                        )}
                                      </DropdownMenuLabel>
                                      <DropdownMenuRadioGroup
                                        value={group.label}
                                        onValueChange={(nextCol) => {
                                          if (
                                            typeof nextCol === 'string' &&
                                            nextCol &&
                                            nextCol !== group.label
                                          ) {
                                            moveBoardCard(row.id, nextCol);
                                          }
                                        }}
                                      >
                                        {boardGroups.map((colOption) => (
                                          <DropdownMenuRadioItem
                                            key={colOption.key}
                                            data-records-board-move-option={
                                              colOption.label
                                            }
                                            value={colOption.label}
                                          >
                                            {colOption.label}
                                          </DropdownMenuRadioItem>
                                        ))}
                                      </DropdownMenuRadioGroup>
                                    </DropdownMenuContent>
                                  </DropdownMenuPortal>
                                </DropdownMenu>
                              )}
                              <div className="mt-1 flex flex-wrap gap-1.5 text-[11px] text-muted-foreground">
                                {result.columns.slice(1).map((col) => {
                                  const colLabel = readColumnLabel(
                                    result.columnLabels,
                                    col
                                  );
                                  const display = formatRecordsQueryCell(
                                    readRecordValue(row.values, col),
                                    colLabel
                                  );
                                  if (!display) return null;
                                  return (
                                    <span
                                      key={col}
                                      className="max-w-full truncate rounded bg-muted px-1.5 py-0.5 tabular-nums"
                                    >
                                      {colLabel}: {display}
                                    </span>
                                  );
                                })}
                              </div>
                            </div>
                          );
                        })
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )
          ) : result.view.type === 'cards' ? (
            result.rows.length === 0 ? (
              <RecordsEmptyState
                hasSearch={search.length > 0}
                hasSourceRecords={records.length > 0}
                onClear={clearSearch}
              />
            ) : (
              <div className="grid grid-cols-[repeat(auto-fit,minmax(13rem,1fr))] gap-3 p-3">
                {result.rows.map((row) => (
                  <div
                    key={row.id}
                    className="min-w-0 rounded-md border border-border bg-background p-3 text-xs shadow-2xs"
                    data-records-card={row.id}
                  >
                    <div className="mb-2 text-sm font-semibold break-words text-foreground">
                      {formatFormulaScalar(
                        readRecordValue(
                          row.values,
                          result.columns[0] ?? 'file.name'
                        ) ?? row.file.name
                      )}
                    </div>
                    <dl className="grid grid-cols-2 gap-x-2 gap-y-1">
                      {result.columns.slice(1).map((col) => {
                        const colLabel = readColumnLabel(
                          result.columnLabels,
                          col
                        );
                        return (
                          <React.Fragment key={col}>
                            <dt className="truncate text-muted-foreground">
                              {colLabel}
                            </dt>
                            <dd className="truncate text-right text-foreground tabular-nums">
                              {formatRecordsQueryCell(
                                readRecordValue(row.values, col),
                                colLabel
                              ) || '-'}
                            </dd>
                          </React.Fragment>
                        );
                      })}
                    </dl>
                  </div>
                ))}
              </div>
            )
          ) : result.view.type === 'list' ? (
            <ul
              className="divide-y divide-border px-3 py-1 text-xs"
              data-records-list="true"
            >
              {result.rows.length === 0 ? (
                <li>
                  <RecordsEmptyState
                    hasSearch={search.length > 0}
                    hasSourceRecords={records.length > 0}
                    onClear={clearSearch}
                  />
                </li>
              ) : (
                result.rows.map((row) => (
                  <li
                    key={row.id}
                    className="flex flex-wrap items-center justify-between gap-2 py-2"
                    data-records-list-item={row.id}
                  >
                    <span className="font-medium text-foreground">
                      {formatFormulaScalar(
                        readRecordValue(
                          row.values,
                          result.columns[0] ?? 'file.name'
                        ) ?? row.file.name
                      )}
                    </span>
                    <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground tabular-nums">
                      {result.columns.slice(1).map((col) => {
                        const colLabel = readColumnLabel(
                          result.columnLabels,
                          col
                        );
                        const display = formatRecordsQueryCell(
                          readRecordValue(row.values, col),
                          colLabel
                        );
                        if (!display) return null;
                        return (
                          <span key={col}>
                            {colLabel}: {display}
                          </span>
                        );
                      })}
                    </div>
                  </li>
                ))
              )}
            </ul>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-border bg-muted/40">
                    {result.columns.map((col) => {
                      const colLabel = readColumnLabel(
                        result.columnLabels,
                        col
                      );
                      const isNumericColumn =
                        isCurrencyLedgerColumn(colLabel) ||
                        result.rows.some((row) => {
                          const v = readRecordValue(row.values, col);
                          return typeof v === 'number' || isDecimalValue(v);
                        });
                      const isSorted = activeSort?.property === col;
                      const direction = isSorted ? activeSort.direction : null;
                      return (
                        <th
                          key={col}
                          aria-sort={
                            direction === 'asc'
                              ? 'ascending'
                              : direction === 'desc'
                                ? 'descending'
                                : 'none'
                          }
                          className={cn(
                            'px-3 py-2 font-medium whitespace-nowrap',
                            isNumericColumn && 'text-right'
                          )}
                        >
                          <button
                            className={cn(
                              'inline-flex items-center gap-1 hover:text-foreground',
                              isNumericColumn && 'justify-end',
                              isSorted
                                ? 'text-foreground'
                                : 'text-muted-foreground'
                            )}
                            type="button"
                            onClick={() => toggleSort(col)}
                          >
                            {colLabel}
                            {direction === 'asc' ? (
                              <ArrowUpIcon className="size-3" />
                            ) : direction === 'desc' ? (
                              <ArrowDownIcon className="size-3" />
                            ) : (
                              <ChevronsUpDown className="size-3 opacity-50" />
                            )}
                          </button>
                        </th>
                      );
                    })}
                  </tr>
                </thead>
                <tbody>
                  {result.rows.length === 0 ? (
                    <tr>
                      <td
                        className="p-0"
                        colSpan={Math.max(1, result.columns.length)}
                      >
                        <RecordsEmptyState
                          hasSearch={search.length > 0}
                          hasSourceRecords={records.length > 0}
                          onClear={clearSearch}
                        />
                      </td>
                    </tr>
                  ) : (
                    result.rows.map((row) => (
                      <tr
                        key={row.id}
                        className="border-b border-border last:border-b-0 hover:bg-muted/20"
                      >
                        {result.columns.map((col, idx) => {
                          const colLabel = readColumnLabel(
                            result.columnLabels,
                            col
                          );
                          const value = readRecordValue(row.values, col);
                          const isNumeric =
                            typeof value === 'number' || isDecimalValue(value);
                          const formatted = formatRecordsQueryCell(
                            value,
                            colLabel
                          );
                          const isStatus =
                            RECORDS_STATUS_COLUMN_RE.test(colLabel) &&
                            typeof value === 'string' &&
                            formatted.length > 0;
                          return (
                            <td
                              key={col}
                              className={cn(
                                'px-3 py-2 whitespace-nowrap',
                                idx === 0 && 'font-medium text-foreground',
                                isNumeric && 'text-right tabular-nums'
                              )}
                            >
                              {isStatus ? (
                                <span
                                  className={cn(
                                    'inline-flex h-5 items-center rounded-full px-2 text-[11px] font-medium whitespace-nowrap',
                                    getRecordsStatusTone(formatted)
                                  )}
                                >
                                  {formatted}
                                </span>
                              ) : (
                                formatted
                              )}
                            </td>
                          );
                        })}
                      </tr>
                    ))
                  )}
                </tbody>
                {result.columns.length > 0 && (
                  <tfoot>
                    <tr
                      className="border-t border-border bg-muted/40"
                      data-records-summary-row="true"
                    >
                      {result.columns.map((col) => {
                        const colLabel = readColumnLabel(
                          result.columnLabels,
                          col
                        );
                        const isCurrency = isCurrencyLedgerColumn(colLabel);
                        const isNumericColumn =
                          isCurrency ||
                          result.rows.some((row) => {
                            const v = readRecordValue(row.values, col);
                            return typeof v === 'number' || isDecimalValue(v);
                          });
                        const hasSummary = Object.hasOwn(result.summaries, col);
                        const summaryRef = Object.hasOwn(activeSummaries, col)
                          ? activeSummaries[col]
                          : undefined;
                        const summaryLabel = summaryRef
                          ? formatSummaryLabel(summaryRef)
                          : null;
                        const summaryValue = hasSummary
                          ? formatSummaryDisplay(
                              result.summaries[col] ?? null,
                              isCurrency &&
                                summaryLabel?.toUpperCase() !== 'COUNT'
                            )
                          : null;
                        const activeOption = normalizeSummaryOption(summaryRef);
                        return (
                          <td
                            key={col}
                            aria-label={`${colLabel} summary`}
                            className={cn(
                              'group/summary relative h-8 px-2 py-1',
                              isNumericColumn && 'text-right'
                            )}
                          >
                            <DropdownMenu modal={false}>
                              <DropdownMenuTrigger>
                                <button
                                  aria-label={`Calculate ${colLabel}`}
                                  className={cn(
                                    'group inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs transition-colors hover:bg-accent',
                                    hasSummary
                                      ? 'text-foreground'
                                      : 'absolute top-1/2 left-2 -translate-y-1/2 text-muted-foreground/70 opacity-0 transition-opacity group-hover/summary:opacity-100 hover:text-foreground focus-visible:opacity-100 data-[state=open]:opacity-100'
                                  )}
                                  data-records-summary-trigger={col}
                                  type="button"
                                >
                                  {hasSummary ? (
                                    <>
                                      {summaryLabel && (
                                        <span className="text-[10px] font-medium text-muted-foreground uppercase">
                                          {summaryLabel}
                                        </span>
                                      )}
                                      <span className="font-medium tabular-nums">
                                        {summaryValue}
                                      </span>
                                    </>
                                  ) : (
                                    <span>Calculate</span>
                                  )}
                                  <ChevronDownIcon className="size-3 opacity-50 transition-opacity group-hover:opacity-100" />
                                </button>
                              </DropdownMenuTrigger>
                              <DropdownMenuPortal>
                                <DropdownMenuContent align="start">
                                  <DropdownMenuRadioGroup
                                    value={activeOption}
                                    onValueChange={(value) => {
                                      if (
                                        SUMMARY_OPTIONS.includes(
                                          value as SummaryOption
                                        )
                                      ) {
                                        setColumnSummary(
                                          col,
                                          value as SummaryOption
                                        );
                                      }
                                    }}
                                  >
                                    {SUMMARY_OPTIONS.map((option) => (
                                      <DropdownMenuRadioItem
                                        key={option}
                                        value={option}
                                      >
                                        {option}
                                      </DropdownMenuRadioItem>
                                    ))}
                                  </DropdownMenuRadioGroup>
                                </DropdownMenuContent>
                              </DropdownMenuPortal>
                            </DropdownMenu>
                          </td>
                        );
                      })}
                    </tr>
                  </tfoot>
                )}
              </table>
            </div>
          )}
        </div>
      </div>
      {props.children}
    </EditorElement>
  );
}

export const RecordsQueryKit = [
  RecordsQueryPlugin.configure({ component: RecordsQueryElement }),
];

type RowLabels = ReadonlyMap<string, ReadonlyMap<string, string>>;

function readRelationalRowLabels(evaluation: RelationalEvaluation): RowLabels {
  const labels = new Map<string, ReadonlyMap<string, string>>();
  for (const table of Object.values(evaluation.tables)) {
    const primary = table.primaryColumn ?? table.columns[0]?.id ?? '';
    labels.set(
      table.id,
      new Map(
        table.rows.map((row) => [
          row.id,
          formatFormulaScalar(readRecordValue(row.values, primary)) || row.id,
        ])
      )
    );
  }
  return labels;
}

function formatRelationalValue(
  value: FormulaScalar,
  colName?: string,
  agg?: string
): string {
  const raw =
    isDecimalValue(value) && value.value.includes('.')
      ? formatRoundedDecimal(value.value, 2)
      : formatFormulaScalar(value);
  if (!raw) return '';
  if (typeof value === 'number' || isDecimalValue(value)) {
    const currency =
      agg !== 'count' && Boolean(colName && isCurrencyLedgerColumn(colName));
    return formatLedgerDisplayValue(raw, currency);
  }
  return formatShortIsoDate(raw) ?? raw;
}

function setRelationLinks(
  workspace: RelationalWorkspaceInput,
  target: Readonly<{ columnId: string; rowId: string; tableId: string }>,
  ids: readonly string[],
  multiple: boolean
): RelationalWorkspaceInput {
  return {
    ...workspace,
    tables: workspace.tables.map((table) =>
      table.schema.id === target.tableId
        ? {
            ...table,
            rows: table.rows.map((row) =>
              row.id === target.rowId
                ? {
                    ...row,
                    cells: {
                      ...row.cells,
                      [target.columnId]: multiple ? ids : (ids[0] ?? null),
                    },
                  }
                : row
            ),
          }
        : table
    ),
  };
}

function RelationChips({
  ids,
  labels,
  variant,
}: {
  ids: readonly string[];
  labels: ReadonlyMap<string, string> | undefined;
  variant: 'backlink' | 'relation';
}) {
  if (ids.length === 0) {
    return <span className="text-muted-foreground/60">—</span>;
  }
  return (
    <span className="flex flex-wrap gap-1">
      {ids.map((id) => (
        <span
          key={id}
          className={cn(
            'inline-flex max-w-40 items-center gap-1 truncate rounded px-1.5 py-0.5 text-[11px] font-medium',
            variant === 'relation'
              ? 'bg-primary/15 text-foreground'
              : 'bg-muted text-muted-foreground'
          )}
          data-relation-chip={variant}
        >
          {variant === 'backlink' && <Link2Icon className="size-3 shrink-0" />}
          {labels?.get(id) ?? id}
        </span>
      ))}
    </span>
  );
}

export function RelationalWorkspaceView({
  activeTableId,
  className,
  onActiveTableChange,
  onWorkspaceChange,
  workspace,
}: {
  activeTableId?: string;
  className?: string;
  onActiveTableChange?: (tableId: string) => void;
  onWorkspaceChange?: (next: RelationalWorkspaceInput) => void;
  workspace: RelationalWorkspaceInput;
}) {
  const evaluation = React.useMemo(
    () => evaluateRelationalWorkspace(workspace),
    [workspace]
  );
  const labels = React.useMemo(
    () => readRelationalRowLabels(evaluation),
    [evaluation]
  );
  const [localTableId, setLocalTableId] = React.useState(
    () => workspace.tables[0]?.schema.id ?? ''
  );
  const [copiedCsv, setCopiedCsv] = React.useState(false);
  const copyTimerRef = React.useRef<number | null>(null);

  React.useEffect(
    () => () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    },
    []
  );

  const requestedId = activeTableId ?? localTableId;
  const table =
    (Object.hasOwn(evaluation.tables, requestedId)
      ? evaluation.tables[requestedId]
      : undefined) ??
    Object.values(evaluation.tables)[0] ??
    null;
  const backlinkColumns = (table?.backlinkColumns ?? []).filter(
    (backlink) => !table?.columns.some((col) => col.id === backlink.columnId)
  );
  const issueCount = evaluation.cycles.length + evaluation.orphanLinks.length;

  const selectTable = (tableId: string) => {
    setLocalTableId(tableId);
    onActiveTableChange?.(tableId);
  };

  const handleExportCsv = () => {
    if (!table) return;
    const columnLabels: Record<string, string> = Object.create(null);
    const columns: string[] = [];
    for (const col of table.columns) {
      columns.push(col.id);
      columnLabels[col.id] = col.name;
    }
    for (const backlink of backlinkColumns) {
      columns.push(backlink.columnId);
      columnLabels[backlink.columnId] =
        evaluation.tables[backlink.sourceTableId]?.name ?? backlink.columnId;
    }
    const rows = table.rows.map((row) => {
      const values: Record<string, FormulaScalar> = Object.create(null);
      for (const col of table.columns) {
        values[col.id] =
          col.kind === 'relation'
            ? (row.links[col.id] ?? [])
                .map((id) => labels.get(col.targetTable)?.get(id) ?? id)
                .join(', ')
            : readRecordValue(row.values, col.id);
      }
      for (const backlink of backlinkColumns) {
        values[backlink.columnId] = (row.backlinks[backlink.columnId] ?? [])
          .map((id) => labels.get(backlink.sourceTableId)?.get(id) ?? id)
          .join(', ');
      }
      return values;
    });
    const csv = exportRecordsRowsCsv(columns, columnLabels, rows);
    if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) {
      return;
    }
    void navigator.clipboard
      .writeText(csv)
      .then(() => {
        setCopiedCsv(true);
        if (copyTimerRef.current !== null) {
          window.clearTimeout(copyTimerRef.current);
        }
        copyTimerRef.current = window.setTimeout(() => {
          copyTimerRef.current = null;
          setCopiedCsv(false);
        }, 1800);
      })
      .catch(() => {});
  };

  const renderCell = (
    col: RelationalColumnDef,
    row: RelationalTableEvaluation['rows'][number]
  ) => {
    if (col.kind === 'relation') {
      const ids = row.links[col.id] ?? [];
      const chips = (
        <RelationChips
          ids={ids}
          labels={labels.get(col.targetTable)}
          variant="relation"
        />
      );
      const targetRows = evaluation.tables[col.targetTable]?.rows ?? [];
      if (!onWorkspaceChange || !table) return chips;
      const isMultiple = col.multiple !== false;
      const relink = (nextIds: readonly string[]) =>
        onWorkspaceChange(
          setRelationLinks(
            workspace,
            { columnId: col.id, rowId: row.id, tableId: table.id },
            nextIds,
            isMultiple
          )
        );
      return (
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger>
            <button
              aria-label={`Edit ${col.name} for ${labels.get(table.id)?.get(row.id) ?? row.id}`}
              className="group -mx-1 flex w-full items-center justify-between gap-1 rounded px-1 py-0.5 text-left hover:bg-accent"
              data-relation-picker={`${row.id}.${col.id}`}
              type="button"
            >
              {chips}
              <ChevronDownIcon className="size-3 shrink-0 opacity-0 transition-opacity group-hover:opacity-60" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuPortal>
            <DropdownMenuContent align="start">
              <DropdownMenuLabel>
                Link {evaluation.tables[col.targetTable]?.name ?? col.name}
              </DropdownMenuLabel>
              {isMultiple ? (
                targetRows.map((target) => {
                  const linked = ids.includes(target.id);
                  return (
                    <DropdownMenuCheckboxItem
                      key={target.id}
                      checked={linked}
                      data-relation-option={target.id}
                      onSelect={(event) => {
                        // Keep the picker open while toggling several links.
                        event.preventDefault();
                        relink(
                          linked
                            ? ids.filter((id) => id !== target.id)
                            : [...ids, target.id]
                        );
                      }}
                    >
                      {labels.get(col.targetTable)?.get(target.id) ?? target.id}
                    </DropdownMenuCheckboxItem>
                  );
                })
              ) : (
                <DropdownMenuRadioGroup
                  value={ids[0] ?? ''}
                  onValueChange={(value) =>
                    relink(typeof value === 'string' && value ? [value] : [])
                  }
                >
                  {targetRows.map((target) => (
                    <DropdownMenuRadioItem
                      key={target.id}
                      data-relation-option={target.id}
                      value={target.id}
                    >
                      {labels.get(col.targetTable)?.get(target.id) ?? target.id}
                    </DropdownMenuRadioItem>
                  ))}
                  {ids.length > 0 && (
                    <DropdownMenuRadioItem
                      data-relation-option="__clear__"
                      value=""
                    >
                      None
                    </DropdownMenuRadioItem>
                  )}
                </DropdownMenuRadioGroup>
              )}
            </DropdownMenuContent>
          </DropdownMenuPortal>
        </DropdownMenu>
      );
    }
    const value = readRecordValue(row.values, col.id);
    const display = formatRelationalValue(
      value,
      col.name,
      col.kind === 'rollup' ? col.agg : undefined
    );
    if (col.kind === 'rollup') {
      return (
        <span className="inline-flex items-center gap-1.5">
          <span className="tabular-nums">{display || '—'}</span>
          <span
            className="rounded bg-muted px-1 py-px text-[9px] font-semibold tracking-wide text-muted-foreground uppercase"
            data-rollup-agg={col.agg}
          >
            {col.agg}
          </span>
        </span>
      );
    }
    if (col.kind === 'formula') {
      return (
        <span
          className={cn(
            'tabular-nums',
            isFormulaError(value)
              ? 'text-destructive'
              : 'font-medium text-foreground'
          )}
          title={`=${col.formula}`}
        >
          {display}
        </span>
      );
    }
    return (
      <span
        className={cn(
          (typeof value === 'number' || isDecimalValue(value)) && 'tabular-nums'
        )}
      >
        {display}
      </span>
    );
  };

  return (
    <div
      className={cn(
        'rounded-lg border border-border bg-card text-card-foreground',
        className
      )}
      data-relational-workspace={table?.id}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-3 py-2">
        <div
          aria-label="Tables"
          className="flex flex-wrap items-center gap-1"
          role="tablist"
        >
          {Object.values(evaluation.tables).map((entry) => {
            const selected = entry.id === table?.id;
            return (
              <Button
                key={entry.id}
                aria-selected={selected}
                className="h-7 gap-1.5 px-2.5 text-xs"
                data-relational-tab={entry.id}
                role="tab"
                size="sm"
                type="button"
                variant={selected ? 'secondary' : 'ghost'}
                onClick={() => selectTable(entry.id)}
              >
                <TableIcon className="size-3.5" />
                {entry.name}
                <span className="text-muted-foreground">
                  {entry.rows.length}
                </span>
              </Button>
            );
          })}
        </div>
        <div className="flex items-center gap-2">
          {issueCount > 0 && (
            <span
              className="inline-flex items-center gap-1 rounded-full bg-destructive/10 px-2 py-0.5 text-[11px] font-medium text-destructive"
              data-relational-issues={issueCount}
              role="status"
              title={[
                ...evaluation.cycles.map((cycle) => `Cycle: ${cycle}`),
                ...evaluation.orphanLinks.map(
                  (link) =>
                    `${link.tableId}.${link.columnId} → missing ${link.targetTableId}/${link.targetRowId}`
                ),
              ].join('\n')}
            >
              <TriangleAlertIcon className="size-3" />
              {evaluation.cycles.length > 0 &&
                `${evaluation.cycles.length} cycle${evaluation.cycles.length === 1 ? '' : 's'}`}
              {evaluation.cycles.length > 0 &&
                evaluation.orphanLinks.length > 0 &&
                ' · '}
              {evaluation.orphanLinks.length > 0 &&
                `${evaluation.orphanLinks.length} broken link${evaluation.orphanLinks.length === 1 ? '' : 's'}`}
            </span>
          )}
          <Button
            aria-label="Copy formula-safe CSV"
            className="h-7 gap-1 px-2 text-xs"
            data-relational-export-csv="true"
            size="sm"
            type="button"
            variant="outline"
            onClick={handleExportCsv}
          >
            <DownloadIcon className="size-3" />
            {copiedCsv ? 'Copied CSV' : 'CSV'}
          </Button>
        </div>
      </div>
      {table && (
        <div className="overflow-x-auto" role="tabpanel">
          <table className="w-full border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-border bg-muted/40 text-muted-foreground">
                {table.columns.map((col) => {
                  const isNumericCol =
                    col.kind === 'number' ||
                    col.kind === 'formula' ||
                    (col.kind === 'rollup' &&
                      (col.agg === 'sum' ||
                        col.agg === 'count' ||
                        col.agg === 'avg'));
                  return (
                    <th
                      key={col.id}
                      className={cn(
                        'px-3 py-2 font-medium whitespace-nowrap',
                        isNumericCol && 'text-right'
                      )}
                    >
                      {col.name}
                    </th>
                  );
                })}
                {backlinkColumns.map((backlink) => (
                  <th key={backlink.columnId} className="px-3 py-2 font-medium">
                    <span className="inline-flex items-center gap-1">
                      <Link2Icon className="size-3" />
                      {evaluation.tables[backlink.sourceTableId]?.name ??
                        backlink.columnId}
                    </span>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {table.rows.map((row) => (
                <tr
                  key={row.id}
                  className="border-b border-border last:border-b-0 hover:bg-muted/20"
                  data-relational-row={row.id}
                >
                  {table.columns.map((col, idx) => {
                    const isNumericCol =
                      col.kind === 'number' ||
                      col.kind === 'formula' ||
                      (col.kind === 'rollup' &&
                        (col.agg === 'sum' ||
                          col.agg === 'count' ||
                          col.agg === 'avg'));
                    return (
                      <td
                        key={col.id}
                        className={cn(
                          'px-3 py-2 align-middle whitespace-nowrap',
                          idx === 0 && 'font-medium text-foreground',
                          isNumericCol && 'text-right'
                        )}
                        data-relational-cell={col.id}
                      >
                        {renderCell(col, row)}
                      </td>
                    );
                  })}
                  {backlinkColumns.map((backlink) => (
                    <td
                      key={backlink.columnId}
                      className="px-3 py-2 align-middle"
                      data-relational-cell={backlink.columnId}
                    >
                      <RelationChips
                        ids={row.backlinks[backlink.columnId] ?? []}
                        labels={labels.get(backlink.sourceTableId)}
                        variant="backlink"
                      />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
