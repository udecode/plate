import {
  addScaled,
  cleanDisplayDecimalString,
  type DecimalValue,
  DEFAULT_MAX_EVAL_DEPTH,
  DEFAULT_MAX_STEPS,
  divScaled,
  formatFormulaScalar,
  formatScaledDecimal,
  type FormulaParseResult,
  type FormulaScalar,
  isDecimalValue,
  isFormulaError,
  type LedgerCellResult,
  type LedgerColumnSummary,
  type LedgerEvaluateOptions,
  type LedgerEvaluation,
  type LedgerTableNodeLike,
  normalizeCanonicalScalar,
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
  LEDGER_EVAL_CACHE,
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
  MAX_LEDGER_GRID_CELLS,
  MAX_LEDGER_ROWS,
} from './records-05';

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

  const rawRows = Array.isArray(tableNode.children) ? tableNode.children : [];
  if (rawRows.length > MAX_LEDGER_ROWS) {
    return {
      budgetExceeded: true,
      cellByCoord: new Map(),
      cellByRef: new Map(),
      colCount: 0,
      columnHeaders: [],
      columnSlugs: [],
      errorCount: 1,
      formulaCount: 0,
      hasHeaderRow: false,
      rowCount: rawRows.length,
      rows: [],
      summaries: [],
      workCount: 0,
    };
  }

  const authoredMode = options?.authoredMode ?? 'accepted';
  const textBudget = { depthExceeded: false };
  const occupied = new Set<string>();
  const rawGrid: RawGridCell[][] = [];
  const rawByCoord = new Map<string, RawGridCell>();
  const rawByRef = new Map<string, RawGridCell>();
  let maxCol = 0;
  let workCount = 0;
  let totalRawCells = 0;
  let occupiedCells = 0;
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
      workCount += 1;
      totalRawCells += 1;
      while (occupied.has(`${rowIndex}:${colCursor}`)) {
        colCursor += 1;
      }
      const cell = (cellUnknown ?? {}) as LedgerTableNodeLike;
      const colSpan = Math.max(1, Math.min(64, Math.trunc(cell.colSpan ?? 1)));
      const rowSpan = Math.max(1, Math.min(64, Math.trunc(cell.rowSpan ?? 1)));
      occupiedCells += colSpan * rowSpan;
      if (
        colCursor + colSpan > MAX_LEDGER_COLS ||
        occupiedCells > MAX_LEDGER_GRID_CELLS
      ) {
        return {
          budgetExceeded: true,
          cellByCoord: new Map(),
          cellByRef: new Map(),
          colCount: maxCol,
          columnHeaders: [],
          columnSlugs: [],
          errorCount: 1,
          formulaCount: 0,
          hasHeaderRow: false,
          rowCount: rawRows.length,
          rows: [],
          summaries: [],
          workCount,
        };
      }
      const rawText = extractNodeText(cell, authoredMode, 0, textBudget).trim();
      if (textBudget.depthExceeded) {
        return {
          budgetExceeded: true,
          cellByCoord: new Map(),
          cellByRef: new Map(),
          colCount: maxCol,
          columnHeaders: [],
          columnSlugs: [],
          errorCount: 1,
          formulaCount: 0,
          hasHeaderRow: false,
          rowCount: rawRows.length,
          rows: [],
          summaries: [],
          workCount,
        };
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
    rawGrid.push(placedRow);
  }

  const rowCount = rawRows.length;
  const colCount = maxCol;
  const firstRow = rawGrid[0] ?? [];
  const hasHeaderRow =
    options?.headerRow ?? firstRow.some((cell) => cell.isHeader);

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

  const evaluatedByRef = new Map<string, LedgerCellResult>();
  const evaluatedByCoord = new Map<string, LedgerCellResult>();
  const visiting = new Set<string>();
  const parsedAstByRef = new Map<string, FormulaParseResult>();

  const maxSteps =
    options?.limits?.maxSteps ??
    Math.max(DEFAULT_MAX_STEPS, Math.min(250_000, totalRawCells * 64));
  let budgetExceeded = false;

  const parseCellIfFormula = (cell: RawGridCell): FormulaParseResult | null => {
    if (!cell.rawText.startsWith('=')) return null;
    const existing = parsedAstByRef.get(cell.ref);
    if (existing) return existing;
    const parsed = parseFormula(cell.rawText, options?.limits);
    parsedAstByRef.set(cell.ref, parsed);
    return parsed;
  };

  const evalCell = (cell: RawGridCell, depth = 0): LedgerCellResult => {
    const cached = evaluatedByRef.get(cell.ref);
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
      evaluatedByRef.set(cell.ref, res);
      return res;
    }

    if (depth > DEFAULT_MAX_EVAL_DEPTH) {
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

    if (visiting.has(cell.ref)) {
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

    visiting.add(cell.ref);
    const parsed = parseCellIfFormula(cell);
    if (!parsed) {
      throw new Error(`Expected parsed formula for cell ${cell.ref}.`);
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
      const resolveCellByRef = (ref: string): FormulaScalar => {
        const target = rawByRef.get(ref);
        if (!target) {
          const coords = parseCellRefCoords(ref);
          const spanned = coords
            ? rawByCoord.get(`${coords.row}:${coords.col}`)
            : undefined;
          if (!spanned) return { error: '#REF!' };
          return evalCell(spanned, depth + 1).value;
        }
        return evalCell(target, depth + 1).value;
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
                workCount += 1;
                if (workCount > maxSteps) {
                  budgetExceeded = true;
                  return [{ error: '#BUDGET!' }];
                }
                if (excludedRowIndices.has(r)) continue;
                if (r === cell.row && targetCol === cell.col) continue;
                const candidate = rawByCoord.get(`${r}:${targetCol}`);
                if (!candidate || candidate.row !== r) continue;
                const candAst = parseCellIfFormula(candidate);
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
                vals.push(evalCell(candidate, depth + 1).value);
              }
              return vals;
            }
            const sameRow = rawByCoord.get(`${cell.row}:${targetCol}`);
            if (!sameRow) return null;
            return evalCell(sameRow, depth + 1).value;
          },
          resolveRange: (from, to) => {
            const start = parseCellRefCoords(from);
            const end = parseCellRefCoords(to);
            if (!start || !end) return [{ error: '#REF!' }];
            const minR = Math.max(0, Math.min(start.row, end.row));
            const maxR = Math.min(rowCount - 1, Math.max(start.row, end.row));
            const minC = Math.max(0, Math.min(start.col, end.col));
            const maxC = Math.min(colCount - 1, Math.max(start.col, end.col));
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
                const target = rawByCoord.get(`${r}:${c}`);
                if (!target || seenRefs.has(target.ref)) continue;
                seenRefs.add(target.ref);
                out.push(evalCell(target, depth + 1).value);
              }
            }
            return out;
          },
          resolveRangeMatrix: (from, to) => {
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
                const target = rawByCoord.get(`${r}:${c}`);
                rowArr.push(target ? evalCell(target, depth + 1).value : null);
              }
              matrixRows.push(rowArr);
            }
            return {
              colCount: cCount,
              kind: 'matrix',
              rowCount: rCount,
              rows: matrixRows,
            };
          },
        },
        { ...options?.limits, maxSteps: remainingSteps }
      );
      workCount += evalRes.steps;
      if (workCount >= maxSteps) budgetExceeded = true;
      evalValue = evalRes.value;
    }
    visiting.delete(cell.ref);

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
          const parsed = parseCellIfFormula(frame.cell);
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
      slug: columnSlugs[c] ?? `col_${c + 1}`,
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

  const evaluation: LedgerEvaluation = {
    ...(budgetExceeded ? { budgetExceeded: true } : {}),
    cellByCoord: evaluatedByCoord,
    cellByRef: evaluatedByRef,
    colCount,
    columnHeaders,
    columnSlugs,
    errorCount,
    excludedRowIndices,
    footerRowIndices,
    formulaCount,
    hasHeaderRow,
    rowCount,
    rowIds,
    rows,
    summaries,
    workCount,
  };

  if (canUseCache && typeof tableNode === 'object' && tableNode !== null) {
    LEDGER_EVAL_CACHE.set(tableNode, evaluation);
  }
  return evaluation;
}

// --- OWASP Spreadsheet CSV Sanitizer ---

function hasDangerousCsvLead(text: string): boolean {
  let idx = 0;
  while (idx < text.length) {
    const code = text.charCodeAt(idx);
    if (
      code <= 0x20 ||
      code === 0x00_a0 ||
      (code >= 0x20_00 && code <= 0x20_0f) ||
      code === 0x30_00 ||
      code === 0xfe_ff
    ) {
      if (code === 0x09 || code === 0x0a || code === 0x0d) {
        return true;
      }
      idx += 1;
      continue;
    }
    const ch = text[idx];
    return (
      ch === '=' ||
      ch === '+' ||
      ch === '-' ||
      ch === '@' ||
      ch === '\uFF1D' ||
      ch === '\uFF0B' ||
      ch === '\uFF0D' ||
      ch === '\uFF20'
    );
  }
  return false;
}

function csvQuote(field: string): string {
  if (
    field.includes(',') ||
    field.includes(';') ||
    field.includes('\t') ||
    field.includes('"') ||
    field.includes('\n') ||
    field.includes('\r')
  ) {
    return `"${field.replaceAll('"', '""')}"`;
  }
  return field;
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
