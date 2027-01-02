import {
  type ChartBucket,
  type ChartProjection,
  type DecimalValue,
  type DocumentWorkbookExtraction,
  evaluateWorkbook,
  formatFormulaScalar,
  formatScaledDecimal,
  isDecimalValue,
  type LedgerTableNodeLike,
  parseDecimalToScaled,
  scalarToScaled,
  type WorkbookEvaluation,
} from '../database/records/formula-leaf';
import type {
  ExplainerWorkbookSnapshot,
  ExplainerWorkbookSheetSnapshot,
  ExplainerWorkbookRowSnapshot,
  ExplainerWorkbookCellSnapshot,
  ResolvedExplainerChartPoint,
} from './bindings';

/**
 * Convert a Plate `DocumentWorkbookExtraction` + `WorkbookEvaluation` pair into
 * the runtime-neutral `ExplainerWorkbookSnapshot` consumed by `$record` bindings.
 */
export const buildExplainerWorkbookSnapshot = (
  extraction: DocumentWorkbookExtraction,
  evaluation: WorkbookEvaluation
): ExplainerWorkbookSnapshot => {
  const sheets: ExplainerWorkbookSheetSnapshot[] = [];

  for (const sheetInput of extraction.sheets) {
    const ledger = evaluation.sheets[sheetInput.id];
    if (!ledger) continue;

    const tableId =
      typeof sheetInput.table.id === 'string' && sheetInput.table.id.length > 0
        ? sheetInput.table.id
        : undefined;
    const columns = ledger.columnHeaders.map((label, colIdx) => ({
      id: ledger.columnSlugs[colIdx] || `col_${colIdx + 1}`,
      label: label || ledger.columnSlugs[colIdx] || `Column ${colIdx + 1}`,
    }));

    const rows: ExplainerWorkbookRowSnapshot[] = [];
    const dataStartRow = ledger.hasHeaderRow ? 1 : 0;
    const rawTableRows = Array.isArray(sheetInput.table.children)
      ? sheetInput.table.children
      : [];

    for (let r = dataStartRow; r < ledger.rows.length; r += 1) {
      if (
        ledger.excludedRowIndices?.has(r) ||
        ledger.footerRowIndices?.has(r)
      ) {
        continue;
      }
      const rowCells = ledger.rows[r] ?? [];
      const rawRowNode = rawTableRows[r] as LedgerTableNodeLike | undefined;
      const rowId =
        typeof rawRowNode?.id === 'string' && rawRowNode.id.length > 0
          ? rawRowNode.id
          : ledger.rowIds?.[r];

      const cells: Record<string, ExplainerWorkbookCellSnapshot> =
        Object.create(null);

      for (const cell of rowCells) {
        const colMeta = columns[cell.col];
        if (!colMeta) continue;
        const scaled = scalarToScaled(cell.value);
        const numericValue = scaled !== null ? Number(scaled) / 1e12 : null;
        const snapshotCell: ExplainerWorkbookCellSnapshot = {
          display: cell.display,
          isFormula: cell.isFormula,
          numericValue:
            numericValue !== null && Number.isFinite(numericValue)
              ? numericValue
              : null,
          rawText: cell.rawText,
        };
        cells[colMeta.id] = snapshotCell;
        if (colMeta.label !== colMeta.id) {
          cells[colMeta.label] = snapshotCell;
        }
      }

      rows.push({
        cells,
        ...(rowId ? { rowId } : {}),
        rowIndex: rows.length,
      });
    }

    const summaries: Record<
      string,
      Readonly<{
        avg?: string | null;
        count?: number;
        max?: string | null;
        min?: string | null;
        sum?: string | null;
      }>
    > = Object.create(null);

    for (const s of ledger.summaries) {
      const entry = {
        avg: s.avg ? formatFormulaScalar(s.avg) : null,
        count: s.count,
        max: s.max ? formatFormulaScalar(s.max) : null,
        min: s.min ? formatFormulaScalar(s.min) : null,
        sum: s.sum ? formatFormulaScalar(s.sum) : null,
      };
      summaries[s.slug] = entry;
      if (s.header && s.header !== s.slug) {
        summaries[s.header] = entry;
      }
    }

    sheets.push({
      ...(sheetInput.aliases ? { aliases: sheetInput.aliases } : {}),
      columns,
      name: sheetInput.name,
      rows,
      summaries,
      ...(tableId ? { tableId } : {}),
    });
  }

  return { sheets };
};

/** Local cell override applied during detached What-If workbook evaluation. */
export type ExplainerWhatIfCellOverride = Readonly<{
  column?: string;
  columnId?: string;
  nextRawText: string;
  row?: number;
  rowId?: string;
  sheet?: string;
  tableId?: string;
}>;

const cloneTableNodeWithCellOverrides = (
  table: LedgerTableNodeLike,
  sheetName: string,
  sheetAliases: readonly string[] | undefined,
  evaluationSheet: WorkbookEvaluation['sheets'][string] | undefined,
  overrides: readonly ExplainerWhatIfCellOverride[]
): LedgerTableNodeLike => {
  if (!evaluationSheet || overrides.length === 0) return table;
  const tableId =
    typeof table.id === 'string' && table.id.length > 0 ? table.id : undefined;

  const matching = overrides.filter((o) => {
    if (o.tableId) return o.tableId === tableId;
    if (!o.sheet) return false;
    const lower = o.sheet.trim().toLowerCase();
    return (
      sheetName.toLowerCase() === lower ||
      (sheetAliases?.some((a) => a.toLowerCase() === lower) ?? false)
    );
  });
  if (matching.length === 0) return table;

  const rawRows = Array.isArray(table.children) ? table.children : [];
  const dataStartRow = evaluationSheet.hasHeaderRow ? 1 : 0;
  let clonedRows: unknown[] | null = null;

  for (const override of matching) {
    if (override.nextRawText.trim().startsWith('=')) continue;

    let targetColIdx = -1;
    for (let c = 0; c < evaluationSheet.columnHeaders.length; c += 1) {
      const slug = evaluationSheet.columnSlugs[c];
      const header = evaluationSheet.columnHeaders[c];
      if (override.columnId && slug === override.columnId) {
        targetColIdx = c;
        break;
      }
      if (
        override.column &&
        (header.toLowerCase() === override.column.trim().toLowerCase() ||
          slug.toLowerCase() === override.column.trim().toLowerCase())
      ) {
        targetColIdx = c;
        break;
      }
    }
    if (targetColIdx < 0) continue;

    let targetRawRowIdx = -1;
    let dataRowCounter = 0;
    for (let r = dataStartRow; r < rawRows.length; r += 1) {
      if (
        evaluationSheet.excludedRowIndices?.has(r) ||
        evaluationSheet.footerRowIndices?.has(r)
      ) {
        continue;
      }
      const rowNode = rawRows[r] as LedgerTableNodeLike | undefined;
      const rowId =
        typeof rowNode?.id === 'string' && rowNode.id.length > 0
          ? rowNode.id
          : evaluationSheet.rowIds?.[r];
      if (override.rowId) {
        if (rowId === override.rowId) {
          targetRawRowIdx = r;
          break;
        }
      } else if (override.row === dataRowCounter) {
        targetRawRowIdx = r;
        break;
      }
      dataRowCounter += 1;
    }
    if (targetRawRowIdx < 0) continue;

    const evaluatedCell = evaluationSheet.rows[targetRawRowIdx]?.find(
      (c) => c.col === targetColIdx
    );
    if (
      !evaluatedCell ||
      evaluatedCell.isFormula ||
      evaluatedCell.isHeader ||
      evaluatedCell.colSpan > 1 ||
      evaluatedCell.rowSpan > 1
    ) {
      continue;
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
    if (targetCellChildIdx < 0) continue;

    if (!clonedRows) clonedRows = [...rawRows];
    const currentRow = clonedRows[targetRawRowIdx] as LedgerTableNodeLike;
    const nextCells = [...(currentRow.children ?? [])];
    const currentCell = nextCells[targetCellChildIdx] as LedgerTableNodeLike;
    nextCells[targetCellChildIdx] = {
      ...currentCell,
      children: [
        { children: [{ text: override.nextRawText }], type: 'paragraph' },
      ],
    };
    clonedRows[targetRawRowIdx] = {
      ...currentRow,
      children: nextCells,
    };
  }

  return clonedRows ? { ...table, children: clonedRows } : table;
};

/**
 * Evaluate a detached in-memory What-If copy of the document workbook with
 * local cell overrides applied, using exact-decimal `evaluateWorkbook`.
 * Used for read-only, propose-only, locked, and Personal readers plus live
 * drag previews before commit.
 */
export const evaluateExplainerWhatIfWorkbook = (
  extraction: DocumentWorkbookExtraction,
  baseEvaluation: WorkbookEvaluation,
  overrides: readonly ExplainerWhatIfCellOverride[],
  options?: Readonly<{ authoredMode?: 'accepted' | 'all' | 'original' }>
): ExplainerWorkbookSnapshot => {
  if (overrides.length === 0) {
    return buildExplainerWorkbookSnapshot(extraction, baseEvaluation);
  }
  const clonedSheets = extraction.sheets.map((sheet) => ({
    ...sheet,
    table: cloneTableNodeWithCellOverrides(
      sheet.table,
      sheet.name,
      sheet.aliases,
      baseEvaluation.sheets[sheet.id],
      overrides
    ),
  }));
  const nextEval = evaluateWorkbook({ sheets: clonedSheets }, options);
  return buildExplainerWorkbookSnapshot(
    { ...extraction, sheets: clonedSheets },
    nextEval
  );
};

/**
 * Convert plain JSON `{ label, value, display? }[]` chart data from live block
 * state into a canonical `ChartProjection` accepted by `RecordsChartSvg`.
 */
export const explainerChartPointsToProjection = (
  rawPoints: readonly ResolvedExplainerChartPoint[],
  chartType: 'area' | 'bar' | 'line' | 'pie' = 'bar',
  title = 'Series'
): ChartProjection => {
  const buckets: ChartBucket[] = [];
  let minScaled: bigint | null = null;
  let maxScaled: bigint | null = null;
  let totalScaled = 0n;

  for (let i = 0; i < rawPoints.length; i += 1) {
    const pt = rawPoints[i];
    if (!Number.isFinite(pt.value)) continue;
    const scaled =
      parseDecimalToScaled(String(pt.value)) ??
      BigInt(Math.round(pt.value * 1_000_000)) * 1_000_000n;
    const dec: DecimalValue = {
      kind: 'decimal',
      value: formatScaledDecimal(scaled),
    };
    totalScaled += scaled;
    if (minScaled === null || scaled < minScaled) minScaled = scaled;
    if (maxScaled === null || scaled > maxScaled) maxScaled = scaled;
    buckets.push({
      count: 1,
      display: pt.display || formatFormulaScalar(dec),
      key: `${i}:${pt.label}`,
      label: pt.label,
      numericCount: 1,
      sharePercent: null,
      value: dec,
    });
  }

  const totalAbs = totalScaled < 0n ? -totalScaled : totalScaled;
  const enrichedBuckets: ChartBucket[] = buckets.map((b) => {
    const valScaled = isDecimalValue(b.value)
      ? (scalarToScaled(b.value) ?? 0n)
      : 0n;
    const absVal = valScaled < 0n ? -valScaled : valScaled;
    const sharePercent =
      totalAbs > 0n ? Number((absVal * 10_000n) / totalAbs) / 100 : null;
    return { ...b, sharePercent };
  });

  const normalizedChartType: ChartProjection['chartType'] =
    chartType === 'pie' ? 'donut' : chartType === 'area' ? 'line' : chartType;

  return {
    agg: 'sum',
    buckets: enrichedBuckets,
    budgetExceeded: false,
    chartType: normalizedChartType,
    cumulative: false,
    diagnostics: [],
    horizontal: false,
    maxValue:
      maxScaled !== null
        ? { kind: 'decimal', value: formatScaledDecimal(maxScaled) }
        : null,
    minValue:
      minScaled !== null
        ? { kind: 'decimal', value: formatScaledDecimal(minScaled) }
        : null,
    totalValue:
      buckets.length > 0
        ? { kind: 'decimal', value: formatScaledDecimal(totalScaled) }
        : null,
    xField: 'Label',
    yField: title,
  };
};
