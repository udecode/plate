import {
  type Editor,
  type ElementNode,
  isElementNode,
  type Path,
} from '../../core';
import { isTableRowNode, TableMap } from './table-map';

export function computeEqualTableColumnWidths(
  columnCount: number,
  targetWidth: number,
  minColumnWidth = 1
): number[] {
  const minimum =
    typeof minColumnWidth === 'number' &&
    Number.isFinite(minColumnWidth) &&
    minColumnWidth > 0
      ? minColumnWidth
      : 1;
  const total = Math.max(
    Math.round(targetWidth),
    Math.ceil(minimum) * columnCount
  );
  const base = Math.floor(total / columnCount);
  const remainder = total - base * columnCount;
  return Array.from(
    { length: columnCount },
    (_, index) => base + (index < remainder ? 1 : 0)
  );
}

export function roundMeasuredTableColumnWidths(
  measured: readonly number[],
  storedWidths: ReadonlyArray<number | null> | undefined
): number[] {
  let acc = 0;
  let prev = 0;
  return measured.map((width, index) => {
    const explicit = storedWidths?.[index];
    if (
      typeof explicit === 'number' &&
      Number.isFinite(explicit) &&
      explicit > 0
    ) {
      return explicit;
    }
    acc += width;
    const next = Math.floor(acc);
    const rounded = Math.max(1, next - prev);
    prev = next;
    return rounded;
  });
}

/** Measures rendered column widths from a DOM table element (`colgroup` or content rows). */
export function measureDomColumnWidths(
  tableEl: {
    readonly getBoundingClientRect?: () => { readonly width: number };
    readonly offsetWidth?: number;
    readonly querySelectorAll?: (sel: string) => Iterable<unknown>;
  },
  columnCount: number
): number[] | null {
  if (columnCount <= 0 || !tableEl?.querySelectorAll) return null;
  const tableRectW = tableEl.getBoundingClientRect?.().width ?? 0;
  const tableOffsetW = tableEl.offsetWidth ?? 0;
  const rawScaleX =
    tableOffsetW > 0 && Math.abs(tableRectW - tableOffsetW) > 0.5
      ? tableRectW / tableOffsetW
      : 1;
  const scaleX = Number.isFinite(rawScaleX) && rawScaleX > 0.05 ? rawScaleX : 1;

  const cols = Array.from(
    tableEl.querySelectorAll(':scope > colgroup > col')
  ) as Array<{
    readonly getBoundingClientRect?: () => { readonly width: number };
    readonly style?: { readonly width?: string };
  }>;
  if (cols.length >= columnCount) {
    const widths: number[] = [];
    let valid = true;
    for (let i = 0; i < columnCount; i += 1) {
      const rectW = (cols[i]?.getBoundingClientRect?.().width ?? 0) / scaleX;
      const styleW = Number.parseFloat(cols[i]?.style?.width ?? '');
      const w =
        rectW > 0 ? rectW : Number.isFinite(styleW) && styleW > 0 ? styleW : 0;
      if (w <= 0) {
        valid = false;
        break;
      }
      widths.push(w);
    }
    if (valid) return widths;
  }

  const rows = Array.from(tableEl.querySelectorAll('tr')) as Array<{
    readonly cells?: Iterable<{
      readonly colSpan?: number;
      readonly getBoundingClientRect?: () => { readonly width: number };
    }>;
    readonly getAttribute?: (name: string) => string | null;
  }>;
  for (const row of rows) {
    if (
      row.getAttribute?.('data-editor-page-gap-row') === 'true' ||
      row.getAttribute?.('data-editor-page-header-mirror') === 'true'
    ) {
      continue;
    }
    const cells = row.cells ? Array.from(row.cells) : [];
    if (
      cells.length === columnCount &&
      cells.every((c) => (c.colSpan || 1) === 1)
    ) {
      const widths = cells.map(
        (c) => (c.getBoundingClientRect?.().width ?? 0) / scaleX
      );
      if (widths.every((w) => w > 0)) return widths;
    }
  }
  for (const row of rows) {
    if (
      row.getAttribute?.('data-editor-page-gap-row') === 'true' ||
      row.getAttribute?.('data-editor-page-header-mirror') === 'true'
    ) {
      continue;
    }
    const cells = row.cells ? Array.from(row.cells) : [];
    const widths: number[] = [];
    for (const cell of cells) {
      const span = Math.max(1, cell.colSpan || 1);
      const w = (cell.getBoundingClientRect?.().width ?? 0) / scaleX / span;
      for (let s = 0; s < span; s += 1) widths.push(w);
    }
    if (widths.length === columnCount && widths.every((w) => w > 0)) {
      return widths;
    }
  }
  return null;
}

export function measureDomTableWidthsFromEditor(
  editor: Editor,
  table: ElementNode,
  tablePath: Path,
  columnCount: number
): number[] | null {
  if (columnCount <= 0) return null;
  const domApi = (
    editor as unknown as {
      readonly api?: {
        readonly dom?: {
          readonly resolveDOMNode?: (target: unknown) => unknown;
        };
      };
    }
  ).api?.dom;
  if (!domApi?.resolveDOMNode) return null;
  const raw =
    domApi.resolveDOMNode(table) ?? domApi.resolveDOMNode(tablePath) ?? null;
  if (!raw || typeof raw !== 'object') return null;
  const host = raw as {
    readonly querySelector?: (sel: string) => unknown;
    readonly querySelectorAll?: (sel: string) => Iterable<unknown>;
    readonly tagName?: string;
  };
  const tableEl = (
    host.tagName?.toUpperCase() === 'TABLE'
      ? host
      : host.querySelector?.('table')
  ) as {
    readonly querySelectorAll?: (sel: string) => Iterable<unknown>;
  } | null;
  if (!tableEl) return null;
  return measureDomColumnWidths(tableEl, columnCount);
}

export function resolveLogicalColForAstCell(
  table: ElementNode,
  physRow: number,
  physCol: number
): number {
  const map = TableMap.get(table);
  let logicalRow = 0;
  let ordCursor = 0;
  for (let r = 0; r < table.children.length; r += 1) {
    const row = table.children[r];
    if (!isElementNode(row) || !isTableRowNode(row)) continue;
    while (ordCursor < map.cellCount && map.cellRows[ordCursor] < logicalRow) {
      ordCursor += 1;
    }
    let elemIdx = 0;
    for (let c = 0; c < row.children.length; c += 1) {
      const child = row.children[c];
      if (!isElementNode(child)) continue;
      if (r === physRow && c === physCol) {
        if (
          ordCursor + elemIdx < map.cellCount &&
          map.cellRows[ordCursor + elemIdx] === logicalRow
        ) {
          return map.cellCols[ordCursor + elemIdx];
        }
        return physCol;
      }
      elemIdx += 1;
    }
    ordCursor += elemIdx;
    logicalRow += 1;
  }
  return physCol;
}
