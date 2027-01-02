import { evaluateFormulaAst } from './evaluate';
import {
  cellAtRef,
  isFormulaCell,
  prepareGrid,
  slugifyColumnHeader,
  summarizeGrid,
  totalsColumn,
  type GridCell,
  type GridWork,
  type LedgerCellResult,
  type LedgerEvaluation,
  type LedgerGrid,
} from './grid';
import {
  extractFormulaDependencies,
  normalizeCellRef,
  parseCellRefCoords,
  parseFormula,
} from './parser';
import {
  DEFAULT_MAX_EVAL_DEPTH,
  DEFAULT_MAX_STEPS,
  formatFormulaScalar,
  isBlockedPropertyKey,
  isFormulaError,
  scalarToScaled,
  formatScaledDecimal,
  type FormulaAstNode,
  type FormulaDependency,
  type FormulaErrorValue,
  type FormulaEvalContext,
  type FormulaLimits,
  type FormulaMatrixValue,
  type FormulaParseResult,
  type FormulaScalar,
} from './scalars';
import {
  MAX_WORKBOOK_CELLS,
  MAX_WORKBOOK_SHEETS,
  type WorkbookEvaluateOptions,
  type WorkbookEvaluation,
  type WorkbookInput,
  type WorkbookNamedRange,
} from './workbook-schema';

const BUDGET: FormulaErrorValue = { error: '#BUDGET!' };
const REF: FormulaErrorValue = { error: '#REF!' };
type Options = NonNullable<
  Parameters<NonNullable<FormulaEvalContext['resolveField']>>[1]
>;
type Place = Readonly<{ cell: GridCell; sheet: LedgerGrid }>;

/** Reserves work for that many cells, or none of it. */
function spend(work: GridWork, cells: number): boolean {
  const fits = work.count + cells <= work.limit;
  if (!fits) work.exceeded = true;
  work.count = fits ? work.count + cells : work.limit;
  return fits;
}

/** What text in a cell means. `007` is an id, not a number. */
function literalOf(text: string): FormulaScalar {
  if (!text) return null;
  const scaled = /^0\d+$/.test(text) ? null : scalarToScaled(text);
  return scaled === null
    ? text
    : { kind: 'decimal', value: formatScaledDecimal(scaled) };
}

/**
 * Evaluates the formulas of sheets that can name each other. All of them share one count of work. A cell that needs
 * itself is an error, and `cycles` gets the cells on the way.
 */
export function evaluateSheets(
  input: Readonly<{
    find: (name: string) => LedgerGrid | undefined;
    limits?: FormulaLimits;
    maxDepth: number;
    named: ReadonlyMap<string, WorkbookNamedRange>;
    /** A lookup in a workbook sees each row of a column. One in a lone table skips totals and its own cell. */
    readsPositions: boolean;
    sheets: readonly LedgerGrid[];
    work: GridWork;
  }>
): Readonly<{
  cycles: readonly string[];
  sheets: readonly LedgerEvaluation[];
}> {
  const { find, limits, maxDepth, named, readsPositions, sheets, work } = input;
  const parsed = new Map<GridCell, FormulaParseResult>();
  const results = new Map<GridCell, LedgerCellResult>();
  const visiting = new Map<GridCell, string>();
  const cycles = new Set<string>();

  const parse = (cell: GridCell): FormulaParseResult => {
    const known = parsed.get(cell) ?? parseFormula(cell.rawText, limits);
    parsed.set(cell, known);
    return known;
  };
  const astOf = (cell: GridCell): FormulaAstNode | null => {
    const result = isFormulaCell(cell) ? parse(cell) : null;
    return result?.ok ? result.ast : null;
  };

  const readRange = (
    sheet: LedgerGrid,
    from: string,
    to: string,
    isMatrix: boolean,
    depth: number
  ): FormulaErrorValue | FormulaMatrixValue | readonly FormulaScalar[] => {
    const [a, b] = [parseCellRefCoords(from), parseCellRefCoords(to)];
    if (!a || !b) return REF;
    const [top, left] = [Math.min(a.row, b.row), Math.min(a.col, b.col)];
    const last = isMatrix ? Infinity : 0;
    const bottom = Math.min(Math.max(a.row, b.row), last || sheet.rowCount - 1);
    const right = Math.min(Math.max(a.col, b.col), last || sheet.colCount - 1);
    const rowCount = Math.max(0, bottom - top + 1);
    const colCount = Math.max(0, right - left + 1);
    if (!spend(work, rowCount * colCount)) return BUDGET;
    const places = Array.from({ length: rowCount }, (_, r) =>
      Array.from({ length: colCount }, (__, c) =>
        sheet.cells.get(`${top + r}:${left + c}`)
      )
    );
    const read = (cell: GridCell | undefined) =>
      cell ? evaluate({ cell, sheet }, depth).value : null;
    if (isMatrix) {
      const rows = places.map((row) => row.map(read));
      return { colCount, kind: 'matrix', rowCount, rows };
    }
    const own = new Set(places.flat());
    own.delete(undefined);
    return [...own].map(read);
  };
  const readColumn = (
    sheet: LedgerGrid,
    col: number,
    caller: GridCell,
    isMatrix: boolean,
    depth: number
  ): FormulaErrorValue | FormulaMatrixValue | readonly FormulaScalar[] => {
    const first = Number(sheet.hasHeaderRow);
    if (!spend(work, Math.max(0, sheet.rowCount - first))) return BUDGET;
    const values: FormulaScalar[] = [];
    for (let row = first; row < sheet.rowCount; row += 1) {
      const cell = sheet.cells.get(`${row}:${col}`);
      if (isMatrix) {
        values.push(cell ? evaluate({ cell, sheet }, depth).value : null);
        continue;
      }
      if (!cell || cell.row !== row || cell === caller) continue;
      const ast = sheet.excluded.has(row) ? null : astOf(cell);
      if (sheet.excluded.has(row) || (ast && totalsColumn(ast, sheet, col))) {
        continue;
      }
      values.push(evaluate({ cell, sheet }, depth).value);
    }
    if (!isMatrix) return values;
    const rows = values.map((value) => [value]);
    return { colCount: 1, kind: 'matrix', rowCount: rows.length, rows };
  };
  /** A range, a column by its name, or a cell, in this order. */
  const readRef = (
    sheet: LedgerGrid | undefined,
    ref: string,
    caller: GridCell,
    depth: number,
    options: Options & Readonly<{ to?: string }> = {}
  ): FormulaMatrixValue | FormulaScalar => {
    if (!sheet) return REF;
    const { inAggregate, mode = inAggregate ? 'aggregate' : 'scalar' } =
      options;
    const isMatrix = mode === 'matrix' || mode === 'vector';
    const [from, to = options.to] = ref.split(':');
    if (to !== undefined) return readRange(sheet, from, to, isMatrix, depth);
    const col = sheet.columnSlugs.indexOf(ref.toLowerCase());
    if (col !== -1 && mode !== 'scalar') {
      return readColumn(sheet, col, caller, isMatrix && readsPositions, depth);
    }
    const isCell = normalizeCellRef(ref) !== null;
    if (col === -1 && !isCell) return { error: '#NAME?' };
    const cell =
      col === -1
        ? cellAtRef(sheet, ref)
        : sheet.cells.get(`${caller.row}:${col}`);
    if (cell) return evaluate({ cell, sheet }, depth).value;
    return col === -1 ? REF : null;
  };

  const run = ({ cell, sheet }: Place, depth: number): FormulaScalar => {
    const formula = parse(cell);
    if (!formula.ok) {
      if (formula.error === '#BUDGET!') work.exceeded = true;
      return { error: formula.error };
    }
    if (work.count >= work.limit) {
      work.exceeded = true;
      return BUDGET;
    }
    const next = depth + 1;
    const context: FormulaEvalContext = {
      maxEvalDepth: maxDepth,
      resolveCell: (ref) => {
        const target = cellAtRef(sheet, ref);
        return target ? evaluate({ cell: target, sheet }, next).value : REF;
      },
      resolveField: (name, options) => {
        const range = named.get(name.toLowerCase());
        return range
          ? readRef(find(range.sheet), range.ref, cell, next, options)
          : readRef(sheet, name, cell, next, options);
      },
      resolveRange: (from, to) => {
        const values = readRange(sheet, from, to, false, next);
        return Array.isArray(values) ? values : [values as FormulaErrorValue];
      },
      resolveRangeMatrix: (from, to) =>
        readRange(sheet, from, to, true, next) as FormulaMatrixValue,
      resolveSheetRef: (name, ref, options) =>
        readRef(find(name), ref, cell, next, options),
    };
    const maxSteps = Math.max(1, work.limit - work.count);
    const { steps, value } = evaluateFormulaAst(formula.ast, context, {
      ...limits,
      maxSteps,
    });
    work.count += steps;
    if (work.count > work.limit) work.exceeded = true;
    return value;
  };
  const evaluate = (place: Place, depth: number): LedgerCellResult => {
    const { cell, sheet } = place;
    const known = results.get(cell);
    if (known) return known;
    if (!isFormulaCell(cell)) {
      const value = literalOf(cell.rawText);
      const result = {
        ...cell,
        display: cell.rawText,
        isFormula: false,
        value,
      };
      results.set(cell, result);
      return result;
    }
    const isCycle = visiting.has(cell);
    const isTooDeep = !isCycle && depth > maxDepth;
    let value: FormulaScalar = isCycle ? { error: '#CYCLE!' } : BUDGET;
    if (isCycle) {
      const way = [...visiting];
      const start = way.findIndex(([other]) => other === cell);
      for (const [, key] of way.slice(start)) cycles.add(key);
    } else if (isTooDeep) work.exceeded = true;
    else {
      visiting.set(cell, `${sheet.id}:${cell.ref}`);
      value = run(place, depth);
      visiting.delete(cell);
    }
    const result: LedgerCellResult = {
      ...cell,
      display: formatFormulaScalar(value),
      ...(isFormulaError(value) ? { error: value.error } : {}),
      formula: cell.rawText,
      isFormula: true,
      value,
    };
    if (!isCycle && !isTooDeep) results.set(cell, result);
    return result;
  };

  /** The one cell that a part of a formula names, if it names one. */
  const placeOf = (
    { cell, sheet }: Place,
    { kind, name, refKind, sheet: sheetName = '' }: FormulaDependency
  ): Place | undefined => {
    const range = kind === 'field' ? named.get(name.toLowerCase()) : undefined;
    const isOther = kind === 'sheet' && refKind === 'ref';
    if (kind !== 'cell' && kind !== 'field' && !isOther) return undefined;
    const target = range
      ? find(range.sheet)
      : isOther
        ? find(sheetName)
        : sheet;
    const ref = range?.ref ?? name;
    const col = range
      ? -1
      : (target?.columnSlugs.indexOf(ref.toLowerCase()) ?? -1);
    const found =
      target && col >= 0
        ? target.cells.get(`${cell.row}:${col}`)
        : target && cellAtRef(target, ref);
    return found && target && isFormulaCell(found)
      ? { cell: found, sheet: target }
      : undefined;
  };
  // What a formula needs runs before it, so that a long chain of cells does not nest calls.
  const queued = new Set<GridCell>();
  for (const sheet of sheets) {
    for (const cell of sheet.rows.flat()) {
      if (!isFormulaCell(cell)) continue;
      const stack: Array<Place & { isReady?: true }> = [{ cell, sheet }];
      for (let top = stack.pop(); top; top = stack.pop()) {
        if (top.isReady) evaluate(top, 0);
        if (top.isReady || queued.has(top.cell)) continue;
        queued.add(top.cell);
        stack.push({ ...top, isReady: true });
        const ast = astOf(top.cell);
        for (const needed of ast ? extractFormulaDependencies(ast) : []) {
          const place = placeOf(top, needed);
          if (place && !queued.has(place.cell)) stack.push(place);
        }
      }
    }
  }
  return {
    cycles: [...cycles].sort(),
    sheets: sheets.map((sheet) =>
      summarizeGrid(sheet, (cell) => evaluate({ cell, sheet }, 0), astOf, work)
    ),
  };
}

/**
 * Evaluates a multi-sheet Plate workbook (`sheets[]` + `namedRanges`) with one
 * unified cross-sheet cell evaluator, global `${sheetId}:${cellRef}` cycle
 * detection, shared work-count and eval-depth budgets, and 2D positional matrix
 * resolution for `XLOOKUP`, `INDEX`, `MATCH`, `SUMIF`, `COUNTIF`, and `PMT`.
 */
export function evaluateWorkbook(
  input: WorkbookInput,
  options?: WorkbookEvaluateOptions
): WorkbookEvaluation {
  const namedRanges: Record<string, WorkbookNamedRange> = Object.create(null);
  const named = new Map<string, WorkbookNamedRange>();
  for (const [name, range] of Object.entries(input.namedRanges ?? {})) {
    if (isBlockedPropertyKey(name)) continue;
    namedRanges[name] = range;
    named.set(name.toLowerCase(), range);
  }
  const sheets: Record<string, LedgerEvaluation> = Object.create(null);
  const maxCells = options?.maxCells ?? MAX_WORKBOOK_CELLS;
  const budget = { cells: 0, maxCells, occupied: 0 };
  const overBudget = (): WorkbookEvaluation => ({
    budgetExceeded: true,
    cycles: [],
    namedRanges,
    sheets,
    workCount: budget.cells,
  });
  if (input.sheets.length > (options?.maxSheets ?? MAX_WORKBOOK_SHEETS)) {
    return overBudget();
  }

  const grids: LedgerGrid[] = [];
  const byName = new Map<string, LedgerGrid>();
  for (const [at, sheet] of input.sheets.entries()) {
    const mode = options?.authoredMode ?? 'accepted';
    const { aliases = [], headerRow, id, name, table } = sheet;
    const grid = prepareGrid(table, id, mode, headerRow, budget);
    if ('isTooLarge' in grid) return overBudget();
    grids.push(grid);
    byName.set(id.toLowerCase(), grid);
    byName.set(name.trim().toLowerCase(), grid);
    for (const alias of [slugifyColumnHeader(name, at), ...aliases]) {
      const key = alias.trim().toLowerCase();
      if (key && !byName.has(key)) byName.set(key, grid);
    }
  }
  const limit =
    options?.maxSteps ??
    options?.limits?.maxSteps ??
    Math.max(DEFAULT_MAX_STEPS, Math.min(300_000, budget.cells * 64));
  const work = { count: budget.cells, exceeded: false, limit };
  const result = evaluateSheets({
    find: (name) => byName.get(name.trim().toLowerCase()),
    limits: options?.limits,
    maxDepth: options?.maxEvalDepth ?? DEFAULT_MAX_EVAL_DEPTH,
    named,
    readsPositions: true,
    sheets: grids,
    work,
  });
  for (const [at, grid] of grids.entries()) sheets[grid.id] = result.sheets[at];
  return {
    ...(work.exceeded ? { budgetExceeded: true } : {}),
    cycles: result.cycles,
    namedRanges,
    sheets,
    workCount: work.count,
  };
}
