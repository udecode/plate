export const getContentTableRows = (
  table: HTMLTableElement
): HTMLTableRowElement[] =>
  Array.from(table.rows).filter(
    (row) =>
      row.closest('table') === table &&
      !row.hasAttribute('data-editor-root-chrome-ignore')
  );

export const resolveDomTable = (
  host: HTMLElement | null
): HTMLTableElement | null => {
  if (!host) return null;
  if (host.tagName === 'TABLE') return host as HTMLTableElement;

  return host.querySelector<HTMLTableElement>('table');
};

/**
 * Measures rendered pixel widths for each logical column of a table.
 * Prefers direct `<col>` elements (excluding `[data-table-control-col]`),
 * then falls back to single-column cell rects and remaining table width.
 */
export const measureTableColumnWidths = (
  table: HTMLTableElement,
  columnCount: number
): number[] | undefined => {
  if (columnCount <= 0) return undefined;

  const colgroup = Array.from(table.children).find(
    (child): child is HTMLTableColElement => child.tagName === 'COLGROUP'
  );

  if (colgroup) {
    const contentCols = Array.from(colgroup.children).filter(
      (child): child is HTMLTableColElement =>
        child.tagName === 'COL' && !child.hasAttribute('data-table-control-col')
    );

    if (contentCols.length === columnCount) {
      const colWidths = contentCols.map(
        (col) => col.getBoundingClientRect().width
      );

      if (colWidths.every((width) => Number.isFinite(width) && width > 0)) {
        return colWidths;
      }
    }
  }

  const widths = Array.from<number | undefined>({ length: columnCount });
  const rows = getContentTableRows(table);
  const occupied: boolean[][] = [];

  for (let rowIndex = 0; rowIndex < rows.length; rowIndex++) {
    const row = rows[rowIndex];
    const cells = Array.from(row.cells).filter(
      (cell) => !cell.hasAttribute('data-table-control-col')
    );
    let col = 0;

    for (const cell of cells) {
      while (occupied[rowIndex]?.[col]) col += 1;
      const colSpan = Math.max(1, cell.colSpan || 1);
      const rowSpan = Math.max(1, cell.rowSpan || 1);

      for (let r = rowIndex; r < rowIndex + rowSpan; r++) {
        occupied[r] ??= [];
        for (let c = col; c < col + colSpan; c++) {
          occupied[r][c] = true;
        }
      }

      if (colSpan === 1 && col < columnCount && widths[col] === undefined) {
        const { width } = cell.getBoundingClientRect();

        if (Number.isFinite(width) && width > 0) {
          widths[col] = width;
        }
      }

      col += colSpan;
    }

    if (widths.every((width) => width !== undefined)) {
      return widths;
    }
  }

  let knownTotal = 0;
  let missingCount = 0;

  for (const width of widths) {
    if (width === undefined) {
      missingCount += 1;
    } else {
      knownTotal += width;
    }
  }

  if (missingCount > 0) {
    const tableWidth = table.getBoundingClientRect().width;
    const remaining = tableWidth - knownTotal;

    if (Number.isFinite(remaining) && remaining > 0) {
      const sharedWidth = remaining / missingCount;

      return widths.map((width) => width ?? sharedWidth);
    }

    return undefined;
  }

  return widths as number[];
};

export const resolveMeasuredTableColumnWidths = ({
  columnCount,
  defaultTableWidth,
  domTable,
  storedWidths,
}: Readonly<{
  columnCount: number;
  defaultTableWidth: number | null;
  domTable: HTMLTableElement | null;
  storedWidths: ReadonlyArray<number | null> | undefined;
}>): number[] | undefined => {
  if (!domTable || defaultTableWidth !== null) return undefined;
  const needsMeasured =
    !storedWidths ||
    storedWidths.length < columnCount ||
    storedWidths.some((size) => size === null);

  return needsMeasured
    ? measureTableColumnWidths(domTable, columnCount)
    : undefined;
};
