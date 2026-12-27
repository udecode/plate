import {
  hasDangerousCsvFormulaLead,
  quoteCsvField,
} from '../../../../internal/edge-csv';
import { evaluateFormulaAst } from './evaluate';
import {
  prepareGrid,
  gridCellAtRef,
  formulaCell,
  literalCell,
  buildRangeMatrix,
  buildFlatRange,
  parseGridFormula,
  evaluateGrid,
  MAX_LEDGER_GRID_CELLS,
  isColumnTotalFormulaForColumn,
  type LedgerCellResult,
  type LedgerEvaluateOptions,
  type LedgerEvaluation,
  type LedgerTableNodeLike,
  type RawGridCell,
} from './grid';
import { extractFormulaDependencies, normalizeCellRef } from './parser';
import {
  DEFAULT_MAX_EVAL_DEPTH,
  DEFAULT_MAX_STEPS,
  formatFormulaScalar,
  formatScaledDecimal,
  isDecimalValue,
  isFormulaError,
  normalizeCanonicalScalar,
  parseDecimalToScaled,
  type FormulaScalar,
} from './scalars';

const LEDGER_EVAL_CACHE = new WeakMap<object, LedgerEvaluation>();

/** Evaluates ledger table from `tableNode`, `options` deterministically in the records formula and workbook engine. */
export function evaluateLedgerTable(
  tableNode: LedgerTableNodeLike,
  options?: LedgerEvaluateOptions
): LedgerEvaluation {
  const canUseCache = !options;
  if (canUseCache && typeof tableNode === 'object' && tableNode !== null) {
    const cached = LEDGER_EVAL_CACHE.get(tableNode);
    if (cached) return cached;
  }

  const budget = { cells: 0, occupied: 0, maxCells: MAX_LEDGER_GRID_CELLS };
  const prepared = prepareGrid(
    tableNode,
    options?.authoredMode ?? 'accepted',
    options?.headerRow,
    budget
  );
  if (!prepared.ok) {
    return {
      budgetExceeded: true,
      cellByCoord: new Map(),
      cellByRef: new Map(),
      colCount: prepared.colCount,
      columnHeaders: [],
      columnSlugs: [],
      errorCount: 1,
      formulaCount: 0,
      hasHeaderRow: false,
      rowCount: prepared.rowCount,
      rows: [],
      summaries: [],
      workCount: budget.cells,
    };
  }
  const { grid } = prepared;
  const {
    columnSlugs,
    evaluatedByRef,
    excludedRowIndices,
    hasHeaderRow,
    rawByCoord,
    rawByRef,
    rawGrid,
    rowCount,
    slugToCol,
  } = grid;
  const visiting = new Set<string>();

  const maxSteps =
    options?.limits?.maxSteps ??
    Math.max(DEFAULT_MAX_STEPS, Math.min(250_000, budget.cells * 64));
  const work = { count: budget.cells, exceeded: false, limit: maxSteps };

  const evalCell = (cell: RawGridCell, depth = 0): LedgerCellResult => {
    const cached = evaluatedByRef.get(cell.ref);
    if (cached) return cached;

    if (!cell.rawText.startsWith('=')) {
      const res = literalCell(cell);
      evaluatedByRef.set(cell.ref, res);
      return res;
    }

    if (depth > DEFAULT_MAX_EVAL_DEPTH) {
      work.exceeded = true;
      return formulaCell(cell, { error: '#BUDGET!' });
    }

    if (visiting.has(cell.ref)) {
      return formulaCell(cell, { error: '#CYCLE!' });
    }

    visiting.add(cell.ref);
    const parsed = parseGridFormula(grid, cell, options?.limits);
    if (!parsed) {
      throw new Error(`Expected parsed formula for cell ${cell.ref}.`);
    }
    let evalValue: FormulaScalar;
    if (!parsed.ok) {
      evalValue = { error: parsed.error };
      if (parsed.error === '#BUDGET!') work.exceeded = true;
    } else if (work.count >= maxSteps) {
      work.exceeded = true;
      evalValue = { error: '#BUDGET!' };
    } else {
      const remainingSteps = Math.max(1, maxSteps - work.count);
      const read = (target: RawGridCell) => evalCell(target, depth + 1).value;
      const resolveCellByRef = (ref: string): FormulaScalar => {
        const target = gridCellAtRef(grid, ref);
        return target ? read(target) : { error: '#REF!' };
      };
      const evalRes = evaluateFormulaAst(
        parsed.ast,
        {
          resolveCell: resolveCellByRef,
          resolveField: (name, fieldOpts) => {
            const lowerSlug = name.toLowerCase();
            const targetCol = slugToCol.get(lowerSlug);
            if (targetCol === undefined) {
              const maybeCell = normalizeCellRef(name);
              if (maybeCell) {
                return resolveCellByRef(maybeCell);
              }
              return { error: '#NAME?' };
            }
            if (fieldOpts?.inAggregate) {
              const vals: FormulaScalar[] = [];
              const startRow = hasHeaderRow ? 1 : 0;
              const targetSlug = columnSlugs[targetCol] ?? lowerSlug;
              for (let r = startRow; r < rowCount; r += 1) {
                work.count += 1;
                if (work.count > maxSteps) {
                  work.exceeded = true;
                  return [{ error: '#BUDGET!' }];
                }
                if (excludedRowIndices.has(r)) continue;
                if (r === cell.row && targetCol === cell.col) continue;
                const candidate = rawByCoord.get(`${r}:${targetCol}`);
                if (!candidate || candidate.row !== r) continue;
                const candAst = parseGridFormula(
                  grid,
                  candidate,
                  options?.limits
                );
                if (
                  candAst?.ok &&
                  isColumnTotalFormulaForColumn(
                    candAst.ast,
                    targetCol,
                    targetSlug,
                    r
                  )
                ) {
                  continue;
                }
                vals.push(read(candidate));
              }
              return vals;
            }
            const sameRow = rawByCoord.get(`${cell.row}:${targetCol}`);
            if (!sameRow) return null;
            return read(sameRow);
          },
          resolveRange: (from, to) =>
            buildFlatRange(grid, from, to, work, read),
          resolveRangeMatrix: (from, to) =>
            buildRangeMatrix(grid, from, to, work, read),
        },
        { ...options?.limits, maxSteps: remainingSteps }
      );
      work.count += evalRes.steps;
      if (work.count >= maxSteps) work.exceeded = true;
      evalValue = evalRes.value;
    }
    visiting.delete(cell.ref);

    const result = formulaCell(cell, evalValue);
    evaluatedByRef.set(cell.ref, result);
    return result;
  };

  // Iterative post-order pre-evaluation so deep reverse cell chains evaluate
  // bottom-up in O(1) JS call-stack depth identically on Node V8 and Bun.
  {
    const preVisited = new Set<string>();
    const preStack: Array<{ cell: RawGridCell; expanded: boolean }> = [];
    for (const rawRow of rawGrid) {
      for (const rawCell of rawRow) {
        if (!rawCell.rawText.startsWith('=') || preVisited.has(rawCell.ref)) {
          continue;
        }
        preStack.push({ cell: rawCell, expanded: false });
        while (preStack.length > 0) {
          const frame = preStack.pop();
          if (!frame) break;
          if (frame.expanded) {
            evalCell(frame.cell, 0);
            continue;
          }
          if (preVisited.has(frame.cell.ref)) continue;
          preVisited.add(frame.cell.ref);
          preStack.push({ cell: frame.cell, expanded: true });
          const parsed = parseGridFormula(grid, frame.cell, options?.limits);
          if (parsed?.ok) {
            for (const dep of extractFormulaDependencies(parsed.ast)) {
              let depCell: RawGridCell | undefined;
              if (dep.kind === 'cell') {
                depCell = rawByRef.get(
                  normalizeCellRef(dep.name) ?? dep.name.toUpperCase()
                );
              } else if (dep.kind === 'field') {
                const targetCol = slugToCol.get(dep.name.toLowerCase());
                if (targetCol !== undefined) {
                  depCell = rawByCoord.get(`${frame.cell.row}:${targetCol}`);
                } else {
                  const maybeCell = normalizeCellRef(dep.name);
                  if (maybeCell) depCell = rawByRef.get(maybeCell);
                }
              }
              if (
                depCell &&
                depCell.rawText.startsWith('=') &&
                !preVisited.has(depCell.ref)
              ) {
                preStack.push({ cell: depCell, expanded: false });
              }
            }
          }
        }
      }
    }
  }

  const evaluation = evaluateGrid(grid, evalCell, work);
  if (canUseCache && typeof tableNode === 'object' && tableNode !== null) {
    LEDGER_EVAL_CACHE.set(tableNode, evaluation);
  }
  return evaluation;
}

function hasDangerousCsvLead(text: string): boolean {
  return hasDangerousCsvFormulaLead(text, { skipUnicodeSpaces: true });
}

function csvQuote(field: string): string {
  return quoteCsvField(field, true);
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
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return '';
    return csvQuote(String(value));
  }
  if (isDecimalValue(value)) {
    const scaled = parseDecimalToScaled(value.value);
    if (scaled !== null) return csvQuote(formatScaledDecimal(scaled));
  }
  if (typeof value === 'boolean') {
    return value ? 'true' : 'false';
  }
  const text = isFormulaError(value)
    ? value.error
    : Array.isArray(value)
      ? value
          .map((v) => formatFormulaScalar(normalizeCanonicalScalar(v)))
          .join(', ')
      : typeof value === 'string'
        ? value
        : JSON.stringify(value);

  const safe = hasDangerousCsvLead(text) ? `'${text}` : text;
  return csvQuote(safe);
}

/** Serializes ledger csv from `evaluation`, `options` into an external export artifact in the records formula and workbook engine. */
export function exportLedgerCsv(
  evaluation: LedgerEvaluation,
  options?: Readonly<{ includeSummaries?: boolean }>
): string {
  const lines: string[] = [];
  for (const row of evaluation.rows) {
    const cols: string[] = Array.from(
      { length: evaluation.colCount },
      () => ''
    );
    for (const cell of row) {
      cols[cell.col] = sanitizeSpreadsheetCell(
        cell.isHeader ? cell.rawText : cell.value
      );
    }
    lines.push(cols.join(','));
  }
  if (
    options?.includeSummaries &&
    evaluation.summaries.some((s) => s.sum !== null)
  ) {
    const summaryCols = evaluation.summaries.map((s, idx) => {
      if (s.sum !== null) return sanitizeSpreadsheetCell(s.sum);
      return idx === 0 ? sanitizeSpreadsheetCell('Total') : '';
    });
    lines.push(summaryCols.join(','));
  }
  return lines.join('\r\n');
}

/** Serializes records rows csv from `columns`, `columnLabels`, `rows` into an external export artifact in the records formula and workbook engine. */
export function exportRecordsRowsCsv(
  columns: readonly string[],
  columnLabels: Readonly<Record<string, string>>,
  rows: ReadonlyArray<Readonly<Record<string, FormulaScalar>>>
): string {
  const headerLine = columns
    .map((col) =>
      sanitizeSpreadsheetCell(
        Object.hasOwn(columnLabels, col) ? columnLabels[col] : col
      )
    )
    .join(',');
  const bodyLines = rows.map((row) =>
    columns
      .map((col) =>
        sanitizeSpreadsheetCell(Object.hasOwn(row, col) ? row[col] : null)
      )
      .join(',')
  );
  return [headerLine, ...bodyLines].join('\r\n');
}
