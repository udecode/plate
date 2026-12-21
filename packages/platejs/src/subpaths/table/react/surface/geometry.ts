import { isElementNode, type Path } from '../../../../core';
import {
  measureDomColumnWidths,
  type TableElement,
  TableMap,
} from '../../../../features/table';
import type { TablePageSlice } from '../types';

export const TABLE_SURFACE_RESIZE_EDGE = 8;
export const TABLE_SURFACE_CLOSE_GRACE_MS = 175;
export const TABLE_SURFACE_RESIZE_STEP = 16;
export const TABLE_SURFACE_MIN_COL_WIDTH = 48;
export const TABLE_SURFACE_MIN_ROW_HEIGHT = 24;
export const TABLE_SURFACE_DEFERRED_ROW_COUNT = 100;
export const TABLE_SURFACE_DEFERRED_CELL_COUNT = 400;
export const TABLE_SURFACE_EXTEND_THRESHOLD = 8;
export const TABLE_SURFACE_EXTEND_ROW_STEP = 36;
export const TABLE_SURFACE_EXTEND_COL_STEP = 80;
export const TABLE_SURFACE_CELL_SELECTOR =
  'td[data-editor-node-key], th[data-editor-node-key]';

export const TABLE_SORT_COLLATOR = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: 'base',
});

const TABLE_SORTABLE_NUMBER_RE =
  /^([$€£¥]?)\s*([+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)\s*(%|ms|s|kb|mb|gb|tb|px|x)?$/i;

export function parseTableSortableNumber(
  text: string
): Readonly<{ unit: string; value: number }> | null {
  const match = TABLE_SORTABLE_NUMBER_RE.exec(text);
  if (!match) return null;
  const [, prefix = '', rawNumber = '', suffix = ''] = match;
  const value = Number(rawNumber.replaceAll(',', ''));
  if (!Number.isFinite(value)) return null;
  return { unit: `${prefix}|${suffix.toLowerCase()}`, value };
}

export function isRtlDomElement(el: HTMLElement | null | undefined): boolean {
  if (!el) return false;
  return (
    el.ownerDocument?.defaultView?.getComputedStyle?.(el)?.direction === 'rtl'
  );
}

export function getContentTableRowsDom(
  table: HTMLTableElement
): HTMLTableRowElement[] {
  const rows: HTMLTableRowElement[] = [];
  const collect = (section: HTMLTableSectionElement | null) => {
    if (!section) return;
    for (const child of section.children) {
      if (
        child instanceof HTMLTableRowElement &&
        child.getAttribute('data-editor-page-gap-row') !== 'true' &&
        child.getAttribute('data-editor-page-header-mirror') !== 'true'
      ) {
        rows.push(child);
      }
    }
  };
  collect(table.tHead);
  for (const tbody of table.tBodies) collect(tbody);
  collect(table.tFoot);
  return rows;
}

export function sumColumnWidths(
  widths: readonly number[],
  end: number
): number {
  let total = 0;
  for (let i = 0; i < end && i < widths.length; i += 1) {
    total += widths[i] ?? 0;
  }
  return total;
}

export function placeTableControlBox(
  el: HTMLElement | null,
  box: Partial<Record<'height' | 'left' | 'top' | 'width', number>> | null
): void {
  if (!el) return;
  if (!box) {
    el.style.display = 'none';
    return;
  }
  el.style.display = 'block';
  for (const [side, value] of Object.entries(box)) {
    if (typeof value === 'number' && Number.isFinite(value)) {
      el.style.setProperty(side, `${value}px`);
    }
  }
}

export function paintTableIndicatorLine(
  el: HTMLElement | null,
  offset: number | null
): void {
  if (!el) return;
  if (offset === null || !Number.isFinite(offset)) {
    el.style.display = 'none';
    el.style.removeProperty('left');
    return;
  }
  el.style.display = 'block';
  el.style.left = `${offset}px`;
}

export function getElementTransformScale(el: HTMLElement | null): {
  readonly x: number;
  readonly y: number;
} {
  if (!el) return { x: 1, y: 1 };
  const rect = el.getBoundingClientRect();
  const rawX =
    el.offsetWidth > 0 && Math.abs(rect.width - el.offsetWidth) > 0.5
      ? rect.width / el.offsetWidth
      : 1;
  const rawY =
    el.offsetHeight > 0 && Math.abs(rect.height - el.offsetHeight) > 0.5
      ? rect.height / el.offsetHeight
      : 1;
  return {
    x: Number.isFinite(rawX) && rawX > 0.05 ? rawX : 1,
    y: Number.isFinite(rawY) && rawY > 0.05 ? rawY : 1,
  };
}

export function paintLogicalTableIndicator(
  el: HTMLElement | null,
  table: HTMLTableElement | null,
  wrapper: HTMLDivElement | null,
  logicalOffset: number | null
): void {
  if (logicalOffset === null || !table || !wrapper) {
    paintTableIndicatorLine(el, logicalOffset);
    return;
  }
  const rtl = isRtlDomElement(table);
  const tableRect = table.getBoundingClientRect();
  const wrapperRect = wrapper.getBoundingClientRect();
  const scaleX = getElementTransformScale(wrapper).x;
  const hasLayout = tableRect.width > 0 || wrapperRect.width > 0;
  const x = hasLayout
    ? rtl
      ? (tableRect.right - wrapperRect.left) / scaleX - logicalOffset
      : (tableRect.left - wrapperRect.left) / scaleX + logicalOffset
    : rtl
      ? wrapper.clientWidth - logicalOffset
      : logicalOffset;
  paintTableIndicatorLine(el, x);
}

export function sameTablePageSlicesList(
  left: readonly TablePageSlice[],
  right: readonly TablePageSlice[]
): boolean {
  return (
    left.length === right.length &&
    left.every(
      (slice, index) =>
        slice.id === right[index].id &&
        Math.abs(slice.top - right[index].top) <= 0.5 &&
        Math.abs(slice.height - right[index].height) <= 0.5
    )
  );
}

export function measureTablePageSlicesDom(
  table: HTMLTableElement,
  wrapper: HTMLDivElement
): TablePageSlice[] | null {
  if (table.closest('[data-editor-pagination-measuring="true"]')) return null;
  const sections: HTMLTableSectionElement[] = [];
  if (table.tHead) sections.push(table.tHead);
  for (const tbody of table.tBodies) sections.push(tbody);
  if (sections.length === 0) return [];

  let hasGapRow = false;
  for (const section of sections) {
    for (const node of section.children) {
      if (
        node instanceof HTMLTableRowElement &&
        node.getAttribute('data-editor-page-gap-row') === 'true'
      ) {
        hasGapRow = true;
        break;
      }
    }
    if (hasGapRow) break;
  }
  if (!hasGapRow) return [];

  const wrapperRect = wrapper.getBoundingClientRect();
  const zoom = getElementTransformScale(wrapper).y;
  const slices: TablePageSlice[] = [];
  let currentId: string | null = null;
  let currentTop: number | null = null;
  let currentBottom = 0;

  const flush = () => {
    if (currentTop === null || currentBottom <= currentTop + 0.5) return;
    slices.push({
      height: Math.round((currentBottom - currentTop) * 100) / 100,
      id: currentId ?? `slice-${slices.length}`,
      top: Math.round(currentTop * 100) / 100,
    });
    currentId = null;
    currentTop = null;
    currentBottom = 0;
  };

  for (const section of sections) {
    for (const node of section.children) {
      if (!(node instanceof HTMLTableRowElement)) continue;
      if (node.getAttribute('data-editor-page-gap-row') === 'true') {
        if (node.getBoundingClientRect().height > 0.5) flush();
        continue;
      }
      const rect = node.getBoundingClientRect();
      if (rect.height <= 0) continue;
      const top = Math.max(0, (rect.top - wrapperRect.top) / zoom);
      const bottom = Math.max(top, (rect.bottom - wrapperRect.top) / zoom);
      const nodeKey = node.getAttribute('data-editor-node-key');
      if (currentTop === null) {
        currentId = nodeKey;
        currentTop = top;
        currentBottom = bottom;
      } else {
        if (currentId === null && nodeKey) currentId = nodeKey;
        currentTop = Math.min(currentTop, top);
        currentBottom = Math.max(currentBottom, bottom);
      }
    }
  }
  flush();
  return slices.length > 1 ? slices : [];
}

export function getRowEntriesFromMap(
  element: TableElement,
  tablePath: Path,
  rowIndex: number
): Array<{
  readonly col: number;
  readonly colSpan: number;
  readonly path: Path;
  readonly physCol: number;
  readonly physRow: number;
  readonly row: number;
  readonly rowSpan: number;
}> {
  const map = TableMap.get(element);
  if (rowIndex < 0 || rowIndex >= map.height) return [];

  const physByOrd = new Map<number, readonly [number, number]>();
  let ord = 0;
  for (let r = 0; r < element.children.length; r += 1) {
    const row = element.children[r];
    if (!isElementNode(row)) continue;
    for (let c = 0; c < row.children.length; c += 1) {
      const cell = row.children[c];
      if (!isElementNode(cell)) continue;
      physByOrd.set(ord, [r, c]);
      ord += 1;
    }
  }

  let startRow = rowIndex;
  let endRow = rowIndex;
  let expanded = true;
  while (expanded) {
    expanded = false;
    for (let r = startRow; r <= endRow; r += 1) {
      for (let c = 0; c < map.width; c += 1) {
        const cellOrd = map.grid[r * map.width + c];
        if (cellOrd === undefined || cellOrd < 0) continue;
        const cellStart = map.cellRows[cellOrd] ?? r;
        const cellEnd = cellStart + (map.cellRowSpans[cellOrd] ?? 1) - 1;
        if (cellStart < startRow) {
          startRow = cellStart;
          expanded = true;
        }
        if (cellEnd > endRow) {
          endRow = cellEnd;
          expanded = true;
        }
      }
    }
  }

  const seen = new Set<number>();
  const out: Array<{
    readonly col: number;
    readonly colSpan: number;
    readonly path: Path;
    readonly physCol: number;
    readonly physRow: number;
    readonly row: number;
    readonly rowSpan: number;
  }> = [];

  for (let r = startRow; r <= endRow; r += 1) {
    for (let c = 0; c < map.width; c += 1) {
      const cellOrd = map.grid[r * map.width + c];
      if (cellOrd === undefined || cellOrd < 0 || seen.has(cellOrd)) continue;
      seen.add(cellOrd);
      const phys = physByOrd.get(cellOrd);
      if (!phys) continue;
      out.push({
        col: map.cellCols[cellOrd] ?? c,
        colSpan: map.cellColSpans[cellOrd] ?? 1,
        path: [...tablePath, phys[0], phys[1]],
        physCol: phys[1],
        physRow: phys[0],
        row: map.cellRows[cellOrd] ?? r,
        rowSpan: map.cellRowSpans[cellOrd] ?? 1,
      });
    }
  }
  return out;
}

export function getColumnEntriesFromMap(
  element: TableElement,
  tablePath: Path,
  colIndex: number
): Array<{
  readonly col: number;
  readonly colSpan: number;
  readonly path: Path;
  readonly physCol: number;
  readonly physRow: number;
  readonly row: number;
  readonly rowSpan: number;
}> {
  const map = TableMap.get(element);
  if (colIndex < 0 || colIndex >= map.width) return [];

  const physByOrd = new Map<number, readonly [number, number]>();
  let ord = 0;
  for (let r = 0; r < element.children.length; r += 1) {
    const row = element.children[r];
    if (!isElementNode(row)) continue;
    for (let c = 0; c < row.children.length; c += 1) {
      const cell = row.children[c];
      if (!isElementNode(cell)) continue;
      physByOrd.set(ord, [r, c]);
      ord += 1;
    }
  }

  const seen = new Set<number>();
  const out: Array<{
    readonly col: number;
    readonly colSpan: number;
    readonly path: Path;
    readonly physCol: number;
    readonly physRow: number;
    readonly row: number;
    readonly rowSpan: number;
  }> = [];

  for (let r = 0; r < map.height; r += 1) {
    const cellOrd = map.grid[r * map.width + colIndex];
    if (cellOrd === undefined || cellOrd < 0 || seen.has(cellOrd)) continue;
    seen.add(cellOrd);
    const phys = physByOrd.get(cellOrd);
    if (!phys) continue;
    out.push({
      col: map.cellCols[cellOrd] ?? colIndex,
      colSpan: map.cellColSpans[cellOrd] ?? 1,
      path: [...tablePath, phys[0], phys[1]],
      physCol: phys[1],
      physRow: phys[0],
      row: map.cellRows[cellOrd] ?? r,
      rowSpan: map.cellRowSpans[cellOrd] ?? 1,
    });
  }
  return out;
}

export function isTableColumnSpanFree(
  element: TableElement,
  colIndex: number
): boolean {
  const entries = getColumnEntriesFromMap(element, [], colIndex);
  return entries.length > 0 && entries.every((e) => e.colSpan === 1);
}

export function canMoveTableColumn(
  element: TableElement,
  from: number,
  to: number
): boolean {
  const map = TableMap.get(element);
  if (
    from < 0 ||
    to < 0 ||
    from >= map.width ||
    to >= map.width ||
    from === to
  ) {
    return false;
  }
  if (!isTableColumnSpanFree(element, from)) return false;
  if (!isTableColumnSpanFree(element, to)) return false;
  const lo = Math.min(from, to);
  const hi = Math.max(from, to);
  for (let c = lo; c <= hi; c += 1) {
    if (!isTableColumnSpanFree(element, c)) return false;
  }
  return true;
}

export function measureTableWidths(table: HTMLTableElement, count: number) {
  const cols = Array.from(
    table.querySelectorAll('colgroup > col:not([data-table-control-col])')
  );
  if (cols.length === count) {
    const scaleX = getElementTransformScale(table).x;
    const widths = cols.map(
      (col) => col.getBoundingClientRect().width / scaleX
    );
    if (widths.every((width) => width > 0)) return widths;
  }
  return measureDomColumnWidths(table, count);
}
