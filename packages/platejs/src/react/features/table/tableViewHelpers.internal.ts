import { ElementApi, type NodeKey } from '../../../core';
import type { TableElement } from '../../../features/table';
import { getOptionalLockRead } from '../../../internal/lock/optionalLock.internal';
import type { Editor } from '../../core';
import { TablePlugin } from './TablePlugin';

export const TABLE_DEFERRED_COLUMN_RESIZE_CELL_COUNT = 1200;

export const isElementRtl = (node: HTMLElement | null | undefined): boolean => {
  if (!node) return false;
  const view = node.ownerDocument.defaultView ?? globalThis;

  return view.getComputedStyle(node).direction === 'rtl';
};

export const isTableAxisLocked = (
  editor: Editor,
  element: TableElement,
  tableNodeKey: NodeKey | null,
  axis: 'column' | 'row',
  index: number
): boolean => {
  const lock = getOptionalLockRead(editor);

  if (!lock || !tableNodeKey) return false;
  if (lock.isLocked(tableNodeKey)) return true;

  if (axis === 'row') {
    const rowNode = element.children[index];
    const rowKey = rowNode ? editor.key(rowNode) : null;

    return Boolean(rowKey && lock.containsLocked(rowKey));
  }

  const tableRead = editor.plugin(TablePlugin).read;

  for (const row of element.children) {
    if (!ElementApi.isElement(row)) continue;
    for (const cell of row.children) {
      if (!ElementApi.isElement(cell)) continue;
      const cellKey = editor.key(cell);

      if (!cellKey) continue;
      const info = tableRead.cell({ at: cellKey });

      if (
        info &&
        info.col <= index &&
        info.col + info.colSpan - 1 >= index &&
        lock.containsLocked(cellKey)
      ) {
        return true;
      }
    }
  }

  return false;
};

const sameOwnPropsExceptChildren = (
  left: Record<string, unknown>,
  right: Record<string, unknown>
): boolean => {
  let leftCount = 0;

  for (const key in left) {
    if (key === 'children' || !Object.hasOwn(left, key)) continue;
    leftCount += 1;
    if (!Object.hasOwn(right, key)) return false;
    const lv = left[key];
    const rv = right[key];

    if (lv !== rv) {
      if (
        Array.isArray(lv) &&
        Array.isArray(rv) &&
        lv.length === rv.length &&
        lv.every((v, i) => v === rv[i])
      ) {
        continue;
      }

      return false;
    }
  }

  let rightCount = 0;

  for (const key in right) {
    if (key === 'children' || !Object.hasOwn(right, key)) continue;
    rightCount += 1;
    if (rightCount > leftCount) return false;
  }

  return leftCount === rightCount;
};

export const sameTableSummary = (
  left: TableElement | null | undefined,
  right: TableElement | null | undefined
): boolean => {
  if (left === right) return true;
  if (!left || !right) return false;
  if (left.children.length !== right.children.length) return false;
  if (!sameOwnPropsExceptChildren(left, right)) return false;

  for (let r = 0; r < left.children.length; r += 1) {
    const leftRow = left.children[r];
    const rightRow = right.children[r];

    if (leftRow === rightRow) continue;
    if (!ElementApi.isElement(leftRow) || !ElementApi.isElement(rightRow)) {
      return false;
    }
    if (leftRow.children.length !== rightRow.children.length) return false;

    for (let c = 0; c < leftRow.children.length; c += 1) {
      const leftCell = leftRow.children[c];
      const rightCell = rightRow.children[c];

      if (leftCell === rightCell) continue;
      if (!ElementApi.isElement(leftCell) || !ElementApi.isElement(rightCell)) {
        return false;
      }
      if (
        leftCell.type !== rightCell.type ||
        leftCell.colSpan !== rightCell.colSpan ||
        leftCell.rowSpan !== rightCell.rowSpan
      ) {
        return false;
      }
    }
  }

  return true;
};

export const syncPassiveTableColumnWidths = (
  tableEl: HTMLTableElement,
  wrapperEl: HTMLDivElement,
  element: TableElement,
  resolvedWidths: readonly number[],
  defaultTableWidth: number | null,
  previewWidths?: ReadonlyMap<number, number>
): void => {
  const rawColumnWidths = element.columnWidths;
  const colCount = resolvedWidths.length;
  const explicitWidths =
    colCount > 0
      ? resolvedWidths.map((resolvedWidth, index) => {
          const preview = previewWidths?.get(index);

          if (preview !== undefined) return preview;
          if (defaultTableWidth !== null) return resolvedWidth;

          return typeof rawColumnWidths?.[index] === 'number' &&
            rawColumnWidths[index] > 0
            ? rawColumnWidths[index]
            : null;
        })
      : [];
  const hasAnyExplicit = explicitWidths.some((width) => width !== null);
  const existingColgroup = tableEl.querySelector<HTMLTableColElement>(
    ':scope > colgroup[data-table-passive-colgroup="true"]'
  );

  if (!hasAnyExplicit) {
    existingColgroup?.remove();
    tableEl.style.width = '';
    tableEl.style.minWidth = '';
    wrapperEl.removeAttribute('data-table-fit-width');
    return;
  }

  let colgroup: HTMLElement | null = existingColgroup;

  if (!colgroup) {
    colgroup = tableEl.ownerDocument.createElement('colgroup');
    colgroup.setAttribute('data-editor-root-chrome-ignore', 'true');
    colgroup.setAttribute('data-table-passive-colgroup', 'true');
    tableEl.prepend(colgroup);
  }
  while (colgroup.children.length < colCount) {
    colgroup.append(tableEl.ownerDocument.createElement('col'));
  }
  while (colgroup.children.length > colCount) {
    colgroup.lastElementChild?.remove();
  }

  let totalWidth = 0;
  let allExplicit = colCount > 0;

  for (let index = 0; index < colCount; index += 1) {
    const col = colgroup.children[index] as HTMLElement | undefined;
    const width = explicitWidths[index] ?? null;

    if (!col) continue;
    if (width !== null) {
      totalWidth += width;
      col.style.width = `${width}px`;
      col.style.minWidth = `${width}px`;
      col.style.maxWidth = `${width}px`;
    } else {
      allExplicit = false;
      col.style.width = '';
      col.style.minWidth = '';
      col.style.maxWidth = '';
    }
  }

  const expanded = element.layout === 'wide' || element.layout === 'full';

  tableEl.style.minWidth = expanded ? '100%' : '';
  tableEl.style.width = allExplicit ? `${totalWidth}px` : '100%';
  if (allExplicit && !expanded) {
    wrapperEl.setAttribute('data-table-fit-width', 'true');
  } else {
    wrapperEl.removeAttribute('data-table-fit-width');
  }
};
