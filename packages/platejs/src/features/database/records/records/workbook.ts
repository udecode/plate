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
  isColumnTotalFormulaForColumn,
  slugifyColumnHeader,
  type LedgerCellResult,
  type LedgerEvaluation,
  type PreparedWorkbookSheet,
  type RawGridCell,
} from './grid';
import { extractFormulaDependencies, normalizeCellRef } from './parser';
import {
  DEFAULT_MAX_EVAL_DEPTH,
  DEFAULT_MAX_STEPS,
  isBlockedPropertyKey,
  isFormulaError,
  type FormulaErrorValue,
  type FormulaMatrixValue,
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

/**
 * Evaluates a multi-sheet Plate workbook (`sheets[]` + `namedRanges`) with one
 * unified cross-sheet cell evaluator, global `${sheetId}:${cellRef}` cycle
 * detection, shared work-count and eval-depth budgets, and 2D positional matrix
 * resolution for `XLOOKUP`, `INDEX`, `MATCH`, `SUMIF`, `COUNTIF`, and `PMT`.
 * Never reads or writes the single-table `LEDGER_EVAL_CACHE`.
 */
export function evaluateWorkbook(
  input: WorkbookInput,
  options?: WorkbookEvaluateOptions
): WorkbookEvaluation {
  const maxSheets = options?.maxSheets ?? MAX_WORKBOOK_SHEETS;
  const maxCells = options?.maxCells ?? MAX_WORKBOOK_CELLS;
  const maxEvalDepth = options?.maxEvalDepth ?? DEFAULT_MAX_EVAL_DEPTH;
  const authoredMode = options?.authoredMode ?? 'accepted';
  const namedRangesOut: Record<string, WorkbookNamedRange> =
    Object.create(null);
  const namedRangesByLower = new Map<string, WorkbookNamedRange>();
  if (input.namedRanges) {
    for (const [k, v] of Object.entries(input.namedRanges)) {
      if (!isBlockedPropertyKey(k)) {
        namedRangesOut[k] = v;
        namedRangesByLower.set(k.toLowerCase(), v);
      }
    }
  }

  function overBudget(workCount: number): WorkbookEvaluation {
    return {
      budgetExceeded: true,
      cycles: [],
      namedRanges: namedRangesOut,
      sheets: Object.create(null),
      workCount,
    };
  }
  if (input.sheets.length > maxSheets) return overBudget(0);

  const preparedSheets: PreparedWorkbookSheet[] = [];
  const sheetByKey = new Map<string, PreparedWorkbookSheet>();
  const budget = { cells: 0, occupied: 0, maxCells };
  for (let sIdx = 0; sIdx < input.sheets.length; sIdx += 1) {
    const sheetInput = input.sheets[sIdx];
    const result = prepareGrid(
      sheetInput.table,
      authoredMode,
      sheetInput.headerRow,
      budget
    );
    if (!result.ok) return overBudget(budget.cells);
    const prepared = {
      ...result.grid,
      id: sheetInput.id,
      name: sheetInput.name,
    };
    preparedSheets.push(prepared);
    sheetByKey.set(sheetInput.id.toLowerCase(), prepared);
    sheetByKey.set(sheetInput.name.trim().toLowerCase(), prepared);
    const slugName = slugifyColumnHeader(sheetInput.name, sIdx);
    if (!sheetByKey.has(slugName)) {
      sheetByKey.set(slugName, prepared);
    }
    for (const alias of sheetInput.aliases ?? []) {
      const key = alias.trim().toLowerCase();
      if (key && !sheetByKey.has(key)) sheetByKey.set(key, prepared);
    }
  }

  const maxSteps =
    options?.maxSteps ??
    options?.limits?.maxSteps ??
    Math.max(DEFAULT_MAX_STEPS, Math.min(300_000, budget.cells * 64));
  const visiting = new Set<string>();
  const cycleRefs = new Set<string>();

  const work = { count: budget.cells, exceeded: false, limit: maxSteps };

  const buildColumnVector = (
    sheet: PreparedWorkbookSheet,
    targetCol: number,
    callerSheetId: string,
    callerCell: RawGridCell,
    depth: number,
    positional: boolean
  ): FormulaErrorValue | FormulaMatrixValue | readonly FormulaScalar[] => {
    const startRow = sheet.hasHeaderRow ? 1 : 0;
    const targetSlug = sheet.columnSlugs[targetCol] ?? `col_${targetCol + 1}`;
    const vals: FormulaScalar[] = [];
    for (let r = startRow; r < sheet.rowCount; r += 1) {
      work.count += 1;
      if (work.count > maxSteps) {
        work.exceeded = true;
        return { error: '#BUDGET!' };
      }
      if (
        !positional &&
        (sheet.excludedRowIndices.has(r) ||
          (sheet.id === callerSheetId &&
            r === callerCell.row &&
            targetCol === callerCell.col))
      ) {
        continue;
      }
      const candidate = sheet.rawByCoord.get(`${r}:${targetCol}`);
      if (!candidate) {
        if (positional) vals.push(null);
        continue;
      }
      if (!positional) {
        if (candidate.row !== r) continue;
        const candAst = parseGridFormula(sheet, candidate, options?.limits);
        if (
          candAst?.ok &&
          isColumnTotalFormulaForColumn(candAst.ast, targetCol, targetSlug, r)
        ) {
          continue;
        }
      }
      vals.push(evalCell(sheet, candidate, depth + 1).value);
    }
    if (positional) {
      return {
        colCount: 1,
        kind: 'matrix',
        rowCount: vals.length,
        rows: vals.map((v) => [v]),
      };
    }
    return vals;
  };

  const resolveSheetTargetRef = (
    targetSheet: PreparedWorkbookSheet,
    ref: string,
    callerSheetId: string,
    callerCell: RawGridCell,
    depth: number,
    opts?: Readonly<{
      inAggregate?: boolean;
      mode?: 'aggregate' | 'matrix' | 'scalar' | 'vector';
      to?: string;
    }>
  ): FormulaMatrixValue | FormulaScalar => {
    const mode = opts?.mode ?? (opts?.inAggregate ? 'aggregate' : 'scalar');
    const range =
      mode === 'matrix' || mode === 'vector'
        ? buildRangeMatrix
        : buildFlatRange;
    const read = (target: RawGridCell) =>
      evalCell(targetSheet, target, depth + 1).value;
    if (opts?.to) return range(targetSheet, ref, opts.to, work, read);
    if (ref.includes(':')) {
      const [fromRaw, toRaw] = ref.split(':');
      const from = normalizeCellRef(fromRaw ?? '');
      const to = normalizeCellRef(toRaw ?? '');
      if (!from || !to) return { error: '#REF!' };
      return range(targetSheet, from, to, work, read);
    }

    const colIdx = targetSheet.slugToCol.get(ref.toLowerCase());
    if (colIdx !== undefined) {
      if (mode !== 'scalar') {
        return buildColumnVector(
          targetSheet,
          colIdx,
          callerSheetId,
          callerCell,
          depth,
          mode === 'matrix' || mode === 'vector'
        );
      }
      const sameRow = targetSheet.rawByCoord.get(`${callerCell.row}:${colIdx}`);
      return sameRow ? evalCell(targetSheet, sameRow, depth + 1).value : null;
    }

    const normalizedCell = normalizeCellRef(ref);
    if (normalizedCell) {
      const target = gridCellAtRef(targetSheet, normalizedCell);
      return target ? read(target) : { error: '#REF!' };
    }
    return { error: '#NAME?' };
  };

  const evalCell = (
    sheet: PreparedWorkbookSheet,
    cell: RawGridCell,
    depth = 0
  ): LedgerCellResult => {
    const cached = sheet.evaluatedByRef.get(cell.ref);
    if (cached) return cached;

    if (!cell.rawText.startsWith('=')) {
      const res = literalCell(cell);
      sheet.evaluatedByRef.set(cell.ref, res);
      return res;
    }

    if (depth > maxEvalDepth) {
      work.exceeded = true;
      return formulaCell(cell, { error: '#BUDGET!' });
    }

    const globalKey = `${sheet.id}:${cell.ref}`;
    if (visiting.has(globalKey)) {
      let inCycle = false;
      for (const vKey of visiting) {
        if (vKey === globalKey) inCycle = true;
        if (inCycle) cycleRefs.add(vKey);
      }
      return formulaCell(cell, { error: '#CYCLE!' });
    }

    visiting.add(globalKey);
    const parsed = parseGridFormula(sheet, cell, options?.limits);
    if (!parsed) {
      throw new Error(`Expected parsed formula for sheet cell ${globalKey}.`);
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
      const read = (target: RawGridCell) =>
        evalCell(sheet, target, depth + 1).value;
      const evalRes = evaluateFormulaAst(
        parsed.ast,
        {
          maxEvalDepth: Math.max(1, maxEvalDepth - depth),
          resolveCell: (ref) => {
            const target = gridCellAtRef(sheet, ref);
            return target ? read(target) : { error: '#REF!' };
          },
          resolveField: (name, fieldOpts) => {
            const nr = namedRangesByLower.get(name.toLowerCase());
            if (nr) {
              const targetSheet = sheetByKey.get(nr.sheet.trim().toLowerCase());
              if (!targetSheet) return { error: '#REF!' };
              return resolveSheetTargetRef(
                targetSheet,
                nr.ref,
                sheet.id,
                cell,
                depth,
                fieldOpts
              );
            }
            return resolveSheetTargetRef(
              sheet,
              name,
              sheet.id,
              cell,
              depth,
              fieldOpts
            );
          },
          resolveRange: (from, to) =>
            buildFlatRange(sheet, from, to, work, read),
          resolveRangeMatrix: (from, to) =>
            buildRangeMatrix(sheet, from, to, work, read),
          resolveSheetRef: (targetSheetName, ref, sheetOpts) => {
            const targetSheet = sheetByKey.get(
              targetSheetName.trim().toLowerCase()
            );
            if (!targetSheet) return { error: '#REF!' };
            return resolveSheetTargetRef(
              targetSheet,
              ref,
              sheet.id,
              cell,
              depth,
              sheetOpts
            );
          },
        },
        { ...options?.limits, maxSteps: remainingSteps }
      );
      work.count += evalRes.steps;
      if (
        work.count > maxSteps ||
        (isFormulaError(evalRes.value) && evalRes.value.error === '#BUDGET!')
      ) {
        work.exceeded = true;
      }
      evalValue = evalRes.value;
    }

    visiting.delete(globalKey);
    const result = formulaCell(cell, evalValue);
    sheet.evaluatedByRef.set(cell.ref, result);
    return result;
  };

  // Iterative post-order pre-evaluation across sheets so deep same-sheet or
  // cross-sheet reverse chains evaluate bottom-up in O(1) JS stack depth.
  {
    const preVisited = new Set<string>();
    const preStack: Array<{
      cell: RawGridCell;
      expanded: boolean;
      sheet: PreparedWorkbookSheet;
    }> = [];
    for (const sheet of preparedSheets) {
      for (const rawRow of sheet.rawGrid) {
        for (const rawCell of rawRow) {
          const gKey = `${sheet.id}:${rawCell.ref}`;
          if (!rawCell.rawText.startsWith('=') || preVisited.has(gKey)) {
            continue;
          }
          preStack.push({ cell: rawCell, expanded: false, sheet });
          while (preStack.length > 0) {
            const frame = preStack.pop();
            if (!frame) break;
            const fKey = `${frame.sheet.id}:${frame.cell.ref}`;
            if (frame.expanded) {
              evalCell(frame.sheet, frame.cell, 0);
              continue;
            }
            if (preVisited.has(fKey)) continue;
            preVisited.add(fKey);
            preStack.push({
              cell: frame.cell,
              expanded: true,
              sheet: frame.sheet,
            });
            const parsed = parseGridFormula(
              frame.sheet,
              frame.cell,
              options?.limits
            );
            if (parsed?.ok) {
              for (const dep of extractFormulaDependencies(parsed.ast)) {
                let targetSheet: PreparedWorkbookSheet | undefined;
                let depCell: RawGridCell | undefined;
                if (dep.kind === 'cell') {
                  targetSheet = frame.sheet;
                  depCell = frame.sheet.rawByRef.get(
                    normalizeCellRef(dep.name) ?? dep.name.toUpperCase()
                  );
                } else if (dep.kind === 'field') {
                  const lowerName = dep.name.toLowerCase();
                  const namedRange = namedRangesByLower.get(lowerName);
                  if (namedRange && !namedRange.ref.includes(':')) {
                    targetSheet =
                      sheetByKey.get(namedRange.sheet) ??
                      sheetByKey.get(namedRange.sheet.toLowerCase());
                    const normRef = normalizeCellRef(namedRange.ref);
                    depCell = normRef
                      ? targetSheet?.rawByRef.get(normRef)
                      : undefined;
                  } else {
                    targetSheet = frame.sheet;
                    const targetCol = frame.sheet.slugToCol.get(lowerName);
                    if (targetCol !== undefined) {
                      depCell = frame.sheet.rawByCoord.get(
                        `${frame.cell.row}:${targetCol}`
                      );
                    } else {
                      const maybeCell = normalizeCellRef(dep.name);
                      if (maybeCell) {
                        depCell = frame.sheet.rawByRef.get(maybeCell);
                      }
                    }
                  }
                } else if (
                  dep.kind === 'sheet' &&
                  dep.sheet &&
                  dep.refKind === 'ref'
                ) {
                  const normSheet = dep.sheet.trim().toLowerCase();
                  targetSheet =
                    sheetByKey.get(dep.sheet) ?? sheetByKey.get(normSheet);
                  if (targetSheet) {
                    const targetCol = targetSheet.slugToCol.get(
                      dep.name.toLowerCase()
                    );
                    if (targetCol !== undefined) {
                      depCell = targetSheet.rawByCoord.get(
                        `${frame.cell.row}:${targetCol}`
                      );
                    } else {
                      const normRef = normalizeCellRef(dep.name);
                      depCell = normRef
                        ? targetSheet.rawByRef.get(normRef)
                        : undefined;
                    }
                  }
                }
                const dKey =
                  targetSheet && depCell
                    ? `${targetSheet.id}:${depCell.ref}`
                    : '';
                if (
                  targetSheet &&
                  depCell &&
                  depCell.rawText.startsWith('=') &&
                  !preVisited.has(dKey)
                ) {
                  preStack.push({
                    cell: depCell,
                    expanded: false,
                    sheet: targetSheet,
                  });
                }
              }
            }
          }
        }
      }
    }
  }

  const sheetsOut: Record<string, LedgerEvaluation> = Object.create(null);

  for (const sheet of preparedSheets) {
    sheetsOut[sheet.id] = evaluateGrid(
      sheet,
      (cell) => evalCell(sheet, cell, 0),
      work
    );
  }

  return {
    ...(work.exceeded ? { budgetExceeded: true } : {}),
    cycles: [...cycleRefs].sort(),
    namedRanges: namedRangesOut,
    sheets: sheetsOut,
    workCount: work.count,
  };
}
