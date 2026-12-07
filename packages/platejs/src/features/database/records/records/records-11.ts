import {
  addScaled,
  cleanDisplayDecimalString,
  type DecimalValue,
  DEFAULT_MAX_EVAL_DEPTH,
  DEFAULT_MAX_STEPS,
  divScaled,
  formatFormulaScalar,
  formatScaledDecimal,
  type FormulaErrorValue,
  type FormulaMatrixValue,
  type FormulaParseResult,
  type FormulaScalar,
  isBlockedPropertyKey,
  isFormulaError,
  type LedgerCellResult,
  type LedgerColumnSummary,
  type LedgerEvaluation,
  type LedgerTableNodeLike,
  parseDecimalToScaled,
  scalarToScaled,
  SCALE_FACTOR,
} from './records-01';
import {
  extractFormulaDependencies,
  formatCellRef,
  normalizeCellRef,
  parseCellRefCoords,
  parseFormula,
} from './records-02';
import {
  extractNodeText,
  type RawGridCell,
  slugifyColumnHeader,
} from './records-03';
import {
  evaluateFormulaAst,
  FOOTER_LABEL_RE,
  isAuthoredRowExcluded,
  isColumnTotalFormulaForColumn,
  isTopLevelColumnTotalFormula,
  MAX_LEDGER_COLS,
  MAX_LEDGER_ROWS,
} from './records-05';
import {
  MAX_WORKBOOK_CELLS,
  MAX_WORKBOOK_SHEETS,
  type WorkbookEvaluateOptions,
  type WorkbookEvaluation,
  type WorkbookInput,
  type WorkbookNamedRange,
} from './records-09';
import type { PreparedWorkbookSheet } from './records-10';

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

  if (input.sheets.length > maxSheets) {
    return {
      budgetExceeded: true,
      cycles: [],
      namedRanges: namedRangesOut,
      sheets: Object.create(null),
      workCount: 0,
    };
  }

  const preparedSheets: PreparedWorkbookSheet[] = [];
  const sheetByKey = new Map<string, PreparedWorkbookSheet>();
  let totalRawCells = 0;
  let totalOccupiedCells = 0;
  let workCount = 0;
  let budgetExceeded = false;
  const textBudget = { depthExceeded: false };

  for (let sIdx = 0; sIdx < input.sheets.length; sIdx += 1) {
    const sheetInput = input.sheets[sIdx];
    const rawRows = Array.isArray(sheetInput.table.children)
      ? sheetInput.table.children
      : [];
    if (rawRows.length > MAX_LEDGER_ROWS) {
      budgetExceeded = true;
      break;
    }

    const occupied = new Set<string>();
    const rawGrid: RawGridCell[][] = [];
    const rawByCoord = new Map<string, RawGridCell>();
    const rawByRef = new Map<string, RawGridCell>();
    const rowIds: string[] = [];
    const excludedRowIndices = new Set<number>();
    let maxCol = 0;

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
        workCount += 1;
        totalRawCells += 1;
        while (occupied.has(`${rowIndex}:${colCursor}`)) {
          colCursor += 1;
        }
        const cell = (cellUnknown ?? {}) as LedgerTableNodeLike;
        const colSpan = Math.max(
          1,
          Math.min(64, Math.trunc(cell.colSpan ?? 1))
        );
        const rowSpan = Math.max(
          1,
          Math.min(64, Math.trunc(cell.rowSpan ?? 1))
        );
        totalOccupiedCells += colSpan * rowSpan;
        if (
          colCursor + colSpan > MAX_LEDGER_COLS ||
          totalOccupiedCells > maxCells
        ) {
          budgetExceeded = true;
          break;
        }
        const rawText = extractNodeText(
          cell,
          authoredMode,
          0,
          textBudget
        ).trim();
        if (textBudget.depthExceeded) {
          budgetExceeded = true;
          break;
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
            occupied.add(coord);
            rawByCoord.set(coord, gridCell);
          }
        }
        colCursor += colSpan;
        if (colCursor > maxCol) maxCol = colCursor;
      }
      if (budgetExceeded) break;
      rawGrid.push(placedRow);
    }
    if (budgetExceeded) break;

    const firstRow = rawGrid[0] ?? [];
    const hasHeaderRow =
      sheetInput.headerRow ?? firstRow.some((cell) => cell.isHeader);
    const columnHeaders: string[] = [];
    const columnSlugs: string[] = [];
    const slugToCol = new Map<string, number>();

    for (let c = 0; c < maxCol; c += 1) {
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

    const prepared: PreparedWorkbookSheet = {
      colCount: maxCol,
      columnHeaders,
      columnSlugs,
      evaluatedByCoord: new Map(),
      evaluatedByRef: new Map(),
      excludedRowIndices,
      hasHeaderRow,
      id: sheetInput.id,
      name: sheetInput.name,
      parsedAstByRef: new Map(),
      rawByCoord,
      rawByRef,
      rawGrid,
      rowCount: rawRows.length,
      rowIds,
      slugToCol,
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

  if (budgetExceeded) {
    return {
      budgetExceeded: true,
      cycles: [],
      namedRanges: namedRangesOut,
      sheets: Object.create(null),
      workCount,
    };
  }

  const maxSteps =
    options?.maxSteps ??
    options?.limits?.maxSteps ??
    Math.max(DEFAULT_MAX_STEPS, Math.min(300_000, totalRawCells * 64));
  const visiting = new Set<string>();
  const cycleRefs = new Set<string>();

  const parseSheetCell = (
    sheet: PreparedWorkbookSheet,
    cell: RawGridCell
  ): FormulaParseResult | null => {
    if (!cell.rawText.startsWith('=')) return null;
    const existing = sheet.parsedAstByRef.get(cell.ref);
    if (existing) return existing;
    const parsed = parseFormula(cell.rawText, options?.limits);
    sheet.parsedAstByRef.set(cell.ref, parsed);
    return parsed;
  };

  const buildRangeMatrix = (
    sheet: PreparedWorkbookSheet,
    from: string,
    to: string,
    depth: number
  ): FormulaErrorValue | FormulaMatrixValue => {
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
    if (workCount + rCount * cCount > maxSteps) {
      budgetExceeded = true;
      workCount = maxSteps;
      return { error: '#BUDGET!' };
    }
    const matrixRows: FormulaScalar[][] = [];
    for (let r = minR; r <= maxR; r += 1) {
      const rowArr: FormulaScalar[] = [];
      for (let c = minC; c <= maxC; c += 1) {
        workCount += 1;
        if (workCount > maxSteps) {
          budgetExceeded = true;
          return { error: '#BUDGET!' };
        }
        const target = sheet.rawByCoord.get(`${r}:${c}`);
        rowArr.push(target ? evalCell(sheet, target, depth + 1).value : null);
      }
      matrixRows.push(rowArr);
    }
    return {
      colCount: cCount,
      kind: 'matrix',
      rowCount: rCount,
      rows: matrixRows,
    };
  };

  const buildFlatRange = (
    sheet: PreparedWorkbookSheet,
    from: string,
    to: string,
    depth: number
  ): readonly FormulaScalar[] => {
    const start = parseCellRefCoords(from);
    const end = parseCellRefCoords(to);
    if (!start || !end) return [{ error: '#REF!' }];
    const minR = Math.max(0, Math.min(start.row, end.row));
    const maxR = Math.min(sheet.rowCount - 1, Math.max(start.row, end.row));
    const minC = Math.max(0, Math.min(start.col, end.col));
    const maxC = Math.min(sheet.colCount - 1, Math.max(start.col, end.col));
    if (minR > maxR || minC > maxC) return [];
    const spanSize = (maxR - minR + 1) * (maxC - minC + 1);
    if (workCount + spanSize > maxSteps) {
      budgetExceeded = true;
      workCount = maxSteps;
      return [{ error: '#BUDGET!' }];
    }
    const out: FormulaScalar[] = [];
    const seenRefs = new Set<string>();
    for (let r = minR; r <= maxR; r += 1) {
      for (let c = minC; c <= maxC; c += 1) {
        workCount += 1;
        if (workCount > maxSteps) {
          budgetExceeded = true;
          return [{ error: '#BUDGET!' }];
        }
        const target = sheet.rawByCoord.get(`${r}:${c}`);
        if (!target || seenRefs.has(target.ref)) continue;
        seenRefs.add(target.ref);
        out.push(evalCell(sheet, target, depth + 1).value);
      }
    }
    return out;
  };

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
      workCount += 1;
      if (workCount > maxSteps) {
        budgetExceeded = true;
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
        const candAst = parseSheetCell(sheet, candidate);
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
    if (opts?.to) {
      if (mode === 'matrix' || mode === 'vector') {
        return buildRangeMatrix(targetSheet, ref, opts.to, depth);
      }
      return buildFlatRange(targetSheet, ref, opts.to, depth);
    }
    if (ref.includes(':')) {
      const [fromRaw, toRaw] = ref.split(':');
      const from = normalizeCellRef(fromRaw ?? '');
      const to = normalizeCellRef(toRaw ?? '');
      if (!from || !to) return { error: '#REF!' };
      if (mode === 'matrix' || mode === 'vector') {
        return buildRangeMatrix(targetSheet, from, to, depth);
      }
      return buildFlatRange(targetSheet, from, to, depth);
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
      const direct = targetSheet.rawByRef.get(normalizedCell);
      if (direct) return evalCell(targetSheet, direct, depth + 1).value;
      const coords = parseCellRefCoords(normalizedCell);
      const spanned = coords
        ? targetSheet.rawByCoord.get(`${coords.row}:${coords.col}`)
        : undefined;
      return spanned
        ? evalCell(targetSheet, spanned, depth + 1).value
        : { error: '#REF!' };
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
      const res: LedgerCellResult = {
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
      sheet.evaluatedByRef.set(cell.ref, res);
      return res;
    }

    if (depth > maxEvalDepth) {
      budgetExceeded = true;
      return {
        col: cell.col,
        colSpan: cell.colSpan,
        display: '#BUDGET!',
        error: '#BUDGET!',
        formula: cell.rawText,
        isFormula: true,
        isHeader: cell.isHeader,
        rawText: cell.rawText,
        ref: cell.ref,
        row: cell.row,
        rowSpan: cell.rowSpan,
        value: { error: '#BUDGET!' },
      };
    }

    const globalKey = `${sheet.id}:${cell.ref}`;
    if (visiting.has(globalKey)) {
      let inCycle = false;
      for (const vKey of visiting) {
        if (vKey === globalKey) inCycle = true;
        if (inCycle) cycleRefs.add(vKey);
      }
      return {
        col: cell.col,
        colSpan: cell.colSpan,
        display: '#CYCLE!',
        error: '#CYCLE!',
        formula: cell.rawText,
        isFormula: true,
        isHeader: cell.isHeader,
        rawText: cell.rawText,
        ref: cell.ref,
        row: cell.row,
        rowSpan: cell.rowSpan,
        value: { error: '#CYCLE!' },
      };
    }

    visiting.add(globalKey);
    const parsed = parseSheetCell(sheet, cell);
    if (!parsed) {
      throw new Error(`Expected parsed formula for sheet cell ${globalKey}.`);
    }
    let evalValue: FormulaScalar;

    if (!parsed.ok) {
      evalValue = { error: parsed.error };
      if (parsed.error === '#BUDGET!') budgetExceeded = true;
    } else if (workCount >= maxSteps) {
      budgetExceeded = true;
      evalValue = { error: '#BUDGET!' };
    } else {
      const remainingSteps = Math.max(1, maxSteps - workCount);
      const evalRes = evaluateFormulaAst(
        parsed.ast,
        {
          maxEvalDepth: Math.max(1, maxEvalDepth - depth),
          resolveCell: (ref) => {
            const target = sheet.rawByRef.get(ref);
            if (target) return evalCell(sheet, target, depth + 1).value;
            const coords = parseCellRefCoords(ref);
            const spanned = coords
              ? sheet.rawByCoord.get(`${coords.row}:${coords.col}`)
              : undefined;
            return spanned
              ? evalCell(sheet, spanned, depth + 1).value
              : { error: '#REF!' };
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
          resolveRange: (from, to) => buildFlatRange(sheet, from, to, depth),
          resolveRangeMatrix: (from, to) =>
            buildRangeMatrix(sheet, from, to, depth),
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
      workCount += evalRes.steps;
      if (
        workCount > maxSteps ||
        (isFormulaError(evalRes.value) && evalRes.value.error === '#BUDGET!')
      ) {
        budgetExceeded = true;
      }
      evalValue = evalRes.value;
    }

    visiting.delete(globalKey);
    const error = isFormulaError(evalValue) ? evalValue.error : undefined;
    const result: LedgerCellResult = {
      col: cell.col,
      colSpan: cell.colSpan,
      display: formatFormulaScalar(evalValue),
      ...(error ? { error } : {}),
      formula: cell.rawText,
      isFormula: true,
      isHeader: cell.isHeader,
      rawText: cell.rawText,
      ref: cell.ref,
      row: cell.row,
      rowSpan: cell.rowSpan,
      value: evalValue,
    };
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
            const parsed = parseSheetCell(frame.sheet, frame.cell);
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
    let formulaCount = 0;
    let errorCount = 0;
    const rows: LedgerCellResult[][] = [];

    for (const rawRow of sheet.rawGrid) {
      const outRow: LedgerCellResult[] = [];
      for (const rawCell of rawRow) {
        const evaluated = evalCell(sheet, rawCell, 0);
        outRow.push(evaluated);
        if (evaluated.isFormula) formulaCount += 1;
        if (evaluated.error) errorCount += 1;
        for (let r = 0; r < evaluated.rowSpan; r += 1) {
          for (let c = 0; c < evaluated.colSpan; c += 1) {
            sheet.evaluatedByCoord.set(
              `${evaluated.row + r}:${evaluated.col + c}`,
              evaluated
            );
          }
        }
      }
      rows.push(outRow);
    }

    const summaries: LedgerColumnSummary[] = [];
    const dataStartRow = sheet.hasHeaderRow ? 1 : 0;
    for (let c = 0; c < sheet.colCount; c += 1) {
      const numericVals: bigint[] = [];
      let count = 0;
      const colSlug = sheet.columnSlugs[c] ?? `col_${c + 1}`;
      for (let r = dataStartRow; r < sheet.rowCount; r += 1) {
        if (sheet.excludedRowIndices.has(r)) continue;
        const cell = sheet.evaluatedByCoord.get(`${r}:${c}`);
        if (!cell || cell.row !== r || cell.col !== c) continue;
        if (cell.isFormula) {
          const parsed = sheet.parsedAstByRef.get(cell.ref);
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
          const avg = divScaled(
            total,
            BigInt(numericVals.length) * SCALE_FACTOR
          );
          if (avg !== null) {
            avgVal = { kind: 'decimal', value: formatScaledDecimal(avg) };
          }
          minVal = { kind: 'decimal', value: formatScaledDecimal(min) };
          maxVal = { kind: 'decimal', value: formatScaledDecimal(max) };
        } catch {
          // Magnitude overflow leaves summary null rather than throwing.
        }
      }

      summaries.push({
        avg: avgVal,
        col: c,
        count,
        header: sheet.columnHeaders[c] ?? '',
        max: maxVal,
        min: minVal,
        slug: colSlug,
        sum: sumVal,
      });
    }

    const footerRowIndices = new Set<number>();
    for (let r = dataStartRow; r < sheet.rowCount; r += 1) {
      if (sheet.excludedRowIndices.has(r)) continue;
      let formulaCellsInRow = 0;
      let topLevelTotalFormulas = 0;
      let nonEmptyNonFormulaNumeric = 0;
      let firstNonEmptyText = '';
      for (let c = 0; c < sheet.colCount; c += 1) {
        const cell = sheet.evaluatedByCoord.get(`${r}:${c}`);
        if (!cell || cell.row !== r || cell.col !== c) continue;
        const colSlug = sheet.columnSlugs[c] ?? `col_${c + 1}`;
        if (cell.isFormula) {
          formulaCellsInRow += 1;
          const parsed = sheet.parsedAstByRef.get(cell.ref);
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
        r === sheet.rowCount - 1 &&
        FOOTER_LABEL_RE.test(firstNonEmptyText) &&
        (topLevelTotalFormulas > 0 || nonEmptyNonFormulaNumeric > 0);
      if (isAggregateFooter || isLabeledTotalFooter) {
        footerRowIndices.add(r);
      }
    }

    sheetsOut[sheet.id] = {
      ...(budgetExceeded ? { budgetExceeded: true } : {}),
      cellByCoord: sheet.evaluatedByCoord,
      cellByRef: sheet.evaluatedByRef,
      colCount: sheet.colCount,
      columnHeaders: sheet.columnHeaders,
      columnSlugs: sheet.columnSlugs,
      errorCount,
      excludedRowIndices: sheet.excludedRowIndices,
      footerRowIndices,
      formulaCount,
      hasHeaderRow: sheet.hasHeaderRow,
      rowCount: sheet.rowCount,
      rowIds: sheet.rowIds,
      rows,
      summaries,
      workCount,
    };
  }

  return {
    ...(budgetExceeded ? { budgetExceeded: true } : {}),
    cycles: [...cycleRefs].sort(),
    namedRanges: namedRangesOut,
    sheets: sheetsOut,
    workCount,
  };
}
