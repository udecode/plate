import {
  measureDomColumnWidths,
  openTableGrid,
  type TableElement,
  TableMap,
  tableMoveColumn,
} from '../..';
import { type Editor, isElementNode } from '../../../../core';
import { getTableRowKeys, isRtlDomElement } from '../dom-utils';
import type {
  ResolvedTableLocation,
  TableControlsAxisAnchor,
  TablePageSlice,
} from '../types';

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

export function getTableAxisAnchor(
  editor: Editor | null,
  loc: ResolvedTableLocation | null,
  axis: 'column' | 'row',
  index: number
): TableControlsAxisAnchor | null {
  if (!editor || !loc) return null;
  if (axis === 'row') {
    const key = getTableRowKeys(editor, loc.tableKey)[index] ?? null;
    return key !== null ? { colOffset: 0, key } : null;
  }
  const grid = openTableGrid(editor, loc.tableKey);
  const cell = grid?.cell(0, index) ?? null;
  return cell ? { colOffset: index, key: cell.key } : null;
}

export function moveTableColumnInEditor(
  editor: Editor | null,
  loc: ResolvedTableLocation | null,
  from: number,
  to: number
): boolean {
  if (!editor || !loc) {
    return false;
  }
  return tableMoveColumn(editor, { at: loc.tableKey, from, to });
}

/** The space above the text of a row that starts a page. It lies inside of the row, as pages add it to each cell. */
export const pageSpaceOf = (row: Element | null | undefined): number =>
  Number(
    row?.querySelector<HTMLElement>('[data-page-row]')?.dataset.pageSpace
  ) || 0;

/** The height of a row as its table has it, without the zoom and the space of a page. */
export const rowHeightOf = (table: HTMLTableElement, index: number) => {
  const row = table.rows[index];
  return row
    ? row.getBoundingClientRect().height / getElementTransformScale(table).y -
        pageSpaceOf(row)
    : 0;
};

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

const roundPx = (value: number) => Math.round(value * 100) / 100;

/** The parts of a table that lie on one page each, or none when it lies on a single one. */
export function measureTablePageSlicesDom(
  table: HTMLTableElement,
  wrapper: HTMLDivElement
): TablePageSlice[] {
  const rows = [...table.rows];
  const spaces = rows.map(pageSpaceOf);
  if (!spaces.some(Boolean)) return [];
  const origin = wrapper.getBoundingClientRect().top;
  const zoom = getElementTransformScale(wrapper).y;
  const slices: Array<{ id: string; top: number; height: number }> = [];
  let slice: (typeof slices)[number] | undefined;
  for (const [i, row] of rows.entries()) {
    const rect = row.getBoundingClientRect();
    if (rect.height <= 0) continue;
    const bottom = (rect.bottom - origin) / zoom;
    if (!slice || spaces[i]) {
      slice = {
        id: row.dataset.editorNodeKey ?? `slice-${slices.length}`,
        top: roundPx(Math.max(0, (rect.top - origin) / zoom + spaces[i])),
        height: 0,
      };
      slices.push(slice);
    }
    slice.height = roundPx(bottom - slice.top);
  }
  return slices;
}

export function getColumnEntriesFromMap(
  element: TableElement,
  colIndex: number
): Array<{
  readonly col: number;
  readonly colSpan: number;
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
  const entries = getColumnEntriesFromMap(element, colIndex);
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
  const gap = to > from ? to + 1 : to;
  for (let ord = 0; ord < map.cellCount; ord += 1) {
    const col = map.cellCols[ord];
    const span = map.cellColSpans[ord];
    if (col < gap && col + span > gap) return false;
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
