import {
  type CanvasBasesViewPreset,
  type CanvasLedgerTableNode,
  type ChatTableCellEdit,
  type ChatTableColumnMeta,
  clamp,
  isGfmSeparatorLine,
  MAX_CANVAS_TABLE_CELLS,
  MAX_CANVAS_TABLE_COLS,
  MAX_CANVAS_TABLE_DATA_ROWS,
  normalizeNewlines,
  slugifyCanvasColumnHeader,
  splitMarkdownTableRow,
  type StreamedMarkdownTable,
} from './canvas-01';
import { buildChatTableOverrideKey, inferColumnFormat } from './canvas-02';

/**
 * Incrementally extract GFM pipe tables from streaming or finished assistant
 * Markdown. Skips fenced code blocks, omits an unterminated trailing line
 * until `flush: true`, preserves caller cell overrides across appended rows,
 * matches `records-engine.ts` `slugifyColumnHeader`, and caps output to
 * `records-engine.ts`'s 10,000-cell (`310` data rows x `32` cols) budget.
 */
export function extractStreamedMarkdownTables(
  markdown: string,
  options?: Readonly<{
    flush?: boolean;
    maxCols?: number;
    maxDataRows?: number;
    overrides?: Readonly<Record<string, string>>;
  }>
): readonly StreamedMarkdownTable[] {
  const flush = options?.flush ?? true;
  const maxCols = clamp(
    Math.trunc(options?.maxCols ?? MAX_CANVAS_TABLE_COLS),
    1,
    MAX_CANVAS_TABLE_COLS
  );
  const maxDataRows = clamp(
    Math.trunc(options?.maxDataRows ?? MAX_CANVAS_TABLE_DATA_ROWS),
    1,
    MAX_CANVAS_TABLE_DATA_ROWS
  );
  const overrides = options?.overrides;
  const normalized = normalizeNewlines(markdown);
  const endsWithNewline = normalized.endsWith('\n');
  const rawLines = normalized.split('\n');
  const lines =
    !flush && !endsWithNewline && rawLines.length > 0
      ? rawLines.slice(0, -1)
      : rawLines;

  const tables: StreamedMarkdownTable[] = [];
  let inFence: string | null = null;
  let i = 0;

  while (i < lines.length) {
    const line = lines[i] ?? '';
    const trimmed = line.trim();

    if (inFence) {
      if (trimmed.startsWith(inFence)) inFence = null;
      i += 1;
      continue;
    }

    const fenceMatch = /^(`{3,}|~{3,})/.exec(trimmed);
    if (fenceMatch) {
      inFence = fenceMatch[1] ?? '```';
      i += 1;
      continue;
    }

    if (
      trimmed.includes('|') &&
      i + 1 < lines.length &&
      isGfmSeparatorLine(lines[i + 1] ?? '')
    ) {
      const rawHeaders = splitMarkdownTableRow(line);
      let truncated = false;
      const headers = rawHeaders
        .slice(0, maxCols)
        .map((h, idx) => h || `Column ${idx + 1}`);
      if (rawHeaders.length > maxCols) truncated = true;

      const usedSlugs = new Set<string>();
      const slugs = headers.map((header, idx) => {
        const base = slugifyCanvasColumnHeader(header, idx);
        let candidate = base;
        let suffix = 2;
        while (usedSlugs.has(candidate)) {
          candidate = `${base}_${suffix}`;
          suffix += 1;
        }
        usedSlugs.add(candidate);
        return candidate;
      });

      const tableIndex = tables.length;
      const rows: string[][] = [];
      const rowIds: string[] = [];
      let cellCount = headers.length;
      i += 2;

      while (i < lines.length) {
        const rowLine = lines[i] ?? '';
        const rowTrim = rowLine.trim();
        if (!rowTrim || !rowTrim.includes('|')) break;

        if (
          rows.length >= maxDataRows ||
          cellCount + headers.length > MAX_CANVAS_TABLE_CELLS - headers.length
        ) {
          truncated = true;
          i += 1;
          continue;
        }

        const rawCells = splitMarkdownTableRow(rowLine);
        if (rawCells.length > headers.length) truncated = true;
        const rowIdx = rows.length;
        const normalizedRow: string[] = [];
        for (let c = 0; c < headers.length; c += 1) {
          const slug = slugs[c] ?? `col_${c + 1}`;
          const overrideKey = buildChatTableOverrideKey(
            tableIndex,
            rowIdx,
            slug
          );
          const overrideVal =
            overrides && Object.hasOwn(overrides, overrideKey)
              ? overrides[overrideKey]
              : undefined;
          normalizedRow.push(
            overrideVal !== undefined ? overrideVal : (rawCells[c] ?? '')
          );
        }
        rows.push(normalizedRow);
        rowIds.push(`chat-table-${tableIndex}-row-${rowIdx}`);
        cellCount += headers.length;
        i += 1;
      }

      const columns: ChatTableColumnMeta[] = headers.map((header, colIdx) => {
        const colValues = rows.map((r) => r[colIdx] ?? '');
        const inferred = inferColumnFormat(colValues);
        const summaryFormula =
          inferred.format === 'currency' || inferred.format === 'number'
            ? 'SUM'
            : inferred.format === 'percent'
              ? 'AVG'
              : undefined;
        return {
          ...(inferred.currencySymbol
            ? { currencySymbol: inferred.currencySymbol }
            : {}),
          format: inferred.format,
          header,
          index: colIdx,
          slug: slugs[colIdx] ?? `col_${colIdx + 1}`,
          ...(summaryFormula ? { summaryFormula } : {}),
        };
      });

      const complete = flush || i < lines.length;
      tables.push({
        cellCount,
        columns,
        complete,
        headers,
        id: `chat-table-${tableIndex}`,
        index: tableIndex,
        rowIds,
        rows,
        truncated,
        ...(truncated
          ? {
              warning: `Table clipped to ${maxDataRows} rows x ${maxCols} columns (${MAX_CANVAS_TABLE_CELLS} cell ledger budget).`,
            }
          : {}),
      });
      continue;
    }

    i += 1;
  }

  return tables;
}

function columnIndexToLetter(index: number): string {
  let n = index;
  let out = '';
  while (n >= 0) {
    out = String.fromCharCode(65 + (n % 26)) + out;
    n = Math.floor(n / 26) - 1;
  }
  return out;
}

/**
 * Build a canonical Plate `LedgerTableNodeLike` ready to pass directly into
 * `records-engine.ts`'s `evaluateLedgerTable(node)`.
 */
export function buildLedgerTableNode(
  table: StreamedMarkdownTable,
  options?: Readonly<{ includeSummaryRow?: boolean }>
): CanvasLedgerTableNode {
  const makeCell = (type: 'td' | 'th', text: string) => ({
    children: [{ children: [{ text }], type: 'p' as const }],
    type,
  });

  const headerRow = {
    children: table.headers.map((header) => makeCell('th', header)),
    id: `${table.id}-header`,
    type: 'tr' as const,
  };

  const dataRows = table.rows.map((row, rowIdx) => ({
    children: table.headers.map((_, colIdx) =>
      makeCell('td', row[colIdx] ?? '')
    ),
    id: table.rowIds[rowIdx] ?? `${table.id}-row-${rowIdx}`,
    type: 'tr' as const,
  }));

  const includeSummaryRow =
    (options?.includeSummaryRow ?? true) &&
    table.rows.length > 0 &&
    table.columns.some((col) => col.summaryFormula !== undefined) &&
    (table.rows.length + 2) * table.headers.length <= MAX_CANVAS_TABLE_CELLS;

  const allRows = [headerRow, ...dataRows];
  if (includeSummaryRow) {
    const startRow = 2;
    const endRow = table.rows.length + 1;
    const summaryCells = table.columns.map((col, colIdx) => {
      if (colIdx === 0 && !col.summaryFormula) {
        return makeCell('td', 'Total');
      }
      if (col.summaryFormula) {
        const colLetter = columnIndexToLetter(colIdx);
        return makeCell(
          'td',
          `=${col.summaryFormula}(${colLetter}${startRow}:${colLetter}${endRow})`
        );
      }
      return makeCell('td', '');
    });
    allRows.push({
      children: summaryCells,
      id: `${table.id}-summary`,
      type: 'tr' as const,
    });
  }

  return {
    children: allRows,
    id: table.id,
    type: 'table',
  };
}

/**
 * Derive default `records-engine.ts` `Timeline`, `Chart`, and `Pivot` view
 * field bindings from a `StreamedMarkdownTable`'s exact column slugs.
 */
export function buildDefaultChatTableViews(
  table: StreamedMarkdownTable
): CanvasBasesViewPreset {
  const labelCol =
    table.columns.find((c) => c.format === 'text' || c.format === 'select') ??
    table.columns[0];
  const numericCol = table.columns.find(
    (c) =>
      c.format === 'currency' || c.format === 'number' || c.format === 'percent'
  );
  const groupCol = table.columns.find((c) => c.format === 'select') ?? labelCol;
  const dateCols = table.columns.filter((c) => c.format === 'date');

  return {
    ...(labelCol && numericCol
      ? {
          chart: {
            agg: 'sum' as const,
            chartType: 'bar' as const,
            xField: labelCol.slug,
            yField: numericCol.slug,
          },
        }
      : {}),
    ...(groupCol
      ? {
          pivot: {
            agg: numericCol ? ('sum' as const) : ('count' as const),
            rowFields: [groupCol.slug],
            ...(numericCol ? { valueField: numericCol.slug } : {}),
          },
        }
      : {}),
    ...(dateCols[0]
      ? {
          timeline: {
            ...(dateCols[1] ? { endField: dateCols[1].slug } : {}),
            startField: dateCols[0].slug,
          },
        }
      : {}),
  };
}

/**
 * Pure immutable single-cell edit on a `StreamedMarkdownTable`, returning both
 * the updated table (with refreshed column metadata) and the stable override
 * key so local edits survive subsequent streaming flushes.
 */
export function applyChatTableCellEdit(
  table: StreamedMarkdownTable,
  edit: ChatTableCellEdit
): Readonly<{
  overrideKey: string;
  table: StreamedMarkdownTable;
}> {
  if (
    edit.rowIndex < 0 ||
    edit.rowIndex >= table.rows.length ||
    edit.colIndex < 0 ||
    edit.colIndex >= table.headers.length
  ) {
    return { overrideKey: '', table };
  }

  const col = table.columns[edit.colIndex];
  const colSlug = col?.slug ?? `col_${edit.colIndex + 1}`;
  const overrideKey = buildChatTableOverrideKey(
    table.index,
    edit.rowIndex,
    colSlug
  );

  const nextRows = table.rows.map((row, rIdx) => {
    if (rIdx !== edit.rowIndex) return row;
    return row.map((cell, cIdx) =>
      cIdx === edit.colIndex ? edit.value : cell
    );
  });

  const nextColumns: ChatTableColumnMeta[] = table.columns.map((c, cIdx) => {
    if (cIdx !== edit.colIndex) return c;
    const inferred = inferColumnFormat(nextRows.map((r) => r[cIdx] ?? ''));
    const summaryFormula =
      inferred.format === 'currency' || inferred.format === 'number'
        ? 'SUM'
        : inferred.format === 'percent'
          ? 'AVG'
          : undefined;
    return {
      ...(inferred.currencySymbol
        ? { currencySymbol: inferred.currencySymbol }
        : {}),
      format: inferred.format,
      header: c.header,
      index: c.index,
      slug: c.slug,
      ...(summaryFormula ? { summaryFormula } : {}),
    };
  });

  return {
    overrideKey,
    table: {
      ...table,
      columns: nextColumns,
      rows: nextRows,
    },
  };
}
