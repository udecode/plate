import {
  type Editor,
  type Path,
  defineIndex,
  nodeText,
  indexGet,
  nodesById,
  nodesEntries,
  nodesGet,
  nodesRemove,
  nodesReplace,
  textDelete,
  textInsert,
} from 'platejs';
import { AuthoredPlugin, authoredView } from 'platejs/authored';
import {
  type CalcGraph,
  type CalcSumArithmetic,
  createCalcGraph,
  createSumReducer,
} from 'platejs/calc';
import {
  decimal,
  type DocumentWorkbookExtraction,
  evaluateFormulaAst,
  evaluateWorkbook,
  extractDocumentWorkbook,
  type FormulaAstNode,
  formatFormulaScalar,
  formatScaledDecimal,
  type FormulaScalar,
  isDecimalValue,
  isFormulaError,
  type LedgerCellResult,
  type LedgerColumnSummary,
  type LedgerEvaluation,
  type LedgerTableNodeLike,
  normalizeCellRef,
  parseCellRefCoords,
  parseDecimalToScaled,
  parseFormula,
  scalarToScaled,
  type WorkbookEvaluation,
} from 'platejs/database/records';
import { BaseLockPlugin, isLocked } from 'platejs/lock';
import { HistoryPlugin } from 'platejs/react';
import { TablePlugin } from 'platejs/table/react';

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
  if (editor.state.readOnly) {
    return { ok: false, reason: 'Editor is read-only.' };
  }
  const authored = editor.plugin(AuthoredPlugin);
  if (authored.installed) {
    const view = authoredView(editor);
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

  const workbook = indexGet(editor, documentWorkbookIndex, 'accepted');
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
      ? nodesById(editor, sheetInput.table.id)
      : undefined;
  let tablePath: Path | null = tableEntry ? tableEntry.path : null;
  if (!tablePath) {
    for (const [node, path] of nodesEntries(editor, {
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
  if (lock.installed && isLocked(editor, cellPath)) {
    return { ok: false, reason: 'Target cell is locked.' };
  }

  const cellNode = nodesGet(editor, cellPath)?.[0] as
    | LedgerTableNodeLike
    | undefined;
  if (!cellNode) {
    return { ok: false, reason: 'Target cell missing at resolved path.' };
  }

  const currentText = nodeText(cellNode as never);
  if (currentText === nextRawText) {
    return { cellPath, ok: true };
  }

  const hasHistory = editor.plugin(HistoryPlugin).installed;
  const firstBlockPath: Path = [...cellPath, 0];
  const firstBlock = nodesGet(editor, firstBlockPath)?.[0] as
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
      ? (nodesGet(editor, textPath)?.[0] as { text?: string } | undefined)
      : undefined;
  const existingLen =
    typeof existingLeaf?.text === 'string' ? existingLeaf.text.length : 0;

  editor.update((tx) => {
    if (hasHistory) {
      tx.history.newBatch();
    }

    if (firstBlock && firstBlockChildCount > 0) {
      for (let extra = cellChildCount - 1; extra >= 1; extra -= 1) {
        nodesRemove(tx, { at: [...cellPath, extra] });
      }
      for (
        let extraLeaf = firstBlockChildCount - 1;
        extraLeaf >= 1;
        extraLeaf -= 1
      ) {
        nodesRemove(tx, { at: [...firstBlockPath, extraLeaf] });
      }
      if (existingLen > 0) {
        textDelete(tx, {
          at: {
            anchor: { offset: 0, path: textPath },
            focus: { offset: existingLen, path: textPath },
          },
        });
      }
      if (nextRawText.length > 0) {
        textInsert(tx, nextRawText, {
          at: { offset: 0, path: textPath },
        });
      }
    } else {
      nodesReplace(tx, [{ children: [{ text: nextRawText }], type: 'p' }], {
        at: firstBlockPath,
      });
    }
  });

  return { cellPath, ok: true };
};

const CURRENCY_COLUMN_RE =
  /\(\$\)|\b(?:arr|mrr|usd|price|budget|spent|remaining|amount|commission|cost|salary|subtotal|line total|monthly|annual|value|rate)\b/iu;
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

export const isCurrencyLedgerColumn = (header?: string) =>
  typeof header === 'string' && CURRENCY_COLUMN_RE.test(header);

export const formatShortIsoDate = (raw: string): string | null => {
  const match = ISO_DATE_ONLY_RE.exec(raw.trim());
  if (!match) return null;
  const monthIdx = Number(match[2]) - 1;
  const day = Number(match[3]);
  const month = SHORT_MONTHS[monthIdx];
  if (!month || !Number.isFinite(day) || day < 1 || day > 31) return null;
  return `${month} ${day}`;
};

export const formatLedgerDisplayValue = (
  raw: string,
  currency: boolean
): string => {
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
